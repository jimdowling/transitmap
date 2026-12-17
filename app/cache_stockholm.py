"""Pre-render Stockholm map tiles from the installed landmateriet directory."""

import time
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import rasterio
import requests
from rasterio.warp import transform_bounds

import imagery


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


if __name__ == "__main__":
    import hopsworks

    hopsworks.login()
    archive = imagery.archive()
    if not archive:
        raise SystemExit("Install the landmateriet images with deploy.py first.")
    prepare(archive, tiles())
