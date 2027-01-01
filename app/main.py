import os
import time
from datetime import date, datetime
from pathlib import Path
from threading import BoundedSemaphore
from typing import Literal

import imagery
import polars as pl
import uvicorn
import voice
from city import router as city_router
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from favorites import router as favorites_router
from feeds import Feeds
from departures import TTL
from history import replay
from journeys import distance, parse_intent, search, suggested_lines
from pydantic import BaseModel, Field
from shortcuts import manifest, next_departures
from starlette.concurrency import run_in_threadpool
from starlette.middleware.gzip import GZipMiddleware
from timetable import TZ

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(favorites_router)
app.include_router(city_router)
app.add_middleware(GZipMiddleware, minimum_size=2048, compresslevel=3)
static = Path(__file__).parent / "static"
app.mount("/static", StaticFiles(directory=static), name="static")
feeds = Feeds()
UILanguage = Literal["sv", "en"]


def timetable_error(ui):
    detail = feeds.status
    if ui == "sv":
        detail = (
            "Kunde inte uppdatera tidtabellen."
            if detail == "Timetable refresh failed"
            else "Läser in tidtabellen…"
        )
    return HTTPException(503, detail)


@app.get("/")
def index():
    return FileResponse(static / "index.html")


@app.get("/next")
def next_page():
    return FileResponse(static / "next.html")


@app.get("/next.webmanifest")
def next_manifest(
    stop: str = Query(min_length=1, max_length=120),
    to: str = Query("", max_length=120),
    name: str = Query("", max_length=50),
    lang: UILanguage = "sv",
):
    return JSONResponse(
        manifest(stop, to, name, lang), media_type="application/manifest+json"
    )


@app.get("/api/next")
def next_stop(
    stop: str = Query(min_length=1, max_length=120),
    to: str = Query("", max_length=120),
    ui: UILanguage = "sv",
):
    if not feeds.table:
        raise timetable_error(ui)
    result = next_departures(feeds, stop, to, int(time.time()), ui)
    if result is None:
        raise HTTPException(
            404,
            "Hållplatsen finns inte i tidtabellen."
            if ui == "sv"
            else "Stop not found in the timetable.",
        )
    return result


@app.get("/health")
def health():
    return {
        "status": feeds.status,
        "ready": feeds.table is not None,
        "archive": feeds.history.last_write,
    }


@app.get("/api/map")
def snapshot(ui: UILanguage = "sv"):
    if not feeds.table:
        raise timetable_error(ui)
    return feeds.map_data()


@app.get("/api/imagery")
def imagery_source():
    cached = imagery.archive()
    return {"detail": bool(cached or (feeds.project and imagery.credentials()))}


