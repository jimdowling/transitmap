import threading
import time
from contextlib import closing
from datetime import datetime, timedelta

import polars as pl
import pymysql
from timetable import PRIMARY

TTL = timedelta(hours=72)
MATERIALIZE = "0 15 3 ? * * *"
SCHEMA = {
    "service_date": ("string", "varchar(8)", "Stockholm service day as YYYYMMDD"),
    "trip_id": ("string", "varchar(64)", "GTFS trip identifier"),
    "seq": ("int", None, "Stop sequence within the trip"),
    "line": ("string", "varchar(32)", "Public line number"),
    "mode": ("string", "varchar(16)", "Transport mode"),
    "destination": ("string", "varchar(255)", "Trip headsign"),
    "stop_id": ("string", "varchar(64)", "GTFS platform identifier"),
    "stop_name": ("string", "varchar(160)", "Public stop name"),
    "lat": ("double", None, "Platform latitude"),
    "lon": ("double", None, "Platform longitude"),
    "dep": ("bigint", None, "Scheduled departure in Unix seconds"),
    "pickup": ("boolean", None, "Passengers may board here"),
    "actual": ("bigint", None, "Confirmed departure in Unix seconds, if reported"),
    "delay_seconds": ("bigint", None, "Actual minus scheduled departure in seconds"),
    "departure_time": ("timestamp", None, "Scheduled departure in UTC for expiry"),
}


def departure_group(project, version=3):
    from hsfs.feature import Feature

    return project.get_feature_store().get_or_create_feature_group(
        name="sl_departures",
        version=version,
        primary_key=PRIMARY,
        partition_key=["service_date"],
        event_time="departure_time",
        time_travel_format="DELTA",
        online_enabled=True,
        ttl_enabled=True,
        ttl=TTL,
        stream=True,
        offline_backfill_every_hr=MATERIALIZE,
        statistics_config=False,
        description="SL departures and confirmed delays. Online for 72 hours and archived daily.",
        features=[
            Feature(name, dtype, online_type=online, description=description)
            for name, (dtype, online, description) in SCHEMA.items()
        ],
    )


def write_departures(group, frame):
    # Keep both consumers of the stream, but let the daily job drain the offline side.
    rows = frame.with_columns(
        pl.col("service_date").cast(pl.String),
        pl.from_epoch("dep", time_unit="s")
        .dt.replace_time_zone("UTC")
        .alias("departure_time"),
    ).select(*SCHEMA)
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
        types = {
            "string": pl.String,
            "int": pl.Int32,
            "bigint": pl.Int64,
            "double": pl.Float64,
            "boolean": pl.Boolean,
        }
        schema = {col: types[SCHEMA[col][0]] for col in columns}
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
