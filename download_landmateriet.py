"""Download or verify the pinned Stockholm orthophotos before deployment."""

import argparse
import hashlib
import json
import re
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from getpass import getpass
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent
MANIFEST = ROOT / "landmateriet" / "stockholm.json"
SURVEY = "https://dl1.lantmateriet.se/bild/data/orto/se0_16m_sweref/2025_O2/"


def sheets():
    items = json.loads(MANIFEST.read_text())
    paths = {}
    for _, relative, size, digest in items:
        if not re.fullmatch(r"landmateriet/o\d{5}_\d{4}_25_mr25\.tif", relative):
            raise ValueError(f"Invalid image path: {relative}")
        paths[ROOT / relative] = (size, digest)
    if len(paths) != 90 or len(items) != len(paths):
        raise ValueError("Expected 90 unique Stockholm photos")
    return paths


def matches(path, size, digest):
    if not path.is_file() or path.stat().st_size != size:
        return False
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest() == digest


def verify():
    files = sheets()
    for path, (size, _) in files.items():
        if not path.is_file() or path.stat().st_size != size:
            raise SystemExit(
                f"Missing or incomplete: {path}. Run python download_landmateriet.py first."
            )
    print("Checking SHA-256 for all 90 Stockholm photos…", flush=True)
    for path, (size, digest) in files.items():
        if not matches(path, size, digest):
            raise SystemExit(
                f"Checksum mismatch: {path}. Run python download_landmateriet.py to repair."
            )
    return files


def download(path, size, digest, auth):
    if matches(path, size, digest):
        return "verified"
    for attempt in range(4):
        try:
            with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
                candidate = Path(tmp) / path.name
                with requests.get(
                    SURVEY + path.name,
                    auth=auth,
                    stream=True,
                    allow_redirects=False,
                    timeout=(6, 90),
                ) as response:
                    if response.status_code in (401, 403):
                        raise PermissionError("Ortofoto Nedladdning access denied")
                    if response.status_code != 200:
                        raise IOError(f"Download HTTP {response.status_code}")
                    with candidate.open("xb") as out:
                        for part in response.iter_content(2**20):
                            out.write(part)
                if not matches(candidate, size, digest):
                    raise IOError(f"Size or SHA-256 mismatch for {path.name}")
                candidate.replace(path)
                return "downloaded"
        except PermissionError:
            raise
        except (requests.RequestException, OSError):
            if attempt == 3:
                raise
            time.sleep(3 * 2**attempt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check", action="store_true", help="Verify existing files offline"
    )
    if parser.parse_args().check:
        verify()
    else:
        auth = input("Geotorget system username: ").strip(), getpass("Password: ")
        files = sheets()

        with ThreadPoolExecutor(max_workers=4) as pool:
            jobs = {
                pool.submit(download, path, *spec, auth): path
                for path, spec in files.items()
            }
            try:
                for i, job in enumerate(as_completed(jobs), 1):
                    print(f"{i}/{len(files)}", job.result(), jobs[job].name, flush=True)
            finally:
                for job in jobs:
                    job.cancel()
    print("Verified 90 photos in ./landmateriet/")


if __name__ == "__main__":
    main()
