"""The roofs and colours of the 3D city (city3d/tools/bake/roofs.py)."""
import re
import sys
from pathlib import Path

import numpy as np
import pytest
import shapely
from shapely import affinity
from shapely.geometry import Polygon, box

CITY = Path(__file__).parents[1] / "city3d"
sys.path.insert(0, str(CITY / "tools/bake"))
import roofs  # noqa: E402

HOUSE = affinity.translate(affinity.rotate(box(0, 0, 30, 12), 27), 5000, -3000)
WINGS = Polygon([(0, 0), (40, 0), (40, 12), (12, 12), (12, 40), (0, 40)])
YARD = box(0, 0, 50, 40).difference(box(13, 13, 37, 27))
SHAPES = ["flat", "skillion", "gabled", "half-hipped", "hipped", "gambrel", "mansard", "pyramidal", "spire", "dome", "round"]


def covered(v, i):
    """The ground a shell covers seen from above, each face counted once."""
    a = v[i.reshape(-1, 3)]
    return ((a[:, 1, 0] - a[:, 0, 0]) * (a[:, 2, 1] - a[:, 0, 1]) - (a[:, 1, 1] - a[:, 0, 1]) * (a[:, 2, 0] - a[:, 0, 0])).sum() / 2


@pytest.mark.parametrize("shape", SHAPES)
@pytest.mark.parametrize("plan", [HOUSE, WINGS, YARD], ids=["house", "wings", "yard"])
def test_a_roof_covers_its_building_and_ends_at_its_height(plan, shape):
    v, i, eave = roofs.shell(plan, 0, 20, shape)
    assert covered(v, i) == pytest.approx(plan.area, rel=0.01)
    assert v[:, 2].max() == pytest.approx(20, abs=0.1)
    assert v[:, 2].min() == 0 and eave <= 20


def test_a_house_in_a_row_keeps_its_ridge_to_the_next_house():
    fronts = shapely.multilinestrings([[(0, 0), (20, 0)], [(20, 14), (0, 14)]])
    v, i = roofs.ring(box(0, 0, 20, 14), 0, 18, [(5.5, 3.5)], fronts).done()
    shared = v[np.isclose(v[:, 0], 0)]
    assert shared[:, 2].max() == pytest.approx(21.5)
    assert v[np.isclose(v[:, 1], 0)][:, 2].max() == pytest.approx(18)
    assert covered(v, i) == pytest.approx(280)


def test_a_skillion_falls_the_way_the_map_says():
    v, _, _ = roofs.shell(box(0, 0, 10, 10), 0, 10, "skillion", 3, "E")
    assert v[np.isclose(v[:, 0], 0)][:, 2].max() == pytest.approx(10)
    assert v[np.isclose(v[:, 0], 10)][:, 2].max() == pytest.approx(7)


def test_a_roof_mapped_taller_than_its_house_starts_at_the_ground():
    v, _, eave = roofs.shell(HOUSE, -4, 6, "gabled", 9, ground=0)
    assert eave == 0 and v[:, 2].max() == pytest.approx(6)


def test_the_map_s_colours_find_their_palette():
    assert roofs.wall_of({"building:colour": "#B98674"}) == roofs.WALL["brick"]
    assert roofs.wall_of({"building:material": "brick"}) == roofs.WALL["brick"]
    assert roofs.roof_of({"roof:material": "copper"}) == roofs.ROOF["copper"]
    assert roofs.roof_of({}) is None and roofs.wall_of({"building:colour": "?"}) is None


def test_photo_colours():
    assert roofs.photo_roof([64, 73, 81]) == roofs.ROOF["black"]
    assert roofs.photo_roof([188, 145, 128]) in {roofs.ROOF[k] for k in ("tile", "darktile", "orangetile")}
    assert roofs.photo_roof([210, 214, 213]) in {roofs.ROOF[k] for k in ("white", "lightgrey")}


def test_the_page_paints_with_the_same_palette():
    code = (CITY / "web/src/engine/buildings.ts").read_text()
    for name, colours in (("WALLS", roofs.WALLS), ("ROOFS", roofs.ROOFS)):
        listed = re.search(rf"const {name} = \[(.*?)\]", code).group(1)
        assert ["#" + c for c in re.findall(r"'(\w+)'", listed)] == colours
    assert roofs.tint_of(len(roofs.WALLS) - 1, len(roofs.ROOFS) - 1) <= 255
