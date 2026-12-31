import logging
import tempfile
import threading
import time
from datetime import datetime, timedelta

import polars as pl
from departures import (
    REGIONAL_VERSION,
    SWEDEN_VERSION,
    TTL,
    DepartureStore,
    write_departures,
)
from event_engine import Engine
from timetable import PRIMARY, TZ, parse

LOG = logging.getLogger("uvicorn.error")
COLUMNS = [
    *PRIMARY,
    "line",
    "mode",
    "destination",
    "stop_id",
    "stop_name",
    "lat",
    "lon",
    "dep",
    "pickup",
]
# One departure of a commuter train, whatever its trip id.
TRAIN_CALL = ["stop_id", "line", "destination", "dep"]
REPORT = {
    "service_date": pl.String,
    "trip_id": pl.String,
    "seq": pl.Int32,
    "actual": pl.Int64,
}


def scheduled(rows, day):
    return rows.filter(pl.col("service_date") == day).select(
        *COLUMNS,
        pl.lit(None, dtype=pl.Int64).alias("actual"),
        pl.lit(None, dtype=pl.Int64).alias("delay_seconds"),
    )


def apply_reports(frame, reports):
    changes = pl.DataFrame(reports, schema=REPORT, orient="row").unique(
        PRIMARY, keep="last"
    )
    return (
        frame.join(changes, on=PRIMARY)
        .filter(pl.col("actual").ne_missing(pl.col("actual_right")))
        .with_columns(
            pl.col("actual_right").alias("actual"),
            (pl.col("actual_right") - pl.col("dep")).alias("delay_seconds"),
        )
        .drop("actual_right")
    )


def read_day(group, day):
    return (
        group.filter(group.service_date == day)
        .read(dataframe_type="polars")
        .with_columns(pl.col("service_date").cast(pl.String))
    )


def merge_day(store, day, rows):
    schedule = scheduled(rows, day)
    if schedule.is_empty():
        raise ValueError("No service day in timetable")
    if store.group.id is not None:
        saved = store.online_day(day)
        if saved.height:
            missing = schedule.join(saved, on=PRIMARY, how="anti")
            # Commuter trains get new trip ids in each daily timetable.
            renamed = missing.filter(pl.col("mode") == "train").join(
                saved.filter(pl.col("mode") == "train"), on=TRAIN_CALL, how="semi"
            )
            missing = missing.join(renamed, on=PRIMARY, how="anti")
            if missing.height:
                write_departures(store.group, missing)
                return pl.concat([saved, missing.select(saved.columns)])
            return saved
    write_departures(store.group, schedule)
    return schedule


