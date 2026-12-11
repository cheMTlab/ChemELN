"""TS finder: where a search starts (one molecule, a calculation reused) and searches on S1."""

import subprocess

import numpy as np
import pytest
from rdkit import Chem
from rdkit.Chem import AllChem

from apps.chemistry import compute, excited_s1, gxtb
from apps.chemistry.models import ComputeJob

from .test_finder import finish

pytestmark = pytest.mark.django_db


def butanal() -> str:
    m = Chem.AddHs(Chem.MolFromSmiles("CCCC=O"))
    AllChem.EmbedMolecule(m, randomSeed=7)
    AllChem.MMFFOptimizeMolecule(m)
    return Chem.MolToXYZBlock(m)


def start(api, monkeypatch, xyz, **extra):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    body = {"title": "1,5-H shift", "complex_xyz": xyz, "approach": "bond", "atoms": [0, 4],
            "scan_start": 3.0, "scan_end": 1.5, "steps": 10, **extra}  # fmt: skip
    return api.post("/api/chem/ts-finder/", body, format="json")


def run_scan(fid, xyz):
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    frames = [{"energy_eh": -20 + 0.01 * (k == 5), "xyz": xyz} for k in range(10)]
    finish(scan, ensemble=frames, results={"ts_index": 5})
    return scan


