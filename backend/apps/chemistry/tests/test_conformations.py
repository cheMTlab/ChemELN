"""Drawn conformations (s-cis/s-trans, amide/ester Z/E), editor molfiles, conformer search,
lab-book links and the light job list."""

from rdkit import Chem
from rdkit.Chem import rdDepictor

from apps.chemistry import compchem, confsearch, stereo
from apps.chemistry.models import ComputeJob


def _drawn(smi):
    m = Chem.MolFromSmiles(smi)
    rdDepictor.Compute2DCoords(m)
    return m


def _flip(c):
    return c["options"][1] if c["label"] == c["options"][0] else c["options"][0]


def test_conformations_are_read_flipped_and_kept_in_3d():
    for smi, kind in [
        ("C=CC=O", "enone"),
        ("C=CC=C", "diene"),
        ("CC(=O)NC", "amide"),
        ("CC(=O)OC", "ester"),
    ]:
        m = _drawn(smi)
        (c,) = stereo.conformations(m)
        assert c["kind"] == kind
        want = _flip(c)
        m2 = stereo.edit(m, set_conformations={c["bond"]: want})
        assert stereo.conformations(m2)[0]["label"] == want
        # the editor gets a molfile that still shows it
        back = Chem.MolFromMolBlock(stereo.editor_molblock(m2))
        assert stereo.conformations(back)[0]["label"] == want
        # and the 3D geometry keeps it
        geo = compchem.embed_3d(m2, torsions=stereo.torsion_targets(m2))
        keep = [[*x["atoms"], x["label"]] for x in stereo.conformations(m2)]
        chk = stereo.check_geometry(compchem.xyz_block(geo.mol), "", 0, keep)
        assert chk["ok"], (smi, chk)


def test_flipping_one_bond_keeps_the_others_and_the_stereocentre():
    m = _drawn("C/C=C/C=C/C(=O)OC")
    before = {c["bond"]: c["label"] for c in stereo.conformations(m)}
    diene = next(c for c in stereo.conformations(m) if c["kind"] == "diene")
    m2 = stereo.edit(m, set_conformations={diene["bond"]: _flip(diene)})
    after = {c["bond"]: c["label"] for c in stereo.conformations(m2)}
    assert after[diene["bond"]] != before[diene["bond"]]
    assert all(after[b] == lab for b, lab in before.items() if b != diene["bond"])
    assert Chem.MolToSmiles(m2) == Chem.MolToSmiles(m)  # E,E kept
    chiral = _drawn("C=CC(=O)[C@H](N)CC")
    c = stereo.conformations(chiral)[0]
    out = stereo.edit(chiral, set_conformations={c["bond"]: _flip(c)})
    assert (
        Chem.MolToSmiles(Chem.MolFromMolBlock(stereo.editor_molblock(out))) == "C=CC(=O)[C@H](N)CC"
    )


def test_check_flags_a_lost_conformation():
    m = _drawn("C=CC=O")
    geo = compchem.embed_3d(m, torsions=stereo.torsion_targets(m))  # s-trans
    chk = stereo.check_geometry(compchem.xyz_block(geo.mol), "", 0, [[0, 1, 2, 3, "s-cis"]])
    assert chk["ok"] is False and "s-cis → s-trans" in chk["changes"][0]


def test_radical_molfile_has_no_explicit_valence_and_reads_back():
    r = stereo.edit(Chem.MolFromSmiles("CCC"), radicals={2: 1})
    block = stereo.editor_molblock(r)
    atom3 = block.splitlines()[4 + 2]
    assert atom3[48:51].strip() == "0"  # Ketcher would draw a Roman-numeral valence otherwise
    back = Chem.MolFromMolBlock(block)
    assert back.GetAtomWithIdx(2).GetNumRadicalElectrons() == 1
    assert back.GetAtomWithIdx(2).GetTotalNumHs() == 2


