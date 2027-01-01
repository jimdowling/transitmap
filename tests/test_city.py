import gzip
import zipfile

import city
import pytest
from fastapi import HTTPException


@pytest.fixture
def tiles(tmp_path, monkeypatch):
    path = tmp_path / "stockholm.zip"

    def write(**files):
        with zipfile.ZipFile(path, "w") as z:
            for name, text in files.items():
                z.writestr(
                    name.replace("__", "/") + ".gz", gzip.compress(text.encode())
                )

    monkeypatch.setenv("CITY3D_FILE", str(path))
    city._open.clear()
    yield write, path
    city._open.clear()


def test_a_tile_is_sent_as_stored_and_cached_by_version(tiles):
    write, _ = tiles
    write(**{"meta.json": "{}", "b__-1_2.bin": "houses"})
    meta = city.tile("meta.json")
    assert meta.headers["content-encoding"] == "gzip"
    assert meta.headers["cache-control"] == "no-cache"
    assert meta.media_type == "application/json"
    houses = city.tile("b/-1_2.bin", v="abc")
    assert gzip.decompress(houses.body) == b"houses"
    assert "immutable" in houses.headers["cache-control"]


@pytest.mark.parametrize(
    "name",
    ["b/9_9.bin", "../main.py", "b/../meta.json", "meta.json.gz", "x/1_1.bin", ""],
)
def test_nothing_but_the_tiles_is_served(tiles, name):
    write, _ = tiles
    write(**{"meta.json": "{}"})
    with pytest.raises(HTTPException) as error:
        city.tile(name)
    assert error.value.status_code == 404


def test_a_missing_or_broken_archive_does_not_break_the_app(tiles):
    _, path = tiles
    with pytest.raises(HTTPException) as error:
        city.tile("meta.json")
    assert error.value.status_code == 404
    path.write_bytes(b"not an archive")
    with pytest.raises(HTTPException) as error:
        city.tile("meta.json")
    assert error.value.status_code == 503


def test_a_new_archive_is_read_without_a_restart(tiles):
    write, _ = tiles
    write(**{"meta.json": "1"})
    assert gzip.decompress(city.tile("meta.json").body) == b"1"
    write(**{"meta.json": "second"})
    assert gzip.decompress(city.tile("meta.json").body) == b"second"