def test_one_molecule_starts_from_itself_optimised(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    xyz = butanal()
    r = start(api, monkeypatch, xyz)
    assert r.status_code == 201, r.json()
    fid = r.json()["finder"]
    run_scan(fid, xyz.replace("C ", "C  ", 1))  # the scan's first point is another structure
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    assert rc.kind == "xtb_hess" and rc.input_xyz == xyz  # opt + freq on the molecule given
    finish(rc, energy_eh=-20.0, result_xyz=xyz)
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["one_molecule"] is True


def test_an_optimisation_at_the_same_level_is_not_repeated(api, make_user, monkeypatch):
    user = make_user()
    api.force_authenticate(user)
    xyz = butanal()
    done = ComputeJob.objects.create(
        user=user, kind="xtb_hess", status="done", title="butanal", input_xyz=xyz,
        result_xyz=xyz, energy_eh=-20.0, results={"imaginary": 0},
        options={"method": "gfn2", "charge": 0, "multiplicity": 1},
    )  # fmt: skip
    r = start(api, monkeypatch, xyz, start_job=str(done.id))
    assert r.status_code == 201, r.json()
    assert "used as it is" in r.json()["note"]
    fid = r.json()["finder"]
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    assert rc.status == "done" and rc.options["reused_start"] == str(done.id)
    assert rc.id != done.id and rc.energy_eh == -20.0
    run_scan(fid, xyz)
    # the scan's end does not optimise the start again
    assert ComputeJob.objects.filter(options__finder=fid, options__role="rc_opt").count() == 1
    assert ComputeJob.objects.filter(options__finder=fid, options__role="pc_opt").count() == 1
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["rc_from"] == "reused" and st["one_molecule"]


def test_an_optimisation_at_another_level_is_redone(api, make_user, monkeypatch):
    user = make_user()
    api.force_authenticate(user)
    xyz = butanal()
    done = ComputeJob.objects.create(
        user=user, kind="xtb_hess", status="done", input_xyz=xyz, result_xyz=xyz,
        energy_eh=-20.0, results={"imaginary": 0},
        options={"method": "gfn2", "charge": 0, "multiplicity": 1, "solvent": "water"},
    )  # fmt: skip
    r = start(api, monkeypatch, xyz, start_job=str(done.id))
    assert r.status_code == 201 and "another level" in r.json()["note"]
    fid = r.json()["finder"]
    assert not ComputeJob.objects.filter(options__finder=fid, options__role="rc_opt").exists()
    run_scan(fid, xyz)
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    assert rc.status != "done" and not rc.options.get("reused_start")


def test_s1_needs_g_xtb_a_singlet_and_one_molecule(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    xyz = butanal()
    monkeypatch.setattr(excited_s1, "available", lambda: False)
    assert start(api, monkeypatch, xyz, state="S1").status_code == 400
    monkeypatch.setattr(excited_s1, "available", lambda: True)
    assert start(api, monkeypatch, xyz, state="S1", multiplicity=3).status_code == 400
    r = start(api, monkeypatch, xyz, state="S1")
    assert r.status_code == 201, r.json()
    scan = ComputeJob.objects.get(options__finder=r.json()["finder"], options__role="scan")
    assert scan.options["state"] == "S1"
    req = api.get(f"/api/chem/ts-finder/{r.json()['finder']}/").json()["request"]
    assert req["state"] == "S1"


def test_an_s1_call_runs_s0_first_then_s1_by_maximum_overlap(monkeypatch, tmp_path):
    monkeypatch.setattr(gxtb, "binary", lambda: "/opt/gxtb")
    monkeypatch.setattr(gxtb, "param", lambda: "/opt/gxtb.toml")
    calls = []
    s1, s0 = -114.38, -114.51

    def fake(cmd, **kw):
        calls.append(cmd)
        e = s1 if "--mom" in cmd else s0
        return subprocess.CompletedProcess(cmd, 0, f"  | TOTAL ENERGY  {e:.6f} Eh   |\n", "")

    monkeypatch.setattr(subprocess, "run", fake)
    args = ["/opt/xtb", "input.xyz", "--gfn", "2", "--chrg", "0", "--uhf", "0", "--alpb",
            "water", "--grad", "-P", "4"]  # fmt: skip
    p = excited_s1.run(args, {"cwd": tmp_path})
    assert p.returncode == 0 and "S1 − S0 at the final geometry: 3.54 eV" in p.stdout
    first, second = calls[0], calls[1]
    assert "--spinpol" in first and "--mom" not in first
    assert second[:2] == ["/opt/gxtb", "input.xyz"] and "--mom" in second and "--grad" in second
    assert "--gfn" not in second and "--alpb" not in second
    assert second[second.index("--cpcm") + 1] == "78.36"
    assert second[second.index("--uhf") + 1] == "0"
    assert (tmp_path / ".OCC").read_text().strip().splitlines()[0].split() == list("110100")


def test_an_s1_that_falls_to_s0_stops_with_a_message(monkeypatch, tmp_path):
    monkeypatch.setattr(gxtb, "binary", lambda: "/opt/gxtb")
    monkeypatch.setattr(gxtb, "param", lambda: "/opt/gxtb.toml")

    def fake(cmd, **kw):
        return subprocess.CompletedProcess(cmd, 0, "  | TOTAL ENERGY  -114.510000 Eh |\n", "")

    monkeypatch.setattr(subprocess, "run", fake)
    p = excited_s1.run(["/opt/xtb", "input.xyz", "--sp"], {"cwd": tmp_path})
    assert p.returncode == 1 and "fell back to S0" in p.stdout


def test_numerical_frequencies_of_a_diatomic():
    # H2 along x, force constant k (Eh/bohr²): one stretch, five zero modes (linear)
    k = 0.37
    h = np.zeros((6, 6))
    h[0, 0] = h[3, 3] = k
    h[0, 3] = h[3, 0] = -k
    ang = np.array([[0.0, 0, 0], [0.74, 0, 0]])
    freqs, modes = excited_s1.frequencies(h, ang, np.array([1.008, 1.008]))
    nonzero = [f for f in freqs if abs(f) > 1]
    assert len(nonzero) == 1
    assert nonzero[0] == pytest.approx(np.sqrt(k / 0.504) * excited_s1.AU_TO_CM, rel=1e-3)
    assert abs(modes[0, -1]) == pytest.approx(abs(modes[3, -1]))


def test_an_s1_optimisation_that_loses_its_scf_starts_again_from_its_last_geometry(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(gxtb, "binary", lambda: "/opt/gxtb")
    monkeypatch.setattr(gxtb, "param", lambda: "/opt/gxtb.toml")
    (tmp_path / "input.xyz").write_text("1\nstart\nH 0 0 0\n")
    opts = []

    def fake(cmd, **kw):
        if "--mom" not in cmd:
            return subprocess.CompletedProcess(cmd, 0, "  | TOTAL ENERGY  -114.510000 Eh |\n", "")
        opts.append((tmp_path / "input.xyz").read_text())
        if len(opts) == 1:  # the first try stops half way
            (tmp_path / "xtblast.xyz").write_text("1\nhalf way\nH 0 0 0.5\n")
            return subprocess.CompletedProcess(cmd, 128, "SCF not converged in 250 cycles\n", "")
        (tmp_path / "xtbopt.xyz").write_text("1\ndone\nH 0 0 0.6\n")
        return subprocess.CompletedProcess(cmd, 0, "  | TOTAL ENERGY  -114.380000 Eh |\n", "")

    monkeypatch.setattr(subprocess, "run", fake)
    p = excited_s1.run(["/opt/xtb", "input.xyz", "--opt", "normal"], {"cwd": tmp_path})
    assert p.returncode == 0 and len(opts) == 2
    assert "half way" in opts[1]  # the second try starts where the first one stopped
