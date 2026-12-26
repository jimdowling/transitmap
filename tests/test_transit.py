import copy
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock
from zipfile import ZipFile

import polars as pl
import pytest
from departures import (
    REGIONAL_VERSION,
    SCHEMA,
    SWEDEN_VERSION,
    TTL,
    departure_group,
    write_departures,
)
from event_engine import Engine
from feeds import BURST, Feeds, reserve
from google.transit import gtfs_realtime_pb2 as pb
from history import apply_reports, replay, scheduled
from journeys import parse_intent, search, suggested_lines
from timetable import PRIMARY, Timetable, active_days, origin, parse


def test_budget_continuous_demand_with_restarts():
    state = {}
    now = 1800000000
    count = 0
    for i in range(31 * 24 * 60 * 4):
        now += 15
        if i % 500 == 0:
            state = json.loads(json.dumps(state))
        for kind in ("positions", "updates", "sl"):
            if reserve(state, now, kind):
                count += 1
                assert not reserve(state, now, kind)
    assert 27000 < count <= 29000
    assert state["attempts"] == count
    assert not reserve(state, now - 300, "positions")


def test_idle_and_static_budget():
    t = 1800000000
    state = {}
    assert reserve(state, t, "static")
    assert not reserve(state, t + 300, "static")
    assert reserve(state, t + 86400, "static")
    assert reserve(state, t, "positions")
    assert reserve(state, t + 10 * 86400, "positions")
    assert state["credit"] == (BURST - 1) * 96


def test_shared_snapshot_and_failed_requests(monkeypatch):
    feeds = Feeds()
    reads = []
    reserved = []
    feeds.budget = SimpleNamespace(take=lambda kind: not reserved.append(kind))

    def fetch(url):
        reads.append(url)
        if len(reads) == 1:
            raise RuntimeError("Unavailable")
        return b'{"departures": ["one"]}'

    monkeypatch.setattr("feeds.fetch", fetch)
    assert feeds.sl(42) == []
    with ThreadPoolExecutor(max_workers=8) as pool:
        assert list(pool.map(feeds.sl, [42] * 16)) == [["one"]] * 16
    assert reserved == ["sl", "sl"]
    assert len(reads) == 2
    feeds.budget = None
    assert feeds.sl(43) == []
    assert len(reads) == 2


def test_idle_archives_without_positions_or_mixed_identifiers():
    feeds = Feeds()
    feeds.rt = "test"
    requests = []
    feeds.budget = SimpleNamespace(take=lambda kind: requests.append(kind))
    feeds.table = SimpleNamespace(feed="Sweden 3")
    feeds.poll()
    assert requests == ["updates"]
    feeds.table.feed = "Sverige 2"
    feeds.active_until = float("inf")
    feeds.poll()
    assert requests == ["updates"]


def test_faster_positions_and_existing_budget():
    state = {"credit": 0, "refill": 1000, "attempts": 180}
    assert reserve(state, 1000, "positions")
    assert state["credit"] == (BURST - 181) * 96
    assert not reserve(state, 1004, "positions")
    assert reserve(state, 1005, "positions")


def test_intent_gateway(timetable):
    question = "bus four"
    answer = '["7","bus","","Uppsala"]'

    def complete(**kwargs):
        assert json.loads(kwargs["messages"][-1]["content"])["question"] == question
        message = SimpleNamespace(content=answer)
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])

    client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=complete))
    )
    service = SimpleNamespace(
        get_workload_llm_client=lambda **kwargs: (client, "default")
    )
    project = SimpleNamespace(get_model_serving=lambda: service)
    parsed = parse_intent("bus four", project, timetable)
    assert parsed["parser"] == "Hopsworks"
    assert parsed["destination"] == ""
    assert parsed["line"] == "4"
    question = "unintelligible"
    answer = '["40","ferry","",""]'
    assert not parse_intent(question, project)["mode"]
    question = "the next metro seventeen"
    answer = '["17","metro","",""]'
    assert parse_intent(question, project)["line"] == "17"
    question = "Far"
    answer = '["","","Far","Odenplan"]'
    parsed = parse_intent(question, project, timetable, origin="Odenplan")
    assert (parsed["stop"], parsed["destination"]) == ("Odenplan", "Far")
    assert parsed["parser"] == "Local"
    service.get_workload_llm_client = None
    assert parse_intent("bus four", project)["parser"] == "Local"


