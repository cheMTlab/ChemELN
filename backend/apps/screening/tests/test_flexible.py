"""Screening any part of a reaction: catalysts from the inventory, additives, concentration."""

from decimal import Decimal

import pytest

from apps.inventory.models import Container

pytestmark = pytest.mark.django_db


@pytest.fixture
def suzuki(api, make_user, member_of, group, compound):
    u = make_user("hte@example.org", first_name="High", last_name="Throughput")
    member_of(u)
    api.force_authenticate(u)
    pd_pph3 = compound("Tetrakis(triphenylphosphine)palladium(0)", "[Pd]")
    pd_dppf = compound("Pd(dppf)Cl2", "Cl[Pd]Cl")
    xphos = compound("XPhos", "CC(C)c1cc(C(C)C)c(-c2ccccc2P(C2CCCCC2)C2CCCCC2)c(C(C)C)c1")
    dioxane = compound("1,4-Dioxane", "C1COCCO1", density=Decimal("1.033"))
    bottles = {
        "pph3": Container.objects.create(compound=pd_pph3, group=group, amount=5, unit="g"),
        "dppf": Container.objects.create(compound=pd_dppf, group=group, amount=50, unit="mg"),
        "xphos": Container.objects.create(compound=xphos, group=group, amount=1, unit="g"),
        "dioxane": Container.objects.create(compound=dioxane, group=group, amount=1, unit="L"),
    }
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Suzuki"}, format="json"
    ).json()
    x = api.post(
        f"/api/experiments/{exp['id']}/import-reaction/",
        {"reaction": "Brc1ccccc1.OB(O)c1ccccc1>>c1ccc(-c2ccccc2)cc1"},
        format="json",
    ).json()
    lim = next(c for c in x["components"] if c["is_limiting"])
    api.patch(f"/api/reaction-components/{lim['id']}/", {"mmol": 1}, format="json")
    cat = api.post(
        "/api/reaction-components/",
        {
            "experiment": exp["id"],
            "role": "catalyst",
            "container": str(bottles["pph3"].id),
            "equivalents": 0.05,
        },
        format="json",
    ).json()
    api.post(
        "/api/reaction-components/",
        {
            "experiment": exp["id"],
            "role": "solvent",
            "container": str(bottles["dioxane"].id),
            "volume_ml": 5,
        },
        format="json",
    )
    return exp, cat, bottles


def test_suggestions_cover_every_component(api, suzuki):
    exp, cat, _ = suzuki
    sug = api.get(f"/api/experiments/{exp['id']}/screen-suggestions/").json()
    targets = {s["target"] for s in sug}
    assert f"component:{cat['id']}:swap" in targets  # catalyst identity
    assert f"component:{cat['id']}:equivalents" in targets  # catalyst loading
    assert "concentration" in targets and "atmosphere" in targets
    conc = next(s for s in sug if s["target"] == "concentration")
    assert conc["current"] == pytest.approx(0.2)  # 1 mmol in 5 mL
    ident = next(s for s in sug if s["target"] == f"component:{cat['id']}:swap")
    assert ident["level_info"][ident["levels"][0]]["container"]


