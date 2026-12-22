import hashlib
import io
import json
import math
import os
import re
import time
from functools import lru_cache
from pathlib import Path
from threading import BoundedSemaphore, Lock

import numpy as np
import rasterio
import requests
from PIL import Image
from rasterio.transform import from_bounds
from rasterio.vrt import WarpedVRT
from rasterio.warp import Resampling, reproject, transform_bounds

CATALOG = "https://api.lantmateriet.se/stac-bild/v1/search"
FILES = "https://dl1.lantmateriet.se/bild/"
WORLD = math.pi * 6378137
SIZE = 512
# SWEREF 99 TM sheet grid enclosing Stockholm municipality.
STOCKHOLM = (657500, 6570000, 682500, 6592500)
TILE_ZOOM = 15
_slots = BoundedSemaphore(4)
_auth_lock = Lock()
_auth = None
_next_check = 0


def overlaps(a, b):
    return a[0] < b[2] and a[2] > b[0] and a[1] < b[3] and a[3] > b[1]


class Archive:
    def __init__(self, folder, items):
        digest = hashlib.sha256(json.dumps(items).encode()).hexdigest()[:16]
        self.tiles = folder / ("tiles-" + digest)
        self.files = {}
        for box, relative, _, _ in items:
            if not re.fullmatch(r"landmateriet/[\w-]+\.tif", relative):
                raise ValueError("Invalid sheet name")
            self.files[tuple(box)] = folder / Path(relative).name

    def tile(self, z, x, y):
        return self.tiles / f"{z}-{x}-{y}.jpg"

    def sources(self, bounds):
        return [(b, path) for b, path in self.files.items() if overlaps(b, bounds)]


