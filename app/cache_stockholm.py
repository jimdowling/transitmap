"""Populate the Stockholm orthophotos on the Transitmap project's HopsFS mount."""

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from uuid import uuid4

import rasterio
import requests
from rasterio.warp import transform_bounds

import imagery

WEST, SOUTH, EAST, NORTH = imagery.STOCKHOLM
STEP = 2500


def plan():
    bbox = transform_bounds(3006, 4326, WEST, SOUTH, EAST, NORTH)
    response = requests.get(
        imagery.CATALOG,
        params={
            "bbox": ",".join(map(str, bbox)),
            "limit": 500,
            "datetime": "2025-01-01T00:00:00Z/..",
        },
        timeout=(5, 45),
        allow_redirects=False,
    )
    response.raise_for_status()
    features = response.json()["features"]
    sizes = {
        f["assets"]["data"]["href"]: f["assets"]["data"]["file:size"]
        for f in features
        if "data" in f["assets"] and "file:size" in f["assets"]["data"]
    }
    by_box = dict(imagery.sheets(features))
    files = []
    for x in range(WEST, EAST, STEP):
        for y in range(SOUTH, NORTH, STEP):
            box = (x, y, x + STEP, y + STEP)
            url = by_box[box]
            files.append((box, url, sizes[url]))
    return sorted(
        files, key=lambda a: (a[0][0] - 672500) ** 2 + (a[0][1] - 6580000) ** 2
    )


def validate(path, box, size):
    if path.stat().st_size != size:
        raise IOError("Incomplete download")
    with rasterio.open(path) as src:
        if src.crs.to_epsg() != 3006 or tuple(src.bounds) != box or src.count < 3:
            raise ValueError(f"Unexpected image for {box}")


def download(folder, auth, item):
    box, url, size = item
    dest = folder / url.rsplit("/", 1)[1]
    if dest.exists():
        try:
            validate(dest, box, size)
            return "present"
        except (OSError, ValueError):
            pass
    tmp = dest.with_suffix("." + uuid4().hex + ".part")
    for attempt in range(4):
        try:
            with requests.get(
                url, auth=auth, stream=True, allow_redirects=False, timeout=(6, 90)
            ) as response:
                if response.status_code in (401, 403):
                    raise PermissionError("Ortofoto Nedladdning access denied")
                if response.status_code != 200:
                    raise IOError(f"Download HTTP {response.status_code}")
                with tmp.open("xb") as out:
                    for part in response.iter_content(2**20):
                        out.write(part)
            validate(tmp, box, size)
            tmp.replace(dest)
            return "saved"
        except PermissionError:
            raise
        except (requests.RequestException, OSError):
            if attempt == 3:
                raise
            time.sleep(3 * 2**attempt)
        finally:
            tmp.unlink(missing_ok=True)


def tiles():
    west, south, east, north = transform_bounds(3006, 3857, *imagery.STOCKHOLM)
    for z in range(12, imagery.TILE_ZOOM + 1):
        step = 2 * imagery.WORLD / 2**z
        for x in range(
            int((west + imagery.WORLD) / step), int((east + imagery.WORLD) / step) + 1
        ):
            for y in range(
                int((imagery.WORLD - north) / step),
                int((imagery.WORLD - south) / step) + 1,
            ):
                box = transform_bounds(3857, 3006, *imagery.tile_bounds(z, x, y))
                if imagery.overlaps(box, imagery.STOCKHOLM):
                    yield (z, x, y)


def prepare(index, coords):
    day = int(time.time() // 86400)
    index.tiles.mkdir(exist_ok=True)

    def save(coord):
        path = index.tile(*coord)
        if path.exists():
            return
        for attempt in range(3):
            try:
                data = imagery.mosaic(*coord, day, True, index)
                break
            except (requests.RequestException, rasterio.errors.RasterioIOError):
                if attempt == 2:
                    raise
                time.sleep(3 * 2**attempt)
        if not data:
            raise ValueError(f"No imagery at {coord}")
        tmp = path.with_suffix("." + uuid4().hex + ".part")
        try:
            tmp.write_bytes(data)
            tmp.replace(path)
        finally:
            tmp.unlink(missing_ok=True)

    with ThreadPoolExecutor(max_workers=3) as pool:
        for n, _ in enumerate(pool.map(save, coords), 1):
            if n % 100 == 0:
                print("Prepared", n, "tiles", flush=True)


def populate(folder, auth):
    folder.mkdir(exist_ok=True)
    items = plan()
    start = time.monotonic()
    print(f"{len(items)} sheets, {sum(i[2] for i in items)} bytes", flush=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {pool.submit(download, folder, auth, item): item for item in items}
        try:
            for n, job in enumerate(as_completed(jobs), 1):
                print(
                    n,
                    job.result(),
                    jobs[job][0][:2],
                    round(time.monotonic() - start, 1),
                    flush=True,
                )
        except Exception:
            for job in jobs:
                job.cancel()
            raise
    prepare(imagery.Archive(folder, items), tiles())
    tmp = folder / (uuid4().hex + ".json")
    tmp.write_text(json.dumps(items))
    tmp.replace(folder / "stockholm.json")
    print("Published Stockholm imagery index", flush=True)


if __name__ == "__main__":
    import hopsworks

    hopsworks.login()
    auth = tuple(json.loads(hopsworks.get_secrets_api().get("LANTMATERIET_ORTHO")))
    populate(Path(os.environ["HOPSFS_DIR_PATH"]) / "Resources/stockholm-ortho", auth)
