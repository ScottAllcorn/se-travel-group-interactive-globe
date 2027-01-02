#!/usr/bin/env python3
"""Build the Budapest to Regensburg Danube route from OSM relation 89652."""

from __future__ import annotations

import json
import math
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path("/tmp/danube-main.json")
SIMPLIFY_M = 25.0

# City anchors used only to snap flags onto the rebuilt centerline.
PORT_ANCHORS = {
    "Budapest": (19.05055, 47.50617),
    "Vienna": (16.39332, 48.25076),
    "Krems": (15.61400, 48.41000),
    "Passau": (13.42457, 48.58185),
    "Regensburg": (12.11590, 49.02647),
}
SCENIC_ANCHORS = {
    "Szentendre": (19.0756, 47.6694),
    "Visegrad": (18.9728, 47.7847),
    "Esztergom": (18.7404, 47.7928),
    "Krems": (15.6140, 48.4100),
    "Melk": (15.3310, 48.2270),
    "Danube Bend flag": (18.9485, 47.80309),
    "Wachau flag": (15.41212, 48.36624),
}


def hav(a: tuple[float, float], b: tuple[float, float]) -> float:
    lon1, lat1 = a
    lon2, lat2 = b
    radius = 6371000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlmb = math.radians(lon2 - lon1)
    h = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * radius * math.asin(min(1.0, math.sqrt(h)))


def node_key(lon: float, lat: float) -> tuple[float, float]:
    return (round(lon, 7), round(lat, 7))


def stitch(ways: list[dict]) -> list[tuple[float, float]]:
    unused = {way["id"]: way for way in ways}
    ends: dict[tuple[float, float], list[int]] = defaultdict(list)
    for way in ways:
        geom = way["geometry"]
        ends[node_key(geom[0]["lon"], geom[0]["lat"])].append(way["id"])
        ends[node_key(geom[-1]["lon"], geom[-1]["lat"])].append(way["id"])

    start_ids = [way_id for ids in ends.values() if len(ids) == 1 for way_id in ids]
    if len(start_ids) != 2:
        raise SystemExit(f"Expected 2 chain ends, found {len(start_ids)}")

    # Start at the downstream end, south of Budapest, and walk upstream.
    def end_point(way_id: int) -> tuple[float, float]:
        geom = unused[way_id]["geometry"]
        for point in (geom[0], geom[-1]):
            key = node_key(point["lon"], point["lat"])
            if len(ends[key]) == 1:
                return (point["lon"], point["lat"])
        raise SystemExit("Chain end way has no dangling endpoint")

    start_id = min(start_ids, key=lambda way_id: end_point(way_id)[1])
    downstream_end = end_point(start_id)
    line: list[tuple[float, float]] = []
    current_id = start_id
    cursor: tuple[float, float] | None = None

    while current_id is not None:
        way = unused.pop(current_id)
        geom = [(p["lon"], p["lat"]) for p in way["geometry"]]
        if cursor is None:
            # Orient the first way so the walk leaves the downstream end.
            if hav(geom[0], downstream_end) > hav(geom[-1], downstream_end):
                geom.reverse()
        elif hav(geom[0], cursor) > hav(geom[-1], cursor):
            geom.reverse()
        if line and hav(line[-1], geom[0]) < 0.5:
            geom = geom[1:]
        line.extend(geom)
        cursor = line[-1]
        next_ids = [
            way_id
            for way_id in ends[node_key(cursor[0], cursor[1])]
            if way_id in unused
        ]
        current_id = next_ids[0] if next_ids else None

    if unused:
        raise SystemExit(f"{len(unused)} main-stream ways were not stitched")
    return line


def nearest_index(line: list[tuple[float, float]], target: tuple[float, float]) -> int:
    best = 0
    best_d = float("inf")
    for index, point in enumerate(line):
        distance = hav(point, target)
        if distance < best_d:
            best_d = distance
            best = index
    return best


def perp_distance(point, start, end) -> float:
    # Local equirectangular meters around the segment.
    lat0 = math.radians((start[1] + end[1]) / 2)
    mx = 111320.0 * math.cos(lat0)
    my = 110540.0
    ax, ay = start[0] * mx, start[1] * my
    bx, by = end[0] * mx, end[1] * my
    px, py = point[0] * mx, point[1] * my
    dx, dy = bx - ax, by - ay
    length2 = dx * dx + dy * dy
    if length2 == 0:
        return math.hypot(px - ax, py - ay)
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def simplify(line: list[tuple[float, float]], tolerance_m: float) -> list[tuple[float, float]]:
    if len(line) < 3:
        return line[:]
    stack = [(0, len(line) - 1)]
    keep = {0, len(line) - 1}
    while stack:
        start, end = stack.pop()
        farthest = -1
        farthest_d = -1.0
        for index in range(start + 1, end):
            distance = perp_distance(line[index], line[start], line[end])
            if distance > farthest_d:
                farthest_d = distance
                farthest = index
        if farthest >= 0 and farthest_d > tolerance_m:
            keep.add(farthest)
            stack.append((start, farthest))
            stack.append((farthest, end))
    return [line[index] for index in sorted(keep)]


def round_line(line: list[tuple[float, float]]) -> list[list[float]]:
    return [[round(lon, 6), round(lat, 6)] for lon, lat in line]


