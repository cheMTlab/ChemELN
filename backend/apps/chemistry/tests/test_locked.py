"""One locked 3D geometry for every calculation; its stereo measured in 3D; CAS numbers."""

import pytest

from apps.chemistry import compute, pubchem
from apps.chemistry.models import Compound, ComputeJob

DRAWN = "C/C=C/C(=O)N[C@@H](C)c1ccccc1"


@pytest.fixture
def xtb(monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)


def _studio(api, structure):
    r = api.post(
        "/api/chem/studio/", {"structure": structure, "outputs": ["ids", "xyz"]}, format="json"
    )
    assert r.status_code == 200, r.json()
    return r.json()


def test_geometry_report_measures_the_drawn_stereo_in_3d(api, make_user):
    api.force_authenticate(make_user())
    r = _studio(api, DRAWN)
    rep = {x["kind"]: x for x in r["geometry_stereo"]}
    assert rep["centre"]["want"] == rep["centre"]["got"] and rep["centre"]["ok"]
    assert rep["double_bond"]["want"] == "E" and rep["double_bond"]["ok"]
    assert rep["amide"]["ok"] and rep["enone"]["ok"]
    assert all(x["ok"] for x in r["geometry_stereo"])
    assert len(r["keep_conformations"]) == 2


def test_every_start_endpoint_uses_the_locked_xyz(api, make_user, xtb):
    api.force_authenticate(make_user())
    r = _studio(api, DRAWN)
    locked = {
        "input_xyz": r["xyz"],
        "smiles": r["molecules"][0]["isomeric_smiles"],
        "keep_conformations": r["keep_conformations"],
    }
    mol = r["molecules"][0]["molfile"]
    w = api.post(
        "/api/chem/workflows/",
        {
            **locked,
            "options": {"keep_conformations": locked["keep_conformations"]},
            "steps": [{"kind": "xtb_hess"}],
        },
        format="json",
    )
    assert w.status_code == 201, w.json()
    p = api.post("/api/chem/photoredox/", {**locked, "structure": mol}, format="json")
    e = api.post("/api/chem/excited/", {**locked, "structure": mol}, format="json")
    b = api.post("/api/chem/bde/", {**locked, "structure": mol, "bonds": [[6, 7]]}, format="json")
    for resp in (p, e, b):
        assert resp.status_code == 201, resp.json()
    first = [ComputeJob.objects.get(id=w.json()[0]["id"])]
    first += [ComputeJob.objects.get(workflow=x.json()["workflow"], step=0) for x in (p, e, b)]
    for j in first:
        assert j.input_xyz == r["xyz"], j.kind
        assert j.smiles == locked["smiles"]
        assert j.options["keep_conformations"] == locked["keep_conformations"]
    # BDE fragments are other molecules: no configuration check on them
    frags = ComputeJob.objects.filter(workflow=b.json()["workflow"]).exclude(step=0)
    assert frags and all(f.smiles == "" for f in frags)


def test_finder_reactants_carry_their_stereo(api, make_user, xtb):
    api.force_authenticate(make_user())
    r = _studio(api, DRAWN)
    body = {
        "title": "test",
        "complex_xyz": r["xyz"],
        "approach": "dihedral",
        "atoms": [0, 1, 2, 3],
        "reactants": [
            {
                "xyz": r["xyz"],
                "smiles": r["molecules"][0]["isomeric_smiles"],
                "keep_conformations": r["keep_conformations"],
                "label": "A",
            }
        ],
    }
    f = api.post("/api/chem/ts-finder/", body, format="json")
    assert f.status_code == 201, f.json()
    reactant = ComputeJob.objects.get(options__finder=f.json()["finder"], options__role="reactant")
    assert reactant.smiles == r["molecules"][0]["isomeric_smiles"]
    assert reactant.options["keep_conformations"] == r["keep_conformations"]


def test_cas_from_inventory_then_pubchem(api, make_user, settings, monkeypatch):
    api.force_authenticate(make_user())
    Compound.objects.create(name="Aspirin", cas="50-78-2", smiles="CC(=O)Oc1ccccc1C(=O)O")
    r = _studio(api, "50-78-2")
    assert r["molecules"][0]["formula"] == "C9H8O4"
    assert r["resolved"] == {"name": "Aspirin", "cas": "50-78-2", "source": "your inventory"}
    bad = api.post("/api/chem/studio/", {"structure": "50-78-3"}, format="json")
    assert bad.status_code == 400 and "check digit" in str(bad.json())
    # not in the inventory, lookups off: a clear message
    settings.CHEMTLAB = {**settings.CHEMTLAB, "ALLOW_EXTERNAL_LOOKUPS": False}
    off = api.post("/api/chem/studio/", {"structure": "56-40-6"}, format="json")
    assert off.status_code == 400 and "switched off" in str(off.json())
    # lookups on: PubChem's isomeric SMILES (L-alanine keeps its configuration)
    settings.CHEMTLAB = {**settings.CHEMTLAB, "ALLOW_EXTERNAL_LOOKUPS": True}
    from django.core.cache import cache

    cache.clear()
    monkeypatch.setattr(
        pubchem,
        "fetch_json",
        lambda url, data=None: {
            "PropertyTable": {
                "Properties": [{"CID": 5950, "Title": "L-Alanine", "SMILES": "C[C@@H](C(=O)O)N"}]
            }
        },
    )
    ala = _studio(api, "56-41-7")
    assert ala["resolved"]["source"] == "PubChem CID 5950"
    assert ala["molecules"][0]["isomeric_smiles"] == "C[C@H](N)C(=O)O"
    # a name works the same way; a valid SMILES is never sent anywhere
    assert _studio(api, "alanine")["resolved"]["name"] == "L-Alanine"
    assert "resolved" not in _studio(api, "CCO")