def test_conformer_search_sampling_keeps_configuration():
    smi = "CC[C@H](O)Cc1ccccc1"
    xyz = compchem.xyz_block(compchem.embed_3d(Chem.MolFromSmiles(smi)).mol)
    mol = confsearch.molecule_for(xyz, smi, 0)
    assert Chem.MolToSmiles(Chem.RemoveHs(mol)) == Chem.MolToSmiles(Chem.MolFromSmiles(smi))
    cands, n = confsearch.sample(mol, n=30, keep=8)
    assert n >= 3 and 2 <= len(cands) <= 8
    for x in cands:
        assert stereo.check_geometry(x, smi)["ok"]
    # duplicates removed, Boltzmann populations sum to 100
    found = [
        {"energy_eh": -10.0, "xyz": cands[0]},
        {"energy_eh": -10.0, "xyz": cands[0]},
        {"energy_eh": -9.999, "xyz": cands[1]},
    ]
    ens = confsearch.boltzmann(confsearch.unique(mol, found), 6)
    assert len(ens) == 2 and abs(sum(c["population"] for c in ens) - 100) < 0.5
    assert ens[0]["rel_kcal"] == 0 and ens[1]["rel_kcal"] > 0.5


DMSO_CATION = """10

C    1.6127   0.1789  -0.2083
S    0.0183  -0.2840   0.4643
O    0.0585  -1.2096   1.5790
C   -1.6256   0.0829  -0.1478
H    2.0274  -0.6684  -0.7568
H    2.2292   0.4165   0.6580
H    1.4565   1.0389  -0.8529
H   -2.2249   0.2638   0.7436
H   -2.0017  -0.7810  -0.6979
H   -1.5504   0.9620  -0.7812
"""


def test_conformer_search_takes_a_radical_cation():
    # DMSO radical cation (odd electron count): no bond orders fit, the connections do; the
    # planar-conformer step of an S inversion used to fail here
    m = confsearch.molecule_for(DMSO_CATION, "", 1)
    assert m.GetNumAtoms() == 10 and m.GetNumBonds() == 9
    assert sum(a.GetNumRadicalElectrons() for a in m.GetAtoms()) >= 1
    candidates, _n = confsearch.sample(m, n=10, keep=4)
    assert candidates and candidates[0].startswith("10\n")


def test_lab_book_link_and_light_list(api, make_user, group, member_of):
    from apps.eln.models import Experiment

    u = make_user()
    member_of(u)
    exp = Experiment.objects.create(group=group, owner=u, title="Diels-Alder")
    api.force_authenticate(u)
    wf = "11111111-1111-1111-1111-111111111111"
    a = ComputeJob.objects.create(
        user=u,
        kind="xtb_scan",
        input_xyz="1\n\nH 0 0 0\n",
        workflow=wf,
        log="x" * 5000,
        ensemble=[{"xyz": "1\n\nH 0 0 0\n", "energy_eh": -1}],
        results={"ts_trace": "big", "barrier_kcal": 3},
    )
    b = ComputeJob.objects.create(
        user=u, kind="xtb_ts", input_xyz="1\n\nH 0 0 0\n", workflow=wf, step=1
    )
    r = api.post(f"/api/compute-jobs/{a.id}/link/", {"experiment": str(exp.id)}, format="json")
    assert r.status_code == 200, r.json()
    assert r.json()["linked"] == 2 and r.json()["experiment_code"] == exp.code
    b.refresh_from_db()
    assert b.experiment_id == exp.id
    lst = api.get(f"/api/compute-jobs/?experiment={exp.id}").json()["results"]
    assert {j["id"] for j in lst} == {str(a.id), str(b.id)}
    row = next(j for j in lst if j["id"] == str(a.id))
    assert "log" not in row and "ensemble" not in row and row["n_frames"] == 1
    assert "ts_trace" not in row["results"] and row["results"]["barrier_kcal"] == 3
    assert row["experiment_code"] == exp.code
    full = api.get(f"/api/compute-jobs/{a.id}/").json()
    assert full["log"] and full["ensemble"]
    # someone else cannot link to an experiment they cannot write
    other = make_user("other@example.org")
    api.force_authenticate(other)
    c = ComputeJob.objects.create(user=other, kind="xtb_sp", input_xyz="1\n\nH 0 0 0\n")
    bad = api.post(f"/api/compute-jobs/{c.id}/link/", {"experiment": str(exp.id)}, format="json")
    assert bad.status_code == 400
    assert api.get(f"/api/compute-jobs/?experiment={exp.id}").json()["results"] == []
    api.force_authenticate(u)
    api.post(f"/api/compute-jobs/{a.id}/link/", {"experiment": None}, format="json")
    a.refresh_from_db()
    assert a.experiment_id is None
