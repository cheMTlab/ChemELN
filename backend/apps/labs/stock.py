"""What is in the storage drawn on the lab maps: bottles per cabinet, fridge or room, their
storage classes, what needs attention (expired, expiring, low, peroxide re-test, wrong place,
missing), classes that should not share a cabinet, and where a search lights up.

Storage items on a map point at a place in the inventory's location tree; a room on a floor
plan opens a lab map, so a room counts everything stored in that lab (and below it).
"""

from collections import defaultdict
from datetime import date, timedelta

from apps.chemistry.models import Compound
from apps.inventory.services import ACTIVE, LOW_STOCK_FRACTION, PEROXIDE_RETEST_DAYS
from apps.locations.models import PATH_SEPARATOR, Location

from .models import LabMap, MapItem

EXPIRING_DAYS = 30

# Storage classes that should not share a cabinet (simplified TRGS 510 / NFPA segregation).
# Explosives go on their own, so they clash with everything else.
_CLASHES = {
    frozenset(p)
    for p in [
        ("oxidizer", "flam_liquid"),
        ("oxidizer", "flam_solid"),
        ("oxidizer", "pyrophoric"),
        ("oxidizer", "org_peroxide"),
        ("oxidizer", "water_reactive"),
        ("water_reactive", "corrosive"),
        ("org_peroxide", "flam_liquid"),
        ("pyrophoric", "corrosive"),
    ]
}


def clashes(classes) -> list[list[str]]:
    """Pairs of storage classes present together that should be kept apart."""
    present = sorted(set(classes))
    out = []
    for i, a in enumerate(present):
        for b in present[i + 1 :]:
            if frozenset((a, b)) in _CLASHES or "explosive" in (a, b):
                out.append([a, b])
    return out


class _Locations:
    """The location tree in memory: descendants by path prefix, without a query per item."""

    def __init__(self):
        self.rows = list(Location.objects.values("id", "path", "allowed_storage_classes"))
        self.by_id = {r["id"]: r for r in self.rows}

    def below(self, loc_id) -> set:
        row = self.by_id.get(loc_id)
        if not row:
            return set()
        prefix = row["path"] + PATH_SEPARATOR
        return {loc_id} | {r["id"] for r in self.rows if r["path"].startswith(prefix)}


def _map_locations(m: LabMap, locs: _Locations, items_by_map, children, seen) -> set:
    """Every inventory place a map covers: its own location, its storage, its rooms' labs."""
    if m.id in seen:
        return set()
    seen.add(m.id)
    out = locs.below(m.location_id) if m.location_id else set()
    for it in items_by_map.get(m.id, []):
        if it.storage_id:
            out |= locs.below(it.storage_id)
        if it.link_map_id and it.link_map_id in children["all"]:
            out |= _map_locations(
                children["all"][it.link_map_id], locs, items_by_map, children, seen
            )
    for child in children["by_parent"].get(m.id, []):
        out |= _map_locations(child, locs, items_by_map, children, seen)
    return out


def _empty():
    return {
        "bottles": 0,
        "classes": defaultdict(int),
        "expired": 0,
        "expiring": 0,
        "low": 0,
        "peroxide": 0,
        "conflicts": 0,
        "missing": 0,
        "hits": 0,
    }


