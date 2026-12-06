"""Pick-up round for an experiment: every bottle it needs, in the order that walks least.

Each bottle is put on the lab maps (the cabinet drawn for its place, else the lab holding it).
The maps form a tree (building › floor › lab), so the round is planned map by map: in each map
the places to visit (cabinets, and the rooms leading to other maps) are ordered by straight-line
distance, nearest first from where you come in, then improved with 2-opt. You come in at your own
bench when it is on that map, else at a door, else at the corner. Bottles with no place on a map
come last, in the order of the reaction table; with no map at all the whole list keeps that order.
"""

from __future__ import annotations

import math
from collections import defaultdict

from .models import ItemKind, LabMap, MapItem, Seat
from .stock import trail_to, where_is

Point = tuple[float, float]


def _centre(it: MapItem) -> Point:
    return (it.x + it.w / 2, it.y + it.h / 2)


def _dist(a: Point, b: Point) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def order_points(start: Point, pts: list[Point]) -> list[int]:
    """An open path from `start` through every point: nearest neighbour, then 2-opt."""
    n = len(pts)
    if n <= 1:
        return list(range(n))
    left, order, here = set(range(n)), [], start
    while left:
        k = min(left, key=lambda i: (_dist(here, pts[i]), i))
        order.append(k)
        left.discard(k)
        here = pts[k]

    def length(o):
        path = [start] + [pts[i] for i in o]
        return sum(_dist(path[i], path[i + 1]) for i in range(len(path) - 1))

    best, improved = length(order), True
    while improved:
        improved = False
        for i in range(n - 1):
            for j in range(i + 1, n):
                cand = order[:i] + order[i : j + 1][::-1] + order[j + 1 :]
                c = length(cand)
                if c < best - 1e-9:
                    order, best, improved = cand, c, True
    return order