@pytest.mark.parametrize(
    "question,start,end",
    [
        ("to Medborgar Plottsen", "", "Medborgarplatsen"),
        ("Plattan", "T-Centralen", ""),
        ("from Plattan to Medborgar Plottsen", "T-Centralen", "Medborgarplatsen"),
        ("to Plattan", "", "T-Centralen"),
        ("från sergels torg", "T-Centralen", ""),
    ],
)
def test_station_prompt(gtfs, question, start, end):
    gtfs["stops"] += "\n3,Medborgarplatsen,59.314,18.073\n4,T-Centralen,59.33,18.06"
    gtfs["stop_times"] += "\n001,24:07:00,24:07:00,4,2,0\n001,24:08:00,24:08:00,3,3,0"
    table = make_timetable(gtfs)
    calls = []

    def complete(**kwargs):
        calls.append(kwargs)
        answer = json.dumps(["", "", start, end])
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=answer))]
        )

    client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=complete))
    )
    service = SimpleNamespace(
        get_workload_llm_client=lambda **kwargs: (client, "default")
    )
    project = SimpleNamespace(get_model_serving=lambda: service)
    parsed = parse_intent(question, project, table, 59.34291, 18.04911)
    system, user = calls[0]["messages"]
    assert system["content"].endswith("Far|Medborgarplatsen|Odenplan|T-Centralen")
    request = json.loads(user["content"])
    assert request["question"] == question
    assert (request["lat"], request["lon"]) == (59.3429, 18.0491)
    assert request["nearest_stops_m"]["Odenplan"] == 0
    assert (parsed["parser"], parsed["stop"], parsed["destination"]) == (
        "Hopsworks",
        start,
        end,
    )


@pytest.mark.parametrize(
    "question,mode,answer,expected",
    [
        ("tbana till centralen", "metro", "Centralen", "T-Centralen"),
        ("bussen till kungsan", "bus", "Kungsträdgården", "Kungsträdgården"),
        ("Bussen till Kunsön", "bus", "Kungsträdgården", "Kungsträdgården"),
        ("båt till stan", "ferry", "Nybroplan", "@city"),
        ("Båttillstam", "ferry", "@city", "@city"),
        ("tuben till Gamla stan", "metro", "@city", "Gamla stan"),
    ],
)
def test_colloquial_queries(timetable, question, mode, answer, expected):
    timetable.stop_names.extend(
        ["Centralen", "T-Centralen", "Gamla stan", "Kungsträdgården", "Nybroplan"]
    )
    timetable.stop_list = "|".join(timetable.stop_names)
    calls = []

    def complete(**kwargs):
        calls.append(kwargs)
        message = SimpleNamespace(content=json.dumps(["", mode, "", answer]))
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])

    client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=complete))
    )
    service = SimpleNamespace(
        get_workload_llm_client=lambda **kwargs: (client, "default")
    )
    parsed = parse_intent(
        question,
        SimpleNamespace(get_model_serving=lambda: service),
        timetable,
        59.3429,
        18.0491,
    )
    assert calls[0]["model"] == "default"
    assert "@city" in calls[0]["messages"][0]["content"]
    assert parsed == {
        "line": "",
        "mode": mode,
        "stop": "",
        "destination": expected,
        "parser": "Hopsworks",
    }


def test_city_ferry_uses_closest_reachable_pier_and_inbound_trip(gtfs):
    gtfs["routes"] += "\nf,a,4,82"
    gtfs["stops"] += (
        "\n3,Slussen,59.3228,18.076\n4,Allmänna gränd,59.324,18.0945\n5,Skeppsholmen,59.325,18.092"
    )
    gtfs["trips"] += "\nf,01,003,Djurgården\nf,01,004,Outward"
    gtfs["stop_times"] += (
        "\n003,24:01:00,24:01:00,3,1,0\n003,24:05:00,24:05:00,4,2,0"
        "\n003,24:08:00,24:08:00,5,3,0\n003,24:12:00,24:12:00,3,4,1"
        "\n004,24:02:00,24:02:00,4,1,0\n004,24:06:00,24:06:00,3,2,0"
        "\n004,24:11:00,24:11:00,2,3,1"
    )
    table = make_timetable(gtfs)
    feeds = SimpleNamespace(table=table, engine=Engine(), sl=list)
    now = origin(date(2026, 12, 16))
    parsed = parse_intent("båt till stan", None, table)
    for lat, lon, stop in [
        (59.324, 18.0945, "Allmänna gränd"),
        (59.325, 18.092, "Skeppsholmen"),
    ]:
        result = search(feeds, parsed, lat, lon, now)
        assert [
            (r["trip_id"], r["stop_name"], r["target_name"]) for r in result["rows"]
        ] == [("003", stop, "Slussen")]
    later = search(feeds, parsed, 59.324, 18.0945, now + 310)
    assert later["rows"][0]["stop_name"] == "Skeppsholmen"
    explicit = parse_intent("färjan från Allmänna gränd in till stan", None, table)
    assert explicit["stop"] == "Allmänna gränd"
    assert not search(feeds, explicit, 59.325, 18.092, now + 310)["rows"]


