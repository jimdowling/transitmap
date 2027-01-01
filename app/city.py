"""The tiles of the 3D Stockholm: one archive, made by city3d/bake.sh and kept outside git."""

import os
import re
import zipfile
from pathlib import Path
from threading import Lock

from fastapi import APIRouter, HTTPException, Response

router = APIRouter()
NAME = re.compile(
    r"(?:[bfglmt]/-?\d{1,4}_-?\d{1,4}\.bin|(?:height|shore)\.bin|(?:meta|shapes|places)\.json)"
)
_lock = Lock()
_open = {}


def archive_path():
    if name := os.getenv("CITY3D_FILE"):
        return Path(name)
    mount = os.getenv("HOPSFS_DIR_PATH")
    root = (
        Path(mount) / "Resources" / "transitmap"
        if mount
        else Path(__file__).resolve().parents[1]
    )
    return root / "city3d" / "stockholm.zip"


def archive():
    path = archive_path()
    stat = path.stat()
    key = path, stat.st_size, stat.st_mtime_ns
    with _lock:
        if key not in _open:
            tiles = zipfile.ZipFile(path)
            # A newer archive replaces the old one without a restart. Requests that
            # still read the old file keep it until they are done.
            _open.clear()
            _open[key] = tiles
        return _open[key]


@router.get("/city/{name:path}")
def tile(name: str, v: str = ""):
    if not NAME.fullmatch(name):
        raise HTTPException(404, "No such tile")
    try:
        body = archive().read(f"{name}.gz")
    except KeyError:
        raise HTTPException(404, "No such tile") from None
    except FileNotFoundError:
        raise HTTPException(404, "The 3D map is not installed") from None
    except (OSError, zipfile.BadZipFile):
        raise HTTPException(503, "The 3D map could not be read") from None
    return Response(
        body,
        media_type="application/json"
        if name.endswith(".json")
        else "application/octet-stream",
        headers={
            "Content-Encoding": "gzip",
            # meta.json names the version that every other address carries.
            "Cache-Control": "public, max-age=31536000, immutable" if v else "no-cache",
        },
    )
