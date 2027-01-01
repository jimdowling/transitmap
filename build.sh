#!/usr/bin/env bash
set -euo pipefail
maturin build --locked --release -m rust-crates/event-engine/Cargo.toml -o target/wheels
unzip -p target/wheels/event_engine-0.2.0-*.whl 'event_engine/*.so' > app/event_engine.so
python -c 'from app.event_engine import Engine; assert Engine().vehicles(0) == "[]"'
npm ci --ignore-scripts
dest=app/static/vendor
mkdir -p "$dest"
cp node_modules/leaflet/dist/{leaflet.css,leaflet.js} "$dest"
cp node_modules/maplibre-gl/dist/maplibre-gl.{css,js} "$dest"
cp node_modules/@maplibre/maplibre-gl-leaflet/leaflet-maplibre-gl.js "$dest"
OUT_DIR="$PWD/$dest/city3d" npx vite build --config city3d/web/vite.transit.config.ts
cp city3d/LICENSE "$dest/city3d-license.txt"
cp node_modules/three/LICENSE "$dest/three-license.txt"
cp node_modules/leaflet/LICENSE "$dest/leaflet-license.txt"
cp node_modules/maplibre-gl/LICENSE.txt "$dest/maplibre-license.txt"
cp node_modules/@maplibre/maplibre-gl-leaflet/LICENSE "$dest/bridge-license.txt"