def item_stats(items: list[MapItem], containers, q: str = "") -> dict:
    """Per map item (storage, consumables, rooms that open a lab): what is stored there.

    containers: the bottles the user may see (a Container queryset).
    """
    maps = {m.id: m for m in LabMap.objects.all()}
    by_parent = defaultdict(list)
    for m in maps.values():
        if m.parent_id:
            by_parent[m.parent_id].append(m)
    items_by_map = defaultdict(list)
    for it in MapItem.objects.only("id", "map_id", "kind", "storage_id", "link_map_id"):
        items_by_map[it.map_id].append(it)
    children = {"all": maps, "by_parent": by_parent}
    locs = _Locations()

    cover: dict = {}
    for it in items:
        # a cabinet or room linked to an inventory place, and/or a room that opens a lab map
        if it.storage_id:
            cover[it.id] = locs.below(it.storage_id)
        if it.link_map_id and it.link_map_id in maps:
            cover[it.id] = cover.get(it.id, set()) | _map_locations(
                maps[it.link_map_id], locs, items_by_map, children, set()
            )
    wanted = set().union(*cover.values()) if cover else set()
    if not wanted:
        return {}

    hit_ids = set()
    if q.strip():
        from apps.chemistry import search

        hit_ids = set(search.text_filter(Compound.objects.all(), q).values_list("id", flat=True))

    today = date.today()
    soon = today + timedelta(days=EXPIRING_DAYS)
    peroxide_before = today - timedelta(days=PEROXIDE_RETEST_DAYS)
    per_loc = defaultdict(list)
    rows = (
        containers.filter(ACTIVE, location_id__in=wanted)
        .values(
            "location_id",
            "compound_id",
            "compound__storage_class",
            "compound__is_peroxide_former",
            "expiry_date",
            "opened_date",
            "amount",
            "initial_amount",
            "status",
        )
        .order_by()
    )
    for r in rows:
        per_loc[r["location_id"]].append(r)

    out = {}
    for item_id, loc_ids in cover.items():
        s = _empty()
        for loc_id in loc_ids:
            allowed = locs.by_id.get(loc_id, {}).get("allowed_storage_classes") or []
            for r in per_loc.get(loc_id, []):
                cls = r["compound__storage_class"] or "general"
                s["bottles"] += 1
                s["classes"][cls] += 1
                exp = r["expiry_date"]
                if exp and exp < today:
                    s["expired"] += 1
                elif exp and exp <= soon:
                    s["expiring"] += 1
                if r["initial_amount"] and r["amount"] <= r["initial_amount"] * LOW_STOCK_FRACTION:
                    s["low"] += 1
                if (
                    r["compound__is_peroxide_former"]
                    and r["opened_date"]
                    and r["opened_date"] <= peroxide_before
                ):
                    s["peroxide"] += 1
                if allowed and cls not in allowed:
                    s["conflicts"] += 1
                if r["status"] == "missing":
                    s["missing"] += 1
                if r["compound_id"] in hit_ids:
                    s["hits"] += 1
        s["classes"] = dict(s["classes"])
        s["clashes"] = clashes(s["classes"])
        out[str(item_id)] = s
    return out


def where_is(location: Location, items=None, maps=None) -> dict | None:
    """The way to an inventory place on the maps: building › floor › lab › cabinet.

    The storage item drawn closest to the place wins (a shelf inside a drawn cabinet leads to the
    cabinet); what is left of the path (the shelf) is returned as `rest`. `items` and `maps`
    (storage items and maps with a place) can be passed in when many places are looked up.
    """
    path = location.path
    best = None
    if items is None:
        items = MapItem.objects.filter(storage__isnull=False).select_related("storage", "map")
    for it in items:
        sp = it.storage.path
        if (path == sp or path.startswith(sp + PATH_SEPARATOR)) and (
            best is None or len(sp) > len(best.storage.path)
        ):
            best = it
    if best is None:
        # no drawn cabinet: fall back to the lab whose inventory place holds it
        maps = [
            m
            for m in (
                maps
                if maps is not None
                else LabMap.objects.filter(location__isnull=False).select_related("location")
            )
            if path == m.location.path or path.startswith(m.location.path + PATH_SEPARATOR)
        ]
        if not maps:
            return None
        target_map = max(maps, key=lambda m: len(m.location.path))
        rest_from, item_id = target_map.location.path, None
    else:
        target_map, rest_from, item_id = best.map, best.storage.path, best.id

    trail = trail_to(target_map, item_id)
    rest = path[len(rest_from) :].lstrip(" /")
    return {"trail": trail, "rest": rest, "path": path}


def trail_to(target_map: LabMap, item_id=None) -> list[dict]:
    """Building › floor › lab down to a map: a map's parent, or the floor plan whose room opens
    it. Each step names the item that leads on (the room's door), the last one `item_id`."""
    trail = [{"map": str(target_map.id), "name": target_map.name, "item": item_id and str(item_id)}]
    node, seen = target_map, {target_map.id}
    while True:
        parent, via = node.parent, None
        room = MapItem.objects.filter(link_map=node).select_related("map").first()
        if room is not None and room.map_id not in seen:
            parent, via = room.map, room.id  # the room's door is the better way in
        if parent is None or parent.id in seen:
            break
        seen.add(parent.id)
        trail.insert(0, {"map": str(parent.id), "name": parent.name, "item": via and str(via)})
        node = parent
    return trail
