"""Bottles booked automatically by reactions, statuses, the trash bin, label codes, SDS links."""

from decimal import Decimal

import pytest

from apps.inventory.models import Container, StatusOption

pytestmark = pytest.mark.django_db


@pytest.fixture
def chemist(api, make_user, member_of):
    u = make_user("ada@example.org", first_name="Ada", last_name="Bloggs")
    member_of(u)
    api.force_authenticate(u)
    return u


def _exp(api, group):
    r = api.post("/api/experiments/", {"group": str(group.id), "title": "Test"}, format="json")
    assert r.status_code == 201, r.json()
    return r.json()


def _row(api, exp, bottle, **amounts):
    r = api.post(
        "/api/reaction-components/",
        {
            "experiment": exp["id"],
            "role": "reactant",
            "container": str(bottle.id),
            "is_limiting": True,
            **amounts,
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    return r.json()


def test_reaction_rows_book_their_bottle_immediately(api, chemist, group, compound):
    etoh = compound("Ethanol", "CCO", density=Decimal("0.789"))
    bottle = Container.objects.create(compound=etoh, group=group, amount=100, unit="mL")
    exp = _exp(api, group)  # status 'planned': booked anyway
    row = _row(api, exp, bottle, volume_ml=5)
    bottle.refresh_from_db()
    assert bottle.amount == Decimal("95")
    api.patch(f"/api/reaction-components/{row['id']}/", {"volume_ml": 8}, format="json")
    bottle.refresh_from_db()
    assert bottle.amount == Decimal("92")  # only the difference
    # what was actually added wins over the plan
    api.patch(f"/api/reaction-components/{row['id']}/", {"used_volume_ml": 6}, format="json")
    bottle.refresh_from_db()
    assert bottle.amount == Decimal("94")
    # a mass from a liquid bottle: through the density
    api.patch(
        f"/api/reaction-components/{row['id']}/",
        {"used_volume_ml": None, "used_mass_mg": 789},
        format="json",
    )
    bottle.refresh_from_db()
    assert bottle.amount == Decimal("99")  # 789 mg / 0.789 g/mL = 1 mL
    api.delete(f"/api/reaction-components/{row['id']}/")
    bottle.refresh_from_db()
    assert bottle.amount == Decimal("100")  # given back
    kinds = list(bottle.events.values_list("kind", flat=True))
    assert "used" in kinds and "returned" in kinds


def test_almost_finished_automatic_and_by_user(api, chemist, group, compound, make_user, member_of):
    acid = compound("Acetic acid", "CC(=O)O")
    bottle = Container.objects.create(compound=acid, group=group, amount=1000, unit="mg")
    exp = _exp(api, group)
    _row(api, exp, bottle, mass_mg=950)
    bottle.refresh_from_db()
    assert bottle.status == "almost_finished_auto" and bottle.auto_status == "almost_finished_auto"
    assert "5.0% left" in bottle.auto_note
    # a technician (anyone) can set a status; both messages stay visible
    viewer = make_user("viewer@example.org")
    member_of(viewer, role="technician")
    api.force_authenticate(viewer)
    r = api.post(
        f"/api/containers/{bottle.id}/status/",
        {"status": "almost_finished", "note": "~40 mg"},
        format="json",
    )
    assert r.status_code == 200, r.json()
    d = r.json()
    assert d["status"] == "almost_finished" and d["auto_status"] == "almost_finished_auto"
    assert d["auto_note"] and d["status_note"] == "~40 mg"
    r = api.post(f"/api/containers/{bottle.id}/status/", {"status": "in_use"}, format="json")
    assert r.json()["in_use_by_name"] and r.json()["status_label"].startswith("In use by")
    # the system-only status cannot be picked by hand
    bad = api.post(
        f"/api/containers/{bottle.id}/status/", {"status": "almost_finished_auto"}, format="json"
    )
    assert bad.status_code == 400


def test_finished_bottle_goes_to_the_trash_when_others_remain(api, chemist, group, compound):
    acid = compound("Acetic acid", "CC(=O)O")
    a = Container.objects.create(compound=acid, group=group, amount=100, unit="mg")
    b = Container.objects.create(compound=acid, group=group, amount=100, unit="mg")
    r = api.post(f"/api/containers/{a.id}/use/", {"amount": "100", "unit": "mg"}, format="json")
    assert r.json()["status"] == "finished" and r.json()["trashed_at"]
    ids = [c["id"] for c in api.get("/api/containers/").json()["results"]]
    assert str(a.id) not in ids and str(b.id) in ids
    trash = [c["id"] for c in api.get("/api/containers/?trash=1").json()["results"]]
    assert trash == [str(a.id)]
    # the last bottle stays (finished, visible) so people know to reorder
    r = api.post(f"/api/containers/{b.id}/status/", {"status": "finished"}, format="json")
    assert r.json()["status"] == "finished" and r.json()["trashed_at"] is None
    assert api.post(f"/api/containers/{a.id}/restore/").json()["trashed_at"] is None


def test_label_codes_by_carbon_count(group, compound):
    etoh = compound("Ethanol", "CCO")
    nacl = compound("Sodium chloride", "[Na+].[Cl-]")
    c1 = Container.objects.create(compound=etoh, group=group, amount=1, unit="mL")
    c2 = Container.objects.create(compound=etoh, group=group, amount=1, unit="mL")
    c3 = Container.objects.create(compound=nacl, group=group, amount=1, unit="g")
    assert (c1.label_code, c2.label_code, c3.label_code) == ("C02-1", "C02-2", "C00-1")


def test_admin_manages_statuses(api, chemist, make_user):
    r = api.post(
        "/api/container-statuses/", {"key": "quarantine", "label": "Quarantined"}, format="json"
    )
    assert r.status_code == 403
    admin = make_user("root@example.org", is_staff=True)
    api.force_authenticate(admin)
    r = api.post(
        "/api/container-statuses/",
        {"key": "quarantine", "label": "Quarantined", "color": "red"},
        format="json",
    )
    assert r.status_code == 201, r.json()
    system = StatusOption.objects.get(key="available")
    assert api.delete(f"/api/container-statuses/{system.id}/").status_code == 400
    keys = [s["key"] for s in api.get("/api/container-statuses/").json()]
    assert {"available", "almost_finished", "in_use", "finished", "quarantine"} <= set(keys)


def test_anyone_can_add_an_sds_link(api, make_user, member_of, group, compound):
    acid = compound("Acetic acid", "CC(=O)O")
    viewer = make_user("viewer@example.org")
    member_of(viewer, role="technician")
    api.force_authenticate(viewer)
    r = api.post(
        "/api/sds/",
        {"compound": str(acid.id), "url": "https://example.org/acetic.pdf", "supplier": "Example"},
        format="json",
    )
    assert r.status_code == 201, r.json()
    bottle = Container.objects.create(compound=acid, group=group, amount=1, unit="g")
    links = api.get(f"/api/containers/{bottle.id}/").json()["sds_links"]
    assert links[0]["url"] == "https://example.org/acetic.pdf"