def test_intermediate_station_requires_later_unskipped_call(gtfs):
    gtfs["stops"] += "\n3,Medborgarplatsen,59.314,18.073"
    gtfs["stop_times"] += "\n001,24:07:00,24:07:00,3,2,0\n002,24:02:00,24:02:00,3,0,0"
    table = make_timetable(gtfs)
    now = origin(date(2026, 12, 16))
    feeds = SimpleNamespace(table=table, engine=Engine(), sl=list)
    parsed = parse_intent("to Medborgarplatsen", None, table)
    result = search(feeds, parsed, 59.3429, 18.0491, now)
    assert result["message"] == "Direktavgångar till Medborgarplatsen"
    assert (
        search(feeds, parsed, 59.3429, 18.0491, now, "en")["message"]
        == "Direct departures to Medborgarplatsen"
    )
    assert [(r["trip_id"], r["destination"]) for r in result["rows"]] == [
        ("001", "Radiohuset")
    ]
    feed = pb.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    feed.header.timestamp = now
    update = feed.entity.add(id="skip").trip_update
    update.trip.trip_id = "001"
    update.trip.start_date = "20261215"
    update.stop_time_update.add(
        stop_sequence=2, schedule_relationship=pb.TripUpdate.StopTimeUpdate.SKIPPED
    )
    feeds.engine.ingest("updates", feed.SerializeToString(), now)
    skipped = search(feeds, parsed, 59.3429, 18.0491, now)
    assert not skipped["rows"]
    assert skipped["message"].startswith("Ingen resa till Medborgarplatsen")


def test_engine_expiry_and_reordering():
    engine = Engine()
    feed = pb.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    feed.header.timestamp = 1000
    v = feed.entity.add(id="v").vehicle
    v.trip.trip_id = "001"
    v.timestamp = 998
    v.position.latitude = 59.34
    v.position.longitude = 18.05
    engine.ingest("positions", feed.SerializeToString(), 1010)
    feed.header.timestamp = 999
    v.position.latitude = 50
    engine.ingest("positions", feed.SerializeToString(), 1011)
    assert json.loads(engine.vehicles(1011))[0]["lat"] == pytest.approx(59.34)
    assert json.loads(engine.vehicles(1298)) == []
    with pytest.raises(ValueError):
        engine.ingest("updates", b"bad feed", 1298)


def make_timetable(files):
    buf = BytesIO()
    with ZipFile(buf, "w") as archive:
        for name, content in files.items():
            archive.writestr(name + ".txt", content + "\n")
    return Timetable(parse(buf, date(2026, 12, 15), "Sweden 3"))


@pytest.fixture
def gtfs():
    files = {
        "agency": "agency_id,agency_name\na,SL",
        "routes": "route_id,agency_id,route_type,route_short_name\nr,a,700,4",
        "trips": "route_id,service_id,trip_id,trip_headsign\nr,01,001,Radiohuset\nr,01,002,Gullmarsplan",
        "stops": "stop_id,stop_name,stop_lat,stop_lon\n1,Odenplan,59.3429,18.0491\n2,Far,59.4,18.1",
        "stop_times": "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type\n"
        "001,24:04:00,24:05:00,1,1,0\n001,24:10:00,24:11:00,2,4,1\n"
        "002,24:05:00,24:06:00,1,1,0\n002,24:10:00,24:11:00,2,4,1",
        "calendar_dates": "service_id,date,exception_type\n01,20261215,1",
    }
    return files


@pytest.fixture
def timetable(gtfs):
    return make_timetable(gtfs)


def test_rail_origins_only_include_boarding_platforms(gtfs):
    gtfs["routes"] += "\nm,a,1,17\nt,a,2,40"
    gtfs["trips"] += "\nm,01,003,Far\nt,01,004,Far"
    gtfs["stops"] += "\n3,Slussen,59.32,18.07\n4,Stockholm City,59.33,18.06"
    gtfs["stop_times"] += (
        "\n003,24:04:00,24:05:00,3,1,0\n003,24:10:00,24:11:00,2,2,1"
        "\n004,24:04:00,24:05:00,4,1,0\n004,24:10:00,24:11:00,2,2,1"
    )
    table = make_timetable(gtfs)
    assert [row[0] for row in table.boarding_stops] == [
        "Odenplan",
        "Slussen",
        "Stockholm City",
    ]
    assert table.rail_stops == [
        ("Slussen", 59.32, 18.07),
        ("Stockholm City", 59.33, 18.06),
    ]