def plan(components, user) -> dict:
    """The round for these reaction rows (each with a container). Returns the stops in order,
    the maps to draw them on, the walk in metres and whether the maps could be used."""
    rows = [c for c in components if c.container_id]
    items = list(MapItem.objects.filter(storage__isnull=False).select_related("storage", "map"))
    maps_with_place = list(LabMap.objects.filter(location__isnull=False).select_related("location"))
    ways: dict = {}
    for c in rows:
        loc = c.container.location
        if loc is not None and loc.id not in ways:
            ways[loc.id] = where_is(loc, items, maps_with_place)

    seat = Seat.objects.filter(user=user).select_related("item", "map").first()
    seat_map = seat.map_id and str(seat.map_id) if seat else None
    seat_trail = trail_to(seat.map, seat.item_id) if seat and seat.map_id else []

    # the tree of maps: map → places to visit (an item, or a child map with its room if any)
    targets: dict[str, dict] = defaultdict(dict)  # map id → key → {"item", "child", "rows"}
    roots: list[str] = []
    mapped, unmapped = [], []
    for c in rows:
        way = ways.get(c.container.location_id)
        if not way:
            unmapped.append(c)
            continue
        mapped.append(c)
        trail = way["trail"]
        if trail[0]["map"] not in roots:
            roots.append(trail[0]["map"])
        for i, step in enumerate(trail):
            last = i == len(trail) - 1
            if last:
                key = step["item"] or "here"
                t = targets[step["map"]].setdefault(key, {"item": step["item"], "rows": []})
                t["rows"].append((c, way))
            else:
                child = trail[i + 1]["map"]
                targets[step["map"]].setdefault(
                    "map:" + child, {"item": step["item"], "child": child, "rows": []}
                )

    ids = {t["item"] for ts in targets.values() for t in ts.values() if t["item"]}
    ids |= {s["item"] for s in seat_trail if s["item"]}
    all_maps = set(targets) | {s["map"] for s in seat_trail}
    by_id = {str(i.id): i for i in MapItem.objects.filter(id__in=ids)}
    doors: dict[str, Point] = {}
    for d in MapItem.objects.filter(map_id__in=all_maps, kind=ItemKind.DOOR).order_by("y", "x"):
        doors.setdefault(str(d.map_id), _centre(d))
    map_objs = {str(m.id): m for m in LabMap.objects.filter(id__in=all_maps)}
    toward_seat = {s["map"]: s["item"] for s in seat_trail}  # in each map, the way to your bench

    stops: list[dict] = []
    walk = 0.0

    def visit(map_id: str, came_in: Point | None):
        nonlocal walk
        m = map_objs.get(map_id)
        ts = list(targets[map_id].values())
        start = came_in
        if start is None and toward_seat.get(map_id) in by_id:
            start = _centre(by_id[toward_seat[map_id]])
        if start is None:
            start = doors.get(map_id, (0.0, 0.0))
        # places with no drawn item (a whole lab, a floor with no room for it) are visited at the
        # door, floors from the lowest up
        pts = [
            _centre(by_id[t["item"]]) if t["item"] in by_id else doors.get(map_id, start)
            for t in ts
        ]
        order = order_points(start, pts)
        unplaced = [
            i for i in order if ts[i]["item"] not in by_id and ts[i].get("child") in map_objs
        ]
        unplaced.sort(key=lambda i: abs(map_objs[ts[i]["child"]].level))
        placed = [i for i in order if i not in unplaced]
        here = start
        for i in placed + unplaced:
            t, p = ts[i], pts[i]
            walk += _dist(here, p)
            here = p
            if t.get("child"):
                visit(t["child"], None)
                continue
            # bottles in the same cabinet: by shelf, then as in the table
            for c, way in sorted(t["rows"], key=lambda r: (r[1]["rest"], r[0].position)):
                stops.append(_stop(c, way, map_id, t["item"], p, m))

    # buildings: yours first (the one your bench is in), then by name
    roots.sort(key=lambda r: (r != (seat_trail[0]["map"] if seat_trail else None), _name(r)))
    for r in roots:
        visit(r, None)
    for c in unmapped:
        stops.append(_stop(c, None, None, None, None, None))

    for i, s in enumerate(stops):
        s["next"] = stops[i + 1]["name"] if i + 1 < len(stops) else ""
    drawn = {s["map"] for s in stops if s["map"]}
    return {
        "routed": bool(mapped),
        "all_mapped": bool(mapped) and not unmapped,
        "walk_m": round(walk) if mapped else None,
        "start": (
            {
                "map": seat_map,
                "item": seat.item_id and str(seat.item_id),
                "label": _seat_label(seat),
            }
            if seat and seat_map in drawn
            else None
        ),
        "stops": stops,
        "maps": {mid: _map_json(map_objs[mid]) for mid in drawn if mid in map_objs},
    }


def _name(map_id: str) -> str:
    m = LabMap.objects.filter(id=map_id).only("name").first()
    return m.name if m else ""


def _seat_label(seat) -> str:
    return f"your place ({seat.item.label})" if seat.item_id and seat.item.label else "your place"


def _stop(c, way, map_id, item_id, p, m) -> dict:
    b = c.container
    return {
        "component": str(c.id),
        "name": c.name or (c.compound.name if c.compound_id else ""),
        "role": c.role,
        "mass_mg": c.mass_mg,
        "volume_ml": c.volume_ml,
        "mmol": c.mmol,
        "container": {
            "id": str(b.id),
            "compound": b.compound_id and str(b.compound_id),
            "barcode": b.barcode,
            "label_code": b.label_code,
            "status": b.status,
            "in_use_by": b.status_by.display_name if b.status == "in_use" and b.status_by else "",
            "amount": f"{b.amount.normalize()} {b.unit}",
        },
        "place": " · ".join(
            x for x in [b.location.path if b.location_id else "", b.compartment] if x
        ),
        "location": b.location_id and str(b.location_id),
        "trail": way["trail"] if way else [],
        "rest": " · ".join(x for x in [way["rest"] if way else "", b.compartment] if x),
        "map": map_id,
        "item": item_id,
        "at": [round(p[0], 2), round(p[1], 2)] if p else None,
        "map_name": m.name if m else "",
    }


def _map_json(m: LabMap) -> dict:
    return {
        "name": m.name,
        "width": m.width,
        "height": m.height,
        "items": [
            {
                "id": str(i.id),
                "kind": i.kind,
                "label": i.label,
                "x": i.x,
                "y": i.y,
                "w": i.w,
                "h": i.h,
            }
            for i in m.items.all()
        ],
    }
