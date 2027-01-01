"""Transit lines with elevation, from the GTFS files the city lists in bake.json -> city/shapes.json

bake.json:  "gtfs": ["https://.../gtfs.zip", ...]   (tools/bake/world.sh downloads them to .geo/<city>/misc/gtfs_<n>.zip)
Rail, metro and tram routes are keyed by route_id, buses by their short name: a vehicle feed that reports the same
route_id has its trains drawn on these lines."""
import sys, os, re, json, csv, io, zipfile, gzip, collections, numpy as np, shapely
from shapely.geometry import box
from scipy import ndimage
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from geo import *

GEO, OUT = sys.argv[1:3]
_h = gzip.open(OUT + '/height.bin.gz').read()
if _h[:4] == b'LBH2':
    _n = GH * GW
    _z = np.frombuffer(_h, 'u1', _n, 4).astype('i4') | (np.frombuffer(_h, 'u1', _n, 4 + _n).astype('i4') << 8)
    _d = ((_z >> 1) ^ -(_z & 1)).astype('i2').astype('i4')
    HG = np.cumsum(np.cumsum(_d).astype('i2').astype('i4').reshape(GH, GW), axis=1).astype('i2') / 16
else:
    HG = np.frombuffer(_h, '<i2').reshape(GH, GW) / 16

def height(x, n):
    fx = np.clip((np.asarray(x) - GX0) / CELL, 0, GW - 1.001)
    fn = np.clip((np.asarray(n) - GN0) / CELL, 0, GH - 1.001)
    i, j = fx.astype(int), fn.astype(int); a, b = fx - i, fn - j
    return (HG[j, i] * (1 - a) + HG[j, i + 1] * a) * (1 - b) + (HG[j + 1, i] * (1 - a) + HG[j + 1, i + 1] * a) * b

LIMIT = box(X0 - 2000, N0 - 2000, X1 + 2000, N1 + 2000)
# Bus bbox rejection uses a 0.05° pad; clip bus lines with the same pad so Prince George's
# corridors that sit just east of the terrain still snap when live vehicles report there.
_xw, _ = fwd(W - 0.05, LAT0); _xe, _ = fwd(E + 0.05, LAT0)
_, _ns = fwd(LON0, S - 0.05); _, _nn = fwd(LON0, N + 0.05)
BUS_LIMIT = box(_xw - 2000, _ns - 2000, _xe + 2000, _nn + 2000)
# Entirely outside city.json: no shape (see PR #29). P72 shares the eastern belt; P73 does not.
METROBUS_OUT_OF_BOUNDS = frozenset({'P73'})
rail, bus = {}, {}

def clip_ls(g, limit=LIMIT):
    r = shapely.intersection(g, limit)
    for p in shapely.get_parts(r):
        if p.geom_type == 'LineString' and p.length > 80:
            yield p
        elif p.geom_type in ('MultiLineString', 'GeometryCollection'):
            yield from clip_ls(p, limit)

# GTFS route_type (basic and extended) -> how the line is drawn. Ferries and cable cars are left to their positions.
def kind(t):
    t = int(t or 3)
    if t in (0, 5, 12) or 900 <= t < 1000: return 'lightrail'
    if t == 1 or 400 <= t < 500: return 'subway'
    if t == 2 or 100 <= t < 200: return 'commuter'
    if t in (3, 11) or 200 <= t < 300 or 700 <= t < 900: return 'bus'
    return None
DEFAULT = dict(lightrail='#2a9d5c', subway='#d1495b', commuter='#7a5ea8')

