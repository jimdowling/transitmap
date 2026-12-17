#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
stage=$(mktemp -d "$PWD/landmateriet/.scp-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT

# Copy into a fresh directory so scp cannot nest landmateriet or replace the manifest.
(
    cd -- "$stage"
    scp -r jdowling@snurran.hops.works:~/landmateriet ./landmateriet
)
for image in "$stage"/landmateriet/*.tif; do
    if [[ ! -f "$image" || -L "$image" ]]; then
        echo "Expected a GeoTIFF file at $image" >&2
        exit 1
    fi
    if [[ ! -e "./landmateriet/${image##*/}" ]]; then
        mv -n -- "$image" ./landmateriet/
    fi
done
