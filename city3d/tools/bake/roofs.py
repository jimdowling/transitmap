"""Roofs and colours of buildings, in parts that need no city to test.

A roof here is a closed shell over a footprint: walls from `bottom` up to the roof's edge, and the roof itself.
Every maker returns (vertices N x 3, triangle indices, eave height). Above its eave, a face that is not upright is
roof, which is how the shader tells a steep spire from a wall.
"""
import math, re
import numpy as np, shapely, mapbox_earcut as earcut
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry.polygon import orient

# The colours a tint can name, as sRGB. Tint = 16 + wall * 15 + roof. The same lists stand in web/src/engine/buildings.ts.
WALLS = ['#b07a66', '#8a4a3a', '#c9a56f', '#ddb56b', '#ebd9a6', '#efe6d2', '#f2f0ea', '#cfccc5', '#a5a29c', '#e2b8a0', '#c98262', '#8b3a2b', '#a9b3a0', '#c9b899', '#55504c', '#d4a63a']
WALL = {k: i for i, k in enumerate(['brick', 'darkbrick', 'yellowbrick', 'ochre', 'yellow', 'cream', 'white', 'lightgrey', 'grey', 'pink', 'terracotta', 'falu', 'greengrey', 'sandstone', 'dark', 'gold'])}
ROOFS = ['#7fa894', '#5f7f72', '#3a3a3c', '#5a5a5c', '#858583', '#b4b2ae', '#b5573a', '#8a4433', '#6a4a3c', '#e4e3df', '#d9a52e', '#6f7f4a', '#6f8090', '#c96f48', '#b8a68c']
ROOF = {k: i for i, k in enumerate(['copper', 'darkcopper', 'black', 'darkgrey', 'grey', 'lightgrey', 'tile', 'darktile', 'brown', 'white', 'gold', 'green', 'glass', 'orangetile', 'beige'])}
WALL_MATERIAL = {'brick': 'brick', 'wood': 'falu', 'stone': 'sandstone', 'sandstone': 'sandstone', 'limestone': 'sandstone', 'granite': 'grey', 'marble': 'white', 'concrete': 'lightgrey', 'metal': 'grey', 'steel': 'grey', 'glass': 'dark', 'copper': 'greengrey', 'plaster': 'cream', 'stucco': 'cream', 'cement_block': 'lightgrey', 'gold': 'gold'}
ROOF_MATERIAL = {'copper': 'copper', 'roof_tiles': 'tile', 'tile': 'tile', 'tiles': 'tile', 'clay': 'tile', 'metal': 'darkgrey', 'metal_sheet': 'darkgrey', 'tin': 'black', 'zinc': 'grey', 'steel': 'grey', 'slate': 'black', 'tar_paper': 'black', 'asphalt': 'black', 'bitumen': 'black', 'concrete': 'grey', 'gravel': 'grey', 'stone': 'grey', 'glass': 'glass', 'grass': 'green', 'plants': 'green', 'gold': 'gold', 'wood': 'brown', 'eternit': 'grey', 'solar_panels': 'black'}
CSS = {'white': 'f5f5f5', 'black': '202020', 'grey': '808080', 'gray': '808080', 'lightgrey': 'd3d3d3', 'lightgray': 'd3d3d3', 'darkgrey': '5a5a5a', 'darkgray': '5a5a5a', 'dimgray': '696969', 'silver': 'c0c0c0', 'red': 'b04030', 'darkred': '8b2a20', 'maroon': '7a2a20', 'firebrick': 'a83a2c', 'brown': '7a4a34', 'saddlebrown': '8b4a24', 'sienna': 'a0522d', 'yellow': 'e8cc74', 'lightyellow': 'f0e6b4', 'gold': 'd9a52e', 'orange': 'd08850', 'green': '7fa894', 'darkgreen': '5f7f72', 'lightgreen': 'a0c0a8', 'beige': 'e6dcc0', 'tan': 'd2b48c', 'wheat': 'f0deb4', 'ivory': 'f4f0e0', 'cream': 'efe6d2', 'pink': 'e2b8a0', 'salmon': 'e0a088', 'blue': '6080a0', 'lightblue': 'a8c0d0', 'khaki': 'd8cc90', 'peachpuff': 'f0d0b0', 'terracotta': 'c98262'}


