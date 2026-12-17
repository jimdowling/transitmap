import hmac
import json
import os
import tempfile
import time
from pathlib import Path
from threading import Lock

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field


class Place(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, allow_inf_nan=False)
    name: str = Field(min_length=1, max_length=50)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    stop: str = Field(min_length=1, max_length=120)
    destination: str | None = Field(default=None, min_length=1, max_length=120)
    meters: int = Field(ge=0, le=21_000_000)


class Favorites(BaseModel):
    revision: int = Field(default=0, ge=0)
    places: list[Place] = Field(default_factory=list, max_length=1000)


def member(headers):
    key = os.getenv("HOPSWORKS_APP_IDENTITY_KEY")
    if not key and not (
        os.getenv("HOPSWORKS_PROJECT_ID") or os.getenv("HOPSFS_DIR_PATH")
    ):
        return "local"
    user = headers.get("x-hopsworks-user", "")
    stamp = headers.get("x-hopsworks-user-time", "")
    signature = headers.get("x-hopsworks-user-signature", "")
    if key and user and stamp.isascii() and stamp.isdigit() and len(stamp) <= 12:
        expected = hmac.new(
            key.encode(), f"{user}\n{stamp}".encode(), "sha256"
        ).hexdigest()
        if abs(time.time() - int(stamp)) <= 180 and hmac.compare_digest(
            signature.encode(), expected.encode()
        ):
            return user
    raise HTTPException(403)


class FavoriteFile:
    def __init__(self, path):
        self.path = path
        self.lock = Lock()

    def access(self, user, update=None):
        with self.lock:
            try:
                data = json.loads(self.path.read_text(encoding="utf-8"))
            except FileNotFoundError:
                data = {}
            current = Favorites.model_validate(data.get(user, {}))
            if update is None:
                return current
            if update.revision != current.revision:
                raise HTTPException(409)
            saved = Favorites(revision=current.revision + 1, places=update.places)
            data[user] = saved.model_dump()
            self.path.parent.mkdir(parents=True, exist_ok=True)
            # Readers must see either the old file or the complete replacement.
            f = tempfile.NamedTemporaryFile(
                mode="w",
                dir=self.path.parent,
                prefix=".favorites-",
                delete=False,
                encoding="utf-8",
            )
            temp = Path(f.name)
            try:
                with f:
                    json.dump(data, f, ensure_ascii=False, indent=2)
                temp.replace(self.path)
            finally:
                temp.unlink(missing_ok=True)
            return saved


mount = os.getenv("HOPSFS_DIR_PATH")
folder = (
    Path(mount) / "Resources/transitmap-data"
    if mount
    else Path(__file__).resolve().parents[1] / "data"
)
store = FavoriteFile(folder / "favorites.json")
router = APIRouter()


@router.get("/api/favorites")
def read_favorites(request: Request, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    return store.access(member(request.headers))


@router.post("/api/favorites")
def save_favorites(request: Request, update: Favorites):
    if request.headers.get("content-type", "").split(";")[0] != "application/json":
        raise HTTPException(415)
    return store.access(member(request.headers), update)
