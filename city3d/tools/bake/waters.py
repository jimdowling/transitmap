"""Water that the OpenStreetMap extract lacks, taken from Overture.

An extract is cut at its edge. A lake that crosses the edge has lost part of its shore there, so it has no
area and is not in the layers: only bays that are mapped on their own are left of it. Overture holds it whole."""
import numpy as np, shapely

def polygons(g):
    """The polygons of a geometry, without the lines and points that a cut leaves."""
    if not g.is_valid: g = g.buffer(0)
    return shapely.union_all([p for p in shapely.get_parts(g, return_index=False) if p.geom_type in ('Polygon', 'MultiPolygon')])

def with_missing(mapped, extra, frame, least=200):
    """mapped and extra are [(geometry, kind, name)]. Returns mapped with the waters of extra that it lacks, cut to frame.

    A larger water takes the place of the mapped bays inside it, so that one lake has one surface at one level."""
    have = list(mapped); added = []
    extra = [(polygons(shapely.intersection(g if g.is_valid else g.buffer(0), frame)), k, n) for g, k, n in extra if g.intersects(frame)]
    for g, kind, name in sorted(extra, key=lambda w: -w[0].area):
        if g.area <= least: continue
        shapely.prepare(g)
        near = [i for i in np.flatnonzero(shapely.intersects(g, np.array([w[0] for w in have], dtype=object)))] if have else []
        both = {i: shapely.intersection(have[i][0], g).area for i in near}
        if near and shapely.intersection(shapely.union_all([have[i][0] for i in near]), g).area >= 0.97 * g.area: continue
        inside = {i for i in near if both[i] >= 0.9 * have[i][0].area}
        rest = [have[i][0] for i in near if i not in inside and both[i] > 0]
        if rest: g = polygons(g.difference(shapely.union_all(rest)))
        if g.area <= least: continue
        have = [w for i, w in enumerate(have) if i not in inside] + [(g, kind, name)]; added.append((name, kind, g.area))
    return have, added
