import math
from collections import defaultdict

import polars as pl


def distance(lat, lon, y, x):
    return math.hypot(
        (lat - y) * 111200, (lon - x) * 111200 * math.cos(math.radians(lat))
    )


def boarding_time(engine, row, now):
    return engine.departure(
        row["trip_id"],
        row["service_date"],
        row["seq"],
        row["stop_id"],
        row["dep"],
        now,
    )


def change_time(previous, board):
    meters = distance(
        previous["end_lat"], previous["end_lon"], board["lat"], board["lon"]
    )
    if meters > 500:
        return math.inf
    # Allow for changing platforms as well as walking between the stop points.
    return max(120, 60 + math.ceil(meters / 1.2))


def connects(paths, board, leaves):
    for path in paths:
        if any(
            leg["trip_id"] == board["trip_id"]
            and leg["service_date"] == board["service_date"]
            for leg in path
        ):
            continue
        if path[-1]["arrival"] + change_time(path[-1], board) <= leaves:
            return path
    return None


def ride(engine, starts, ends, now, limit, previous=None):
    # Join only trips that can reach the next round. Pairing every incoming
    # train with every outgoing train at a hub creates a large cross product.
    keys = ["service_date", "trip_id"]
    boards = defaultdict(list)
    for row in starts.join(ends.select(keys), on=keys, how="semi").iter_rows(
        named=True
    ):
        board, expected = boarding_time(engine, row, now)
        leaves = expected or row["dep"]
        if not board or leaves < now or leaves >= limit:
            continue
        if previous is None:
            if leaves < now + row["walk"]:
                continue
            path = []
        else:
            path = connects(previous[row["stop_name"]], row, leaves)
            if not path:
                continue
        row.update(expected=expected, leaves=leaves)
        boards[row["service_date"], row["trip_id"]].append((path, row))
    if not boards:
        return {}
    trips = pl.DataFrame(list(boards), schema=ends.select(keys).schema, orient="row")
    best = defaultdict(dict)
    for end in ends.join(trips, on=keys, how="semi").iter_rows(named=True):
        served, expected = engine.arrival(
            end["trip_id"],
            end["service_date"],
            end["seq"],
            end["stop_id"],
            (end["arr"], end["dep"]),
            now,
        )
        if not served:
            continue
        for path, board in boards[end["service_date"], end["trip_id"]]:
            if board["seq"] >= end["seq"] or board["stop_name"] == end["stop_name"]:
                continue
            if any(leg["stop_name"] == end["stop_name"] for leg in path):
                continue
            arrival = (
                expected
                if expected is not None
                else end["arr"] + board["leaves"] - board["dep"]
            )
            if not board["leaves"] < arrival <= limit:
                continue
            leg = dict(
                board,
                target_name=end["stop_name"],
                end_lat=end["lat"],
                end_lon=end["lon"],
                arrival=arrival,
                scheduled_arrival=end["arr"],
                predicted=expected is not None or board["expected"] is not None,
            )
            site = best[end["stop_name"]]
            option = [*path, leg]
            current = site.get(end["stop_id"])
            if not current or rank(option) < rank(current):
                site[end["stop_id"]] = option
    return {name: sorted(site.values(), key=rank) for name, site in best.items()}


def rank(path):
    return (
        path[-1]["arrival"],
        sum(leg["arrival"] - leg["leaves"] for leg in path),
        path[0]["walk"],
        path[0]["leaves"],
    )


def connection(engine, frame, starts, intent, lat, lon, now, limit):
    dest = intent["destination"]
    if starts.is_empty() or intent["stop"] == dest:
        return []
    if intent["stop"] and not intent.get("automatic"):
        starts = starts.with_columns(walk=pl.lit(0))
    else:
        meters = ((pl.col("lat") - lat) * 111200).pow(2) + (
            (pl.col("lon") - lon) * 111200 * math.cos(math.radians(lat))
        ).pow(2)
        starts = starts.with_columns(walk=(meters.sqrt() / 1.3).ceil().cast(pl.Int64))
        if not intent["stop"]:
            starts = starts.filter(pl.col("walk") <= 1500)
    window = pl.col("dep").is_between(now - 3600, limit)
    if intent["mode"]:
        window &= pl.col("mode") == intent["mode"]
    calls = frame.filter(window)
    targets = calls.filter(pl.col("stop_name") == dest)
    if targets.is_empty():
        return []
    pickups = calls.filter(pl.col("pickup") & (pl.col("stop_name") != dest))
    destinations = pickups.join(
        targets.select("service_date", "trip_id"),
        on=["service_date", "trip_id"],
        how="semi",
    )
    reached = ride(engine, starts, calls, now, limit)
    for changes in (1, 2):
        if not reached:
            break
        final = destinations.filter(pl.col("stop_name").is_in(list(reached)))
        options = ride(engine, final, targets, now, limit, reached)
        if dest in options:
            return options[dest][0]
        if changes == 1:
            middle = pickups.filter(pl.col("stop_name").is_in(list(reached)))
            ends = calls.filter(
                pl.col("stop_name").is_in(destinations["stop_name"].unique().to_list())
            )
            reached = ride(engine, middle, ends, now, limit, reached)
    return []
