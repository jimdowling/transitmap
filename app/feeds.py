import json
import logging
import os
import re
import tempfile
import threading
import time
from datetime import datetime

import pymysql
import requests
from event_engine import Engine
from history import History
from timetable import TZ, Timetable, feature_group, parse
from trains import SECRET as TRAINS_SECRET
from trains import TrainReports

LOG = logging.getLogger("uvicorn.error")
BASE = "https://opendata.samtrafiken.se/"
SITES = "https://transport.integration.sl.se/v1/sites"
FEEDS = {"positions": "VehiclePositionsSweden.pb", "updates": "TripUpdatesSweden.pb"}
BURST = 1000
INTERVAL = {"positions": 5, "updates": 30}


def reserve(state, now, kind):
    if kind == "regional_static":
        if now < state.get(kind, 0) + 12 * 3600:
            return False
    elif kind in ("static", "fallback"):
        if now < state.get(kind, 0) + 23 * 3600:
            return False
    elif kind == "regional":
        if now < state.get(kind, 0) + 180:
            return False
    elif kind == "regional_positions":
        # Reserve at most 14,880 of the Regional key's monthly reads for history.
        # GPS has a separate allowance of 1,500 + 31 days / 210 seconds.
        elapsed = max(0, now - state.get(kind, now))
        credit = min(1500 * 210, state.get("gps_credit", 1500 * 210) + elapsed)
        if credit < 210 or now - state.get(kind, 0) < INTERVAL["positions"]:
            return False
        state["gps_credit"] = credit - 210
    else:
        # A full burst plus 31 days of refills allows at most 28,900 requests.
        elapsed = max(0, now - state.get("refill", now))
        credit = state.get("credit", BURST * 96)
        if "refill" in state and "capacity" not in state:
            credit += (BURST - 180) * 96
        credit = min(BURST * 96, credit + elapsed)
        interval = INTERVAL.get(kind, 2)
        if credit < 96 or now - state.get(kind, 0) < interval:
            return False
        state.update(credit=credit - 96, refill=now, capacity=BURST)
    state[kind] = now
    state["attempts"] = state.get("attempts", 0) + 1
    return True


class Budget:
    def __init__(self, project, secrets):
        env = os.environ
        app = project.get_app_api().get_app(env["HOPSWORKS_JOB_NAME"])
        self.table = app.create_table(
            "feed_budget", "id INT PRIMARY KEY, payload VARCHAR(1024)"
        )
        if not re.fullmatch(r"[a-zA-Z0-9_]+", self.table):
            raise ValueError("Invalid app table")
        self.connect = {
            "host": env["MYSQL_HOST"],
            "port": int(env["MYSQL_PORT"]),
            "user": env["MYSQL_USER"],
            "database": env["MYSQL_DB"],
            "password": secrets.get(env["MYSQL_PASSWORD_SECRET_NAME"]),
            "connect_timeout": 5,
            "read_timeout": 5,
            "write_timeout": 5,
        }
        with pymysql.connect(**self.connect) as db:
            with db.cursor() as c:
                c.execute(f"INSERT IGNORE INTO `{self.table}` VALUES (1,'{{}}')")
            db.commit()

    def take(self, kind):
        with pymysql.connect(**self.connect) as db:
            with db.cursor() as c:
                c.execute(
                    f"SELECT payload, UNIX_TIMESTAMP() FROM `{self.table}` WHERE id=1 FOR UPDATE"
                )
                payload, now = c.fetchone()
                state = json.loads(payload)
                if not reserve(state, int(now), kind):
                    return False
                c.execute(
                    f"UPDATE `{self.table}` SET payload=%s WHERE id=1",
                    (json.dumps(state),),
                )
            db.commit()
            return True


def fetch(url, key=None, limit=32 * 1024**2, output=None):
    with requests.get(
        url,
        params={"key": key} if key else None,
        stream=True,
        allow_redirects=False,
        timeout=(6, 45),
    ) as response:
        if response.status_code != 200:
            raise RuntimeError(f"Feed HTTP {response.status_code}")
        data = bytearray()
        for block in response.iter_content(256 * 1024):
            limit -= len(block)
            if limit < 0:
                raise ValueError("Feed exceeds size limit")
            if output is None:
                data.extend(block)
            else:
                output.write(block)
        return bytes(data)