def test_departure_fields_and_walk_to_automatic_origin(timetable):
    now = origin(date(2026, 12, 16))
    feeds = SimpleNamespace(table=timetable, engine=Engine(), sl=list)
    intent = parse_intent("Far", None, timetable, origin="odenplan")
    assert (intent["stop"], intent["destination"]) == ("Odenplan", "Far")
    assert parse_intent("Far", None, timetable, origin="")["destination"] == "Far"
    manual = search(feeds, intent, 59.3439, 18.0491, now)
    automatic = search(feeds, dict(intent, automatic=True), 59.3439, 18.0491, now)
    assert manual["rows"][0]["walk"] == 0
    assert automatic["rows"][0]["walk"] > 0
    assert automatic["rows"][0]["target_name"] == "Far"
    assert suggested_lines(feeds, 59.4, 18.1, now, "odenplan") == [
        {"line": "4", "mode": "bus"}
    ]
    assert not suggested_lines(feeds, 59.4, 18.1, now, "Odenplan", True)


def test_sweden3_train_with_stop_headsign(gtfs):
    gtfs.update(
        agency="agency_id,agency_name\nb,185",
        routes="route_id,agency_id,route_type,route_short_name,route_long_name\nr,b,106,40,SL",
        trips="route_id,service_id,trip_id,trip_headsign\nr,01,001,",
        stop_times="trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign\n"
        "001,24:04:00,24:05:00,1,1,Uppsala\n001,24:10:00,24:11:00,2,4,",
    )
    timetable = make_timetable(gtfs)
    assert timetable.trips[("20261215", "001")] == ("40", "train", "Uppsala")
    assert timetable.destinations == {"Uppsala"}


@pytest.mark.parametrize(
    "text,mode",
    [
        ("Buss 4", "bus"),
        ("T-bana 17", "metro"),
        ("Pendeltåg 40", "train"),
        ("Spårvagn 7", "tram"),
        ("Färja 82", "ferry"),
    ],
)
def test_swedish_transport_modes(text, mode):
    assert parse_intent(text, None)["mode"] == mode


def test_overnight_and_directions(timetable):
    now = origin(date(2026, 12, 16))
    feeds = SimpleNamespace(table=timetable, engine=Engine(), sl=list)

    def ask(text):
        return search(feeds, parse_intent(text, None, timetable), 59.3429, 18.0491, now)

    assert ask("När går fyran?")["choose"]
    assert ask("När går fyran?")["message"] == "Åt vilket håll vill du åka?"
    assert ask("Buss 4 mot Radiohuset")["message"] == "Nästa avgångar"
    assert ask("buss från Odenplan")["message"] == "Avgångar från Odenplan"
    assert ask("hej")["message"] == "Vilken linje eller destination söker du?"
    row = ask("bus four towards Radiohuset")["rows"][0]
    assert (row["dep"], row["expected"], row["trip_id"]) == (now + 300, None, "001")
    assert not ask("train 4")["rows"]
    assert not ask("4 from Far")["rows"]
    assert not ask("4 towards Stockholm")["rows"]
    assert len(timetable.snapshot(feeds.engine, now + 420)["vehicles"]) == 2


def test_suggestions_require_reachable_pickup_stops(timetable):
    now = origin(date(2026, 12, 16))
    feeds = SimpleNamespace(table=timetable, engine=Engine(), sl=list)
    bus = {"line": "4", "mode": "bus"}
    assert suggested_lines(feeds, 59.3429, 18.0491, now) == [bus]
    assert suggested_lines(feeds, 59.3429, 18.0491, now + 361) == []
    assert suggested_lines(feeds, 59.3529, 18.0491, now) == []
    assert suggested_lines(feeds, 59.4, 18.1, now) == []
    result = search(feeds, parse_intent("Buss 4", None), 59.4, 18.1, now)
    assert not result["rows"] and "linje 4 inom 2 km" in result["message"]


def test_suggestions_prefer_different_modes(timetable):
    now = origin(date(2026, 12, 16))
    routes = [
        ("bus", "4"),
        ("bus", "5"),
        ("bus", "6"),
        ("metro", "17"),
        ("train", "40"),
    ]
    calls = [
        timetable.rows.with_columns(
            mode=pl.lit(mode), line=pl.lit(line), dep=pl.col("dep") + i
        )
        for i, (mode, line) in enumerate(routes)
    ]
    feeds = SimpleNamespace(
        table=SimpleNamespace(rows=pl.concat(calls), stop_names=["Odenplan"]),
        engine=Engine(),
    )
    options = suggested_lines(feeds, 59.3429, 18.0491, now)
    assert [item["line"] for item in options] == ["4", "17", "40", "5", "6"]
    services = suggested_lines(feeds, 59.3429, 18.0491, now, "Odenplan")
    assert [(s["mode"], s["line"]) for s in services] == routes


