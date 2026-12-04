"""Screening runs book their bottles like reactions do; the campaign shows the reaction."""

from decimal import Decimal

import pytest

from apps.inventory.models import Container

pytestmark = pytest.mark.django_db


def test_runs_book_bottles_and_give_them_back(api, make_user, member_of, group, compound):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    acid = compound("Benzoic acid", "OC(=O)c1ccccc1")
    bottle = Container.objects.create(compound=acid, group=group, amount=5000, unit="mg")
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Esterification"}, format="json"
    ).json()
    api.patch(
        f"/api/experiments/{exp['id']}/",
        {"reaction_smiles": "OC(=O)c1ccccc1.CO>>COC(=O)c1ccccc1"},
        format="json",
    )
    api.post(
        "/api/reaction-components/",
        {
            "experiment": exp["id"],
            "role": "reactant",
            "container": str(bottle.id),
            "mass_mg": 100,
            "is_limiting": True,
        },
        format="json",
    )
    bottle.refresh_from_db()
    assert bottle.amount == Decimal("4900")  # the reaction itself
    camp = api.post(
        "/api/campaigns/",
        {"group": str(group.id), "source_experiment": exp["id"], "title": "Temperature screen"},
        format="json",
    )
    assert camp.status_code == 201, camp.json()
    c = camp.json()
    assert c["reaction_display"].startswith("OC(=O)c1ccccc1") and c["source_code"] == exp["code"]
    api.post(
        "/api/campaign-variables/",
        {
            "campaign": c["id"],
            "name": "T",
            "kind": "continuous",
            "low": 20,
            "high": 80,
            "target": "temperature",
        },
        format="json",
    )
    runs = api.post(
        f"/api/campaigns/{c['id']}/generate/",
        {"design": "random", "n": 3, "seed": 1},
        format="json",
    )
    assert runs.status_code == 201, runs.json()
    bottle.refresh_from_db()
    assert float(bottle.amount) == pytest.approx(4600, abs=0.1)  # 3 runs × 100 mg (via mmol)
    run_id = runs.json()[0]["id"]
    api.delete(f"/api/campaign-runs/{run_id}/")
    bottle.refresh_from_db()
    assert float(bottle.amount) == pytest.approx(4700, abs=0.1)  # the deleted run gave it back
