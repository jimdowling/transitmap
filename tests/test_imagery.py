import io
import json
import sys
from types import SimpleNamespace

import cache_stockholm
import imagery
import numpy as np
import pytest
import rasterio
from rasterio.transform import from_bounds
from PIL import Image


def test_odenplan_tile_and_coverage():
    west, south, east, north = imagery.tile_bounds(14, 9013, 4817)
    assert west < 2009216.62 < east
    assert south < 8254872.75 < north
    assert east - west == pytest.approx(north - south)
    for tile in [(14, 0, 0), (14, -1, 4817), (14, 9013, 2**14), (999999, 1, 1)]:
        assert imagery.tile_bounds(*tile) is None


def test_offline_stockholm_tiles(tmp_path, monkeypatch):
    def offline(*args, **kwargs):
        pytest.fail("A cached tile must not contact the catalog or download service")

    monkeypatch.setattr(imagery, "credentials", offline)
    monkeypatch.setattr(imagery, "catalog", offline)
    monkeypatch.setenv("HOPSFS_DIR_PATH", str(tmp_path))
    folder = tmp_path / "Resources" / "transitmap" / "landmateriet"
    folder.mkdir(parents=True)
    box = (672500, 6580000, 675000, 6582500)
    path = folder / "odenplan.tif"
    with rasterio.open(
        path,
        "w",
        driver="GTiff",
        width=256,
        height=256,
        count=3,
        dtype="uint8",
        crs="EPSG:3006",
        transform=from_bounds(*box, 256, 256),
    ) as dst:
        dst.write(np.full((3, 256, 256), 77, dtype=np.uint8))
    items = [(box, "landmateriet/" + path.name, path.stat().st_size, "digest")]
    (folder / "stockholm.json").write_text(json.dumps(items))
    index = imagery.Archive(folder, items)
    index.tiles.mkdir()
    prepared = index.tile(14, 9013, 4817)
    Image.new("RGB", (512, 512), "green").save(prepared)
    imagery._archive.cache_clear()
    imagery.photo.cache_clear()
    try:
        assert imagery.photo(14, 9013, 4817, 1, True) == prepared.read_bytes()
        closeup = imagery.photo(17, 72107, 38537, 1, True)
        with Image.open(io.BytesIO(closeup)) as img:
            assert img.size == (512, 512)
            assert img.getpixel((256, 256)) == (77, 77, 77)
    finally:
        imagery._archive.cache_clear()
        imagery.photo.cache_clear()


def test_archive_rejects_bad_filename_and_invalidates_changed_tiles(tmp_path):
    box = (672500, 6580000, 675000, 6582500)
    with pytest.raises(ValueError):
        imagery.Archive(tmp_path, [(box, "landmateriet/../bad.tif", 1, "digest")])
    old = imagery.Archive(tmp_path, [(box, "landmateriet/photo.tif", 3, "old")])
    new = imagery.Archive(tmp_path, [(box, "landmateriet/photo.tif", 3, "new")])
    assert old.tiles != new.tiles


def test_tile_preparation_resumes_after_interruption(tmp_path, monkeypatch):
    coord = (14, 9013, 4817)
    items = [((672500, 6580000, 675000, 6582500), "landmateriet/2025.tif", 3, "hash")]
    index = imagery.Archive(tmp_path, items)
    monkeypatch.setattr(imagery, "mosaic", lambda *_: None)
    with pytest.raises(ValueError, match="No imagery"):
        cache_stockholm.prepare(index, [coord])
    assert not index.tile(*coord).exists()

    replies = iter([b"tile"])
    monkeypatch.setattr(imagery, "mosaic", lambda *_: next(replies))
    cache_stockholm.prepare(index, [coord])
    cache_stockholm.prepare(index, [coord])
    assert index.tile(*coord).read_bytes() == b"tile"


def test_latest_color_sheet_on_download_host_only():
    def item(year, url, bands="rgbi"):
        return {
            "properties": {"datetime": str(year), "spektraltyp": bands},
            "assets": {
                "data": {
                    "proj:code": "EPSG:3006",
                    "proj:bbox": [1, 2, 3, 4],
                    "href": url,
                }
            },
        }

    url = imagery.FILES + "data/orto/se0_16m_sweref/2025_O2/o65800_6725_25_mr25.tif"
    records = [
        item(2025, url),
        dict(
            item(2026, url.replace("se0_16m_sweref", "orto-yhm")),
            collection="orto-dsm-cog",
        ),
        item(2023, url.replace("2025", "2023")),
        item(2026, url.replace("dl1.lantmateriet.se", "example.org")),
        item(2026, url.replace("orto", "orto/../private")),
        item(2026, url.replace(".tif", "_ir.tif"), "ir"),
        item(2026, url.replace("/orto/", "/dsm/")),
    ]
    assert imagery.sheets(records) == [((1, 2, 3, 4), url)]


def test_private_download_check_and_retry(monkeypatch):
    secrets = SimpleNamespace(get_secret=lambda _: True, get=lambda _: '["test","key"]')
    monkeypatch.setitem(
        sys.modules, "hopsworks", SimpleNamespace(get_secrets_api=lambda: secrets)
    )
    monkeypatch.setattr(imagery, "_auth", None)
    monkeypatch.setattr(imagery, "_next_check", 0)
    monkeypatch.setattr(
        imagery, "catalog", lambda *_: [((), imagery.FILES + "test.tif")]
    )
    replies = iter([403, 206])

    def get(url, **kwargs):
        assert url.startswith(imagery.FILES) and not kwargs["allow_redirects"]
        assert kwargs["headers"]["Range"] == "bytes=0-3"
        assert kwargs["auth"] == ("test", "key")
        response = imagery.requests.Response()
        response.status_code = next(replies)
        response._content_consumed = True
        return response

    monkeypatch.setattr(imagery.requests, "get", get)
    assert imagery.credentials() is None
    assert imagery.credentials() is None
    monkeypatch.setattr(imagery, "_next_check", 0)
    assert imagery.credentials() == ("test", "key")


def test_preview_and_geotiff_align_at_odenplan(monkeypatch):
    box = (672500, 6580000, 675000, 6582500)
    target = from_bounds(*imagery.tile_bounds(14, 9013, 4817), 512, 512)
    data = np.full((3, 256, 256), 77, dtype=np.uint8)
    url = imagery.FILES + "test.tif"
    monkeypatch.setattr(imagery, "preview", lambda _: data)
    preview = imagery.render(url, box, target, None)
    with rasterio.MemoryFile() as f:
        with f.open(
            driver="GTiff",
            width=256,
            height=256,
            count=3,
            dtype="uint8",
            crs="EPSG:3006",
            transform=from_bounds(*box, 256, 256),
        ) as dst:
            dst.write(data)

        def local(path):
            assert path == "/vsicurl/" + url
            return f.open()

        monkeypatch.setattr(imagery.rasterio, "open", local)
        full = imagery.render(url, box, target, ("test", "key"))
    assert preview[0, 100, 200] == 77
    assert full[0, 100, 200] == 77
    assert np.mean(full == preview) > 0.99