def hex_rgb(s):
    """An OSM colour, a name or #rgb or #rrggbb, as three numbers 0 to 255, else None."""
    s = re.split('[;,/]', str(s or '').strip().lower())[0].strip().replace(' ', '').replace('_', '')
    s = CSS.get(s, s.lstrip('#'))
    if len(s) == 3: s = ''.join(c * 2 for c in s)
    return np.array([int(s[i:i + 2], 16) for i in (0, 2, 4)], float) if re.fullmatch('[0-9a-f]{6}', s) else None


def oklab(rgb):
    c = np.asarray(rgb, float) / 255; c = np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)
    m = np.cbrt(c @ np.array([[.4122214708, .2119034982, .0883024619], [.5363325363, .6806995451, .2817188376], [.0514459929, .1073969566, .6299787005]]))
    return m @ np.array([[.2104542553, 1.9779984951, .0259040371], [.7936177850, -2.4285922050, .7827717662], [-.0040720468, .4505937099, -.8086757660]])


_WL, _RL = oklab([hex_rgb(h) for h in WALLS]), oklab([hex_rgb(h) for h in ROOFS])
def nearest(rgb, lab, skip=()):
    """The palette's nearest colour; hue counts twice as much as lightness, which a photo's sun changes."""
    d = ((oklab(rgb) - lab) * np.array([1, 2.2, 2.2])) ** 2; d = d.sum(-1); d[list(skip)] = 9
    return int(d.argmin())


def wall_of(tags):
    """The wall colour the map gives, as an index of WALLS, else None."""
    c = hex_rgb(tags.get('building:colour') or tags.get('building:color') or tags.get('colour'))
    if c is not None: return nearest(c, _WL)
    m = WALL_MATERIAL.get(str(tags.get('building:material') or tags.get('building:facade:material') or '').split(';')[0].lower())
    return WALL[m] if m else None


def roof_of(tags):
    """The roof colour the map gives, as an index of ROOFS, else None."""
    c = hex_rgb(tags.get('roof:colour') or tags.get('roof:color'))
    if c is not None: return nearest(c, _RL)
    m = ROOF_MATERIAL.get(str(tags.get('roof:material') or '').split(';')[0].lower())
    return ROOF[m] if m else None


HAZE, PHOTO_GAIN = np.array([35., 43., 50.]), 1.3
def photo_roof(rgb):
    """The palette's roof for a colour read from an aerial photo, with the blue haze of the height taken off: on the
    photos of Stockholm a black roof reads 64 73 81 and a red tile one 168 128 116."""
    return nearest(np.clip((np.asarray(rgb, float) - HAZE) * PHOTO_GAIN, 0, 255), _RL, (ROOF['gold'],))


def tint_of(wall, roof): return 16 + int(wall) * 15 + int(roof)


# ------------------------------------------------------------------ shells
def rings_of(p):
    p = orient(p)
    return [np.asarray(r.coords)[:-1, :2] for r in [p.exterior, *p.interiors]]


def tri(p):
    R = rings_of(p); v = np.concatenate(R)
    t = earcut.triangulate_float64(v, np.cumsum([len(r) for r in R]).astype('u4')).reshape(-1, 3).astype('i8')
    if len(t):
        A = v[t]; cr = (A[:, 1, 0] - A[:, 0, 0]) * (A[:, 2, 1] - A[:, 0, 1]) - (A[:, 1, 1] - A[:, 0, 1]) * (A[:, 2, 0] - A[:, 0, 0])
        t = np.where((cr < 0)[:, None], t[:, ::-1], t)[np.abs(cr) > 1e-9]
    return v, t


def pieces(g, least=1e-3):
    if g is None or g.is_empty: return
    for p in shapely.get_parts(g):
        if p.geom_type == 'Polygon' and p.area > least: yield p
        elif p.geom_type == 'GeometryCollection': yield from pieces(p, least)


