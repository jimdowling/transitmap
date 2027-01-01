"""Parts of the tile bake that need no city to test: how a building is styled, and which footprints are
extruded around a surveyed mesh layer.

A city tunes both in bake.json:
  "style":  {"<mix>": [["brick", 6], ["wood", 1], ...]}   weights per mix, replacing the engine's
  "surveyGap": 40                                          metres a footprint must stand clear of a surveyed mesh
  "surveyFill": false                                      use the surveyed meshes alone, as before
"""
import numpy as np
from shapely import STRtree

STYLES = ['wood', 'brick', 'brownstone', 'stone', 'concrete', 'glass', 'industrial', 'civic', 'structure', 'modern']

# The engine's mixes, as cumulative thresholds on a building's random number. Kept exactly as they were written
# inline, so a city that sets no "style" bakes the same tiles.
#   tall     taller than 22 m
#   townBig  in a dense area, larger than 1,200 m² and lower than 13 m
#   townMid  in a dense area, taller than 11 m
#   townLow  in a dense area, the rest
#   big      elsewhere, larger than 900 m² and lower than 11 m
#   house    elsewhere, smaller than 450 m² and lower than 12 m
#   other    elsewhere, the rest
DEFAULT = {
    'tall': [('modern', .5), ('glass', .8), ('stone', 1.)],
    'townBig': [('industrial', .4), ('modern', 1.)],
    'townMid': [('stone', .45), ('brick', .75), ('modern', 1.)],
    'townLow': [('wood', .55), ('stone', .82), ('brick', 1.)],
    'big': [('industrial', .7), ('concrete', 1.)],
    'house': [('wood', .88), ('stone', 1.)],
    'other': [('stone', .5), ('modern', .8), ('brick', 1.)],
}

INDUSTRIAL = ('industrial', 'warehouse', 'factory', 'hangar', 'farm_auxiliary', 'barn', 'cowshed', 'shed')
CIVIC = ('church', 'cathedral', 'chapel', 'abbey', 'castle', 'civic', 'government', 'library', 'museum', 'courthouse', 'university', 'college', 'school', 'hospital', 'public', 'train_station')
MASONRY = ('church', 'cathedral', 'chapel', 'abbey', 'castle', 'courthouse', 'museum')


def mixes(cfg):
    """The engine's mixes with a city's bake.json "style" laid over them. Weights need not sum to one."""
    out = dict(DEFAULT)
    for k, w in (cfg or {}).items():
        if k not in DEFAULT: raise SystemExit(f'bake.json "style": unknown mix {k!r}; one of {", ".join(DEFAULT)}')
        if not isinstance(w, list) or not w: raise SystemExit(f'bake.json "style.{k}" is a list of [style, weight]')
        tot = 0.0
        for s, x in w:
            if s not in STYLES: raise SystemExit(f'bake.json "style.{k}": unknown style {s!r}; one of {", ".join(STYLES)}')
            if not float(x) > 0: raise SystemExit(f'bake.json "style.{k}": weight for {s} must be above zero')
            tot += float(x)
        acc, cum = 0.0, []
        for s, x in w: acc += float(x) / tot; cum.append((s, acc))
        out[k] = cum
    return out


def make_style(cfg, towns):
    """style(hood, height, area, class, subtype, rnd) -> style name. `towns` are the dense area names."""
    M = mixes(cfg)
    def pick(k, r):
        for s, u in M[k]:
            if r < u: return s
        return M[k][-1][0]
    def style(hood, h, area, cls, sub, rnd):
        if cls in INDUSTRIAL or sub == 'industrial' or sub == 'agricultural': return 'industrial'
        if cls in CIVIC or sub in ('civic', 'religious', 'education', 'medical'):
            return 'stone' if cls in MASONRY else ('modern' if h > 16 and rnd < .4 else 'civic')
        if h > 22: return pick('tall', rnd)
        if hood in towns:
            if area > 1200 and h < 13: return pick('townBig', rnd)
            if h > 11: return pick('townMid', rnd)
            return pick('townLow', rnd)
        if area > 900 and h < 11: return pick('big', rnd)
        if h < 12 and area < 450: return pick('house', rnd)
        return pick('other', rnd)
    return style