class Feeds:
    def __init__(self):
        self.engine = Engine()
        self.table = None
        self.project = None
        self.active_until = 0
        self.budget = None
        self.rt = None
        self.static = None
        self.cache = {}
        self.lock = threading.Lock()
        self.status = "Opening timetable"
        self.history = History(fetch, BASE)
        self.last_fetch = {}
        self.map_lock = threading.Lock()
        self.snapshot = None

    def initialize(self):
        import hopsworks

        self.project = hopsworks.login()
        secrets = hopsworks.get_secrets_api()
        self.budget = Budget(self.project, secrets)
        regional = ("TRAFIKLAB_REGIONAL_STATIC_KEY", "TRAFIKLAB_REGIONAL_RT_KEY")
        if all(secrets.get_secret(name) for name in regional):
            self.history.regional = tuple(secrets.get(name) for name in regional)
        if secrets.get_secret(TRAINS_SECRET):
            self.history.trains = TrainReports(secrets.get(TRAINS_SECRET))
        fs = self.project.get_feature_store()
        group = fs.get_feature_group("sl_timetable", version=1)
        if group is not None:
            self.table = Timetable(group.read(dataframe_type="polars"))
            self.status = "Ready"

    def refresh(self):
        import hopsworks

        secrets = hopsworks.get_secrets_api()
        for key, attr in [
            ("TRAFIKLAB_GTFS_STATIC_KEY", "static"),
            ("TRAFIKLAB_GTFS_RT_KEY", "rt"),
        ]:
            setattr(self, attr, secrets.get(key) if secrets.get_secret(key) else None)
        day = datetime.now(TZ).date()
        use_sweden3 = bool(self.static and self.rt)
        if (
            self.table
            and not (use_sweden3 and self.table.feed != "Sweden 3")
            and (self.table.loaded == day.isoformat() or datetime.now(TZ).hour < 6)
        ):
            return
        if not self.budget.take("static" if use_sweden3 else "fallback"):
            if use_sweden3 and not self.table and self.budget.take("fallback"):
                use_sweden3 = False
            else:
                return
        source = "Sweden 3" if use_sweden3 else "Sverige 2"
        url = (
            BASE + "gtfs-sweden/sweden.zip"
            if use_sweden3
            else "https://api.resrobot.se/gtfs/sweden.zip"
        )
        self.status = "Downloading timetable"
        with tempfile.TemporaryFile() as f:
            fetch(url, self.static if use_sweden3 else None, 1024**3, f)
            self.status = "Indexing SL stops"
            frame = parse(f, day, source)
        self.status = "Saving timetable"
        table = Timetable(frame)
        feature_group(self.project).insert(frame, overwrite=True, wait=True)
        self.table = table
        self.status = "Ready"
        LOG.info("Loaded %d stop times from %s", frame.height, source)

    def poll(self):
        if not self.table:
            return
        national = self.table.feed == "Sweden 3" and self.rt
        regional = self.history.regional and self.history.trips
        now = time.monotonic()
        active = now <= self.active_until
        if not active and self.history.regional:
            return
        # When viewers leave, collect only trip reports for the departure archive.
        kinds = ["positions", "updates"] if active else ["updates"]
        if not regional and self.last_fetch.get("positions", 0) > self.last_fetch.get(
            "updates", 0
        ):
            kinds.reverse()
        for kind in kinds:
            interval = INTERVAL[kind] if active else 180
            if now - self.last_fetch.get(kind, -interval) < interval:
                continue
            if kind == "positions" and regional:
                if self.budget.take("regional_positions"):
                    self.last_fetch[kind] = now
                    buf = fetch(
                        BASE + "gtfs-rt/sl/VehiclePositions.pb",
                        self.history.regional[1],
                    )
                    self.history.engine.ingest(kind, buf, int(time.time()))
                continue
            if national and self.budget.take(kind):
                self.last_fetch[kind] = now
                buf = fetch(BASE + "gtfs-rt-sweden/sl/" + FEEDS[kind], self.rt)
                previous = self.engine.update_time
                self.engine.ingest(kind, buf, int(time.time()))
                if not self.history.regional and self.engine.update_time > previous:
                    self.history.capture(self.engine)
                break

    def map_data(self):
        with self.map_lock:
            self.active_until = time.monotonic() + 12
            now = int(time.time())
            if not self.snapshot or now - self.snapshot["timestamp"] >= 3:
                self.snapshot = self.table.snapshot(self.engine, now, self.history)
            return self.snapshot

    def start(self):
        def worker():
            while True:
                try:
                    self.initialize()
                    break
                except Exception as e:  # noqa: BLE001
                    LOG.error("Hopsworks initialization failed (%s)", type(e).__name__)
                    time.sleep(60)
            while True:
                try:
                    self.refresh()
                except Exception as e:  # noqa: BLE001
                    self.status = (
                        "Using saved timetable"
                        if self.table
                        else "Timetable refresh failed"
                    )
                    LOG.error("Timetable refresh failed (%s)", type(e).__name__)
                time.sleep(900)

        def realtime():
            while True:
                try:
                    start = time.monotonic()
                    self.poll()
                    time.sleep(max(0.05, 1 - (time.monotonic() - start)))
                except Exception as e:  # noqa: BLE001
                    LOG.warning("No live snapshot (%s)", type(e).__name__)
                    time.sleep(60)

        for target in (worker, realtime):
            threading.Thread(target=target, daemon=True).start()
        threading.Thread(target=self.history.run, args=(self,), daemon=True).start()

    def sl(self, site="sites", *, with_time=False):
        data, seen = self._sl_snapshot(site)
        return (data, seen) if with_time else data

    def _sl_snapshot(self, site):
        with self.lock:
            now = time.monotonic()
            if site in self.cache and self.cache[site][0] > now:
                return self.cache[site][1:]
            try:
                if not self.budget or not self.budget.take(
                    "sl" if site != "sites" else "sites"
                ):
                    return [], 0
            except (pymysql.MySQLError, ValueError):
                LOG.warning("No SL request without quota storage")
                return [], 0
            url = (
                SITES
                if site == "sites"
                else f"{SITES}/{int(site)}/departures?forecast=60"
            )
            try:
                payload = json.loads(fetch(url))
            except (requests.RequestException, RuntimeError, ValueError):
                return [], 0
            data = payload if site == "sites" else payload["departures"]
            self.cache = {k: v for k, v in self.cache.items() if v[0] > now}
            seen = int(time.time())
            self.cache[site] = (now + (86400 if site == "sites" else 45), data, seen)
            return data, seen
