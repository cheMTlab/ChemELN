"""Lab maps: managers draw, newcomers pick their place once, anyone reports a problem."""

import pytest

from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db


def test_maps_seats_and_reports(api, make_user):
    boss = make_user("lm@example.org", capabilities=["lab_manager"])
    new = make_user("new@example.org", first_name="Nia", last_name="Bell")
    api.force_authenticate(new)
    assert api.get("/api/lab-seats/mine/").json() == {
        "seat": None,
        "maps_exist": False,
        "can_change": True,
    }
    assert api.post("/api/lab-maps/", {"name": "Lab 2.14"}).status_code == 403

    api.force_authenticate(boss)
    building = api.post("/api/lab-maps/", {"name": "Chemistry", "kind": "building"}).json()
    lab = api.post(
        "/api/lab-maps/",
        {"name": "Lab 2.14", "kind": "lab", "parent": building["id"], "width": 10, "height": 6},
    ).json()
    hood = api.post(
        "/api/lab-map-items/",
        {"map": lab["id"], "kind": "fume_hood", "label": "FH-3", "x": 1, "y": 0, "capacity": 1},
    ).json()
    shower = api.post(
        "/api/lab-map-items/",
        {"map": lab["id"], "kind": "safety", "label": "Shower", "inspect_every_days": 180},
    ).json()
    assert shower["inspection_due"] == "now"

    api.force_authenticate(new)
    assert api.patch(f"/api/lab-map-items/{hood['id']}/", {"x": 3}).status_code == 403
    r = api.post("/api/lab-seats/mine/", {"map": lab["id"], "item": shower["id"]})
    assert r.status_code == 400  # a shower is not a place to work
    r = api.post("/api/lab-seats/mine/", {"map": lab["id"], "item": hood["id"]})
    assert r.status_code == 201 and r.json()["item_label"] == "FH-3"
    # only the lab manager moves people once they have a place
    assert api.post("/api/lab-seats/mine/", {"map": lab["id"]}).status_code == 403
    detail = api.get(f"/api/lab-maps/{lab['id']}/").json()
    assert detail["items"][0]["people"] == [{"id": str(new.id), "name": "Nia Bell"}]

    # the hood is full for a second newcomer
    other = make_user("o@example.org")
    api.force_authenticate(other)
    assert (
        api.post("/api/lab-seats/mine/", {"map": lab["id"], "item": hood["id"]}).status_code == 400
    )
    # reporting a problem notifies the lab managers
    api.post(f"/api/lab-map-items/{hood['id']}/report/", {"status": "out", "note": "no airflow"})
    assert Notification.objects.filter(user=boss, kind="lab_report").count() == 1
    assert api.post(f"/api/lab-map-items/{hood['id']}/report/", {"status": "ok"}).status_code == 403

    api.force_authenticate(boss)
    seat = api.get("/api/lab-seats/", {"map": lab["id"]}).json()[0]
    assert (
        api.patch(f"/api/lab-seats/{seat['id']}/", {"item": None}, format="json").status_code == 200
    )
    assert {p["email"] for p in api.get("/api/lab-seats/unplaced/").json()} >= {"o@example.org"}


def test_lab_managers_edit_lab_tools(api, make_user):
    boss = make_user("boss@example.org", capabilities=["lab_manager"])
    member = make_user("member@example.org")
    api.force_authenticate(boss)
    calc = {
        "kind": "calc",
        "name": "Buffer",
        "spec": {
            "inputs": [{"key": "c", "label": "c", "default": 1}],
            "outputs": [{"key": "m", "label": "mass", "expr": "c * 2 ^ 2"}],
        },
    }
    assert api.post("/api/lab-tools/", calc, format="json").status_code == 201
    bad = {**calc, "spec": {"inputs": [], "outputs": [{"label": "x", "expr": "__import__('os')"}]}}
    assert api.post("/api/lab-tools/", bad, format="json").status_code == 400
    assert (
        api.post(
            "/api/lab-tools/", {"kind": "hide", "builtin": "dilution"}, format="json"
        ).status_code
        == 201
    )
    api.force_authenticate(member)
    assert len(api.get("/api/lab-tools/").json()) == 2
    assert api.post("/api/lab-tools/", calc, format="json").status_code == 403


