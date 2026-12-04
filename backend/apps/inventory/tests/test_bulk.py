"""Changing the status or the place of many bottles at once."""

import pytest

from apps.inventory.models import Container, ContainerEvent
from apps.locations.models import Location
from apps.orgs.models import ResearchGroup

pytestmark = pytest.mark.django_db


def test_bulk_status_and_move(api, make_user, member_of, group, compound):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    acid = compound("Acetic acid", "CC(=O)O")
    mine = [
        Container.objects.create(compound=acid, group=group, amount=5, unit="g") for _ in range(3)
    ]
    other_group = ResearchGroup.objects.create(department=group.department, name="Other")
    theirs = Container.objects.create(compound=acid, group=other_group, amount=5, unit="g")
    shelf = Location.objects.create(name="Shelf B", kind="shelf")
    ids = [str(c.id) for c in [*mine, theirs]]

    r = api.post(
        "/api/containers/bulk/",
        {"ids": ids, "status": "almost_finished", "location": str(shelf.id), "note": "audit"},
        format="json",
    )
    assert r.status_code == 200, r.json()
    body = r.json()
    # the other group's bottle can get a status but not be moved: it is reported, not changed
    assert body["done"] == 3
    assert [s["barcode"] for s in body["skipped"]] == [theirs.barcode]
    for c in mine:
        c.refresh_from_db()
        assert c.location == shelf and c.status == "almost_finished"
    assert ContainerEvent.objects.filter(container=mine[0]).count() == 2  # moved + status

    # status only works for bottles the user can see, including another group's
    r = api.post(
        "/api/containers/bulk/", {"ids": [str(theirs.id)], "status": "in_use"}, format="json"
    )
    assert r.json() == {"done": 1, "skipped": []}
    # nothing chosen, or a status that cannot be picked by hand
    assert api.post("/api/containers/bulk/", {"ids": ids}, format="json").status_code == 400
    bad = api.post(
        "/api/containers/bulk/", {"ids": ids[:1], "status": "almost_finished_auto"}, format="json"
    ).json()
    assert bad["done"] == 0 and "not a status" in bad["skipped"][0]["reason"]
    # clearing the place (location null)
    r = api.post("/api/containers/bulk/", {"ids": ids[:2], "location": None}, format="json")
    assert r.json()["done"] == 2
