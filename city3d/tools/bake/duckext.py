"""Install DuckDB extensions over HTTPS.

DuckDB's default extension repository is http://extensions.duckdb.org. A
network that blocks cleartext HTTP cannot `INSTALL spatial` that way. httpfs
is downloaded with the standard library over HTTPS, installed from disk, and
every later install names the HTTPS repository explicitly.
"""
from __future__ import annotations

import gzip
import os
import tempfile
import urllib.request

HTTPS_REPO = "https://extensions.duckdb.org"


def _platform(con) -> str:
    row = con.execute("PRAGMA platform").fetchone()
    if not row or not row[0]:
        raise RuntimeError("duckdb did not report a platform")
    return str(row[0])


def _download(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "living-dc-bake"})
    with urllib.request.urlopen(req, timeout=180) as res:
        raw = res.read()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return raw


def install_https(con, *names: str) -> None:
    """Load httpfs and each named extension. Never uses the http:// repository."""
    import duckdb

    ver = duckdb.__version__.split("-")[0]
    plat = _platform(con)

    def loaded(name: str) -> bool:
        try:
            con.execute(f"LOAD {name}")
            return True
        except Exception:
            return False

    if not loaded("httpfs"):
        url = f"{HTTPS_REPO}/v{ver}/{plat}/httpfs.duckdb_extension.gz"
        data = _download(url)
        # The installed name is the file name without .duckdb_extension, so it must be exactly httpfs.
        td = tempfile.mkdtemp(prefix="duckext-")
        path = os.path.join(td, "httpfs.duckdb_extension")
        try:
            with open(path, "wb") as f:
                f.write(data)
            # INSTALL does not take a bound parameter. The temp path has no quotes.
            con.execute(f"INSTALL '{path}'")
            con.execute("LOAD httpfs")
        finally:
            try:
                os.remove(path)
                os.rmdir(td)
            except OSError:
                pass
    con.execute("SET custom_extension_repository = ?", [HTTPS_REPO])
    for name in names:
        if name == "httpfs":
            continue
        if not name.replace("_", "").isalnum():
            raise ValueError(f"refusing extension name {name!r}")
        con.execute(f"INSTALL {name} FROM '{HTTPS_REPO}'")
        con.execute(f"LOAD {name}")
