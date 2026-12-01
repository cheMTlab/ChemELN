import pytest

pytestmark = pytest.mark.django_db


@pytest.fixture
def exp(api, make_user, member_of, group):
    u = make_user("ms@example.org", first_name="Multi", last_name="Step")
    member_of(u)
    api.force_authenticate(u)
    res = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Two steps"}, format="json"
    )
    return res.json()


def _rows(api, exp):
    return api.get(f"/api/experiments/{exp['id']}/").json()["components"]


def test_typing_an_amount_sets_equivalents(api, exp):
    res = api.post(
        f"/api/experiments/{exp['id']}/import-reaction/",
        {"reaction": "CC(=O)O.OCC>>CC(=O)OCC"},
        format="json",
    )
    acid, ethanol, _ = res.json()["components"]
    api.patch(f"/api/reaction-components/{acid['id']}/", {"mmol": 10}, format="json")
    # mass of ethanol typed: 3 eq at 46.07 g/mol
    api.patch(f"/api/reaction-components/{ethanol['id']}/", {"mass_mg": 1382.1}, format="json")
    rows = {c["id"]: c for c in _rows(api, exp)}
    assert rows[ethanol["id"]]["equivalents"] == pytest.approx(3.0, abs=0.01)
    # then a volume typed for the limiting reagent wins over its old mass
    api.patch(f"/api/reaction-components/{acid['id']}/", {"density": 1.049}, format="json")
    api.patch(f"/api/reaction-components/{acid['id']}/", {"volume_ml": 1.145}, format="json")
    rows = {c["id"]: c for c in _rows(api, exp)}
    assert rows[acid["id"]]["mmol"] == pytest.approx(1.145 * 1.049 * 1000 / 60.052, rel=1e-3)
    # ethanol keeps 3 eq, so its amount follows the new scale
    assert rows[ethanol["id"]]["mmol"] == pytest.approx(3 * rows[acid["id"]]["mmol"], rel=1e-3)
    # and equivalents typed again drive the amount
    api.patch(f"/api/reaction-components/{ethanol['id']}/", {"equivalents": 2}, format="json")
    rows = {c["id"]: c for c in _rows(api, exp)}
    assert rows[ethanol["id"]]["mmol"] == pytest.approx(2 * rows[acid["id"]]["mmol"], rel=1e-3)


def test_two_step_sequence_carries_the_product(api, exp):
    base = f"/api/experiments/{exp['id']}"
    api.post(f"{base}/import-reaction/", {"reaction": "CC(=O)O.OCC>>CC(=O)OCC"}, format="json")
    acid, _, ester = _rows(api, exp)
    api.patch(f"/api/reaction-components/{acid['id']}/", {"mmol": 10}, format="json")
    api.patch(f"/api/reaction-components/{ester['id']}/", {"actual_mass_mg": 704.8}, format="json")

    r = api.post(f"{base}/add-step/", {"title": "Reduction"}, format="json")
    assert r.status_code == 201 and r.json()["step"] == 2
    r = api.post(
        f"{base}/import-reaction/",
        {"reaction": "CCOC(C)=O.[Li+].[AlH4-]>>CCO", "step": 2},
        format="json",
    )
    assert r.status_code == 200, r.json()
    data = r.json()
    assert data["steps"][0]["title"] == "Reduction"
    assert (
        ">>" not in data["steps"][0]["reaction_smiles"]
        or "CCO" in data["steps"][0]["reaction_smiles"]
    )
    step1 = [c for c in data["components"] if c["step"] == 1]
    step2 = [c for c in data["components"] if c["step"] == 2]
    assert len(step1) == 3  # step 1 untouched by importing step 2
    carried = next(c for c in step2 if c["is_limiting"])
    assert carried["from_previous"] and carried["smiles"] == ester["smiles"]
    # 704.8 mg of ethyl acetate (88.106 g/mol) = 8.0 mmol
    assert carried["mmol"] == pytest.approx(8.0, abs=0.01)
    # one limiting reagent per step
    assert sum(c["is_limiting"] for c in data["components"]) == 2

    # changing the isolated mass of step 1 updates step 2
    api.patch(f"/api/reaction-components/{ester['id']}/", {"actual_mass_mg": 440.5}, format="json")
    carried = next(c for c in _rows(api, exp) if c["id"] == carried["id"])
    assert carried["mmol"] == pytest.approx(5.0, abs=0.01)

    # conditions per step are edited through the steps list
    steps = data["steps"]
    steps[0]["temperature"] = "0 °C"
    steps[0]["reaction_smiles"] = "C>>C"  # ignored
    r = api.patch(base + "/", {"steps": steps}, format="json")
    assert r.status_code == 200
    assert r.json()["steps"][0]["temperature"] == "0 °C"
    assert r.json()["steps"][0]["reaction_smiles"] != "C>>C"

    # removing step 2 deletes its rows
    r = api.post(f"{base}/remove-step/", {"step": 2}, format="json")
    assert r.status_code == 200
    assert r.json()["steps"] == [] and all(c["step"] == 1 for c in r.json()["components"])
    assert api.post(f"{base}/remove-step/", {"step": 1}, format="json").status_code == 400


