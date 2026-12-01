from decimal import Decimal

import pytest

from apps.inventory.models import Container
from apps.orders.models import Order, Supplier
from apps.orders.prices import parse_price_text

pytestmark = pytest.mark.django_db


def test_parse_price_text():
    text = """Size\tPrice\tStock
    25g\t€ 18,50\tIn stock
    100 g   € 45.00   2-3 weeks
    1kg  1.234,00 €
    500 mL $120
    note: 25 g again € 99
    """
    rows = parse_price_text(text)
    assert rows[0] == {
        "package_amount": 25.0,
        "package_unit": "g",
        "price": 18.5,
        "currency": "EUR",
    }
    assert rows[1]["price"] == 45.0
    assert rows[2] == {
        "package_amount": 1.0,
        "package_unit": "kg",
        "price": 1234.0,
        "currency": "EUR",
    }
    assert rows[3]["package_unit"] == "mL" and rows[3]["currency"] == "USD"
    assert len(rows) == 4  # the duplicate 25 g line is dropped


def test_compare_prices(api, make_user, member_of, group, compound, settings):
    settings.CHEMTLAB = {**settings.CHEMTLAB, "CURRENCY": "EUR"}
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    thf = compound("Tetrahydrofuran", "C1CCOC1", density=Decimal("0.889"), cas="109-99-9")
    sigma = Supplier.objects.get(name="Sigma-Aldrich")
    r = api.post(
        "/api/supplier-offers/",
        {
            "compound": str(thf.id),
            "supplier": str(sigma.id),
            "package_amount": "1",
            "package_unit": "L",
            "price": "88.90",
            "catalog_number": "186562",
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    api.post(
        "/api/supplier-offers/",
        {
            "compound": str(thf.id),
            "supplier_name": "Cheap Chem",
            "package_amount": "100",
            "package_unit": "g",
            "price": "30",
        },
        format="json",
    )
    assert (
        api.post(
            "/api/supplier-offers/",
            {"compound": str(thf.id), "package_amount": "1", "package_unit": "g", "price": "1"},
            format="json",
        ).status_code
        == 400
    )  # no supplier
    Order.objects.create(
        group=group,
        requested_by=u,
        compound=thf,
        supplier_name="Acme",
        package_amount=2.5,
        package_unit="L",
        unit_price=150,
        status="received",
    )
    Container.objects.create(
        compound=thf, group=group, amount=500, unit="mL", price=40, supplier="Old stock"
    )
    data = api.get(f"/api/compounds/{thf.id}/prices/").json()
    entries = data["entries"]
    assert {e["source"] for e in entries} == {"offer", "order", "bottle"}
    # 1 L THF = 889 g -> 0.1 €/g; the cheapest per gram is ranked first
    sig = next(e for e in entries if e["supplier"] == "Sigma-Aldrich")
    assert sig["per_g"] == pytest.approx(0.1, abs=1e-3)
    assert sig["per_mol"] == pytest.approx(0.1 * 72.11, rel=0.01)
    assert entries[0]["best"] and entries[0]["supplier"] == "Acme"  # 150/2222 g = 0.0675
    assert entries[-1]["supplier"] == "Cheap Chem" and entries[-1]["times_best"] > 4
    # every supplier's catalogue opens on the CAS number
    links = {s["name"]: s["url"] for s in data["sites"]}
    assert links["BLD Pharm"] == "https://www.bldpharm.com/products/109-99-9.html"
    assert "109-99-9" in links["Fluorochem"]
    # the 500 mL bottle on the shelf is reported (444.5 g of THF)
    assert data["stock"]["bottles"] == 1
    assert data["stock"]["grams"] == pytest.approx(444.5)