class History:
    def __init__(self, fetch, base):
        self.store = None
        self.days = {}
        self.pending = {}
        self.lock = threading.Lock()
        self.io = threading.Lock()
        self.previous = None
        self.timetable_version = None
        self.last_write = 0
        self.regional = None
        self.trains = None
        self.trips = {}
        self.recent_delays = {}
        self.engine = Engine()
        self.fetch = fetch
        self.base = base

    def capture(self, engine):
        with self.lock:
            for day, trip, seq, actual in engine.reported_departures():
                self.pending[day, trip, seq] = actual

    def capture_trains(self):
        self.trains.update(datetime.now(TZ))
        # Unchanged times are left out when the reports are applied.
        for frame in list(self.days.values()):
            rows = self.trains.match(frame)
            with self.lock:
                self.pending.update({row[:3]: row[3] for row in rows})

    def refresh_delays(self, now):
        # A restarted app can reopen RonDB before the next permitted trip update.
        self.recent_delays = {
            (day, trip): (actual, delay)
            for day, frame in self.days.items()
            for trip, actual, delay in frame.lazy()
            .filter(pl.col("actual").is_between(now - 420, now, closed="right"))
            .select("trip_id", "actual", "delay_seconds")
            .sort("actual")
            .unique("trip_id", keep="last")
            .collect()
            .iter_rows()
        }

    def flush(self, project, table, budget):
        today = datetime.now(TZ).date()
        keys = [(today - timedelta(days=i)).strftime("%Y%m%d") for i in (0, 1)]
        with self.io:
            if self.store is None:
                self.store = DepartureStore(
                    project,
                    budget.connect,
                    REGIONAL_VERSION if self.regional else SWEDEN_VERSION,
                )
            if self.regional:
                self.load_regional_days(keys, today, budget)
                if not self.trips or self.timetable_version != keys[0]:
                    self.trips = {
                        (row[0], row[1]): row[2:]
                        for frame in self.days.values()
                        for row in frame.select(
                            "service_date", "trip_id", "line", "mode", "destination"
                        )
                        .unique()
                        .iter_rows()
                    }
                    self.timetable_version = keys[0]
            else:
                for day in keys:
                    if (
                        day not in self.days or self.timetable_version != table.loaded
                    ) and day in table.rows["service_date"]:
                        self.days[day] = merge_day(self.store, day, table.rows)
                self.timetable_version = table.loaded
            with self.lock:
                pending = self.pending.copy()
            for day in {key[0] for key in pending}:
                if day not in self.days:
                    continue
                batch = [(*k, v) for k, v in pending.items() if k[0] == day]
                changes = apply_reports(self.days[day], batch)
                if changes.height:
                    write_departures(self.store.group, changes)
                    self.days[day] = self.days[day].update(
                        changes.select(*PRIMARY, "actual", "delay_seconds"), on=PRIMARY
                    )
            with self.lock:
                for k, v in pending.items():
                    if self.pending.get(k) == v:
                        self.pending.pop(k)
            self.days = {k: v for k, v in self.days.items() if k in keys}
            self.last_write = int(time.time())
            self.refresh_delays(self.last_write)

    def load_regional_days(self, keys, today, budget):
        for day in keys:
            if day not in self.days and self.store.group.id is not None:
                saved = self.store.online_day(day)
                if saved.height:
                    self.days[day] = saved
        if keys[0] in self.days:
            return
        if not budget.take("regional_static"):
            raise RuntimeError("Regional timetable quota")
        with tempfile.TemporaryFile() as f:
            self.fetch(self.base + "gtfs/sl/sl.zip", self.regional[0], 1024**3, f)
            rows = parse(f, today, "Regional")
        for day in keys:
            if day not in self.days and day in rows["service_date"]:
                self.days[day] = merge_day(self.store, day, rows)

    def run(self, feeds):
        engine = self.engine
        while True:
            if feeds.table is None or (
                not self.regional and feeds.table.feed != "Sweden 3"
            ):
                time.sleep(3)
                continue
            start = time.monotonic()
            try:
                if self.regional and feeds.budget.take("regional"):
                    data = self.fetch(
                        self.base + "gtfs-rt/sl/TripUpdates.pb", self.regional[1]
                    )
                    engine.ingest("updates", data, int(time.time()))
                    self.capture(engine)
            except Exception as exc:  # noqa: BLE001
                LOG.warning("No regional trip reports (%s)", type(exc).__name__)
            if self.trains and self.days:
                try:
                    self.capture_trains()
                except Exception as exc:  # noqa: BLE001
                    LOG.warning("No commuter train reports (%s)", type(exc).__name__)
            try:
                self.flush(feeds.project, feeds.table, feeds.budget)
            except Exception as exc:  # noqa: BLE001
                LOG.error("Departure archive write failed (%s)", type(exc).__name__)
            if self.store and self.store.group.id:
                try:
                    self.store.refresh_summary(int(time.time()))
                except Exception as exc:
                    LOG.error("Online departures read failed (%s)", type(exc).__name__)
            period = 180 if self.regional else 100
            time.sleep(max(3, period - (time.monotonic() - start)))

    def get(self, day):
        cached = self.days.get(day)
        if cached is not None:
            return cached
        with self.io:
            if day in self.days:
                return self.days[day]
            if self.store is None or self.store.group.id is None:
                return None
            if self.previous is None or self.previous[0] != day:
                self.previous = (day, read_day(self.store.group, day))
            return self.previous[1]


