import threading
import time
from contextlib import closing
from datetime import datetime, timedelta

import polars as pl
import pymysql
from timetable import PRIMARY

TTL = timedelta(hours=24)
MATERIALIZE = "0 15 3 ? * * *"
REGIONAL_VERSION = 5
SWEDEN_VERSION = 6
CLUSTER_COLUMNS = ["service_date", "line"]
SCHEMA = {
    "service_date": pl.String,
    "trip_id": pl.String,
    "seq": pl.Int32,
    "line": pl.String,
    "mode": pl.String,
    "destination": pl.String,
    "stop_id": pl.String,
    "stop_name": pl.String,
    "lat": pl.Float64,
    "lon": pl.Float64,
    "dep": pl.Int64,
    "pickup": pl.Boolean,
    "actual": pl.Int64,
    "delay_seconds": pl.Int64,
    "departure_time": pl.Datetime("us", "UTC"),
}


def departure_group(project, version):
    # Infer from the typed first batch. Explicit features trigger a delta-rs
    # empty-table write, but liquid clustering needs the Spark materializer.
    group = project.get_feature_store().get_or_create_feature_group(
        name="sl_departures",
        version=version,
        primary_key=PRIMARY,
        clustered_by=CLUSTER_COLUMNS,
        event_time="departure_time",
        time_travel_format="DELTA",
        online_enabled=True,
        ttl_enabled=True,
        ttl=TTL,
        stream=True,
        offline_backfill_every_hr=MATERIALIZE,
        statistics_config=False,
        description="SL departures and confirmed delays. Online for 24 hours and archived daily.",
    )
    if group.partition_key or group.clustered_by != CLUSTER_COLUMNS:
        raise ValueError(f"Unexpected Delta layout for sl_departures version {version}")
    return group


def write_departures(group, frame):
    # Keep both consumers of the stream, but let the daily job drain the offline side.
    rows = (
        frame.with_columns(
            pl.from_epoch("dep", time_unit="s")
            .dt.replace_time_zone("UTC")
            .alias("departure_time"),
        )
        .select(*SCHEMA)
        .cast(SCHEMA)
    )
    for batch in rows.iter_slices(100_000):
        group.insert(
            batch,
            write_options={
                "start_offline_materialization": False,
                "wait_for_online_ingestion": True,
            },
        )


class DepartureStore:
    def __init__(self, project, connect, version):
        self.project = project
        self.connect = dict(connect, read_timeout=60)
        self.group = departure_group(project, version)
        self.table = f"sl_departures_{int(version)}"
        self.summary = None
        self.chart = None
        self.chart_lock = threading.Lock()

    def read_online(self, columns, predicate, args):
        schema = {col: SCHEMA[col] for col in columns}
        sql = f"SELECT {','.join(columns)} FROM {self.table} WHERE {predicate}"
        frames = []
        with (
            pymysql.connect(**self.connect) as db,
            db.cursor(pymysql.cursors.SSCursor) as cur,
        ):
            cur.execute(sql, args)
            while rows := cur.fetchmany(25000):
                frames.append(pl.DataFrame(rows, schema=schema, orient="row"))
        return pl.concat(frames) if frames else pl.DataFrame(schema=schema)

    def online_day(self, day):
        columns = [c for c in SCHEMA if c != "departure_time"]
        return self.read_online(columns, "service_date=%s", (day,))

    def refresh_summary(self, now):
        calls = self.read_online(
            [
                "stop_id",
                "stop_name",
                "lat",
                "lon",
                "mode",
                "line",
                "destination",
                "dep",
                "delay_seconds",
            ],
            "pickup=1 AND dep > %s AND dep <= %s",
            (now - int(TTL.total_seconds()), now),
        )
        self.summary = now, calls

    def totals(self):
        with self.chart_lock:
            if self.chart and time.monotonic() - self.chart[0] < 900:
                return self.chart[1]
            trino = self.project.get_trino_api()
            schema = self.group.feature_store_name
            with closing(trino.connect(catalog="delta", schema=schema)) as conn:
                with closing(conn.cursor()) as cur:
                    cur.execute(f"""
                        SELECT service_date, count(delay_seconds),
                               count_if(delay_seconds > 0),
                               sum(greatest(delay_seconds, 0))
                        FROM {self.table}
                        WHERE pickup
                        GROUP BY service_date ORDER BY service_date
                    """)
                    rows = [
                        dict(
                            day=datetime.strptime(str(day), "%Y%m%d")
                            .date()
                            .isoformat(),
                            reported=reported,
                            delayed=delayed,
                            seconds=seconds,
                        )
                        for day, reported, delayed, seconds in cur.fetchall()
                    ]
            self.chart = time.monotonic(), rows
            return rows
