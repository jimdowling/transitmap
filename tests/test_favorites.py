import hmac
import time

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from favorites import FavoriteFile, Favorites, Place, member


def test_favorites_survive_restart_and_stay_separate(tmp_path):
    path = tmp_path / "data" / "favorites.json"
    store = FavoriteFile(path)
    pin = Place(name="Ön", lat=59.32, lon=18.07, stop="Slussen", meters=60)
    saved = store.access("alice", Favorites(places=[pin]))
    assert saved.revision == 1
    store = FavoriteFile(path)
    assert store.access("bob") == Favorites()
    store.access("bob", Favorites(places=[pin]))
    with pytest.raises(HTTPException) as stale:
        store.access("alice", Favorites())
    assert stale.value.status_code == 409
    assert store.access("alice") == saved
    store.access("alice", Favorites(revision=1))
    assert store.access("alice").places == []
    assert store.access("bob") == saved


def test_failed_write_preserves_previous_file(tmp_path, monkeypatch):
    store = FavoriteFile(tmp_path / "favorites.json")
    saved = store.access("alice", Favorites())

    def fail(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr("favorites.json.dump", fail)
    with pytest.raises(OSError):
        store.access("alice", saved)
    assert store.access("alice") == saved
    assert list(tmp_path.iterdir()) == [store.path]


def test_existing_pin_and_saved_journey_can_share_an_origin(tmp_path):
    path = tmp_path / "favorites.json"
    path.write_text(
        '{"alice":{"revision":1,"places":[{"stop":"Slussen","name":"Home",'
        '"lat":59.32,"lon":18.07,"meters":0}]}}'
    )
    store = FavoriteFile(path)
    home = store.access("alice").places[0]
    assert home.destination is None
    journey = Place(**{**home.model_dump(), "name": "Work", "destination": "Odenplan"})
    store.access("alice", Favorites(revision=1, places=[home, journey]))
    reopened = FavoriteFile(path)
    assert reopened.access("alice").places == [home, journey]
    reopened.access("alice", Favorites(revision=2, places=[home]))
    assert store.access("alice").places == [home]


def test_signed_member_required_on_hopsworks(monkeypatch):
    for key in (
        "HOPSWORKS_PROJECT_ID",
        "HOPSFS_DIR_PATH",
        "HOPSWORKS_APP_IDENTITY_KEY",
    ):
        monkeypatch.delenv(key, raising=False)
    assert member({}) == "local"
    monkeypatch.setenv("HOPSFS_DIR_PATH", "/hopsfs")
    with pytest.raises(HTTPException):
        member({})
    monkeypatch.setenv("HOPSWORKS_APP_IDENTITY_KEY", "test")
    stamp = str(int(time.time()))
    headers = {
        "x-hopsworks-user": "alice",
        "x-hopsworks-user-time": stamp,
        "x-hopsworks-user-signature": hmac.new(
            b"test", f"alice\n{stamp}".encode(), "sha256"
        ).hexdigest(),
    }
    assert member(headers) == "alice"
    with pytest.raises(HTTPException):
        member({**headers, "x-hopsworks-user": "bob"})
    monkeypatch.setattr(time, "time", lambda: int(stamp) + 181)
    with pytest.raises(HTTPException):
        member(headers)


@pytest.mark.parametrize(
    "invalid",
    [
        {"name": " "},
        {"lat": 91},
        {"lon": float("nan")},
        {"destination": "  "},
        {"destination": "A" * 121},
    ],
)
def test_invalid_place(invalid):
    fields = dict(name="Hem", lat=59.32, lon=18.07, stop="Slussen", meters=0)
    with pytest.raises(ValidationError):
        Place(**{**fields, **invalid})