def test_search_returns_every_departure(timetable):
    now = origin(date(2026, 12, 16))
    table = copy.copy(timetable)
    table.rows = pl.concat(
        timetable.rows.with_columns(
            trip_id=pl.col("trip_id") + f"-{i}", line=pl.lit(str(i))
        )
        for i in range(1, 11)
    )
    feeds = SimpleNamespace(table=table, engine=Engine(), sl=list)
    intent = parse_intent("Far", None, table, origin="Odenplan")
    rows = search(feeds, intent, 59.3429, 18.0491, now)["rows"]
    assert {r["line"] for r in rows} == {str(i) for i in range(1, 11)}


def test_late_departure_and_cancellation(timetable):
    now = origin(date(2026, 12, 16)) + 370
    feed = pb.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    feed.header.timestamp = now
    t = feed.entity.add(id="late").trip_update
    t.trip.trip_id = "001"
    t.trip.start_date = "20261215"
    u = t.stop_time_update.add(stop_sequence=1)
    u.departure.delay = 120
    u.arrival.delay = 30
    c = feed.entity.add(id="cancel").trip_update
    c.trip.trip_id = "002"
    c.trip.schedule_relationship = pb.TripDescriptor.CANCELED
    engine = Engine()
    engine.ingest("updates", feed.SerializeToString(), now)
    result = search(
        SimpleNamespace(table=timetable, engine=engine),
        parse_intent("4", None),
        59.3429,
        18.0491,
        now,
    )
    assert len(result["rows"]) == 1
    assert result["rows"][0]["expected"] == now + 50
    feeds = SimpleNamespace(table=timetable, engine=engine)
    assert suggested_lines(feeds, 59.3429, 18.0491, now) == [
        {"line": "4", "mode": "bus"}
    ]


def connection_search(events=(), extra=(), dest="Medborgarplatsen", clock=1000):
    trips = [
        ("red", "14", "Liljeholmen", 1100, "Slussen", 1500),
        ("green", "17", "Slussen", 1650, "Medborgarplatsen", 1710),
        ("later", "19", "Slussen", 1900, "Medborgarplatsen", 1960),
        *extra,
    ]
    rows = []
    for trip, line, start, dep, end, arr in trips:
        for seq, (name, stamp) in enumerate(((start, dep), (end, arr)), 1):
            rows.append(
                dict(
                    service_date="20261216",
                    trip_id=trip,
                    line=line,
                    mode="metro",
                    destination=end,
                    stop_id=name + line,
                    stop_name=name,
                    seq=seq,
                    arr=stamp,
                    dep=stamp,
                    lat=59.31,
                    lon=18.02,
                    pickup=seq == 1,
                )
            )
    table = SimpleNamespace(
        rows=pl.DataFrame(rows), stop_names={r["stop_name"] for r in rows}
    )
    engine = Engine()
    feed = pb.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    feed.header.timestamp = 1000
    for trip, seq, kind, stamp in events:
        update = feed.entity.add(id=trip).trip_update
        update.trip.trip_id = trip
        update.trip.start_date = "20261216"
        if kind == "cancel":
            update.trip.schedule_relationship = pb.TripDescriptor.CANCELED
        else:
            event = update.stop_time_update.add(stop_sequence=seq)
            if kind == "skip":
                event.schedule_relationship = pb.TripUpdate.StopTimeUpdate.SKIPPED
            else:
                getattr(event, kind).time = stamp
    engine.ingest("updates", feed.SerializeToString(), clock)
    intent = dict(line="", mode="", destination=dest, stop="Liljeholmen")
    return search(
        SimpleNamespace(table=table, engine=engine, sl=list),
        intent,
        59.31,
        18.02,
        clock,
    )


def test_transfer_predictions_recheck_both_sides_of_change():
    journey = connection_search()
    assert journey["changes"] == 1
    assert [r["trip_id"] for r in journey["rows"]] == ["red", "green"]
    late = ("red", 2, "arrival", 1580)
    missed = connection_search([late])["rows"]
    assert missed[0]["arrival"] == 1580 and missed[1]["trip_id"] == "later"
    saved = connection_search([late, ("green", 1, "departure", 1700)])["rows"]
    assert saved[1]["leaves"] == 1700 and saved[1]["arrival"] == 1760
    assert (
        connection_search([("green", 2, "arrival", 2000)])["rows"][1]["trip_id"]
        == "later"
    )
    assert (
        connection_search([("green", 1, "cancel", 0)])["rows"][1]["trip_id"] == "later"
    )
    assert not connection_search([("red", 2, "skip", 0)])["rows"]
    assert not connection_search([("red", 1, "departure", 990)])["rows"]
    assert not connection_search([("red", 2, "arrival", 1800)])["rows"]


