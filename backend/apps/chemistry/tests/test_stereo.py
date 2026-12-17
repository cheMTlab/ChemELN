"""Stereochemistry, radicals and charges: report, edit, and the check on computed geometries."""

import pytest
from rdkit import Chem

from apps.chemistry import compchem, compute, stereo

KETCHER_METHYL = """
  Ketcher  2D

  1  0  0  0  0  0            999 V2000
    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
M  RAD  1   1   2
M  END
"""


def test_report_flags_defined_and_undefined_stereo():
    r = stereo.report(Chem.MolFromSmiles("C[C@H](N)C(=O)O"))
    assert r["centres"] == [{"atom": 1, "symbol": "C", "label": "S", "defined": True}]
    assert r["undefined"] == 0
    r = stereo.report(Chem.MolFromSmiles("CC(N)C(=O)O"))
    assert r["centres"][0]["defined"] is False and r["undefined"] == 1
    r = stereo.report(Chem.MolFromSmiles("CC=CC(=O)O"))
    assert r["double_bonds"][0]["defined"] is False
    r = stereo.report(Chem.MolFromSmiles("C/C=C/C(=O)O"))
    assert r["double_bonds"][0]["label"] == "E"


def test_ketcher_radical_survives_and_sets_multiplicity():
    m = compchem.read_any(KETCHER_METHYL)[0]
    assert m.GetAtomWithIdx(0).GetNumRadicalElectrons() == 1
    assert m.GetAtomWithIdx(0).GetTotalNumHs() == 3
    assert compchem.multiplicity(m) == 2
    assert stereo.report(m)["radicals"] == [{"atom": 0, "symbol": "C", "electrons": 1}]


def test_edit_radical_charge_and_configuration():
    methyl = stereo.edit(Chem.MolFromSmiles("C"), radicals={0: 1})
    assert Chem.MolToSmiles(methyl) == "[CH3]" and compchem.multiplicity(methyl) == 2
    back = stereo.edit(methyl, radicals={0: 0})
    assert Chem.MolToSmiles(back) == "C"
    with pytest.raises(ValueError):
        stereo.edit(Chem.MolFromSmiles("C(C)(C)(C)C"), radicals={0: 1})  # no H on the centre
    assert (
        Chem.MolToSmiles(stereo.edit(Chem.MolFromSmiles("CC(C)O"), charges={3: -1})) == "CC(C)[O-]"
    )
    r_ala = stereo.edit(Chem.MolFromSmiles("C[C@H](N)C(=O)O"), set_atoms={1: "R"})
    assert Chem.MolToSmiles(r_ala) == "C[C@@H](N)C(=O)O"
    z = stereo.edit(Chem.MolFromSmiles("C/C=C/C(=O)O"), set_bonds={1: "Z"})
    assert Chem.MolToSmiles(z) == "C/C=C\\C(=O)O"
    # the configuration survives the molfile the editor receives
    assert Chem.MolToSmiles(Chem.MolFromMolBlock(Chem.MolToMolBlock(z))) == "C/C=C\\C(=O)O"
    # setting one centre keeps the others
    two = stereo.edit(Chem.MolFromSmiles("C[C@H](O)[C@H](C)N"), set_atoms={1: "R"})
    labs = {c["atom"]: c["label"] for c in stereo.report(two)["centres"]}
    before = {
        c["atom"]: c["label"]
        for c in stereo.report(Chem.MolFromSmiles("C[C@H](O)[C@H](C)N"))["centres"]
    }
    assert labs[1] == "R" and labs[3] == before[3]


def test_check_geometry_finds_inversion():
    ala = Chem.MolFromSmiles("C[C@H](N)C(=O)O")
    xyz = compchem.xyz_block(compchem.embed_3d(ala).mol)
    assert stereo.check_geometry(xyz, "C[C@H](N)C(=O)O")["ok"] is True
    bad = stereo.check_geometry(xyz, "C[C@@H](N)C(=O)O")
    assert bad["ok"] is False and bad["changes"] == ["C2: R → S"]
    assert stereo.check_geometry(xyz, "CC(N)C(=O)O") is None  # nothing intended, nothing to check
    alkene = compchem.xyz_block(compchem.embed_3d(Chem.MolFromSmiles("C/C=C/C(=O)O")).mol)
    assert stereo.check_geometry(alkene, "C/C=C\\C(=O)O")["ok"] is False


