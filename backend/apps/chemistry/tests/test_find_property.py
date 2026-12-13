"""Find a property: instant descriptors, logP and pKa recipes."""

import pytest

from apps.chemistry import compute, descriptors
from apps.chemistry.models import ComputeJob

pytestmark = pytest.mark.django_db


def test_descriptors_and_sites(api, make_user):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/descriptors/", {"structure": "CC(=O)Oc1ccccc1C(=O)O"}, format="json")
    assert r.status_code == 200, r.content
    d = r.json()
    assert d["logp_crippen"] == pytest.approx(1.31, abs=0.01) and d["lipinski_violations"] == []
    assert -3 < d["log_s_esol"] < -1 and 0 < d["qed"] < 1
    (site,) = d["acid_sites"]
    assert site["what"] == "aromatic carboxylic acid" and site["ref_pka"] == 4.20


def test_sites_skip_amides_and_find_bases():
    from rdkit import Chem

    s = descriptors.sites(Chem.MolFromSmiles("CC(=O)Nc1ccc(N(C)C)cc1"))
    assert [(x["kind"], x["what"]) for x in s] == [("base", "aniline N")]


def test_warnings_for_what_xtb_cannot_do():
    from rdkit import Chem

    nitro = Chem.MolFromSmiles("Oc1ccc(cc1)[N+](=O)[O-]")
    assert "nitro" in descriptors.pka_warning(nitro, 7.0, 9.99)
    phenol = Chem.MolFromSmiles("Oc1ccc(C)cc1")
    assert descriptors.pka_warning(phenol, 10.9, 9.99) == ""
    assert "Unreliable" in descriptors.pka_warning(phenol, -3.0, 9.99)


def test_isodesmic_arithmetic():
    # the reference itself: pKa(ref) back
    assert descriptors.pka_from({"hx": -1, "x": -0.5, "ref_hx": -1, "ref_x": -0.5}, 4.76) == 4.76
    # 1.364 kcal/mol per unit at 298 K
    g = {"hx": 0, "x": 1.364 / 627.5094740631, "ref_hx": 0, "ref_x": 0}
    assert descriptors.pka_from(g, 5.0) == pytest.approx(6.0, abs=0.01)
    assert descriptors.logp_from(0.0, -1.364 / 627.5094740631) == pytest.approx(1.0, abs=0.01)


@pytest.fixture
def xtb(monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}" if name == "xtb" else None)
    monkeypatch.setattr(compute, "dispatch", lambda job: None)


def test_logp_chain(api, make_user, xtb):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/logp/", {"structure": "CCO"}, format="json")
    assert r.status_code == 201, r.content
    jobs = {j.options["role"]: j for j in ComputeJob.objects.filter(workflow=r.json()["workflow"])}
    assert jobs["logp_water"].options["solvent"] == "water"
    assert jobs["logp_octanol"].start_from == "step:0"
    for role, e in (("logp_water", -10.0), ("logp_octanol", -10.0 + 0.5 / 627.5094740631)):
        jobs[role].status, jobs[role].energy_eh = "done", e
        jobs[role].save()
    res = api.get(f"/api/chem/logp/{r.json()['workflow']}/").json()
    assert res["logp"] == pytest.approx(-0.37, abs=0.01) and res["complete"]


def test_pka_chain_for_an_amine(api, make_user, xtb):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/pka/", {"structure": "CCN", "atom": 2, "kind": "base"}, format="json")
    assert r.status_code == 201, r.content
    jobs = {j.options["role"]: j for j in ComputeJob.objects.filter(workflow=r.json()["workflow"])}
    assert jobs["pka_x"].options["charge"] == 0 and jobs["pka_hx"].options["charge"] == 1
    assert jobs["ref_hx"].options["label"] == "C[NH3+]" and jobs["ref_x"].options["charge"] == 0
    assert jobs["pka_x"].options["pka_site"]["what"] == "primary amine N"
    assert all(j.options["solvent"] == "water" and j.kind == "xtb_hess" for j in jobs.values())
    bad = api.post("/api/chem/pka/", {"structure": "CCN", "atom": 0, "kind": "acid"}, format="json")
    assert bad.status_code == 400


def _geometry(smiles):
    from apps.chemistry import compchem, sterics

    x = compchem.describe(smiles, outputs=("xyz",))["xyz"]
    els, pos = sterics.parse_xyz(x)
    return x, els, sterics.bonds(els, pos)


def test_sterimol_matches_the_tables():
    from apps.chemistry import sterics

    x, els, nb = _geometry("CC(C)C")
    h = next(j for j in nb[1] if els[j] == "H")
    t = sterics.sterimol(x, h, 1)  # tert-butyl: L 4.2, B1 2.6-2.9, B5 3.0-3.3 (Bondi radii)
    assert 4.0 < t["L"] < 4.4 and 2.5 < t["B1"] < 3.0 and 2.9 < t["B5"] < 3.4
    with pytest.raises(sterics.StericError):
        sterics.sterimol(*_geometry("C1CCCCC1")[:1], 0, 1)  # a ring bond


def test_buried_volume_grows_with_bulk_and_the_endpoint(api, make_user):
    from apps.chemistry import sterics

    small = sterics.buried_volume(_geometry("CP(C)C")[0], 1)["percent_buried"]
    big = sterics.buried_volume(_geometry("CC(C)(C)P(C(C)(C)C)C(C)(C)C")[0], 4)["percent_buried"]
    assert 0 < small < big < 100
    api.force_authenticate(make_user())
    x, els, nb = _geometry("CC(C)C")
    h = next(j for j in nb[1] if els[j] == "H")
    r = api.post("/api/chem/sterics/", {"xyz": x, "sterimol": [h, 1], "center": 1}, format="json")
    assert r.status_code == 200, r.content
    d = r.json()
    assert d["sasa"] > 100 and d["vdw_volume"] > 50 and d["sterimol"]["atoms"] == 13
    assert 0 < d["buried"]["percent_buried"] < 100
    bad = api.post("/api/chem/sterics/", {"xyz": x, "sterimol": [0, 3]}, format="json")
    assert bad.status_code == 400