def test_two_changes_and_delayed_direct_alternative():
    third = ("last", "18", "Medborgarplatsen", 2100, "Farsta", 2700)
    result = connection_search(extra=[third], dest="Farsta")
    assert result["changes"] == 2
    assert [leg["line"] for leg in result["rows"]] == ["14", "17", "18"]
    direct = ("direct", "13", "Liljeholmen", 1150, "Medborgarplatsen", 1790)
    assert connection_search(extra=[direct])["rows"][0]["trip_id"] == "direct"
    delayed = connection_search([("direct", 2, "arrival", 2000)], extra=[direct])
    assert delayed["changes"] == 1


def test_calendar_exception_and_dst():
    cal = pl.DataFrame(
        {
            "service_id": ["a"],
            "sunday": ["1"],
            "saturday": ["0"],
            "monday": ["0"],
            "tuesday": ["0"],
            "start_date": ["20260101"],
            "end_date": ["20261231"],
        }
    )
    exceptions = pl.DataFrame(
        {
            "service_id": ["a", "b"],
            "date": ["20260329"] * 2,
            "exception_type": ["2", "1"],
        }
    )
    result = active_days(cal, exceptions, date(2026, 3, 29))
    assert result["service_id"].to_list() == ["b"]
    assert origin(date(2026, 3, 29)) - origin(date(2026, 3, 28)) == 23 * 3600
    assert origin(date(2026, 10, 25)) - origin(date(2026, 10, 24)) == 25 * 3600


def test_archive_budget_is_independent_of_active_viewers():
    now = 1800000000
    state = {}
    assert reserve(state, now, "regional_static")
    assert not reserve(state, now + 3600, "regional_static")
    assert reserve(state, now, "regional")
    assert not reserve(state, now + 179, "regional")
    assert reserve(state, now + 180, "regional")
    assert reserve(state, now + 100, "positions")
    assert state["credit"] == (BURST - 1) * 96
    assert reserve(state, now, "regional_positions")
    assert not reserve(state, now + 4, "regional_positions")
    assert reserve(state, now + 5, "regional_positions")
    state = {}
    for i in range(0, 31 * 86400, 5):
        reserve(state, now + i, "regional")
        reserve(state, now + i, "regional_positions")
    assert 29000 < state["attempts"] < 30000


def test_regional_train_markers_use_regional_ids(timetable):
    feeds = Feeds()
    feeds.table = timetable
    feeds.history.trips = {("20261215", "001"): ("40", "train", "Uppsala")}
    msg = pb.FeedMessage()
    msg.header.gtfs_realtime_version = "2.0"
    msg.header.timestamp = origin(date(2026, 12, 16)) + 10
    vehicle = msg.entity.add(id="train").vehicle
    vehicle.trip.trip_id = "001"
    vehicle.position.latitude = 59.34
    vehicle.position.longitude = 18.05
    feeds.history.engine.ingest(
        "positions", msg.SerializeToString(), msg.header.timestamp
    )
    now = msg.header.timestamp
    history = feeds.history
    history.days = {
        "20261215": pl.DataFrame(
            {
                "trip_id": ["001"] * 4,
                "actual": [now - 60, now - 480, now + 1, now - 20],
                "delay_seconds": [50, 70, 100, 170],
            }
        ),
    }
    history.refresh_delays(now)
    restored = timetable.snapshot(feeds.engine, now, history)["vehicles"][0]
    assert restored["delay_seconds"] == 170
    assert restored["delay_reported_at"] == now - 20
    history.refresh_delays(now + 421)
    assert not history.recent_delays
    assert (
        timetable.snapshot(feeds.engine, now, history)["vehicles"][0]["delay_seconds"]
        is None
    )
    history.refresh_delays(now)
    msg.ClearField("entity")
    update = msg.entity.add(id="trip").trip_update
    update.trip.trip_id = "001"
    update.trip.start_date = "20261215"
    for seq, offset, delay in [(1, -3, 5), (2, 1, 150), (3, 50, 330), (4, 600, -30)]:
        stop = update.stop_time_update.add(stop_sequence=seq)
        stop.departure.time = now + offset
        stop.departure.delay = delay
        if seq == 2:
            stop.schedule_relationship = pb.TripUpdate.StopTimeUpdate.SKIPPED
    engine = feeds.history.engine
    engine.ingest("updates", msg.SerializeToString(), now)
    snap = timetable.snapshot(feeds.engine, now, feeds.history)
    train = snap["vehicles"][0]
    assert snap["feed"] == "Regional"
    assert train["delay_seconds"] == 330
    assert "delay_reported_at" not in train
    assert engine.next_delay("001", "20261216", now) is None
    assert engine.next_delay("001", "20261215", now + 51) == -30
    assert engine.next_delay("001", "20261215", now + 421) is None
    msg.header.timestamp += 1
    update.trip.schedule_relationship = pb.TripDescriptor.CANCELED
    engine.ingest("updates", msg.SerializeToString(), now + 1)
    assert engine.next_delay("001", "20261215", now + 1) is None
    assert (train["line"], train["mode"], train["date"]) == ("40", "train", "20261215")


