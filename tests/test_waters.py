"""Water that the map extract lacks (city3d/tools/bake/waters.py)."""
import sys
from pathlib import Path

import pytest
import shapely
from shapely.geometry import box

sys.path.insert(0, str(Path(__file__).parents[1] / "city3d/tools/bake"))
from waters import with_missing  # noqa: E402

FRAME = box(0, 0, 1000, 1000)
ISLAND = box(300, 300, 400, 400)
LAKE = (box(-5000, 200, 800, 600).difference(ISLAND), "lake", "Lake")


def area(waters):
    return shapely.union_all([w[0] for w in waters]).area


def test_a_lake_cut_by_the_extract_comes_back_as_one_surface_with_its_island():
    bay, pond = (box(0, 200, 200, 600), "lake", "Bay"), (box(900, 900, 950, 950), "pond", "Pond")
    waters, added = with_missing([bay, pond], [LAKE], FRAME)
    assert sorted(w[2] for w in waters) == ["Lake", "Pond"]
    assert [a[0] for a in added] == ["Lake"]
    assert area(waters) == pytest.approx(800 * 400 - ISLAND.area + 2500)


def test_water_that_is_mapped_already_stays_as_it_is():
    mapped = [(LAKE[0].intersection(FRAME), "lake", "Mapped")]
    assert with_missing(mapped, [LAKE], FRAME) == (mapped, [])


def test_no_two_waters_overlap():
    river = (box(700, 500, 1000, 700), "river", "River")
    waters, _ = with_missing([river], [LAKE], FRAME)
    assert len(waters) == 2
    assert sum(w[0].area for w in waters) == pytest.approx(area(waters))


def test_puddles_and_water_outside_the_frame_are_left_out():
    extra = [(box(0, 0, 10, 10), "water", "Puddle"), (box(2000, 0, 3000, 900), "lake", "Far")]
    assert with_missing([], extra, FRAME) == ([], [])
