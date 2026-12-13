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


def test_carbon_acid_sites_and_their_references():
    from rdkit import Chem

    def ch(smi):
        return [x for x in descriptors.sites(Chem.MolFromSmiles(smi)) if x.get("ch")]

    (acetone,) = ch("CC(C)=O")  # the two methyls are one site
    assert acetone["what"] == "C–H next to a ketone" and acetone["scale"] == "DMSO"
    assert acetone["ref_pka"] == 26.5 and acetone["other_form"] == "[CH2-]C(C)=O"
    (mal,) = ch("CCOC(=O)CC(=O)OCC")  # the ester CH2/CH3 groups are not acidic
    assert mal["what"] == "1,3-dicarbonyl C–H" and mal["ref_acid"] == "CCOC(=O)CC(=O)OCC"
    assert {x["what"] for x in ch("Cc1ccccc1")} == {"benzylic C–H"}
    assert {x["what"] for x in ch("CC[N+](=O)[O-]")} == {"C–H next to a nitro group"}
    (nitrile,) = ch("N#CCc1ccccc1")  # benzylic too, but the nitrile class comes first
    assert nitrile["reliable"] is False and "3–7 pKa units" in nitrile["note"]
    assert ch("CC(=O)OC") == [] and ch("CC=O") == []  # esters and aldehydes: not benchmarked


def test_carbon_acid_chain_runs_in_dmso_with_conformer_searches(api, make_user, xtb):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/pka/", {"structure": "CC(=O)c1ccccc1", "atom": 0, "kind": "acid"},
                 format="json")  # fmt: skip
    assert r.status_code == 201, r.content
    jobs = list(ComputeJob.objects.filter(workflow=r.json()["workflow"]).order_by("step"))
    assert [j.kind for j in jobs] == ["xtb_confs", "xtb_hess"] * 4
    assert all(j.options["solvent"] == "dmso" for j in jobs)
    roles = [j.options["role"] for j in jobs]
    assert roles[1::2] == ["pka_hx", "pka_x", "ref_hx", "ref_x"]
    assert roles[0::2] == ["pka_hx_confs", "pka_x_confs", "ref_hx_confs", "ref_x_confs"]
    for k in range(1, 8, 2):  # each opt+freq starts from its own conformer search
        assert jobs[k].start_from == f"step:{k - 1}" and jobs[k].input_xyz == ""
    assert jobs[2].smiles == "[CH2-]C(=O)c1ccccc1" and jobs[2].options["charge"] == -1
    assert jobs[6].smiles == "[CH2-]C(C)=O"
    nitrile = api.post("/api/chem/pka/", {"structure": "N#CCc1ccccc1", "atom": 2,
                                          "kind": "acid"}, format="json")  # fmt: skip
    assert nitrile.status_code == 400 and "DFT" in str(nitrile.json())


def test_carbon_acid_results_are_marked_approximate():
    from rdkit import Chem

    mol = Chem.MolFromSmiles("CC[N+](=O)[O-]")
    assert descriptors.pka_warning(mol, 16.0, 17.2, ch=True) == ""  # nitro is fine here
    assert "Unreliable" in descriptors.pka_warning(mol, 16.0, 17.2)  # but not for O–H/N–H
    assert "far from" in descriptors.pka_warning(mol, 30.0, 17.2, ch=True)
