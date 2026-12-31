"""Actual departure times of commuter trains, from Trafikverket's open API.

The GTFS feeds hold the commuter train timetable but no reports.
"""

import math
import re
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from typing import NamedTuple
from xml.sax.saxutils import quoteattr

import polars as pl
import requests

URL = "https://api.trafikinfo.trafikverket.se/v2/data.json"
SECRET = "trafikverket_api_key"
REACH = 1000  # Meters between a timetable platform and Trafikverket's station point.
KEEP = timedelta(days=2)
FIELDS = (
    "ActivityId",
    "LocationSignature",
    "AdvertisedTimeAtLocation",
    "TimeAtLocation",
    "TimeAtLocationWithSeconds",
    "ProductInformation",
    "ToLocation",
    "Canceled",
    "Deleted",
    "ModifiedTime",
)


class Report(NamedTuple):
    station: str
    line: str
    due: int
    ends: frozenset
    actual: int


def epoch(text):
    return int(datetime.fromisoformat(text).timestamp())


def parse_report(row):
    actual = row.get("TimeAtLocationWithSeconds") or row.get("TimeAtLocation")
    lines = [
        p["Description"]
        for p in row.get("ProductInformation", [])
        if re.fullmatch(r"\d+X?", p.get("Description", ""))
    ]
    if not actual or not lines or row.get("Canceled") or row.get("Deleted"):
        return None
    return Report(
        row["LocationSignature"],
        lines[0].rstrip("X"),
        epoch(row["AdvertisedTimeAtLocation"]),
        frozenset(p["LocationName"] for p in row.get("ToLocation", [])),
        epoch(actual),
    )


def nearest(lat, lon, stations):
    best, reach = None, REACH
    for name, (y, x) in stations.items():
        distance = math.hypot(
            (y - lat) * 111200, (x - lon) * 111200 * math.cos(math.radians(lat))
        )
        if distance < reach:
            best, reach = name, distance
    return best


def match(frame, reports, stations):
    """Return (service_date, trip_id, seq, actual) for each report of a timetable call."""
    index = defaultdict(list)
    served = set()
    for r in reports:
        index[r.station, r.due, r.line].append(r)
        served.update((r.station, *r.ends))
    # Leave out stations without commuter trains: they can be closer to a platform.
    served = {name: stations[name] for name in served if name in stations}
    calls = frame.filter(pl.col("mode") == "train").sort("trip_id", "seq")
    names = {
        (lat, lon): nearest(lat, lon, served)
        for lat, lon in calls.select("lat", "lon").unique().iter_rows()
    }
    # A headsign is no station name, and a trip can be cut off where the timetable
    # ends: take the station where most trips with that headsign end.
    last = defaultdict(Counter)
    for headsign, lat, lon in (
        calls.group_by("service_date", "trip_id")
        .agg(pl.col("destination", "lat", "lon").last())
        .select("destination", "lat", "lon")
        .iter_rows()
    ):
        last[headsign][names[lat, lon]] += 1
    ends = {headsign: found.most_common(1)[0][0] for headsign, found in last.items()}
    rows = []
    for day, trip, seq, line, headsign, lat, lon, dep in (
        calls.filter(pl.col("pickup"))
        .select(
            "service_date", "trip_id", "seq", "line", "destination", "lat", "lon", "dep"
        )
        .iter_rows()
    ):
        found = index.get((names[lat, lon], dep, line.rstrip("X")), [])
        hits = [r for r in found if ends[headsign] in r.ends]
        if len(hits) == 1:
            rows.append((day, trip, seq, hits[0].actual))
            # A train can be saved under two trip ids. Count its departure once.
            found.remove(hits[0])
    return rows


class TrainReports:
    def __init__(self, key, post=requests.post):
        self.key = key
        self.post = post
        self.stations = {}
        self.reports = {}
        self.modified = None

    def ask(self, kind, attributes, conditions="", fields=()):
        include = "".join(f"<INCLUDE>{name}</INCLUDE>" for name in fields)
        query = (
            f"<REQUEST><LOGIN authenticationkey={quoteattr(self.key)}/>"
            f'<QUERY objecttype="{kind}" {attributes}>'
            f"<FILTER>{conditions}</FILTER>{include}</QUERY></REQUEST>"
        )
        answer = self.post(
            URL, data=query.encode(), headers={"Content-Type": "text/xml"}, timeout=60
        )
        if answer.status_code != 200:
            raise RuntimeError(f"Trafikverket answered {answer.status_code}")
        return answer.json()["RESPONSE"]["RESULT"][0].get(kind, [])

    def load_stations(self):
        for row in self.ask(
            "TrainStation",
            'namespace="rail.infrastructure" schemaversion="1.5" limit="10000"',
            fields=("LocationSignature", "Geometry.WGS84"),
        ):
            point = re.match(
                r"POINT \(([\d.]+) ([\d.]+)", row.get("Geometry", {}).get("WGS84", "")
            )
            if point:
                self.stations[row["LocationSignature"]] = (
                    float(point[2]),
                    float(point[1]),
                )

    def departures(self, condition):
        return self.ask(
            "TrainAnnouncement",
            'schemaversion="1.9" limit="50000"',
            '<AND><EQ name="ActivityType" value="Avgang"/>'
            '<EQ name="InformationOwner" value="SL"/>'
            '<EQ name="Advertised" value="true"/>'
            '<EXISTS name="TimeAtLocation" value="true"/>'
            f"{condition}</AND>",
            FIELDS,
        )

    def update(self, now):
        """Fetch what changed since the last call, or the last two days at first."""
        if not self.stations:
            self.load_stations()
        if self.modified is None:
            start = (now - KEEP).strftime("%Y-%m-%dT%H:%M:%S")
            condition = f'<GT name="AdvertisedTimeAtLocation" value="{start}"/>'
        else:
            # Overlap: rows are not published in the exact order of their time.
            since = self.modified - timedelta(minutes=2)
            condition = (
                f'<GT name="ModifiedTime" value="{since:%Y-%m-%dT%H:%M:%S}.000Z"/>'
            )
        self.add(self.departures(condition))
        oldest = int((now - KEEP).timestamp())
        self.reports = {k: r for k, r in self.reports.items() if r.due >= oldest}

    def add(self, rows):
        for row in rows:
            report = parse_report(row)
            if report:
                self.reports[row["ActivityId"]] = report
            else:
                self.reports.pop(row["ActivityId"], None)
            changed = datetime.fromisoformat(row["ModifiedTime"]).astimezone(UTC)
            self.modified = max(self.modified or changed, changed)

    def match(self, frame):
        return match(frame, self.reports.values(), self.stations)
