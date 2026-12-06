"""Pick-up round for an experiment: the shortest walk on the lab maps, else the table's order."""

import pytest

from apps.inventory.models import Container
from apps.labs.models import LabMap, MapItem, Seat
from apps.labs.route import order_points
from apps.locations.models import Location
from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db


def test_order_points_walks_the_short_way():
    # a line of cabinets: from the left end, left to right (2-opt fixes the greedy zigzag)
    assert order_points((0, 0), [(5, 0), (1, 0), (3, 0), (9, 0)]) == [1, 2, 0, 3]
    assert order_points((10, 0), [(5, 0), (1, 0), (9, 0)]) == [2, 0, 1]
    assert order_points((0, 0), []) == []


def _setup(api, make_user, member_of, group, compound, lab):
    u = make_user("pick@example.org", first_name="Pia", last_name="Kerr")
    member_of(u)
    api.force_authenticate(u)
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Coupling"}, format="json"
    ).json()
    room = lab["room"]
    places = {
        n: Location.objects.create(name=n, kind="cabinet", parent=room, group=group)
        for n in ("Far", "Near", "Middle")
    }
    other = Location.objects.create(name="Store", kind="room", parent=lab["building"], group=group)
    spots = {**places, "Shelf": lab["shelf"], "Store": other}
    rows = {}
    # the table's order: far, store (no map), near, middle, shelf
    for i, n in enumerate(["Far", "Store", "Near", "Middle", "Shelf"]):
        c = compound(f"Reagent {n}")
        b = Container.objects.create(compound=c, group=group, amount=5, unit="g", location=spots[n])
        r = api.post(
            "/api/reaction-components/",
            {"experiment": exp["id"], "role": "reactant", "container": str(b.id), "position": i},
            format="json",
        )
        assert r.status_code == 201, r.json()
        rows[n] = b
    return u, exp, places, rows


def test_pick_list_in_table_order_without_maps(api, make_user, member_of, group, compound, lab):
    _, exp, _, rows = _setup(api, make_user, member_of, group, compound, lab)
    spare = Container.objects.create(
        compound=rows["Far"].compound, group=group, amount=1, unit="g", location=lab["shelf"]
    )
    d = api.get(f"/api/experiments/{exp['id']}/pick-list/").json()
    assert d["routed"] is False and d["walk_m"] is None
    assert [s["name"] for s in d["stops"]] == [
        f"Reagent {n}" for n in ["Far", "Store", "Near", "Middle", "Shelf"]
    ]
    assert d["stops"][0]["next"] == "Reagent Store"
    # another bottle of the same compound, for when this one is not found
    assert [o["id"] for o in d["stops"][0]["others"]] == [str(spare.id)]


def test_pick_list_walks_the_lab_map(api, make_user, member_of, group, compound, lab):
    u, exp, places, rows = _setup(api, make_user, member_of, group, compound, lab)
    building = LabMap.objects.create(name="Chem", kind="building", width=40, height=20)
    lab101 = LabMap.objects.create(
        name="Lab 101", kind="lab", location=lab["room"], width=12, height=6
    )
    MapItem.objects.create(
        map=building, kind="room", label="101", x=0, y=0, w=12, h=6, link_map=lab101
    )
    MapItem.objects.create(map=lab101, kind="door", label="Door", x=0, y=2.5, w=0.2, h=1)
    for n, x in (("Far", 10), ("Near", 2), ("Middle", 6)):
        MapItem.objects.create(
            map=lab101, kind="storage", label=n, x=x, y=0, w=1, h=0.6, storage=places[n]
        )

    d = api.get(f"/api/experiments/{exp['id']}/pick-list/").json()
    assert d["routed"] is True and d["all_mapped"] is False
    # the shelf has no drawn cabinet: picked at the door; then left to right; the store last
    assert [s["name"] for s in d["stops"]] == [
        f"Reagent {n}" for n in ["Shelf", "Near", "Middle", "Far", "Store"]
    ]
    near = d["stops"][1]
    assert near["map"] == str(lab101.id) and near["map_name"] == "Lab 101"
    assert [t["name"] for t in near["trail"]] == ["Chem", "Lab 101"]
    assert d["stops"][-1]["map"] is None and d["stops"][-1]["trail"] == []
    assert d["walk_m"] > 0 and set(d["maps"]) == {str(lab101.id)}
    assert len(d["maps"][str(lab101.id)]["items"]) == 4

    # starting from your bench at the far end, the round goes right to left
    hood = MapItem.objects.create(map=lab101, kind="fume_hood", label="FH-2", x=11, y=5, w=1, h=1)
    Seat.objects.create(user=u, map=lab101, item=hood)
    d = api.get(f"/api/experiments/{exp['id']}/pick-list/").json()
    assert [s["name"] for s in d["stops"]][:4] == [
        f"Reagent {n}" for n in ["Far", "Middle", "Near", "Shelf"]
    ]
    assert d["start"]["label"] == "your place (FH-2)"


def test_send_pick_list_to_the_phone(api, make_user, member_of, group, compound, lab):
    u, exp, _, _ = _setup(api, make_user, member_of, group, compound, lab)
    r = api.post(f"/api/experiments/{exp['id']}/send-pick-list/")
    assert r.status_code == 200 and r.json()["url"] == f"/pick/{exp['id']}"
    n = Notification.objects.get(user=u, kind="pick_list")
    assert n.url == f"/pick/{exp['id']}" and "5 bottles" in n.title
