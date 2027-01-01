"""The colour of every roof from aerial photos, when there are any: $GEO/ras/roofs.npy, one row of red, green, blue and
a count of pixels (0 to 255) for each building of building.parquet, in its order.

  python roof_photos.py <geo folder> <folder of GeoTIFFs>

Reads an overview of each sheet (0.64 m a pixel), so 90 sheets of 2.5 km take a few minutes and little memory. The
colour is the mean of a roof's brighter pixels without its brightest: shade, chimneys and glints are left out.
"""
import sys, os, glob, time
sys.path.insert(0, __file__.rsplit('/', 1)[0])
import duckdb, numpy as np, shapely, rasterio
from shapely import STRtree
from rasterio.features import rasterize
from rasterio.transform import from_bounds
from rasterio.warp import transform

geo, photos = sys.argv[1], sys.argv[2]
rows = duckdb.connect().execute(f"select wkb from '{geo}/overture/building.parquet'").fetchall()
G = shapely.from_wkb([bytes(r[0]) for r in rows])
sheets = sorted(glob.glob(photos + '/*.tif')); t0 = time.time()
with rasterio.open(sheets[0]) as d: crs = d.crs
G = shapely.transform(G, lambda c: np.column_stack(transform('EPSG:4326', crs, c[:, 0], c[:, 1])))
tree = STRtree(G); out = np.zeros((len(G), 4), 'u1'); best = np.zeros(len(G), 'i4')
for n, f in enumerate(sheets):
    with rasterio.open(f) as d:
        b = d.bounds; w, h = round((b.right - b.left) / .64), round((b.top - b.bottom) / .64)
        hit = tree.query(shapely.box(*b), predicate='intersects')
        if not len(hit): continue
        img = d.read([1, 2, 3], out_shape=(3, h, w)).reshape(3, -1)
    lab = rasterize([(G[k], i + 1) for i, k in enumerate(hit)], out_shape=(h, w), transform=from_bounds(*b, w, h), dtype='i4').reshape(-1)
    px = np.flatnonzero((lab > 0) & (img.max(0) > 0)); lum = img[:, px].sum(0, dtype='i4'); px = px[np.lexsort((lum, lab[px]))]
    at = np.searchsorted(lab[px], np.arange(1, len(hit) + 2))
    for i, k in enumerate(hit):
        a, z = at[i], at[i + 1]; m = z - a
        if m < 6 or m <= best[k]: continue
        out[k, :3] = np.round(img[:, px[a + int(m * .45):a + max(int(m * .9), int(m * .45) + 1)]].mean(1)); out[k, 3] = min(m, 255); best[k] = m
    if n % 15 == 0: print(n + 1, 'of', len(sheets), 'sheets', int((best > 0).sum()), 'roofs', round(time.time() - t0), 's', flush=True)
np.save(geo + '/ras/roofs.npy', out)
print('roofs with a colour', int((best > 0).sum()), 'of', len(G), round(time.time() - t0), 's')