def test_depict_many_same_scale(api, exp):
    r = api.post(
        "/api/chem/depict/", {"smiles": ["CCO", "c1ccccc1", "not a smiles"]}, format="json"
    )
    items = r.json()["items"]
    assert items[0]["width"] > 0 and items[1]["height"] > items[0]["height"]
    assert items[2]["svg"] == ""


def test_characterisation_is_validated(api, exp):
    res = api.post(
        f"/api/experiments/{exp['id']}/import-reaction/", {"reaction": "CCO>>CC=O"}, format="json"
    )
    prod = next(c for c in res.json()["components"] if c["role"] == "product")
    url = f"/api/reaction-components/{prod['id']}/"
    ok = api.patch(
        url,
        {"characterization": {"nmr_1h": "δ 9.8 (q, 1H)", "nmr_1h_freq": 400, "hrms_found": ""}},
        format="json",
    )
    assert ok.status_code == 200
    assert ok.json()["characterization"] == {"nmr_1h": "δ 9.8 (q, 1H)", "nmr_1h_freq": "400"}
    bad = api.patch(url, {"characterization": {"bad key!": "x"}}, format="json")
    assert bad.status_code == 400
    bad = api.patch(url, {"characterization": {"nested": {"a": 1}}}, format="json")
    assert bad.status_code == 400


def test_bench_details_type_rating_literature(api, exp, group, compound):
    from apps.inventory.models import Container

    etoh = compound("Ethanol", "CCO")
    bottle = Container.objects.create(compound=etoh, group=group, amount=100, unit="mL")
    base = f"/api/experiments/{exp['id']}"
    r = api.patch(
        base + "/",
        {
            "reaction_type": "Esterification",
            "rating": 4,
            "literature": [
                {"doi": "https://doi.org/10.1021/ja00001a001", "citation": "Fischer 1895"}
            ],
        },
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert r.json()["literature"][0]["doi"] == "10.1021/ja00001a001"
    assert api.patch(base + "/", {"rating": 9}, format="json").status_code == 400
    assert api.get("/api/experiments/?reaction_type=ester&min_rating=4").json()["count"] == 1
    assert api.get("/api/experiments/?min_rating=5").json()["count"] == 0
    # what was actually added is what gets booked out of the bottle
    c = api.post(
        "/api/reaction-components/",
        {"experiment": exp["id"], "role": "solvent", "container": str(bottle.id), "volume_ml": 10},
        format="json",
    ).json()
    api.patch(
        f"/api/reaction-components/{c['id']}/",
        {"used_volume_ml": 12.5, "addition": "in two portions"},
        format="json",
    )
    assert api.post(base + "/deduct-inventory/").status_code == 200
    bottle.refresh_from_db()
    assert float(bottle.amount) == pytest.approx(87.5)


def test_reaction_substructure_search(api, exp, group):
    api.post(
        f"/api/experiments/{exp['id']}/import-reaction/",
        {"reaction": "Brc1ccccc1.OB(O)c1ccccc1>>c1ccc(-c2ccccc2)cc1"},
        format="json",
    )
    other = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Ester"}, format="json"
    ).json()
    api.post(
        f"/api/experiments/{other['id']}/import-reaction/",
        {"reaction": "CC(=O)O.OCC>>CC(=O)OCC"},
        format="json",
    )

    def codes(q):
        return {e["id"] for e in api.get(f"/api/experiments/?{q}").json()["results"]}

    biaryl = "c1ccccc1-c1ccccc1"
    assert codes(f"substructure={biaryl}&sub_role=product") == {exp["id"]}
    assert codes(f"substructure={biaryl}&sub_role=starting") == set()
    assert codes("substructure=C(=O)OCC") == {other["id"]}  # any ethyl ester
    assert api.get("/api/experiments/?substructure=C1CC(").status_code == 400