def trains_once(frame):
    """Leave out the second copy of a train that was saved under two trip ids."""
    if not {"mode", *TRAIN_CALL} <= set(frame.columns):
        return frame
    train = pl.col("mode") == "train"
    order = [pl.col("delay_seconds").is_null()]
    if "trip_id" in frame.columns:
        order.append(pl.col("trip_id"))
    trains = frame.filter(train)
    if trains.is_empty():
        return frame
    trains = trains.sort(order).unique(TRAIN_CALL, keep="first", maintain_order=True)
    return pl.concat([frame.filter(~train), trains])


def routes(frame):
    return frame.select("mode", "line").unique().sort("mode", "line").to_dicts()


def journeys(frame):
    return (
        frame.sort("seq")
        .group_by("trip_id")
        .agg(
            pl.col("stop_name").first().alias("start"),
            pl.col("stop_name").last().alias("end"),
            pl.col("dep").first(),
            pl.col("actual").count().alias("reported"),
            pl.len().alias("stops"),
        )
        .sort("dep", "trip_id")
        .to_dicts()
    )


def delay_stats(calls, *keys):
    delay = pl.col("delay_seconds")
    return calls.group_by(*keys).agg(
        pl.len().alias("scheduled"),
        delay.count().alias("reported"),
        delay.median().alias("median"),
        delay.max().alias("maximum"),
        pl.concat_list(
            (delay <= 0).sum(),
            delay.is_between(1, 59).sum(),
            delay.is_between(60, 239).sum(),
            delay.is_between(240, 359).sum(),
            delay.is_between(360, 599).sum(),
            (delay >= 600).sum(),
        ).alias("delay_counts"),
    )


def stations(frame, now, stop_name=""):
    if stop_name:
        frame = frame.filter(pl.col("stop_name") == stop_name)
    calls = frame.filter(
        pl.col("dep").is_between(now - int(TTL.total_seconds()), now, closed="right")
    )
    if "pickup" in calls:
        calls = calls.filter(pl.col("pickup"))
    # SL platform ids differ across lines. Keep distant namesakes separate.
    points = calls.select("stop_id", "stop_name", "lat", "lon").unique("stop_id")
    same_site = (pl.col("lat").max() - pl.col("lat").min() < 0.005) & (
        pl.col("lon").max() - pl.col("lon").min() < 0.010
    )
    points = points.with_columns(
        pl.when(same_site.over("stop_name"))
        .then(pl.col("stop_name"))
        .otherwise(pl.col("stop_id"))
        .alias("station")
    )
    centers = points.group_by("station").agg(
        pl.col("lat").mean(), pl.col("lon").mean(), pl.col("stop_name").first()
    )
    columns = ["stop_id", "delay_seconds"]
    if stop_name:
        columns.extend(["mode", "line"])
    calls = calls.select(columns).join(
        points.select("stop_id", "station"), on="stop_id"
    )
    stats = delay_stats(calls, "station")
    if stop_name:
        lines = (
            delay_stats(calls, "station", "mode", "line")
            .group_by("station")
            .agg(pl.struct(pl.exclude("station")).alias("lines"))
        )
        stats = stats.join(lines, on="station")
    return (
        stats.join(centers, on="station").drop("station").sort("stop_name").to_dicts()
    )


def replay(frame, view, line, mode, trip, now, stop_name=""):
    if frame is None or frame.is_empty():
        return {"routes": [], "rows": []}
    if view == "routes":
        return {"routes": routes(frame), "rows": []}
    frame = trains_once(frame)
    if line:
        frame = frame.filter(pl.col("line") == line)
    if mode:
        frame = frame.filter(pl.col("mode") == mode)
    if view == "stations":
        rows = stations(frame, now, stop_name)
    elif view == "trips":
        rows = journeys(frame)
    else:
        rows = (
            frame.filter(pl.col("trip_id") == trip)
            .sort("seq")
            .select(*COLUMNS, "actual", "delay_seconds")
            .to_dicts()
        )
    return {"rows": rows}
