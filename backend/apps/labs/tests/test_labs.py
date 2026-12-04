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