def test_scene_counts_what_is_stored_and_finds_the_way(api, make_user, group, compound, lab):
    """The 3D view: bottles per cabinet and room, alerts, clashes, search hits, where-is-it."""
    from datetime import date, timedelta
    from decimal import Decimal

    from apps.inventory.models import Container
    from apps.labs.stock import clashes

    boss = make_user("lm2@example.org", capabilities=["lab_manager"], is_staff=True)
    api.force_authenticate(boss)
    building = api.post("/api/lab-maps/", {"name": "Chem", "kind": "building"}).json()
    api.post(
        "/api/lab-maps/",
        {"name": "First floor", "kind": "floor", "parent": building["id"], "level": 1},
    ).json()
    ground = api.post(
        "/api/lab-maps/",
        {"name": "Ground floor", "kind": "floor", "parent": building["id"], "level": 0},
    ).json()
    lab101 = api.post(
        "/api/lab-maps/", {"name": "Lab 101", "kind": "lab", "location": str(lab["room"].id)}
    ).json()
    room = api.post(
        "/api/lab-map-items/",
        {"map": ground["id"], "kind": "room", "label": "101", "link_map": lab101["id"]},
    ).json()
    cab = api.post(
        "/api/lab-map-items/",
        {
            "map": lab101["id"],
            "kind": "storage",
            "label": "Flammables",
            "storage": str(lab["flam"].id),
            "capacity": 40,
        },
    ).json()

    acetone = compound("Acetone", storage_class="flam_liquid")
    ether = compound("Diethyl ether", storage_class="flam_liquid", is_peroxide_former=True)
    nitric = compound("Nitric acid", storage_class="oxidizer")
    old = date.today() - timedelta(days=400)
    Container.objects.create(
        compound=acetone, group=group, amount=1, unit="L", location=lab["flam"]
    )
    Container.objects.create(
        compound=ether,
        group=group,
        amount=Decimal("0.05"),
        initial_amount=1,
        unit="L",
        location=lab["flam"],
        opened_date=old,
        expiry_date=old,
    )
    Container.objects.create(compound=nitric, group=group, amount=1, unit="L", location=lab["flam"])
    Container.objects.create(
        compound=acetone, group=group, amount=1, unit="L", location=lab["shelf"]
    )
    Container.objects.create(
        compound=acetone, group=group, amount=1, unit="L", location=lab["flam"], status="disposed"
    )

    scene = api.get(f"/api/lab-maps/{building['id']}/scene/", {"q": "acetone"}).json()
    assert [f["name"] for f in scene["floors"]] == ["Ground floor", "First floor"]
    s = scene["stats"][room["id"]]  # the room counts the whole lab (cabinet and shelf)
    assert s["bottles"] == 4 and s["hits"] == 2
    assert s["classes"] == {"flam_liquid": 3, "oxidizer": 1}
    assert s["clashes"] == [["flam_liquid", "oxidizer"]]

    c = api.get(f"/api/lab-maps/{lab101['id']}/scene/").json()["stats"][cab["id"]]
    assert c["bottles"] == 3 and c["hits"] == 0
    assert (c["expired"], c["low"], c["peroxide"], c["conflicts"]) == (1, 1, 1, 1)

    # where is it: a bottle on a shelf inside the drawn cabinet leads to the cabinet
    shelf3 = lab["flam"].children.create(name="Shelf 3", kind="shelf", group=group)
    way = api.get("/api/lab-maps/find/", {"location": str(shelf3.id)}).json()
    assert [t["name"] for t in way["trail"]] == ["Chem", "Ground floor", "Lab 101"]
    assert way["trail"][1]["item"] == room["id"] and way["trail"][2]["item"] == cab["id"]
    assert way["rest"] == "Shelf 3"
    assert api.get("/api/lab-maps/find/", {"location": "nope"}).status_code == 400

    assert clashes(["explosive", "general"]) == [["explosive", "general"]]
    assert clashes(["flam_liquid", "toxic"]) == []