class Shell:
    def __init__(s): s.v = []; s.i = []; s.n = 0
    def add(s, v, i):
        if len(i): s.v.append(np.asarray(v, float)); s.i.append(np.asarray(i, 'i8').reshape(-1) + s.n); s.n += len(v)
    def wall(s, r, lo, hi):
        k = len(r); a = np.arange(k); j = (a + 1) % k
        s.add(np.concatenate([np.column_stack([r, np.broadcast_to(lo, k)]), np.column_stack([r, np.broadcast_to(hi, k)])]), np.column_stack([a, j, k + a, j, k + j, k + a]))
    def top(s, p, z):
        v, t = tri(p); s.add(np.column_stack([v, z(v) if callable(z) else np.full(len(v), z)]), t)
    def under(s, p, z):
        v, t = tri(p); s.add(np.column_stack([v, np.full(len(v), z)]), t[:, ::-1])
    def done(s): return np.concatenate(s.v), np.concatenate(s.i)


def box_of(p):
    """The footprint's least rectangle: centre, unit vector along it, length, width, and how much of it is filled."""
    r = shapely.minimum_rotated_rectangle(p)
    if r.geom_type != 'Polygon' or r.area < .01: return None
    c = np.asarray(orient(r).exterior.coords)[:4, :2]; e, f = c[1] - c[0], c[2] - c[1]; a, b = np.hypot(*e), np.hypot(*f)
    u = e / a if a >= b else f / b
    return c.mean(0), u, max(a, b), min(a, b), p.area / r.area


def concave(p, bottom, eave, planes, origin, floor=0.0):
    """A roof that is the least of several planes (a x + b y + c above the eave, about origin): one plane is a skillion,
    two a gable, four a hip, more a mansard or a vault. Its walls follow it, so gable ends close by themselves."""
    P = np.asarray(planes, float).reshape(-1, 3); S = Shell()
    at = lambda q: (np.atleast_2d(q) - origin) @ P[:, :2].T + P[:, 2]
    z = lambda q: eave + np.maximum(at(q).min(1), floor)
    for r in rings_of(p):
        out = []
        for k in range(len(r)):
            a, b = r[k], r[(k + 1) % len(r)]; out.append(a)
            if len(P) < 2: continue
            fa, fb = at(a)[0], at(b)[0]; ts = []
            for i in range(len(P)):
                for j in range(i + 1, len(P)):
                    da, db = fa[i] - fa[j], fb[i] - fb[j]
                    if da * db < 0:
                        t = da / (da - db); f = fa + (fb - fa) * t
                        if 1e-4 < t < 1 - 1e-4 and f[i] <= f.min() + 1e-6: ts.append(t)
            for n, t in enumerate(sorted(ts)):
                if n == 0 or t - sorted(ts)[n - 1] > 1e-4: out.append(a + (b - a) * t)
        out = np.array(out); S.wall(out, bottom, z(out))
    x0, y0, x1, y1 = p.bounds; bb = np.array([[x0 - 1, y0 - 1], [x1 + 1, y0 - 1], [x1 + 1, y1 + 1], [x0 - 1, y1 + 1]]) - origin
    for i in range(len(P)):
        q = bb
        for j in range(len(P)):
            if j == i or len(q) < 3: continue
            f = q @ (P[j, :2] - P[i, :2]) + P[j, 2] - P[i, 2]
            if np.allclose(P[j], P[i]):
                if j < i: q = q[:0]
                continue
            o = []
            for k in range(len(q)):
                m = (k + 1) % len(q)
                if f[k] >= 0: o.append(q[k])
                if f[k] * f[m] < 0: o.append(q[k] + (q[m] - q[k]) * f[k] / (f[k] - f[m]))
            q = np.array(o).reshape(-1, 2)
        if len(q) < 3: continue
        g = Polygon(q + origin)
        if not g.is_valid or g.area < 1e-3: continue
        for part in pieces(shapely.intersection(p, g)): S.top(part, z)
    return S