def test_engine_recorded_departures():
    feed = pb.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    feed.header.timestamp = 1000
    for tid in ["ok", "cancelled"]:
        u = feed.entity.add(id=tid).trip_update
        u.trip.trip_id = tid
        u.trip.start_date = "20261215"
        if tid == "cancelled":
            u.trip.schedule_relationship = pb.TripDescriptor.CANCELED
        for seq, stamp, uncertainty in [
            (1, 950, 0),
            (2, 960, None),
            (3, 970, 5),
            (4, 1100, 0),
            (5, 980, 0),
        ]:
            s = u.stop_time_update.add(stop_sequence=seq)
            s.departure.time = stamp
            if uncertainty is not None:
                s.departure.uncertainty = uncertainty
            if seq == 5:
                s.schedule_relationship = pb.TripUpdate.StopTimeUpdate.SKIPPED
    engine = Engine()
    engine.ingest("updates", feed.SerializeToString(), 1001)
    assert engine.reported_departures() == [("20261215", "ok", 1, 950)]


def test_replay_summary_and_trip(timetable):
    day = "20261215"
    now = origin(date(2026, 12, 16))
    scheduled_rows = scheduled(timetable.rows, day)
    reports = [
        (day, "001", 1, now + 320),
        (day, "001", 1, now + 290),
        (day, "002", 1, now + 481),
        ("20261216", "001", 1, now + 500),
        (day, "001", 4, now + 700),
    ]
    changed = apply_reports(scheduled_rows, reports)
    assert changed.height == 3
    frame = scheduled_rows.update(changed, on=PRIMARY)
    assert not apply_reports(frame, reports).height
    assert replay(frame, "routes", "", "", "", now)["routes"] == [
        {"line": "4", "mode": "bus"}
    ]
    trips = replay(frame, "trips", "4", "bus", "", now)["rows"]
    assert [r["trip_id"] for r in trips] == ["001", "002"]
    trip = replay(frame, "journey", "4", "bus", "002", now)["rows"]
    assert [r["seq"] for r in trip] == [1, 4]
    assert [r["actual"] for r in trip] == [now + 481, None]
    other = scheduled_rows.with_columns(
        pl.lit("5").alias("line"),
        pl.lit("train").alias("mode"),
        ("train" + pl.col("trip_id")).alias("trip_id"),
    )
    other = other.update(
        apply_reports(other, [(day, "train001", 1, now + 550)]), on=PRIMARY
    )
    frame = pl.concat([frame, other])
    all_stops = replay(frame, "stations", "", "", "", now + 1000)["rows"]
    assert len(all_stops) == 1
    assert all_stops[0]["scheduled"] == 4 and all_stops[0]["reported"] == 3
    assert all_stops[0]["maximum"] == 250 and all_stops[0]["median"] == 121
    assert all_stops[0]["delay_counts"] == [1, 0, 1, 1, 0, 0]
    bus = replay(frame, "stations", "4", "bus", "", now + 1000)["rows"][0]
    assert bus["median"] == 55.5 and bus["maximum"] == 121
    assert bus["delay_counts"] == [1, 0, 1, 0, 0, 0]
    missing = replay(scheduled_rows, "stations", "", "", "", now + 1000)["rows"][0]
    assert (
        missing["reported"] == 0
        and missing["median"] is None
        and missing["maximum"] is None
    )
    assert not replay(scheduled_rows, "stations", "", "", "", now)["rows"]
    assert missing["delay_counts"] == [0] * 6


@pytest.mark.parametrize("version", [REGIONAL_VERSION, SWEDEN_VERSION])
def test_liquid_layout_and_daily_materialization(version):
    project = Mock()
    create = project.get_feature_store.return_value.get_or_create_feature_group
    group = create.return_value
    group.partition_key = []
    group.clustered_by = ["service_date", "line"]
    assert departure_group(project, version) is group
    options = create.call_args.kwargs
    assert options["clustered_by"] == ["service_date", "line"]
    assert "partition_key" not in options and "features" not in options
    assert options["time_travel_format"] == "DELTA"
    assert options["stream"] and options["online_enabled"] and options["ttl_enabled"]
    assert options["ttl"].total_seconds() == 86400
    assert options["offline_backfill_every_hr"] == "0 15 3 ? * * *"
    group.partition_key = ["service_date"]
    with pytest.raises(ValueError, match="Unexpected Delta layout"):
        departure_group(project, version)


