from decimal import Decimal

import pytest

from apps.eln.models import ReactionComponent
from apps.inventory.models import Container
from apps.orders.models import Supplier, SupplierOffer

pytestmark = pytest.mark.django_db


def test_reaction_cost(api, make_user, member_of, group, compound, settings):
    settings.CHEMTLAB = {**settings.CHEMTLAB, "CURRENCY": "EUR"}
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    arbr = compound("4-Bromoanisole", "COc1ccc(Br)cc1")
    boronic = compound("Phenylboronic acid", "OB(O)c1ccccc1")
    thf = compound("Tetrahydrofuran", "C1CCOC1", density=Decimal("0.889"))
    product = compound("4-Methoxybiphenyl", "COc1ccc(-c2ccccc2)cc1")
    # the aryl bromide comes from a bottle bought at 50 EUR for 100 g -> 0.50 EUR/g
    bottle = Container.objects.create(
        compound=arbr, group=group, amount=100, unit="g", price=50, initial_amount=100
    )
    # boronic acid only has a catalogue price: 25 g for 40 EUR -> 1.60 EUR/g
    SupplierOffer.objects.create(
        compound=boronic,
        supplier=Supplier.objects.get(name="BLD Pharm"),
        package_amount=25,
        package_unit="g",
        price=40,
    )
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Suzuki"}, format="json"
    ).json()
    e = exp["id"]
    rows = [
        dict(role="reactant", compound=arbr, container=bottle, mass_mg=1870),  # 0.935 EUR
        # drawn only (no compound link): matched to the compound by InChIKey
        dict(role="reagent", smiles="OB(O)c1ccccc1", mass_mg=1460),  # 2.336 EUR
        dict(role="solvent", compound=thf, volume_ml=20, density=0.889),  # no price
        dict(role="product", compound=product, mass_mg=1842, actual_mass_mg=1500),
    ]
    for i, r in enumerate(rows):
        ReactionComponent.objects.create(experiment_id=e, position=i, **r)
    data = api.get(f"/api/experiments/{e}/cost/").json()
    by = {r["name"] or r["role"]: r for r in data["rows"]}
    ar = next(r for r in data["rows"] if r["role"] == "reactant")
    assert ar["source"] == "bottle used" and ar["cost"] == pytest.approx(0.94, abs=0.01)
    bo = next(r for r in data["rows"] if r["role"] == "reagent")
    assert bo["cost"] == pytest.approx(2.34, abs=0.01) and bo["source"] == "offer"
    assert data["total"] == pytest.approx(3.27, abs=0.02)
    assert len(data["missing"]) == 1  # THF has no price yet
    # cost per gram of the isolated product (1.5 g)
    assert data["product"]["isolated"] is True
    assert data["per_g_product"] == pytest.approx(3.27 / 1.5, abs=0.02)
    assert by  # rows are named