def ring(p, bottom, eave, tiers, free=None):
    """A roof that rises inwards from the facades: tiers = [(metres in, metres up), ...], flat past the last. `free` is
    the part of the outline that is facade; along the rest, a wall shared with the next house, the roof runs on."""
    d, up = np.array([0, *[t[0] for t in tiers]], float), np.array([0, *[t[1] for t in tiers]], float)
    line = p.boundary if free is None else free; shapely.prepare(line)
    z = lambda q: eave + np.interp(shapely.distance(line, shapely.points(np.atleast_2d(q))), d, up)
    def inset(m):
        g = p.buffer(-m, join_style='mitre', mitre_limit=3) if free is None else p.difference(free.buffer(m, cap_style='flat', join_style='mitre', mitre_limit=3))
        return MultiPolygon(list(pieces(g, .05)))
    S = Shell(); levels = [inset(m) for m in d[1:]]; last = p
    for g in levels:
        for q in pieces(last.difference(g)): S.top(q, z)
        last = g
    for q in pieces(last): S.top(q, z)
    extra = np.concatenate([shapely.get_coordinates(g) for g in levels] + [np.zeros((0, 2))])
    for r in rings_of(p):
        if free is not None and len(extra):
            L = shapely.linestrings(np.vstack([r, r[:1]])); pt = shapely.points(extra); near = shapely.distance(L, pt) < 1e-3
            if near.any():
                at = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(np.vstack([r, r[:1]]), axis=0).T))])[:-1]
                s = np.concatenate([at, shapely.line_locate_point(L, pt[near])]); q = np.vstack([r, extra[near]]); o = np.argsort(s, kind='stable'); s, q = s[o], q[o]
                r = q[np.concatenate([[True], np.diff(s) > 1e-3])]
        S.wall(r, bottom, z(r))
    return S


DOME = [(math.cos(a), math.sin(a)) for a in np.linspace(0, math.pi / 2, 6)]
ONION = [(1, 0), (1.1, .1), (1.14, .22), (1.0, .38), (.66, .52), (.32, .64), (.14, .78), (.05, .9), (0, 1)]
SPIRE = [(1, 0), (0, 1)]
def turned(p, bottom, eave, rise, profile):
    """A roof that is the footprint drawn in towards its middle on the way up: pyramid, spire, dome, onion."""
    S = Shell(); r = rings_of(p)[0]
    if len(r) > 20:
        q = Polygon(r).simplify(max(.15, math.sqrt(p.area) * .012)); r = rings_of(q)[0] if q.geom_type == 'Polygon' and len(q.exterior.coords) > 8 else r
    c = shapely.get_coordinates(Polygon(r).centroid)[0]; k = len(r); a = np.arange(k); j = (a + 1) % k
    S.wall(r, bottom, eave); V = [np.column_stack([c + (r - c) * w, np.full(k, eave + rise * h)]) for w, h in profile[:-1]]; I = []
    for m in range(len(V) - 1): I.append(np.column_stack([m * k + a, m * k + j, (m + 1) * k + a, m * k + j, (m + 1) * k + j, (m + 1) * k + a]).reshape(-1))
    m = len(V) - 1; I.append(np.column_stack([m * k + a, m * k + j, np.full(k, len(V) * k)]).reshape(-1))
    S.add(np.vstack([*V, [[*c, eave + rise]]]), np.concatenate(I))
    return S


COMPASS = {k: i * 22.5 for i, k in enumerate('N NNE NE ENE E ESE SE SSE S SSW SW WSW W WNW NW NNW'.split())}
def bearing(s):
    s = str(s or '').strip().upper()
    if s in COMPASS: return COMPASS[s]
    try: return float(s.rstrip('°')) % 360
    except ValueError: return None


def half_width(p):
    """Half the width of a building's wings: of a long block, an L, or one about a courtyard."""
    return p.area / max(p.length, .01)


def default_rise(shape, b, h):
    """The roof's own height in metres where the map gives none, for a footprint b metres wide and h high in all."""
    k = {'flat': 0, 'skillion': .18, 'gabled': .38, 'half-hipped': .38, 'hipped': .34, 'gambrel': .42, 'mansard': .4, 'pyramidal': .5, 'spire': 2.2, 'dome': .5, 'round': .3, 'onion': 1.15}.get(shape, 0)
    return min(b * k, h * (.9 if shape in ('dome', 'onion', 'spire', 'pyramidal') else .45), 60 if shape == 'spire' else 14)