def test_stereo_check_skips_ts_and_complexes():
    class J:
        kind, smiles, results = "xtb_hess", "C[C@H](N)C(=O)O", {}
        result_xyz = compchem.xyz_block(
            compchem.embed_3d(Chem.MolFromSmiles("C[C@@H](N)C(=O)O")).mol
        )
        options = {"role": "ts"}

    compute._stereo_check(J)
    assert "stereo_check" not in J.results
    J.options = {"species": "pc"}
    compute._stereo_check(J)
    assert "stereo_check" not in J.results
    J.options = {}
    compute._stereo_check(J)
    assert J.results["stereo_check"]["ok"] is False


def test_edit_endpoint_and_studio_report(api, make_user):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/studio/", {"structure": "CC(N)C(=O)O"}, format="json").json()
    assert r["stereo"]["undefined"] == 1 and "<svg" in r["stereo_svg"]
    mol = r["molecules"][0]["molfile"]
    e = api.post(
        "/api/chem/edit-structure/", {"structure": mol, "set_atoms": {"1": "S"}}, format="json"
    )
    assert e.status_code == 200, e.json()
    assert e.json()["smiles"] == "C[C@H](N)C(=O)O" and e.json()["stereo"]["undefined"] == 0
    e = api.post(
        "/api/chem/edit-structure/", {"structure": "C", "radicals": {"0": 1}}, format="json"
    )
    assert e.json()["multiplicity"] == 2 and e.json()["smiles"] == "[CH3]"
    bad = api.post(
        "/api/chem/edit-structure/", {"structure": "C", "radicals": {"5": 1}}, format="json"
    )
    assert bad.status_code == 400
    bad = api.post(
        "/api/chem/edit-structure/", {"structure": "CCO", "set_atoms": {"1": "R"}}, format="json"
    )
    assert bad.status_code == 400  # not a stereocentre


# --- polyenes: the 3D geometry keeps the E/Z drawn, whatever conformation is kept -------------

POLYENES = [
    r"C=C/C=C\C=C",  # (Z)-hexa-1,3,5-triene, the electrocyclisation substrate
    r"C=C/C=C/C=C",  # (E)-hexa-1,3,5-triene
    r"C/C=C/C=C\C",  # (2E,4Z)-hexa-2,4-diene, a substituted diene
    r"CC(C)=C/C=C\C",  # (Z)-2-methylhexa-2,4-diene
    r"C/C=C/C=C\C=C\C",  # (2E,4Z,6E)-octa-2,4,6-triene (thermal 6π → cis-dimethyl)
]


def _ez(mol3d: Chem.Mol) -> str:
    m = Chem.Mol(mol3d)
    Chem.AssignStereochemistryFrom3D(m)
    return Chem.CanonSmiles(Chem.MolToSmiles(Chem.RemoveHs(m)))


@pytest.mark.parametrize("smiles", POLYENES)
def test_polyene_3d_keeps_its_e_z_even_forced_all_s_cis(smiles):
    from rdkit.Chem import rdDepictor

    mol = Chem.MolFromSmiles(smiles)
    rdDepictor.Compute2DCoords(mol)
    want = Chem.CanonSmiles(smiles)
    # as drawn, and with every single bond between double bonds turned s-cis (the crowded
    # conformation an electrocyclisation starts from, where a force field may twist a C=C)
    scis = stereo.set_conformations_2d(mol, {c["bond"]: "s-cis" for c in stereo.conformations(mol)})
    for m in (mol, scis):
        for seed in range(8):
            geo = compchem.embed_3d(m, seed=seed, torsions=stereo.torsion_targets(m))
            assert _ez(geo.mol) == want, (smiles, seed)


def test_a_double_bond_turned_by_an_optimisation_is_reported():
    mol = Chem.AddHs(Chem.MolFromSmiles(r"C/C=C/C"))
    from rdkit.Chem import AllChem
    from rdkit.Chem import rdMolTransforms as T

    AllChem.EmbedMolecule(mol, randomSeed=1)
    a = compchem.xyz_block(mol)
    T.SetDihedralDeg(mol.GetConformer(), 0, 1, 2, 3, 0.0)  # E → Z
    b = compchem.xyz_block(mol)
    assert stereo.changes_3d(a, b) == ["C2=C3: E → Z"]
    assert stereo.changes_3d(a, a) == []
    assert stereo.changes_3d(a, b, skip={1}) == []  # a bond the search changes on purpose
