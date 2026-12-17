import shutil
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from zoneinfo import ZoneInfo

import polars as pl

TZ = ZoneInfo("Europe/Stockholm")
PRIMARY = ["service_date", "trip_id", "seq"]


def origin(day):
    # GTFS defines day zero as local noon minus 12 elapsed hours, including on DST days.
    return (
        int(datetime.combine(day, datetime.min.time(), TZ).replace(hour=12).timestamp())
        - 43200
    )


def active_days(calendar, exceptions, today):
    days = []
    for offset in range(-1, 3):
        day = today + timedelta(days=offset)
        key = day.strftime("%Y%m%d")
        valid = calendar.filter(
            (pl.col(day.strftime("%A").lower()) == "1")
            & (pl.col("start_date") <= key)
            & (pl.col("end_date") >= key)
        )
        services = set(valid["service_id"])
        for item in exceptions.filter(pl.col("date") == key).iter_rows(named=True):
            if item["exception_type"] == "1":
                services.add(item["service_id"])
            else:
                services.discard(item["service_id"])
        days.extend((s, key, origin(day)) for s in services)
    return pl.DataFrame(
        days,
        schema={"service_id": pl.String, "service_date": pl.String, "base": pl.Int64},
        orient="row",
    )


def seconds(column):
    parts = pl.col(column).str.split_exact(":", 2)
    h, m, s = [parts.struct[i].cast(pl.Int64) for i in range(3)]
    return h * 3600 + m * 60 + s


def mode(route):
    code = int(route)
    if code == 1 or 400 <= code < 500:
        return "metro"
    if code == 2 or 100 <= code < 200:
        return "train"
    if code == 0 or 900 <= code < 1000:
        return "tram"
    if code == 4 or 1000 <= code < 1100:
        return "ferry"
    return "bus"


def parse(archive, today, source):
    with ZipFile(archive) as z, TemporaryDirectory() as tmp:

        def table(name):
            with z.open(name + ".txt") as f:
                return pl.read_csv(f, infer_schema=False)

        calendar = (
            table("calendar")
            if "calendar.txt" in z.namelist()
            else pl.DataFrame(
                schema={
                    n: pl.String
                    for n in [
                        "service_id",
                        "start_date",
                        "end_date",
                        "monday",
                        "tuesday",
                        "wednesday",
                        "thursday",
                        "friday",
                        "saturday",
                        "sunday",
                    ]
                }
            )
        )
        exceptions = (
            table("calendar_dates")
            if "calendar_dates.txt" in z.namelist()
            else pl.DataFrame(
                schema={n: pl.String for n in ("service_id", "date", "exception_type")}
            )
        )
        days = active_days(calendar, exceptions, today)
        agencies = table("agency").filter(
            pl.col("agency_name").str.contains(
                "(?i)storstockholms lokaltrafik|^SL$|^SL "
            )
        )
        routes = table("routes")
        sl = pl.col("agency_id").is_in(agencies["agency_id"].to_list())
        # Sweden 3 identifies commuter trains by route_long_name under a separate agency.
        if "route_long_name" in routes.columns:
            sl |= pl.col("route_long_name") == "SL"
        routes = routes.filter(sl).select(
            "route_id",
            pl.col("route_short_name").alias("line"),
            pl.col("route_type")
            .map_elements(mode, return_dtype=pl.String)
            .alias("mode"),
        )
        trips = table("trips").join(routes, on="route_id").join(days, on="service_id")
        if "direction_id" not in trips.columns:
            trips = trips.with_columns(pl.lit("").alias("direction_id"))
        trips = trips.select(
            "trip_id",
            "base",
            "service_date",
            "line",
            "mode",
            "direction_id",
            pl.col("trip_headsign").fill_null("").alias("destination"),
        )
        if not trips.height:
            raise ValueError("No current SL services")
        stops = table("stops").select(
            "stop_id",
            "stop_name",
            pl.col("stop_lat").cast(pl.Float64).alias("lat"),
            pl.col("stop_lon").cast(pl.Float64).alias("lon"),
        )
        path = Path(tmp) / "times.csv"
        with z.open("stop_times.txt") as f, path.open("wb") as target:
            shutil.copyfileobj(f, target, 1024 * 1024)
        times = pl.scan_csv(path, infer_schema=False)
        columns = times.collect_schema().names()
        if "pickup_type" not in columns:
            times = times.with_columns(pl.lit("0").alias("pickup_type"))
        if "stop_headsign" not in columns:
            times = times.with_columns(
                pl.lit(None, dtype=pl.String).alias("stop_headsign")
            )
        times = times.select(
            "trip_id",
            "stop_id",
            "stop_sequence",
            "arrival_time",
            "departure_time",
            "pickup_type",
            "stop_headsign",
        )
        frame = (
            times.join(trips.lazy(), on="trip_id")
            .with_columns(
                (pl.col("base") + seconds("arrival_time")).alias("arr"),
                (pl.col("base") + seconds("departure_time")).alias("dep"),
            )
            .filter(
                (pl.col("dep") >= origin(today) - 10800)
                & (pl.col("dep") < origin(today + timedelta(days=2)) + 28800)
            )
            .join(stops.lazy(), on="stop_id")
            .select(
                "service_date",
                "trip_id",
                pl.col("stop_sequence").cast(pl.Int32).alias("seq"),
                "line",
                "mode",
                "destination",
                "stop_headsign",
                pl.col("direction_id").fill_null("").alias("direction"),
                "stop_id",
                "stop_name",
                "lat",
                "lon",
                "arr",
                "dep",
                (pl.col("pickup_type").fill_null("0") != "1").alias("pickup"),
                pl.lit(source).alias("feed"),
                pl.lit(today.isoformat()).alias("loaded"),
            )
            .collect(engine="streaming")
        )
        if (
            not frame.height
            or frame["dep"].max() < origin(today + timedelta(days=1))
            or frame.select(PRIMARY).is_duplicated().any()
        ):
            raise ValueError("Incomplete or duplicate timetable")
        if (frame["destination"] == "").any():
            frame = frame.sort(PRIMARY).with_columns(
                pl.when(pl.col("destination") == "")
                .then(
                    pl.coalesce(
                        pl.col("stop_headsign").drop_nulls().first().over(PRIMARY[:2]),
                        pl.col("stop_name").last().over(PRIMARY[:2]),
                    )
                )
                .otherwise(pl.col("destination"))
                .alias("destination")
            )
        return frame.drop("stop_headsign")