ALIAS = {'half_hipped': 'half-hipped', 'side_hipped': 'hipped', 'side_half-hipped': 'half-hipped', 'hipped-and-gabled': 'hipped', 'double_saltbox': 'gabled', 'saltbox': 'gabled', 'quadruple_saltbox': 'hipped', 'lean_to': 'skillion', 'cone': 'pyramidal', 'conical': 'pyramidal', 'barrel': 'round', 'arched': 'round', 'gable': 'gabled', 'pitched': 'gabled', 'hip': 'hipped', 'shed': 'skillion'}
def shell(p, bottom, top, shape='flat', rise=None, direction=None, across=False, underside=False, ground=None):
    """The closed shell of one building or part with the roof the map names, which starts no lower than `ground`. Returns (vertices, indices, eave)."""
    shape = ALIAS.get(shape, shape or 'flat'); o = box_of(p)
    if o is None: shape = 'flat'
    else: c, u, a, b, fill = o
    if shape not in ('flat', 'skillion', 'gabled', 'half-hipped', 'hipped', 'gambrel', 'mansard', 'pyramidal', 'spire', 'dome', 'round', 'onion'): shape = 'flat'
    if shape != 'flat':
        tall = max(top - max(bottom, bottom if ground is None else ground), 0)
        rise = default_rise(shape, b, tall) if rise is None else rise
        rise = float(np.clip(rise, 0, tall))
        if rise < .15: shape = 'flat'
    if shape == 'flat': rise = 0.0
    eave = top - rise
    if shape in ('gabled', 'half-hipped', 'hipped', 'gambrel', 'round') and (fill < .68 or len(p.interiors)):
        m = half_width(p); shape = 'flat' if m < 1 else 'ring'; rise = min(rise, m * 1.1); eave = top - rise
    if shape in ('pyramidal', 'spire', 'dome', 'onion') and (len(p.interiors) or p.area / max(p.convex_hull.area, .01) < .8):
        m = half_width(p); shape = 'flat' if m < 1 else 'ring'; rise = min(rise, m * 1.1); eave = top - rise
    if shape == 'flat': S = Shell(); [S.wall(r, bottom, top) for r in rings_of(p)]; S.top(p, top); eave = top
    elif shape == 'ring': S = ring(p, bottom, eave, [(m * .9, rise)])
    elif shape in ('pyramidal', 'spire', 'dome', 'onion'): S = turned(p, bottom, eave, rise, {'dome': DOME, 'onion': ONION}.get(shape, SPIRE))
    elif shape == 'mansard':
        m = half_width(p); S = ring(p, bottom, eave, [(min(m * .3, 2.0), rise * .72), (m * .9, rise)])
    else:
        if across: u = np.array([-u[1], u[0]]); a, b = b, a
        v = np.array([-u[1], u[0]]); q = shapely.get_coordinates(p) - c
        if shape == 'skillion':
            t = bearing(direction); w = v if t is None else np.array([math.sin(math.radians(t)), math.cos(math.radians(t))])
            s = q @ w; lo, hi = s.min(), s.max(); k = rise / max(hi - lo, .01); planes = [[*(-w * k), hi * k]]
        else:
            t = bearing(direction)
            if t is not None and shape != 'hipped':  # a gable's direction is that of its slope, across the ridge
                w = np.array([math.sin(math.radians(t)), math.cos(math.radians(t))])
                if abs(w @ u) > .75: u, v, a, b = v, u, b, a
            s = q @ v; mid, half = (s.min() + s.max()) / 2, max((s.max() - s.min()) / 2, .01); l = q @ u; ends = (l.min(), l.max())
            side = lambda n, k0, k1: [[*(-n * sg * k1), k0 + sg * mid * k1] for sg in (1, -1)]  # height k0 over the ridge line, falling k1 a metre
            if shape == 'gambrel': planes = side(v, rise, rise * .3 / (half * .6)) + side(v, rise * .7 + rise * .7 * .6 / .4, rise * .7 / (half * .4))
            elif shape == 'round': planes = [x for g in (8, 30, 55, 78) for x in side(v, rise / math.sin(math.radians(90 - g)) * 1.0, rise / half * math.tan(math.radians(g)))]
            else:
                planes = side(v, rise, rise / half)
                if shape != 'gabled':
                    k = rise / min(half, (ends[1] - ends[0]) / 2); lift = rise * .5 if shape == 'half-hipped' else 0
                    planes += [[*(-u * k), ends[1] * k + lift], [*(u * k), -ends[0] * k + lift]]
        S = concave(p, bottom, eave, planes, c)
    if underside: S.under(p, bottom)
    v, i = S.done()
    return v, i, float(eave)
