import pytest

from apps.chemistry import compute, torsion
from apps.chemistry.rdkit_utils import InvalidStructure

pytestmark = pytest.mark.django_db


def test_dihedral_choices_put_biaryl_axes_first():
    d = torsion.dihedrals("CC(=O)Nc1ccccc1-c1ccccc1")["dihedrals"]
    assert d[0]["kind"] == "biaryl axis"
    assert any(x["kind"] == "amide C–N" for x in d)
    assert all(len(x["atoms"]) == 4 for x in d)


def test_butane_and_hindered_biaryl():
    r = torsion.scan("CCCC", [0, 1, 2, 3], 15)
    assert abs(r["min_angle"]) > 170  # anti (the grid starts at the drawn angle)
    assert 3.5 < r["barrier_kcal"] < 7.5  # syn barrier, ~5 kcal/mol
    assert r["class"].startswith("Class 1")
    biaryl = torsion.dihedrals("Cc1ccccc1-c1ccccc1C")["dihedrals"][0]
    r = torsion.scan("Cc1ccccc1-c1ccccc1C", biaryl["atoms"], 15)
    # racemisation goes over the lower (anti) transition state
    assert r["barrier_kcal"] < r["full_rotation_kcal"]
    assert 15 < r["barrier_kcal"] < 30


def test_scan_directions_start_from_the_drawn_angle():
    """As in Find a TS: forward θ0 → θ0 + 360°, reverse θ0 → θ0 − 360°, both = the two."""
    r = torsion.scan("CCCC", [0, 1, 2, 3], 30, "both")
    t0 = r["start_angle"]
    f, b = r["forward"], r["reverse"]
    assert len(f) == len(b) == 13
    assert f[0]["angle"] == b[0]["angle"] == t0
    assert f[-1]["angle"] == pytest.approx(t0 + 360) and b[-1]["angle"] == pytest.approx(t0 - 360)
    assert r["hysteresis_kcal"] >= 0
    assert len(r["points"]) == 13  # the circle, closed by its repeat
    one = torsion.scan("CCCC", [0, 1, 2, 3], 30, "reverse")
    assert one["forward"] == [] and len(one["reverse"]) == 13 and "hysteresis_kcal" not in one
    with pytest.raises(InvalidStructure):
        torsion.scan("CCCC", [0, 1, 2, 3], 30, "sideways")


def test_eyring():
    # ~23 kcal/mol is the classic "1000 s at room temperature" atropisomer threshold
    assert 100 < torsion.eyring_half_life(22.3) < 10_000


def test_scan_endpoint(api, make_user):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/dihedral-scan/", {"structure": "CCCC"}, format="json")
    assert r.status_code == 200 and r.json()["dihedrals"]
    r = api.post(
        "/api/chem/dihedral-scan/",
        {"structure": "CCCC", "atoms": [0, 1, 2, 3], "step": 30},
        format="json",
    )
    assert r.status_code == 200 and len(r.json()["points"]) == 13
    bad = api.post(
        "/api/chem/dihedral-scan/",
        {"structure": "C1CCCCC1", "atoms": [0, 1, 2, 3]},
        format="json",
    )
    assert bad.status_code == 400  # ring bond


def test_xtb_scan_input_and_parsers(tmp_path):
    inp = compute.scan_input({"dihedral": [0, 1, 2, 3], "scan_steps": 37})
    assert "dihedral: 1,2,3,4,-180.0000" in inp and "1: -180.0000,180.0000,37" in inp
    log = """
          | TOTAL ENERGY              -14.123456789 Eh   |
          | HOMO-LUMO GAP               5.432100000 eV   |
          :: TOTAL FREE ENERGY        -14.100000000 Eh   ::
          :: zero point energy          0.120000000 Eh   ::
    """
    extra = compute._parse_extra(log)
    assert extra["gap_ev"] == pytest.approx(5.4321) and extra["free_energy_eh"] == -14.1
    frames = ""
    for i, e in enumerate([0.0, 0.004, 0.008, 0.004, 0.0]):
        frames += f"2\n energy: {-10 + e:.6f} gnorm: 0.0001\nH 0 0 0\nH 0 0 {0.7 + i / 100}\n"
    (tmp_path / "xtbscan.log").write_text(frames)
    res = compute._read_scan(tmp_path / "xtbscan.log", {"scan_start": -180})
    assert res["barrier_kcal"] == pytest.approx(0.008 * 627.5095, rel=1e-3)
    assert res["method"] == "GFN2-xTB"


def test_scan_frames_use_their_measured_angle():
    from rdkit import Chem
    from rdkit.Chem import AllChem, rdMolTransforms

    from apps.chemistry.compchem import xyz_block

    m = Chem.AddHs(Chem.MolFromSmiles("CCCC(O)c1ccccc1"))
    AllChem.EmbedMolecule(m, randomSeed=7)
    conf = m.GetConformer()
    for atoms in [(0, 1, 2, 3), (2, 3, 5, 6)]:
        ref = rdMolTransforms.GetDihedralDeg(conf, *atoms)
        assert compute._frame_dihedral(xyz_block(m), atoms) == pytest.approx(ref, abs=0.01)
