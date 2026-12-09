"""Regression tests for the orders audit (December 2026)."""

import pytest

from apps.orders.models import CostCentre, OrderEvent
from apps.orders.prices import parse_price_text
from apps.orgs.models import ResearchGroup

from .test_orders import _act, _order, people  # noqa: F401

pytestmark = pytest.mark.django_db


def test_pi_auto_approval_respects_the_budget(api, people, group, compound):  # noqa: F811
    cc = CostCentre.objects.create(group=group, code="ERC-1", name="Grant", budget=50)
    api.force_authenticate(people["pi"])
    order = _order(api, group, compound("Ethanol", "CCO"), cost_centre=str(cc.id))  # 80 €
    res = _act(api, order["id"], "submit").json()
    assert res["status"] == "submitted"  # waits: over budget needs an explicit decision
    assert _act(api, order["id"], "approve", override_budget=True).json()["status"] == "approved"

    # the PI can also override straight away, and the override is in the log
    order2 = _order(api, group, compound("Methanol", "CO"), cost_centre=str(cc.id))
    res = _act(api, order2["id"], "submit", override_budget=True).json()
    assert res["status"] == "approved"
    assert "budget override" in OrderEvent.objects.filter(order=order2["id"]).last().note


def test_partly_received_order_can_be_cancelled(api, people, group, compound, lab):  # noqa: F811
    api.force_authenticate(people["pi"])
    order = _order(api, group, compound("Toluene", "Cc1ccccc1"))
    _act(api, order["id"], "submit")
    _act(api, order["id"], "place")
    res = api.post(
        f"/api/orders/{order['id']}/receive/",
        {"quantity": 1, "location": str(lab["shelf"].id)},
        format="json",
    )
    assert res.status_code in (200, 201), res.json()
    assert api.get(f"/api/orders/{order['id']}/").json()["status"] == "partial"
    assert _act(api, order["id"], "cancel", note="rest discontinued").json()["status"] == (
        "cancelled"
    )


def test_cost_centre_cannot_move_to_another_group(api, people, group):  # noqa: F811
    other = ResearchGroup.objects.create(department=group.department, name="Other")
    cc = CostCentre.objects.create(group=group, code="ERC-1", name="Grant")
    api.force_authenticate(people["pi"])
    res = api.patch(f"/api/cost-centres/{cc.id}/", {"group": str(other.id)}, format="json")
    assert res.status_code == 400
    cc.refresh_from_db()
    assert cc.group == group


def test_pasted_pack_size_with_a_decimal_comma():
    rows = parse_price_text("2,5 L  € 89,00\n1,000 mL  € 40,00\n")
    assert rows[0]["package_amount"] == 2.5 and rows[0]["price"] == 89.0
    assert rows[1]["package_amount"] == 1000.0