def max_deviation(full, simple) -> float:
    worst = 0.0
    cursor = 0
    for point in full:
        best = float("inf")
        for index in range(max(0, cursor - 2), min(len(simple) - 1, cursor + 8)):
            best = min(best, perp_distance(point, simple[index], simple[index + 1]))
            if hav(point, simple[index]) < hav(point, simple[cursor]):
                cursor = index
        worst = max(worst, best)
    return worst


def main() -> None:
    payload = json.loads(SOURCE.read_text())
    ways = payload["elements"]
    timestamp = payload.get("osm3s", {}).get("timestamp_osm_base")
    full_chain = stitch(ways)

    budapest_i = nearest_index(full_chain, PORT_ANCHORS["Budapest"])
    regensburg_i = nearest_index(full_chain, PORT_ANCHORS["Regensburg"])
    if budapest_i > regensburg_i:
        full_chain.reverse()
        budapest_i = nearest_index(full_chain, PORT_ANCHORS["Budapest"])
        regensburg_i = nearest_index(full_chain, PORT_ANCHORS["Regensburg"])

    clipped = full_chain[budapest_i : regensburg_i + 1]
    # Snap ports after the clip so the route starts and ends on the port points.
    snaps = {}
    for name, anchor in PORT_ANCHORS.items():
        index = nearest_index(clipped, anchor)
        snaps[name] = {
            "lon": round(clipped[index][0], 6),
            "lat": round(clipped[index][1], 6),
            "offset_m": round(hav(clipped[index], anchor), 1),
            "index": index,
        }

    # Re-clip exactly to the snapped port points.
    start = snaps["Budapest"]["index"]
    end = snaps["Regensburg"]["index"]
    clipped = clipped[start : end + 1]
    for name in snaps:
        snaps[name]["index"] = nearest_index(clipped, (snaps[name]["lon"], snaps[name]["lat"]))

    scenic = {}
    for name, anchor in SCENIC_ANCHORS.items():
        index = nearest_index(clipped, anchor)
        scenic[name] = {
            "lon": round(clipped[index][0], 6),
            "lat": round(clipped[index][1], 6),
            "offset_m": round(hav(clipped[index], anchor), 1),
            "index": index,
        }

    bend_from = scenic["Szentendre"]["index"]
    bend_via = scenic["Visegrad"]["index"]
    bend_to = scenic["Esztergom"]["index"]
    wachau_from = scenic["Krems"]["index"]
    wachau_to = scenic["Melk"]["index"]
    if not (bend_from < bend_via < bend_to):
        raise SystemExit(
            f"Danube Bend order failed: Szentendre {bend_from}, Visegrad {bend_via}, Esztergom {bend_to}"
        )
    if not (wachau_from < wachau_to):
        raise SystemExit(f"Wachau order failed: Krems {wachau_from}, Melk {wachau_to}")

    # Place scenic flags on the river inside each scenic stretch.
    bend_flag_i = scenic["Danube Bend flag"]["index"]
    if not (bend_from <= bend_flag_i <= bend_to):
        bend_flag_i = bend_via
    wachau_flag_i = scenic["Wachau flag"]["index"]
    if not (wachau_from <= wachau_flag_i <= wachau_to):
        wachau_flag_i = (wachau_from + wachau_to) // 2

    simplified = simplify(clipped, SIMPLIFY_M)
    detail = round_line(clipped)
    overview = round_line(simplified)

    bend_slice = round_line(clipped[bend_from : bend_to + 1])
    wachau_slice = round_line(clipped[wachau_from : wachau_to + 1])

    out = {
        "timestamp": timestamp,
        "source_ways": len(ways),
        "source_points": sum(len(way["geometry"]) for way in ways),
        "full_chain_points": len(full_chain),
        "detail_points": len(detail),
        "simplified_points": len(overview),
        "simplify_tolerance_m": SIMPLIFY_M,
        "simplify_max_deviation_m": round(max_deviation(clipped, simplified), 2),
        "length_km": round(
            sum(hav(clipped[i], clipped[i + 1]) for i in range(len(clipped) - 1)) / 1000,
            1,
        ),
        "ports": snaps,
        "scenic": scenic,
        "bend_flag": {"lon": detail[bend_flag_i][0], "lat": detail[bend_flag_i][1], "index": bend_flag_i},
        "wachau_flag": {
            "lon": detail[wachau_flag_i][0],
            "lat": detail[wachau_flag_i][1],
            "index": wachau_flag_i,
        },
        "bend_points": len(bend_slice),
        "wachau_points": len(wachau_slice),
    }

    geo_detail = {
        "type": "Feature",
        "properties": {
            "name": "Danube cruise route, Budapest to Regensburg",
            "source": "OpenStreetMap relation 89652 main_stream",
            "license": "ODbL",
            "attribution": "© OpenStreetMap contributors",
            "timestamp": timestamp,
            "detail": "full",
        },
        "geometry": {"type": "LineString", "coordinates": detail},
    }
    geo_simple = {
        "type": "Feature",
        "properties": {
            **geo_detail["properties"],
            "detail": "simplified",
            "tolerance_m": SIMPLIFY_M,
        },
        "geometry": {"type": "LineString", "coordinates": overview},
    }
    (ROOT / "data" / "danube-budapest-regensburg-detail.geojson").write_text(
        json.dumps(geo_detail, separators=(",", ":")) + "\n"
    )
    (ROOT / "data" / "danube-budapest-regensburg.geojson").write_text(
        json.dumps(geo_simple, separators=(",", ":")) + "\n"
    )
    (ROOT / "data" / "danube-route-build.json").write_text(json.dumps(out, indent=2) + "\n")
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
