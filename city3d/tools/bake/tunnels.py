"""Mark where the rail lines of shapes.json run underground, from the tunnel tag of the nearest OpenStreetMap track,
and give them the colours of app/static/map.js.

usage: tunnels.py <layers.pkl> <shapes.json>
Each rail point is x, z, y, underground; shapes.py leaves the last one at 0."""
import collections
import json
import pickle
import sys

import numpy as np
import shapely
from scipy import ndimage

layers, target = sys.argv[1:3]
with open(layers, 'rb') as f:
    rows = pickle.load(f)['rail']
print('tracks', collections.Counter((r[1], bool(r[3])) for r in rows).most_common(20))
TRACKS = {
    'subway': {'subway'},
    'commuter': {'rail'},
    'lightrail': {'tram', 'light_rail', 'narrow_gauge', 'rail'},
}
BLUE, RED, GREEN = '#1762bb', '#c62034', '#007944'
COLOURS = {'10': BLUE, '11': BLUE, '13': RED, '14': RED, '17': GREEN, '18': GREEN, '19': GREEN}
trees = {}
for kind, wanted in TRACKS.items():
    chosen = [r for r in rows if r[1] in wanted]
    trees[kind] = (shapely.STRtree([r[0] for r in chosen]), np.array([bool(r[3]) for r in chosen], float))

with open(target) as f:
    shapes = json.load(f)
for key, route in sorted(shapes['rail'].items()):
    mode, number = key.split('-', 1)
    route['color'] = COLOURS[number] if mode == 'metro' else {'train': '#703cbc', 'tram': '#a5500e'}[mode]
    tree, tunnel = trees[route['type']]
    total = under = far = changes = 0
    for line in route['lines']:
        a = np.array(line).reshape(-1, 4)
        points = shapely.points(a[:, 0], -a[:, 1])
        index, distance = tree.query_nearest(points, return_distance=True, all_matches=False)
        flag = np.zeros(len(a))
        flag[index[0]] = tunnel[index[1]]
        # A single point that differs from its neighbours is a crossing track, not a tunnel mouth.
        flag = ndimage.median_filter(flag, 5, mode='nearest')
        a[:, 3] = flag
        total += len(a)
        under += int(flag.sum())
        far += int((distance > 40).sum())
        changes += int(np.abs(np.diff(flag)).sum())
        route_line = [int(v) if i % 4 == 3 else round(float(v), 1) for i, v in enumerate(a.ravel())]
        line[:] = route_line
    print(f'{key:10} {route["type"]:9} lines {len(route["lines"])} points {total:5} underground {under / total:4.0%} mouths {changes:3} further than 40 m {far / total:4.0%}')
text = json.dumps(shapes, separators=(',', ':'))
with open(target, 'w') as f:
    f.write(text)
