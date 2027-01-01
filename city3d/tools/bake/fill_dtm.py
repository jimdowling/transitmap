"""Build the 10 m ground elevation raster for the city from AWS Terrarium elevation tiles (z13)."""
import sys, os, io, math, numpy as np, requests, concurrent.futures as cf
from PIL import Image
from scipy import ndimage
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from geo import *

R = sys.argv[1]
os.makedirs(R, exist_ok=True)
N_END = (TY1 + 1) * TILE
w = int(round(((TX1 - TX0 + 1) * TILE) / 10))
h = int(round(((TY1 - TY0 + 1) * TILE) / 10))
Z = 13
xs = GX0 + (np.arange(w) + .5) * 10
ns = N_END - (np.arange(h) + .5) * 10
lon, lat = inv(xs, ns)
px = (lon + 180) / 360 * 2**Z * 256
la = np.radians(lat)
py = (1 - np.log(np.tan(la) + 1 / np.cos(la)) / math.pi) / 2 * 2**Z * 256
tx0, tx1 = int(px.min() // 256), int(px.max() // 256)
ty0, ty1 = int(py.min() // 256), int(py.max() // 256)
tiles = [(x, y) for x in range(tx0, tx1 + 1) for y in range(ty0, ty1 + 1)]
print(f'fetching {len(tiles)} Terrarium z{Z} tiles for {w}x{h} grid', flush=True)
M = np.zeros(((ty1 - ty0 + 1) * 256, (tx1 - tx0 + 1) * 256), 'f4')

def get(t):
    x, y = t
    for attempt in range(3):
        try:
            r = requests.get(f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{Z}/{x}/{y}.png', timeout=60)
            r.raise_for_status()
            a = np.asarray(Image.open(io.BytesIO(r.content)).convert('RGB'), 'f4')
            M[(y - ty0) * 256:(y - ty0 + 1) * 256, (x - tx0) * 256:(x - tx0 + 1) * 256] = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
            return
        except Exception:
            if attempt == 2: raise

with cf.ThreadPoolExecutor(12) as ex:
    list(ex.map(get, tiles))

g = ndimage.map_coordinates(M, np.meshgrid(py - ty0 * 256 - .5, px - tx0 * 256 - .5, indexing='ij'), order=1, mode='nearest')
if os.path.exists(R + '/dtm10.npy'):
    d = np.load(R + '/dtm10.npy')
    bad = ~np.isfinite(d)
    d2 = np.where(bad, g, d)
else:
    d2 = g
np.save(R + '/dtm10f.npy', d2.astype('f4'))
print('dtm10f saved:', d2.shape, 'min/max m:', round(float(d2.min()), 1), round(float(d2.max()), 1), flush=True)