def clear_of(foot, hulls, gap):
    """Which footprints stand at least `gap` metres clear of every surveyed hull (bool array, one per footprint).
    A footprint the survey covers, or one beside a surveyed building (a porch, a shed, a second outline of the same
    house), is left out; one where the survey has nothing, across a river or a state line, is kept."""
    keep = np.ones(len(foot), bool)
    if not len(foot) or not len(hulls): return keep
    tree = STRtree(np.asarray(hulls, dtype=object))
    if gap > 0: hit, _ = tree.query(np.asarray(foot, dtype=object), predicate='dwithin', distance=float(gap))
    else: hit, _ = tree.query(np.asarray(foot, dtype=object), predicate='intersects')
    keep[np.unique(hit)] = False
    return keep


def seat(z0, ground):
    """How far to lift a mesh modelled from zero so it stands on the terrain. Never sinks one: a mesh that already
    carries its elevation (a survey, CyberCity3D) sits at or above the ground and is left where it is."""
    return float(ground - z0) if ground > z0 + 0.5 else 0.0


# ---------------------------------------------------------------- LiDAR (bake.json "lidar"; $GEO/ras/hag2.npy)
# Height above ground is a 2 m grid in decimetres with 65535 where no survey reached (rasters.py). These helpers take
# a tile's 500 x 500 window of it: row 0 is the tile's north edge, column 0 its west edge.

def hag_window(hag, r0, c0, size=500):
    """The tile's window in metres, NaN where there is no survey (or the window runs off the raster)."""
    H = np.full((size, size), np.nan, 'f4')
    rr, cc = slice(max(r0, 0), min(r0 + size, hag.shape[0])), slice(max(c0, 0), min(c0 + size, hag.shape[1]))
    if rr.stop > rr.start and cc.stop > cc.start:
        v = np.asarray(hag[rr, cc]).astype('f4'); v[v >= 65535] = np.nan
        H[rr.start - r0:rr.stop - r0, cc.start - c0:cc.stop - c0] = v / 10
    return H


def canopy_peaks(H, kill, cap=5200, seed=0):
    """Tree tops in a tile, Boston's method: local maxima of the lightly smoothed canopy, 3.4 to 34 m tall, not on
    anything in `kill` (a bool mask, True where no tree may stand). Returns an (n, 3) array of tile-local
    [east m, north m, height m], at most `cap`, the same ones every bake."""
    from scipy import ndimage
    H = np.where(np.isfinite(H) & ~kill, H, 0).astype('f4')
    S = ndimage.gaussian_filter(H, .8)
    peak = (S == ndimage.maximum_filter(S, size=5)) & (H > 3.4) & (H < 34) & (S > 1.6)
    rr, cc = np.where(peak)
    if len(rr) > cap: k = np.argsort((rr * 7919 + cc * 104729) % 100003)[:cap]; rr, cc = rr[k], cc[k]
    n = H.shape[0] * 2
    return np.column_stack([cc * 2 + 1 + np.sin(rr * 12.9 + cc * 7.7) * .9, n - (rr * 2 + 1) + np.cos(rr * 3.3 + cc * 9.1) * .9, H[rr, cc]]).astype('f4')


def without_near(peaks, keep, m=3.0):
    """Drop peaks within `m` metres of a mapped tree, which stays as it is."""
    if not len(peaks) or not len(keep): return peaks
    from scipy.spatial import cKDTree
    d, _ = cKDTree(np.asarray(keep)[:, :2]).query(peaks[:, :2], distance_upper_bound=m)
    return peaks[~np.isfinite(d)]


def roof_height(samples, area):
    """A building's height from the LiDAR cells inside its footprint (metres above ground): the 92nd percentile for a
    small building, the 80th for a large one, whose edges and courtyards drag the top down. None when the survey
    does not see a building there (most cells near the ground, or an implausible height)."""
    v = np.asarray(samples, 'f4'); v = v[np.isfinite(v)]
    if len(v) < 4 or np.percentile(v, 60) <= 2.2: return None
    h = float(np.percentile(v, 92 if area < 400 else 80))
    return h if 3.0 <= h <= 250 else None