def load_gtfs(zip_path):
    if not os.path.exists(zip_path): return
    z = zipfile.ZipFile(zip_path)
    if 'shapes.txt' not in z.namelist(): print('no shapes.txt in', zip_path, flush=True); return
    rd = lambda f: csv.DictReader(io.TextIOWrapper(z.open(f), 'utf-8-sig'))
    routes = {r['route_id']: r for r in rd('routes.txt')}
    # a few patterns per (route_short_name, direction_id); the busiest one is not always enough
    by_rd = collections.defaultdict(collections.Counter)
    for t in rd('trips.txt'):
        sid = t.get('shape_id')
        if not sid or t['route_id'] not in routes: continue
        r = routes[t['route_id']]
        if not kind(r.get('route_type')): continue
        key = (r.get('route_short_name') or r.get('route_long_name') or t['route_id'], t.get('direction_id') or '0', t['route_id'])
        by_rd[key][sid] += 1
    # The busiest pattern is not always the one that follows streets. An express can put a straight
    # chord through downtown on its most common shape and the street-following pattern on the next.
    want = collections.defaultdict(list)
    for (rname, d, rid), cnt in by_rd.items():
        top = cnt.most_common(1)[0][1]
        for sid, n in cnt.most_common(4):
            if n < 2 and n < top: continue
            if n * 5 < top and n < 4: continue
            want[sid].append((rname, int(d) if str(d).isdigit() else 0, rid))

    pts = collections.defaultdict(list)
    for r in rd('shapes.txt'):
        sid = r['shape_id']
        if sid in want:
            pts[sid].append((int(r['shape_pt_sequence']), float(r['shape_pt_lon']), float(r['shape_pt_lat'])))

    seen = collections.defaultdict(list)
    for sid, v in pts.items():
        if len(v) < 2: continue
        a = np.array(sorted(v))
        # quick bbox reject in degrees
        if a[:, 1].max() < W - 0.05 or a[:, 1].min() > E + 0.05 or a[:, 2].max() < S - 0.05 or a[:, 2].min() > N + 0.05:
            continue
        x, n = fwd(a[:, 1], a[:, 2])
        raw = shapely.LineString(np.column_stack([x, n]))
        bus_clip = kind(routes[want[sid][0][2]].get('route_type')) == 'bus'
        for seg in clip_ls(raw, BUS_LIMIT if bus_clip else LIMIT):
            g = seg.simplify(4)
            coords = shapely.get_coordinates(g)
            if len(coords) < 2: continue
            longest = max(float(np.hypot(bx - ax, by - ay)) for (ax, ay), (bx, by) in zip(coords, coords[1:]))
            # A short piece that is only one or two long edges is a chord across blocks. A highway
            # keeps a long straight edge because the piece itself runs for kilometres.
            if g.length < 1000 and longest > 180 and len(coords) <= 6: continue
            for rname, d, rid in want[sid]:
                if any(g.hausdorff_distance(o) < 40 for o in seen[rname, d]) or len(seen[rname, d]) >= 4:
                    continue
                seen[rname, d].append(g)
                r = routes[rid]; mode = kind(r.get('route_type'))
                if mode == 'bus' and rname in METROBUS_OUT_OF_BOUNDS:
                    continue
                if mode != 'bus':
                    m = max(2, int(g.length / 40) + 1)
                    p = shapely.get_coordinates(shapely.line_interpolate_point(g, np.linspace(0, g.length, m)))
                    yy = ndimage.gaussian_filter1d(height(p[:, 0], p[:, 1]) + 0.4, 1.5, mode='nearest')
                    col = '#' + r['route_color'] if re.fullmatch(r'[0-9A-Fa-f]{6}', r.get('route_color') or '') else DEFAULT[mode]
                    R = rail.setdefault(rid, dict(color=col, name=r.get('route_long_name') or r.get('route_short_name') or rid, type=mode, lines=[]))
                    R['lines'].append([round(float(val), 1) for row in zip(p[:, 0], -p[:, 1], yy, np.zeros(len(p), int)) for val in row])
                else:
                    coords = shapely.get_coordinates(g)
                    L_ = []
                    for cx, cy in coords:
                        L_ += [int(round(cx)), int(round(-cy)), -1]
                    bus.setdefault(rname, []).append([d] + L_)

import glob
for f in sorted(glob.glob(GEO + '/misc/gtfs_*.zip')): load_gtfs(f)

json.dump(dict(rail=rail, bus=bus), open(OUT + '/shapes.json', 'w'), separators=(',', ':'))
print('shapes baked:', len(rail), 'rail routes,', len(bus), 'bus routes', flush=True)