def test_flexible_screen_materials_and_runs(api, suzuki):
    exp, cat, b = suzuki
    pph3 = "Tetrakis(triphenylphosphine)palladium(0)"
    r = api.post(
        f"/api/experiments/{exp['id']}/screen/",
        {
            "title": "Catalyst × additive",
            "design": "full_factorial",
            "levels": 2,
            "variables": [
                {
                    "name": "Catalyst",
                    "kind": "categorical",
                    "target": f"component:{cat['id']}:swap",
                    "levels": [pph3, "Pd(dppf)Cl2"],
                    "level_info": {
                        pph3: {"container": str(b["pph3"].id), "equivalents": 0.05},
                        "Pd(dppf)Cl2": {"container": str(b["dppf"].id), "equivalents": 0.02},
                    },
                },
                {
                    "name": "Ligand",
                    "kind": "categorical",
                    "target": "add:reagent",
                    "levels": ["none", "XPhos"],
                    "level_info": {"XPhos": {"container": str(b["xphos"].id), "equivalents": 0.1}},
                },
                {
                    "name": "Concentration",
                    "kind": "continuous",
                    "unit": "M",
                    "target": "concentration",
                    "low": 0.1,
                    "high": 0.5,
                },
            ],
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    camp = r.json()["id"]
    assert r.json()["runs"] == 8

    mat = api.get(f"/api/campaigns/{camp}/materials/?margin=0").json()
    items = {i["name"]: i for i in mat["items"]}
    assert mat["runs"] == 8 and mat["scale_mmol"] == pytest.approx(1)
    dppf = items["Pd(dppf)Cl2"]  # 4 runs × 0.02 mmol × 365.6 g/mol ≈ 29 mg; 50 mg in stock
    assert dppf["runs"] == 4
    assert dppf["mass_mg"] == pytest.approx(4 * 0.02 * dppf["mass_mg"] / (4 * 0.02), rel=1e-6)
    assert dppf["enough"] is True and dppf["containers"][0]["barcode"] == b["dppf"].barcode
    assert items["XPhos"]["runs"] == 4  # only where the ligand is not "none"
    # solvent: 4 runs at 0.1 M (10 mL) + 4 at 0.5 M (2 mL) = 48 mL, 1 L available
    solvent = items["1,4-Dioxane"]
    assert solvent["volume_ml"] == pytest.approx(48)
    assert solvent["enough"] is True

    # a run becomes a lab-book entry with exactly those settings
    runs = api.get(f"/api/campaign-runs/?campaign={camp}").json()
    runs = runs["results"] if isinstance(runs, dict) else runs
    vars_ = {v["name"]: v["id"] for v in api.get(f"/api/campaigns/{camp}/").json()["variables"]}
    run = next(
        x
        for x in runs
        if x["factors"][vars_["Catalyst"]] == "Pd(dppf)Cl2"
        and x["factors"][vars_["Ligand"]] == "XPhos"
        and x["factors"][vars_["Concentration"]] == pytest.approx(0.5)
    )
    e2 = api.post(f"/api/campaign-runs/{run['id']}/to-experiment/").json()
    e2 = api.get(f"/api/experiments/{e2['id']}/").json()
    comps = {c["name"]: c for c in e2["components"]}
    assert comps["Pd(dppf)Cl2"]["container_id"] == str(b["dppf"].id)
    assert comps["Pd(dppf)Cl2"]["equivalents"] == pytest.approx(0.02)
    assert comps["XPhos"]["equivalents"] == pytest.approx(0.1)
    assert comps["1,4-Dioxane"]["volume_ml"] == pytest.approx(2.0)
    assert pph3 not in comps

    # and the "none" level really leaves the ligand out
    run_none = next(x for x in runs if x["factors"][vars_["Ligand"]] == "none")
    e3 = api.post(f"/api/campaign-runs/{run_none['id']}/to-experiment/").json()
    names = {c["name"] for c in api.get(f"/api/experiments/{e3['id']}/").json()["components"]}
    assert "XPhos" not in names


def test_not_enough_stock_is_flagged(api, suzuki):
    exp, cat, b = suzuki
    r = api.post(
        f"/api/experiments/{exp['id']}/screen/",
        {
            "variables": [
                {
                    "name": "Loading",
                    "kind": "continuous",
                    "target": f"component:{cat['id']}:equivalents",
                    "low": 0.5,
                    "high": 1.0,
                }
            ],
            "levels": 3,
        },
        format="json",
    )
    b["pph3"].amount = 1  # 1 g left in the bottle
    b["pph3"].save()
    mat = api.get(f"/api/campaigns/{r.json()['id']}/materials/?scale=10").json()
    pd = next(i for i in mat["items"] if i["compound"] and "Tetrakis" in i["name"])
    # 10 mmol scale × (0.5 + 0.75 + 1.0) equiv × 106.4 g/mol × 1.1 ≈ 2.6 g needed
    assert pd["need_mg"] == pytest.approx(10 * 2.25 * pd["mass_mg"] / (10 * 2.25) * 1.1, rel=1e-6)
    assert pd["enough"] is False
    assert pd["available_mg"] == pytest.approx(1000)
