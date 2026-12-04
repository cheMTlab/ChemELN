"""Automatic approval, order by structure, editable supplier list, root vs staff."""

import pytest

from apps.inventory.models import Container
from apps.orders.models import Supplier

pytestmark = pytest.mark.django_db


@pytest.fixture
def member(make_user, member_of):
    u = make_user("member@example.org")
    member_of(u)
    return u


def _order(api, group, compound, price="40.00", **extra):
    r = api.post(
        "/api/orders/",
        {
            "group": str(group.id),
            "compound": str(compound.id),
            "package_amount": "500",
            "package_unit": "mL",
            "quantity": 2,
            "unit_price": price,
            "supplier_name": "Acme",
            **extra,
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    return r.json()


def test_small_orders_are_approved_automatically(api, member, group, compound, make_user):
    etoh = compound("Ethanol", "CCO")
    admin = make_user("admin@example.org", is_staff=True)
    api.force_authenticate(member)
    # members cannot set the limit
    assert (
        api.patch("/api/site-settings/", {"auto_approve_limit": "100"}, format="json").status_code
        == 403
    )
    api.force_authenticate(admin)
    assert (
        api.patch("/api/site-settings/", {"auto_approve_limit": "100"}, format="json").status_code
        == 200
    )
    api.force_authenticate(member)
    cheap = _order(api, group, etoh, price="40.00")  # 2 × 40 = 80 ≤ 100
    r = api.post(f"/api/orders/{cheap['id']}/transition/", {"action": "submit"}, format="json")
    assert r.json()["status"] == "approved"
    dear = _order(api, group, etoh, price="60.00")  # 120 > 100
    r = api.post(f"/api/orders/{dear['id']}/transition/", {"action": "submit"}, format="json")
    assert r.json()["status"] == "submitted"


def test_order_by_structure_fills_from_last_year(api, member, group, compound):
    etoh = compound("Ethanol", "CCO")
    sup = Supplier.objects.create(name="Acme Chemicals")
    Container.objects.create(compound=etoh, group=group, amount=50, unit="mL")
    api.force_authenticate(member)
    o = _order(api, group, etoh, supplier=str(sup.id), catalog_number="E-123")
    api.post(f"/api/orders/{o['id']}/transition/", {"action": "submit"}, format="json")
    r = api.post("/api/orders/prefill/", {"structure": "OCC"}, format="json")  # another SMILES
    assert r.status_code == 200, r.json()
    d = r.json()
    assert d["compound"] == str(etoh.id) and len(d["in_stock"]) == 1
    last = d["last_order"]
    assert last["supplier"] == str(sup.id) and last["catalog_number"] == "E-123"
    assert last["package_amount"] == "500.0000" and last["quantity"] == 2
    new = api.post("/api/orders/prefill/", {"structure": "CCCCO"}, format="json").json()
    assert new["compound"] is None and new["last_order"] is None and new["formula"] == "C4H10O"


def test_inventory_editors_maintain_suppliers(api, member, make_user, member_of):
    assert Supplier.objects.count() >= 50  # the starting list
    viewer = make_user("viewer@example.org")
    member_of(viewer, role="viewer")
    api.force_authenticate(viewer)
    assert api.post("/api/suppliers/", {"name": "New Co"}, format="json").status_code == 403
    api.force_authenticate(member)
    r = api.post("/api/suppliers/", {"name": "New Co"}, format="json")
    assert r.status_code == 201
    sid = r.json()["id"]
    assert (
        api.patch(f"/api/suppliers/{sid}/", {"name": "New Co Ltd"}, format="json").status_code
        == 200
    )
    assert api.delete(f"/api/suppliers/{sid}/").status_code == 204


def test_root_is_not_implied_by_staff(api, make_user):
    admin = make_user("admin@example.org", is_staff=True)
    root = make_user("root@example.org", capabilities=["root"])
    api.force_authenticate(admin)
    assert "root" not in api.get("/api/me/").json()["capabilities"]
    assert api.patch("/api/site-settings/", {"site_name": "LabX"}, format="json").status_code == 403
    api.force_authenticate(root)
    r = api.patch(
        "/api/site-settings/", {"site_name": "LabX", "setup_profile": "university"}, format="json"
    )
    assert r.status_code == 200 and r.json()["site_name"] == "LabX"
    assert api.get("/api/config/").json()["site_name"] == "LabX"


def test_supplier_list_is_paged_like_every_list(api, make_user):
    """The order form reads `results`: an unpaged list broke the new-order form."""
    api.force_authenticate(make_user())
    body = api.get("/api/suppliers/", {"page_size": 200}).json()
    assert "results" in body and body["count"] >= 50
