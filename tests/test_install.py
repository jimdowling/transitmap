import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from unittest.mock import Mock

import pytest

import deploy
import download_landmateriet as photos
import imagery


@pytest.mark.parametrize("exit_code", [0, 1])
def test_scp_download_keeps_manifest_and_existing_images(tmp_path, exit_code):
    repo = tmp_path / "test checkout"
    images = repo / "landmateriet"
    images.mkdir(parents=True)
    (images / "stockholm.json").write_text("tracked")
    (images / "existing.tif").write_bytes(b"original")
    script = shutil.copy(photos.ROOT / "download_landmateriet.sh", repo)
    scp = tmp_path / "scp"
    scp.write_text(
        """#!/usr/bin/env bash
set -eu
[[ "$*" == '-r jdowling@snurran.hops.works:~/landmateriet ./landmateriet' ]] || exit 2
mkdir "$3"
touch "$3/stockholm.json" "$3/existing.tif" "$3/new.tif"
exit "$STATUS"
"""
    )
    scp.chmod(0o700)
    env = dict(
        os.environ, PATH=f"{tmp_path}:{os.environ['PATH']}", STATUS=str(exit_code)
    )
    result = subprocess.run([script], cwd=tmp_path, env=env)
    assert result.returncode == exit_code
    assert (images / "stockholm.json").read_text() == "tracked"
    assert (images / "existing.tif").read_bytes() == b"original"
    assert (images / "new.tif").exists() == (exit_code == 0)
    assert not any(p.is_dir() for p in images.iterdir())


def test_manifest_is_relative_and_covers_the_stockholm_grid(monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    files = photos.sheets()
    assert sum(size for size, _ in files.values()) == 60_521_617_138
    west, south, east, north = imagery.STOCKHOLM
    archive = imagery.Archive(
        photos.MANIFEST.parent, json.loads(photos.MANIFEST.read_text())
    )
    assert set(archive.files.values()) == set(files)
    assert set(archive.files) == {
        (x, y, x + 2500, y + 2500)
        for x in range(west, east, 2500)
        for y in range(south, north, 2500)
    }


def test_verify_rejects_missing_truncated_and_damaged_photos(tmp_path, monkeypatch):
    path = tmp_path / "photo.tif"
    files = {path: (4, hashlib.sha256(b"test").hexdigest())}
    monkeypatch.setattr(photos, "sheets", lambda: files)
    with pytest.raises(SystemExit, match="Missing"):
        photos.verify()
    path.write_bytes(b"te")
    with pytest.raises(SystemExit, match="incomplete"):
        photos.verify()
    path.write_bytes(b"bad!")
    with pytest.raises(SystemExit, match="Checksum mismatch"):
        photos.verify()
    path.write_bytes(b"test")
    assert photos.verify() == files


def test_install_checks_photos_before_hopsworks_login(tmp_path, monkeypatch):
    vendor = tmp_path / "app/static/vendor"
    vendor.mkdir(parents=True)
    (vendor / "leaflet.js").touch()
    (tmp_path / "app/event_engine.so").touch()
    monkeypatch.setattr(deploy, "ROOT", tmp_path)
    monkeypatch.setattr(
        photos, "sheets", lambda: {tmp_path / "missing.tif": (4, "hash")}
    )
    client = Mock()
    monkeypatch.setitem(sys.modules, "hopsworks", client)
    with pytest.raises(SystemExit, match="download_landmateriet.py"):
        deploy.main()
    client.login.assert_not_called()


def test_download_checks_bytes_before_replacing_a_file(tmp_path, monkeypatch):
    path = tmp_path / "photo.tif"
    path.write_bytes(b"previous")
    response = Mock(status_code=200)
    response.__enter__ = Mock(return_value=response)
    response.__exit__ = Mock(return_value=False)
    response.iter_content.return_value = [b"oops"]
    get = Mock(return_value=response)
    monkeypatch.setattr(photos.requests, "get", get)
    monkeypatch.setattr(photos.time, "sleep", lambda _: None)
    args = (path, 4, hashlib.sha256(b"test").hexdigest(), ("user", "password"))
    with pytest.raises(OSError, match="mismatch"):
        photos.download(*args)
    assert path.read_bytes() == b"previous"
    assert get.call_args.kwargs["allow_redirects"] is False
    response.iter_content.return_value = [b"te", b"st"]
    assert photos.download(*args) == "downloaded"
    get.reset_mock()
    assert photos.download(*args) == "verified"
    get.assert_not_called()


def test_upload_resumes_and_publishes_manifest_last():
    ds = Mock()
    ds.exists.return_value = True
    files = {Path("first.tif"): (10, "a"), Path("second.tif"): (20, "b")}
    ds.get.side_effect = [{"attributes": {"size": n}} for n in (10, 4, 20)]
    deploy.upload_imagery(ds, files)
    assert [call.args for call in ds.upload.call_args_list] == [
        ("second.tif", "Resources/landmateriet"),
        (str(photos.MANIFEST), "Resources/landmateriet"),
    ]


def test_upload_does_not_publish_incomplete_set():
    ds = Mock()
    ds.exists.return_value = False
    ds.get.return_value = {"attributes": {"size": 20, "underConstruction": True}}
    with pytest.raises(OSError, match="Incomplete"):
        deploy.upload_imagery(ds, {Path("first.tif"): (20, "a")})
    ds.mkdir.assert_called_once_with("Resources/landmateriet")
    ds.upload.assert_called_once_with(
        "first.tif", "Resources/landmateriet", overwrite=True
    )