def feature_group(project):
    return project.get_feature_store().get_or_create_feature_group(
        name="sl_timetable",
        version=1,
        primary_key=PRIMARY,
        time_travel_format="DELTA",
        online_enabled=False,
        stream=False,
        statistics_config=False,
        description="SL departures and stops by local service date. Arrival and departure are Unix seconds.",
    )


class Timetable:
    def __init__(self, frame):
        self.feed = frame["feed"][0]
        self.loaded = frame["loaded"][0]
        self.rows = frame.drop("feed", "loaded").sort(PRIMARY)
        self.stops = self.rows.select("stop_id", "stop_name", "lat", "lon").unique(
            "stop_id"
        )
        self.stop_names = sorted(self.stops["stop_name"].unique())
        self.boarding_stops = (
            self.rows.lazy()
            .filter(pl.col("pickup"))
            .select("stop_name", "lat", "lon")
            .unique()
            .sort("stop_name", "lat", "lon")
            .collect()
            .rows()
        )
        self.rail_stops = (
            self.rows.lazy()
            .filter(pl.col("pickup") & pl.col("mode").is_in(["metro", "train"]))
            .select("stop_name", "lat", "lon")
            .unique()
            .sort("stop_name", "lat", "lon")
            .collect()
            .rows()
        )
        self.stop_list = "|".join(self.stop_names)
        self.trips = {
            (r[0], r[1]): r[2:]
            for r in self.rows.select(
                "service_date", "trip_id", "line", "mode", "destination"
            )
            .unique()
            .iter_rows()
        }
        self.destinations = set(self.rows["destination"].unique())
        self.segments = (
            self.rows.select(
                "service_date",
                "trip_id",
                "dep",
                "lat",
                "lon",
                pl.col("arr").shift(-1).alias("end"),
                pl.col("lat").shift(-1).alias("to_lat"),
                pl.col("lon").shift(-1).alias("to_lon"),
                (
                    (pl.col("trip_id") == pl.col("trip_id").shift(-1))
                    & (pl.col("service_date") == pl.col("service_date").shift(-1))
                ).alias("same"),
            )
            .filter(pl.col("same"))
            .drop("same")
        )

    def snapshot(self, engine, now, history=None):
        import json

        regional = bool(history and history.trips)
        gps = history.engine if regional else engine
        trips = history.trips if regional else self.trips
        live = json.loads(gps.vehicles(now))
        vehicles = []
        if live:
            for v in live:
                if not v["date"]:
                    for offset in (0, -1):
                        day = (
                            datetime.fromtimestamp(now, TZ).date()
                            + timedelta(days=offset)
                        ).strftime("%Y%m%d")
                        if (day, v["trip"]) in trips:
                            v["date"] = day
                            break
                meta = trips.get((v["date"], v["trip"]), ("?", "other", ""))
                delay = gps.next_delay(v["trip"], v["date"], now)
                if delay is None and history and (regional or not history.regional):
                    report = history.recent_delays.get((v["date"], v["trip"]))
                    if report and 0 <= now - report[0] < 420:
                        v["delay_reported_at"], delay = report
                vehicles.append(
                    dict(
                        v,
                        line=meta[0],
                        mode=meta[1],
                        destination=meta[2],
                        regional=regional,
                        delay_seconds=delay,
                    )
                )
        else:
            active = self.segments.filter(
                (pl.col("dep") <= now) & (pl.col("end") > now)
            )
            for day, trip, start, lat, lon, end, y, x in active.iter_rows():
                f = (now - start) / (end - start)
                line, kind, dest = self.trips[(day, trip)]
                if not engine.departure(trip, day, 0, "", start, now)[0]:
                    continue
                vehicles.append(
                    {
                        "id": day + trip,
                        "trip": trip,
                        "date": day,
                        "line": line,
                        "mode": kind,
                        "destination": dest,
                        "delay_seconds": engine.next_delay(trip, day, now),
                        "lat": lat + (y - lat) * f,
                        "lon": lon + (x - lon) * f,
                    }
                )
        return {
            "vehicles": vehicles,
            "live": bool(live),
            "timestamp": now,
            "positions": gps.position_time,
            "updates": gps.update_time,
            "timetable": self.loaded,
            "feed": "Regional" if regional and live else self.feed,
        }
