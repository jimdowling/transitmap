#!/usr/bin/env bash
# Make the 3D Stockholm: city3d/stockholm.zip, which the app serves under city/.
#
#   bash city3d/bake.sh <GTFS Sweden 3 static zip> [work folder]
#
# Needs uv, curl, 4 GB of memory and 3 GB of disk. Takes about 10 minutes, of which the
# downloads are half. Every step keeps its result in the work folder, so a rerun goes on.
set -euo pipefail
gtfs=$(realpath "${1:?Give the GTFS Sweden 3 static zip}")
PHOTOS=${PHOTOS:+$(realpath "$PHOTOS")}
cd "$(dirname "$0")"
work=$(realpath -m "${2:-.work}")
export ROOT=$PWD CITY=stockholm OVERTURE_RELEASE=${OVERTURE_RELEASE:-2026-12-16.0}
export GEO=$work/geo OUT=$work/tiles PYTHONPATH=$PWD/tools/bake
mkdir -p "$GEO"/{osm,overture,ras,misc} "$OUT"
[ -x "$work/venv/bin/python" ] || uv venv -q --python 3.12 "$work/venv"
uv pip install -q --python "$work/venv/bin/python" -r tools/bake/requirements.txt polars
step() { echo "== $1"; "$work/venv/bin/python" "tools/bake/$1.py" "${@:2}"; }

if [ ! -s "$GEO/osm/region.osm.pbf" ]; then
  curl -fsSL --retry 3 -o "$GEO/osm/region.part" https://download.bbbike.org/osm/bbbike/Stockholm/Stockholm.osm.pbf
  mv "$GEO/osm/region.part" "$GEO/osm/region.osm.pbf"
fi
[ -s "$GEO/osm/layers.pkl" ] || step osm_extract "$GEO/osm/region.osm.pbf" "$GEO/osm/layers.pkl"
[ -s "$GEO/overture/water.parquet" ] || step fetch_overture "$GEO/overture"
[ -s "$GEO/ras/dtm10f.npy" ] || step fill_dtm "$GEO/ras"
[ -s "$GEO/misc/gtfs_0.zip" ] || step sl_shapes "$gtfs" "$GEO/misc/gtfs_0.zip"
# PHOTOS=<folder of aerial GeoTIFFs> gives the roofs their real colours; without them they get a likely mix
if [ -n "${PHOTOS:-}" ] && [ ! -s "$GEO/ras/roofs.npy" ]; then step roof_photos "$GEO" "$PHOTOS"; fi
step bake "$GEO" "$OUT"
step shore "$GEO" "$OUT"
step shapes "$GEO" "$OUT"
step tunnels "$GEO/osm/layers.pkl" "$OUT/shapes.json"
step codec "$OUT"
step pack "$OUT" stockholm.zip
