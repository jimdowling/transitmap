# Stockholm orthophotos

Put the **90 original GeoTIFFs** directly in this directory before running
`deploy.py`. The [manifest](stockholm.json) lists the SWEREF 99 TM bounds,
repository-relative path, byte size and SHA-256 digest of each image.
The 2025 color survey covers Stockholm municipality, Solna and Sundbyberg.
Allow 60,521,617,138 bytes for the originals both locally and in Hopsworks,
plus space for the application and generated tiles.

Run the following commands from the **repository root** with Python 3.12.

### Download from Lantmäteriet

Enable [Ortofoto Nedladdning](https://geotorget.lantmateriet.se/geodataprodukter/ortofoto-nedladdning-api)
on your Geotorget system account. The downloader prompts for the username
and password. It checks each file before replacing it. Rerun the same command
to resume a partial download or repair damaged files.

```sh
python -m pip install requests
python download_landmateriet.py
```

### Use an existing copy

With SSH access to `jdowling@snurran.hops.works`, run these commands from
the repository root. Allow 60.5 GB of free space for the transfer. The
script stages the directory locally and moves only missing TIFFs into
`./landmateriet/`. It preserves existing images and the tracked manifest.

```sh
./download_landmateriet.sh
python download_landmateriet.py --check
```

If you have the survey elsewhere, copy the `.tif` files directly into
`./landmateriet/` and run the same check.

The check works offline. A successful check prints
`Verified 90 photos in ./landmateriet/`. Keep the original filenames.
Git ignores the photo files. Leave the tracked `stockholm.json` in place.

### Install

Follow the [Hopsworks installation steps](../README.md#deploy).
Deployment checks the local files, uploads the images to
`Resources/landmateriet/` and publishes the index last. Keep this directory
separate from `Resources/transitmap/` and the public static assets.
