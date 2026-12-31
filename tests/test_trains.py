from datetime import UTC, datetime
from types import SimpleNamespace

import history
import polars as pl
import pytest
from history import apply_reports, merge_day, trains_once
from trains import TrainReports, match, parse_report

STATIONS = {
    "Sci": (59.331, 18.059),
    "Cst": (59.330, 18.058),
    "Äs": (59.279, 18.011),
    "Mr": (59.628, 17.861),
}
PLACES = {
    "Stockholm City": (59.3302, 18.0582),
    "Älvsjö": (59.2788, 18.0112),
    "Märsta": (59.6277, 17.8608),
}
DUE = 1798700000


def trip(trip_id, stops, headsign, start=DUE, line="41"):
    return [
        {
            "service_date": "20261231",
            "trip_id": trip_id,
            "seq": i + 1,
            "line": line,
            "mode": "train",
            "destination": headsign,
            "stop_id": name,
            "stop_name": name,
            "lat": PLACES[name][0],
            "lon": PLACES[name][1],
            "dep": start + 600 * i,
            "pickup": i < len(stops) - 1,
        }
        for i, name in enumerate(stops)
    ]


def frame(*trips):
    return pl.DataFrame([r for t in trips for r in t]).with_columns(
        pl.col("seq").cast(pl.Int32),
        pl.lit(None, dtype=pl.Int64).alias("actual"),
        pl.lit(None, dtype=pl.Int64).alias("delay_seconds"),
    )


def row(station, due, late, end, line="41", **extra):
    iso = lambda s: datetime.fromtimestamp(s, UTC).isoformat()
    return {
        "ActivityId": f"{station}-{due}-{end}",
        "LocationSignature": station,
        "AdvertisedTimeAtLocation": iso(due),
        "TimeAtLocation": iso(due + late),
        "TimeAtLocationWithSeconds": iso(due + late),
        "ProductInformation": [{"Description": "SL Pendeltåg"}, {"Description": line}],
        "ToLocation": [{"LocationName": end}],
        "ModifiedTime": "2026-12-31T06:23:24.598Z",
        **extra,
    }


NORTH = ["Älvsjö", "Stockholm City", "Märsta"]
SOUTH = ["Märsta", "Stockholm City", "Älvsjö"]


def test_reports_match_by_station_line_minute_and_direction():
    calls = frame(trip("n", NORTH, "Märsta"), trip("s", SOUTH, "Älvsjö C"))
    reports = [
        parse_report(row("Sci", DUE + 600, 95, "Mr")),
        parse_report(row("Sci", DUE + 600, 5, "Äs")),
        parse_report(row("Äs", DUE, 0, "Mr", line="41X")),
        parse_report(row("Mr", DUE + 1200, 30, "Äs")),  # Next train at the last stop.
        parse_report(row("Äs", DUE, 60, "Mr", line="43")),
    ]
    found = {r[1:3]: r[3] for r in match(calls, reports, STATIONS)}
    assert found == {("n", 1): DUE, ("n", 2): DUE + 695, ("s", 2): DUE + 605}
    changed = apply_reports(calls, match(calls, reports, STATIONS))
    assert sorted(changed["delay_seconds"]) == [0, 5, 95]


def test_a_train_saved_under_two_ids_counts_once():
    calls = frame(trip("a", NORTH, "Märsta"), trip("b", NORTH, "Märsta"))
    rows = match(calls, [parse_report(row("Äs", DUE, 60, "Mr"))], STATIONS)
    assert [r[1] for r in rows] == ["a"]
    changes = apply_reports(calls, rows)
    saved = calls.update(
        changes.select("service_date", "trip_id", "seq", "actual", "delay_seconds"),
        on=["service_date", "trip_id", "seq"],
    )
    once = trains_once(saved)
    assert once.height == 3 and once["trip_id"].unique().to_list() == ["a"]
    assert once["delay_seconds"].drop_nulls().to_list() == [60]


@pytest.mark.parametrize(
    "extra",
    [
        {"Canceled": True},
        {"Deleted": True},
        {"TimeAtLocation": None, "TimeAtLocationWithSeconds": None},
    ],
)
def test_no_report_without_an_actual_departure(extra):
    assert parse_report(row("Äs", DUE, 60, "Mr", **extra)) is None


def test_a_new_timetable_does_not_add_the_same_train_again(monkeypatch):
    saved = frame(trip("old", NORTH, "Märsta"))
    extra = trip("extra", NORTH, "Märsta", DUE + 3600)
    schedule = frame(trip("new", NORTH, "Märsta"), extra)
    written = []
    monkeypatch.setattr(
        history, "write_departures", lambda _, rows: written.append(rows)
    )
    store = SimpleNamespace(group=SimpleNamespace(id=1), online_day=lambda _: saved)
    day = merge_day(store, "20261231", schedule)
    assert day.height == 6
    assert written[0]["trip_id"].unique().to_list() == ["extra"]


def test_updates_ask_only_for_changes_and_hide_the_key():
    queries = []

    def post(url, data, **_):
        queries.append(data.decode())
        kind = "TrainStation" if "TrainStation" in queries[-1] else "TrainAnnouncement"
        rows = (
            [
                {
                    "LocationSignature": "Äs",
                    "Geometry": {"WGS84": "POINT (18.011 59.279)"},
                }
            ]
            if kind == "TrainStation"
            else [row("Äs", DUE, 60, "Mr")]
        )
        return SimpleNamespace(
            status_code=200, json=lambda: {"RESPONSE": {"RESULT": [{kind: rows}]}}
        )

    trains = TrainReports("secret&key", post)
    now = datetime.fromtimestamp(DUE + 100, UTC)
    trains.update(now)
    trains.update(now)
    assert trains.stations == {"Äs": (59.279, 18.011)} and len(trains.reports) == 1
    assert len(queries) == 3 and "2026-12-31T06:21:24.000Z" in queries[2]
    trains.post = lambda *_, **__: SimpleNamespace(status_code=401)
    with pytest.raises(RuntimeError, match="401") as error:
        trains.update(now)
    assert "secret" not in str(error.value)