def archive():
    return _archive(int(time.monotonic() // 60))


@lru_cache(maxsize=1)
def _archive(minute):
    mount = os.getenv("HOPSFS_DIR_PATH")
    root = Path(mount) / "Resources" / "transitmap" if mount else Path(__file__).resolve().parents[1]
    folder = root / "landmateriet"
    try:
        items = json.loads((folder / "stockholm.json").read_text())
        index = Archive(folder, items)
        if index.files and all(path.is_file() for path in index.files.values()):
            return index
    except (OSError, ValueError, TypeError):
        return None


def tile_bounds(z, x, y):
    if not 12 <= z <= 18 or not (0 <= x < 2**z and 0 <= y < 2**z):
        return None
    step = 2 * WORLD / 2**z
    west = x * step - WORLD
    north = WORLD - y * step
    east, south = west + step, north - step
    if east < 1113194 or west > 2782988 or north < 7361866 or south > 11068716:
        return None
    return west, south, east, north


def sheets(features):
    latest = {}
    for item in features:
        props = item["properties"]
        # Surface models share the camera bands, footprint and host with photos.
        if item.get("collection") == "orto-dsm-cog" or props.get("spektraltyp") not in (
            "rgb",
            "rgbi",
        ):
            continue
        data = item["assets"].get("data", {})
        url = data.get("href", "")
        bounds = tuple(data.get("proj:bbox", ()))
        if data.get("proj:code") != "EPSG:3006" or len(bounds) != 4:
            continue
        # Only send credentials to orthophotos on the download host.
        if not url.startswith(FILES) or not re.fullmatch(
            r"data/orto/[\w-]+/[\w-]+/[\w-]+\.tif", url[len(FILES) :]
        ):
            continue
        date = props["datetime"]
        if bounds not in latest or date > latest[bounds][0]:
            latest[bounds] = (date, url)
    return [
        (bounds, url)
        for bounds, (_, url) in sorted(latest.items(), key=lambda pair: pair[1][0])
    ]


@lru_cache(maxsize=256)
def catalog(x, y, day):
    # Share one search across all higher zoom levels within this overview tile.
    box = transform_bounds(3857, 4326, *tile_bounds(12, x, y))
    r = requests.get(
        CATALOG,
        params={
            "bbox": ",".join(map(str, box)),
            "limit": 100,
            "datetime": "2019-01-01T00:00:00Z/..",
        },
        timeout=(3, 10),
        allow_redirects=False,
    )
    r.raise_for_status()
    return sheets(r.json()["features"])


def credentials():
    global _auth, _next_check
    with _auth_lock:
        if time.monotonic() < _next_check:
            return _auth
        _auth = None
        _next_check = time.monotonic() + 300
        try:
            import hopsworks

            secrets = hopsworks.get_secrets_api()
            if not secrets.get_secret("LANTMATERIET_ORTHO"):
                return None
            value = secrets.get("LANTMATERIET_ORTHO")
            try:
                user, key = json.loads(value)
            except (ValueError, TypeError):
                # The secret holds the password alone; the username is a plain setting.
                user, key = os.environ.get("LANTMATERIET_USER", "hopa0001"), value.strip()
            # Probe a Stockholm sheet without downloading the entire GeoTIFF.
            url = catalog(2253, 1204, int(time.time() // 86400))[-1][1]
            with requests.get(
                url,
                auth=(user, key),
                headers={"Range": "bytes=0-3"},
                stream=True,
                timeout=(3, 5),
                allow_redirects=False,
            ) as response:
                if response.status_code == 206:
                    _auth = (user, key)
        except Exception:
            # Keep previews available if the private secret or download is unavailable.
            return None
        return _auth


@lru_cache(maxsize=256)
def preview(url):
    path = url.removeprefix(FILES + "data/").removesuffix(".tif")
    r = requests.get(
        FILES + "pub/" + path + "_thumbnail.jpg", timeout=(3, 6), allow_redirects=False
    )
    r.raise_for_status()
    with Image.open(io.BytesIO(r.content)) as image:
        return np.asarray(image.convert("RGB")).transpose(2, 0, 1)


def render(url, bounds, transform, auth, z=18):
    if isinstance(url, Path) or auth:
        path = url
        options = {}
        if not isinstance(url, Path):
            path = "/vsicurl/" + url
            options = dict(
                GDAL_HTTP_USERPWD=":".join(auth),
                GDAL_HTTP_AUTH="BASIC",
                GDAL_HTTP_CONNECTTIMEOUT="3",
                GDAL_HTTP_TIMEOUT="10",
                CPL_VSIL_CURL_AUTHORIZATION_HEADER_ALLOWED_IF_REDIRECT="NO",
            )
        # WarpedVRT otherwise reads the full-resolution image even for a city view.
        level = 16 - z if bounds[2] - bounds[0] == 2500 else -1
        with (
            rasterio.Env(
                GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
                **options,
            ),
            rasterio.open(
                path, **({"overview_level": level} if level >= 0 else {})
            ) as src,
            WarpedVRT(
                src,
                crs="EPSG:3857",
                transform=transform,
                width=SIZE,
                height=SIZE,
                resampling=Resampling.bilinear,
            ) as vrt,
        ):
            return vrt.read((1, 2, 3))
    src = preview(url)
    target = np.zeros((3, SIZE, SIZE), dtype=np.uint8)
    reproject(
        src,
        target,
        src_crs="EPSG:3006",
        src_transform=from_bounds(*bounds, src.shape[2], src.shape[1]),
        dst_crs="EPSG:3857",
        dst_transform=transform,
        resampling=Resampling.bilinear,
    )
    return target


def mosaic(z, x, y, day, detail, cached):
    bounds = tile_bounds(z, x, y)
    west, south, east, north = area = transform_bounds(3857, 3006, *bounds)
    sources = cached.sources(area) if cached else []
    auth = None
    if (
        not sources
        or west < STOCKHOLM[0]
        or south < STOCKHOLM[1]
        or east > STOCKHOLM[2]
        or north > STOCKHOLM[3]
    ):
        existing = {b for b, _ in sources}
        remote = [
            (b, url)
            for b, url in catalog(x >> (z - 12), y >> (z - 12), day)
            if b not in existing and overlaps(b, area)
        ]
        if remote and detail:
            auth = credentials()
            if not auth and not sources:
                raise PermissionError
        sources.extend(remote)
    transform = from_bounds(*bounds, SIZE, SIZE)
    rgb = np.zeros((3, SIZE, SIZE), dtype=np.uint8)
    for box, url in sources:
        data = render(url, box, transform, auth, z)
        np.copyto(rgb, data, where=data.any(axis=0))
    if not rgb.any():
        return None
    result = io.BytesIO()
    Image.fromarray(rgb.transpose(1, 2, 0)).save(result, "JPEG", quality=90)
    return result.getvalue()


@lru_cache(maxsize=192)
def photo(z, x, y, day, detail):
    if not tile_bounds(z, x, y):
        return None
    cached = archive() if detail else None
    if cached and z <= TILE_ZOOM:
        try:
            return cached.tile(z, x, y).read_bytes()
        except FileNotFoundError:
            pass
    with _slots:
        return mosaic(z, x, y, day, detail, cached)