@app.get("/api/imagery/{z}/{x}/{y}")
def imagery_tile(z: int, x: int, y: int, detail: bool = False):
    if not imagery.tile_bounds(z, x, y) or (not detail and z != 12):
        raise HTTPException(404)
    try:
        data = imagery.photo(z, x, y, int(time.time() // 86400), detail)
    except PermissionError:
        raise HTTPException(503) from None
    except Exception:
        raise HTTPException(502) from None
    if not data:
        raise HTTPException(404)
    return Response(
        data,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, max-age=3600"},
    )


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class SuggestedLine(BaseModel):
    mode: Literal["bus", "metro", "train", "tram", "ferry"]
    line: str = Field(min_length=1, max_length=32)


class DeparturePoint(Point):
    origin: str | None = Field(default=None, max_length=120)
    automatic: bool = False


class Question(DeparturePoint):
    text: str = Field(min_length=1, max_length=240)
    direction: str = Field(default="", max_length=120)
    suggestion: SuggestedLine | None = None


@app.get("/api/stations")
def stations(ui: UILanguage = "sv"):
    table = feeds.table
    if not table:
        raise timetable_error(ui)
    return {"names": table.stop_names, "rail": table.rail_stops}


@app.post("/api/suggestions")
def suggestions(point: DeparturePoint, ui: UILanguage = "sv"):
    if not feeds.table:
        raise timetable_error(ui)
    return suggested_lines(
        feeds, point.lat, point.lon, int(time.time()), point.origin, point.automatic
    )


@app.get("/api/boarding-stops")
def boarding_stops(ui: UILanguage = "sv"):
    if not feeds.table:
        raise timetable_error(ui)
    return feeds.table.boarding_stops


@app.post("/api/near")
def near(point: Point):
    if (
        not feeds.table
        or max(feeds.engine.position_time, feeds.history.engine.position_time)
        > time.time() - 300
    ):
        return []

    def meters(site):
        return distance(point.lat, point.lon, site["lat"], site["lon"])

    sites = [s for s in feeds.sl() if s.get("lat") and s.get("lon") and meters(s) < 800]
    if not sites:
        return []
    site = min(sites, key=meters)
    rows = []
    departures, seen = feeds.sl(site["id"], with_time=True)
    for v in departures:
        if v["state"] != "ATSTOP" or v["journey"].get("prediction_state") != "NORMAL":
            continue
        delay = None
        if v.get("expected") and v.get("scheduled"):
            delay = int(
                (
                    datetime.fromisoformat(v["expected"])
                    - datetime.fromisoformat(v["scheduled"])
                ).total_seconds()
            )
        rows.append(
            {
                "id": "site-" + str(v["journey"]["id"]),
                "at": site["name"],
                "seen": seen,
                "line": v["line"]["designation"],
                "destination": v["destination"],
                "delay_seconds": delay,
                "mode": v["line"]["transport_mode"].lower(),
                "lat": site["lat"],
                "lon": site["lon"],
            }
        )
    return rows


@app.post("/api/ask")
def ask(q: Question, ui: UILanguage = "sv"):
    if not feeds.table:
        raise timetable_error(ui)
    if q.suggestion:
        intent = dict(
            line=q.suggestion.line,
            mode=q.suggestion.mode,
            stop=(q.origin or "").strip(),
            destination="",
            parser="Suggestion",
        )
    else:
        intent = parse_intent(
            q.text, feeds.project, feeds.table, q.lat, q.lon, q.origin
        )
    if q.automatic and q.origin and intent["stop"] == q.origin:
        intent["automatic"] = True
    if q.direction:
        intent["direction"] = q.direction
    result = search(feeds, intent, q.lat, q.lon, int(time.time()), ui)
    start, end = intent["stop"], intent["destination"]
    names = feeds.table.stop_names
    if start in names and end in names:
        result["route"] = {"from": start, "to": end}
    return dict(result, intent=intent)


@app.get("/api/trip")
def trip(date: str, trip: str, ui: UILanguage = "sv", regional: bool | None = None):
    table = feeds.table
    if regional is None:
        regional = (date, trip) in feeds.history.trips
    frame = (
        feeds.history.days.get(date) if regional else (table.rows if table else None)
    )
    engine = feeds.history.engine if regional else feeds.engine
    if frame is None or (date, trip) not in (
        feeds.history.trips if regional else table.trips
    ):
        raise HTTPException(
            404,
            "Tidtabell saknas för den här turen."
            if ui == "sv"
            else "No timetable for this trip",
        )
    now = int(time.time())
    rows = []
    for r in (
        frame.filter((pl.col("trip_id") == trip) & (pl.col("service_date") == date))
        .sort("seq")
        .iter_rows(named=True)
    ):
        board, expected = engine.departure(
            trip, date, r["seq"], r["stop_id"], r["dep"], now
        )
        if board and (expected or r["dep"]) >= now:
            rows.append(dict(r, expected=expected))
    return rows[:10]


@app.get("/api/history/totals")
def delay_totals(ui: UILanguage = "sv"):
    store = feeds.history.store
    if store and store.group.id:
        try:
            return {"rows": store.totals()}
        except Exception as exc:
            raise HTTPException(
                503,
                "Kunde inte läsa arkivet från Trino."
                if ui == "sv"
                else "Could not read the Trino archive.",
            ) from exc
    raise HTTPException(
        503, "Läser in historiken…" if ui == "sv" else "Loading history…"
    )


def loading(detail):
    return {"loading": True, "detail": detail, "routes": [], "rows": []}


@app.get("/api/replay")
def replay_day(
    day: date | None = None,
    view: Literal[
        "routes", "trips", "journey", "stations", "station_routes"
    ] = "routes",
    line: str = "",
    mode: str = "",
    trip: str = "",
    stop_name: str = "",
    ui: UILanguage = "sv",
):
    if view in ("stations", "station_routes"):
        store = feeds.history.store
        if not store or store.summary is None:
            # Still warming up: 200 with loading, so the page retries quietly.
            return loading("Läser in hållplatser…" if ui == "sv" else "Loading stops…")
        updated, calls = store.summary
        kind = "routes" if view == "station_routes" else "stations"
        return dict(
            replay(calls, kind, line, mode, "", int(time.time()), stop_name),
            updated=updated,
            hours=int(TTL.total_seconds() // 3600),
        )
    if day is None:
        raise HTTPException(
            400, "Välj ett trafikdygn." if ui == "sv" else "Choose a service date."
        )
    if not feeds.history.last_write:
        return loading(
            "Läser in historiken…" if ui == "sv" else "Loading departure history…"
        )
    if (view == "trips" and not (line and mode)) or (view == "journey" and not trip):
        raise HTTPException(
            400, "Välj en linje eller tur." if ui == "sv" else "Choose a route or trip."
        )
    if day > datetime.now(TZ).date():
        return {"routes": [], "rows": []}
    try:
        frame = feeds.history.get(day.strftime("%Y%m%d"))
    except Exception as exc:
        raise HTTPException(
            503,
            "Kunde inte läsa arkivet för detta trafikdygn."
            if ui == "sv"
            else "Could not read the archive for this service date.",
        ) from exc
    return dict(
        replay(frame, view, line, mode, trip, int(time.time())),
        updated=feeds.history.last_write,
    )


speech_slot = BoundedSemaphore(1)


@app.post("/api/voice")
async def speech(
    request: Request,
    language: Literal["sv", "en", "auto"] = "sv",
    ui: UILanguage = "sv",
):
    sv = ui == "sv"
    if request.headers.get("content-type") != "audio/pcm":
        raise HTTPException(
            415, "Använd mono i PCM-format med 16 kHz." if sv else "Use mono 16 kHz PCM"
        )
    if feeds.project is None or not speech_slot.acquire(False):
        raise HTTPException(
            503,
            "Taligenkänningen är upptagen. Försök igen."
            if sv
            else "Voice is busy. Please try again.",
        )
    try:
        pcm = bytearray()
        async for part in request.stream():
            if len(pcm) + len(part) > 16 * 32000:
                raise HTTPException(
                    413,
                    "Spela in högst 16 sekunder." if sv else "Record up to 16 seconds",
                )
            pcm.extend(part)
        if len(pcm) < 8000 or len(pcm) % 2:
            raise HTTPException(
                400,
                "Spela in en längre fråga."
                if sv
                else "Please record a longer question",
            )
        text = await run_in_threadpool(
            voice.transcribe,
            feeds.project,
            pcm,
            None if language == "auto" else language,
        )
        if not text:
            raise HTTPException(
                422,
                "Inget tal hördes. Kontrollera mikrofonen eller skriv din fråga."
                if sv
                else "No speech detected. Check your microphone or type your question.",
            )
        return {"text": text}
    finally:
        speech_slot.release()


if __name__ == "__main__":
    feeds.start()
    uvicorn.run(
        app,
        host="0.0.0.0",
        port=int(os.environ.get("APP_PORT", "8080")),
        access_log=False,
    )
