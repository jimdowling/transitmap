from datetime import date
from io import BytesIO
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
from zipfile import ZipFile

import pytest
from shortcuts import manifest, next_departures, resolve
from timetable import Timetable, origin, parse

try:
    from event_engine import Engine
except ImportError:  # The Rust engine is built by build.sh.

    class Engine:
        update_time = 0

        def departure(self, *args):
            return True, None

        def arrival(self, *args):
            return True, None


GTFS = {
    "agency": "agency_id,agency_name\na,SL",
    "routes": "route_id,agency_id,route_type,route_short_name\nr,a,700,4",
    "trips": "route_id,service_id,trip_id,trip_headsign\nr,01,001,Radiohuset\nr,01,002,Gullmarsplan",
    "stops": "stop_id,stop_name,stop_lat,stop_lon\n1,Odenplan,59.3429,18.0491\n2,Far,59.4,18.1",
    "stop_times": "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type\n"
    "001,24:04:00,24:05:00,1,1,0\n001,24:10:00,24:11:00,2,4,1\n"
    "002,24:05:00,24:06:00,1,1,0\n002,24:10:00,24:11:00,2,4,1",
    "calendar_dates": "service_id,date,exception_type\n01,20261215,1",
}


@pytest.fixture
def feeds():
    buf = BytesIO()
    with ZipFile(buf, "w") as archive:
        for name, content in GTFS.items():
            archive.writestr(name + ".txt", content + "\n")
    table = Timetable(parse(buf, date(2026, 12, 15), "Sweden 3"))
    return SimpleNamespace(table=table, engine=Engine(), sl=list)


def test_resolve_matches_normalized_names(feeds):
    assert resolve(feeds.table, "odenplan") == "Odenplan"
    assert resolve(feeds.table, " Odenplan ") == "Odenplan"
    assert resolve(feeds.table, "") == ""
    assert resolve(feeds.table, "Nowhere") is None


def test_stop_only_favorite_lists_next_departures(feeds):
    now = origin(date(2026, 12, 16))
    result = next_departures(feeds, "odenplan", "", now)
    assert result["stop"] == "Odenplan"
    assert result["destination"] is None
    assert result["message"] == "Avgångar från Odenplan"
    assert [r["destination"] for r in result["rows"]] == ["Radiohuset", "Gullmarsplan"]
    assert result["rows"][0]["dep"] == now + 300
    assert set(result["rows"][0]) == {
        "line", "mode", "destination", "stop_name", "platform",
        "dep", "expected", "arrival", "target_name",
    }
    later = next_departures(feeds, "Odenplan", None, now + 330)
    assert [r["destination"] for r in later["rows"]] == ["Gullmarsplan"]
    english = next_departures(feeds, "Odenplan", "", now, "en")
    assert english["message"] == "Departures from Odenplan"


def test_journey_favorite_lists_direct_departures(feeds):
    now = origin(date(2026, 12, 16))
    result = next_departures(feeds, "Odenplan", "far", now)
    assert result["destination"] == "Far"
    assert result["message"] == "Direktavgångar till Far"
    assert result["rows"]
    assert all(r["target_name"] == "Far" for r in result["rows"])
    assert result["rows"][0]["arrival"] == now + 600


@pytest.mark.parametrize(
    "stop,destination",
    [("Nowhere", ""), ("", "Far"), ("Odenplan", "Nowhere"), ("Odenplan", "odenplan")],
)
def test_unknown_or_circular_shortcut(feeds, stop, destination):
    assert next_departures(feeds, stop, destination, origin(date(2026, 12, 16))) is None


def test_manifest_starts_at_the_shortcut():
    data = manifest("Odenplan", "T-Centralen", "Jobbet", "en")
    url = urlsplit(data["start_url"])
    assert url.path == "next"
    assert parse_qs(url.query) == {
        "stop": ["Odenplan"], "to": ["T-Centralen"], "name": ["Jobbet"], "lang": ["en"],
    }
    assert data["short_name"] == "Jobbet"
    assert data["display"] == "standalone"
    assert [i["sizes"] for i in data["icons"]] == ["192x192", "512x512"]
    plain = manifest("Odenplan")
    assert plain["start_url"] == "next?stop=Odenplan"
    assert plain["short_name"] == "Odenplan"
    assert manifest("Odenplan", "Far")["short_name"] == "Odenplan → Far"