def test_stream_keeps_event_time_across_report_updates(timetable):
    day = "20261215"
    schedule = scheduled(timetable.rows, day)
    group = Mock()
    write_departures(group, schedule)
    write_departures(group, apply_reports(schedule, [(day, "001", 1, 123)]))
    first, second = group.insert.call_args_list
    for call in (first, second):
        assert call.kwargs["write_options"]["start_offline_materialization"] is False
        assert "storage" not in call.kwargs
        rows = call.args[0]
        assert rows.columns == list(SCHEMA)
        assert rows.schema == SCHEMA
        assert rows["departure_time"].dt.epoch("s").equals(rows["dep"])
    assert second.args[0]["actual"].to_list() == [123]


def test_rolling_summary_excludes_expired_and_future_calls():
    now = 1_800_000_000
    cutoff = now - int(TTL.total_seconds())
    frame = pl.DataFrame(
        {
            "dep": [cutoff, cutoff + 1, now - 60, now, now + 1],
            "delay_seconds": [900, 50, None, 70, 1200],
            "line": ["1", "1", "1", "2", "2"],
        }
    ).with_columns(
        stop_id=pl.lit("test"),
        stop_name=pl.lit("Odenplan"),
        mode=pl.lit("metro"),
        lat=59.34,
        lon=18.05,
    )
    stats = replay(frame, "stations", "", "", "", now)["rows"][0]
    assert (stats["scheduled"], stats["reported"]) == (3, 2)
    assert (stats["median"], stats["maximum"]) == (60, 70)
    assert stats["delay_counts"] == [0, 1, 1, 0, 0, 0]
    line = replay(frame, "stations", "1", "metro", "", now)["rows"][0]
    assert (line["scheduled"], line["maximum"]) == (2, 50)


def test_station_delay_boundaries():
    delays = [-10, 0, 1, 59, 60, 119, 120, 239, 240, 359, 360, 599, 600, 601, None]
    frame = pl.DataFrame({"delay_seconds": delays}).with_columns(
        stop_id=pl.lit("a"),
        stop_name=pl.lit("Odenplan"),
        lat=59.34,
        lon=18.05,
        pickup=True,
        dep=1000,
        actual=1000 + pl.col("delay_seconds"),
    )
    station = replay(frame, "stations", "", "", "", 2000)["rows"][0]
    assert station["delay_counts"] == [2, 2, 4, 2, 2, 2]
    assert sum(station["delay_counts"]) == station["reported"] == len(delays) - 1


def test_stop_popup_separates_modes_and_distant_namesakes():
    frame = pl.DataFrame(
        {
            "stop_name": ["City"] * 5 + ["Other"],
            "stop_id": ["a", "a", "b", "b", "c", "d"],
            "lat": [59.3, 59.3, 59.7, 59.7, 59.3, 59.3],
            "mode": ["bus", "metro", "bus", "bus", "train", "tram"],
            "line": ["4", "4", "10", "10", "7", "3"],
            "delay_seconds": [30, 600, 0, None, 10, 0],
            "pickup": [True, True, True, True, False, True],
        }
    ).with_columns(dep=1000, lon=18.0)
    rows = replay(frame, "stations", "", "", "", 2000, "City")["rows"]
    near, far = sorted(rows, key=lambda row: row["lat"])
    assert near["median"] == 315
    lines = {(row["mode"], row["line"]): row for row in near["lines"]}
    assert set(lines) == {("bus", "4"), ("metro", "4")}
    assert lines["bus", "4"]["delay_counts"] == [0, 1, 0, 0, 0, 0]
    assert lines["metro", "4"]["maximum"] == 600
    assert far["lines"][0]["scheduled"] == 2 and far["lines"][0]["reported"] == 1
    assert not replay(frame, "stations", "", "", "", 2000, "Unknown")["rows"]
    assert "lines" not in replay(frame, "stations", "", "", "", 2000)["rows"][0]


def test_gps_stops_after_last_map_view(monkeypatch):
    feeds = Feeds()
    feeds.table = SimpleNamespace(feed="Sweden 3", snapshot=lambda *args: {})
    feeds.history.regional = ("static", "realtime")
    feeds.history.trips = {("20261215", "001"): ("40", "train", "Uppsala")}
    requests = []
    feeds.budget = SimpleNamespace(take=lambda kind: requests.append(kind))
    now = 9000
    monkeypatch.setattr("feeds.time.monotonic", lambda: now)
    feeds.map_data()
    now += 11
    feeds.poll()
    assert requests == ["regional_positions"]
    now += 5
    feeds.poll()
    assert requests == ["regional_positions"]
