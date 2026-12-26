from urllib.parse import urlencode

import polars as pl
from journeys import normalize, search

FIELDS = (
    "line",
    "mode",
    "destination",
    "stop_name",
    "platform",
    "dep",
    "expected",
    "arrival",
    "target_name",
)


def resolve(table, name):
    name = (name or "").strip()
    if not name or name in table.stop_names:
        return name
    key = normalize(name)
    return next((s for s in table.stop_names if normalize(s) == key), None)


def next_departures(feeds, stop, destination, now, ui="sv"):
    table = feeds.table
    start, end = resolve(table, stop), resolve(table, destination)
    if not start or end is None or end == start:
        return None
    place = table.stops.filter(pl.col("stop_name") == start).row(0, named=True)
    intent = dict(line="", mode="", stop=start, destination=end, parser="Link")
    result = search(feeds, intent, place["lat"], place["lon"], now, ui)
    return {
        "stop": start,
        "destination": end or None,
        "message": result["message"],
        "changes": result.get("changes", 0),
        "rows": [{k: row.get(k) for k in FIELDS} for row in result["rows"][:6]],
        "now": now,
    }


def manifest(stop, destination="", name="", ui="sv"):
    query = {"stop": stop}
    if destination:
        query["to"] = destination
    if name:
        query["name"] = name
    if ui == "en":
        query["lang"] = "en"
    start = "next?" + urlencode(query)
    title = name or (f"{stop} → {destination}" if destination else stop)
    return {
        "id": start,
        "name": title + " · Transitmap",
        "short_name": title,
        "start_url": start,
        "display": "standalone",
        "lang": ui,
        "background_color": "#132f30",
        "theme_color": "#132f30",
        "icons": [
            {
                "src": f"static/icons/icon-{size}.png",
                "sizes": f"{size}x{size}",
                "type": "image/png",
                "purpose": "any maskable",
            }
            for size in (192, 512)
        ],
    }
