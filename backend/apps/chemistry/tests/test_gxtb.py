"""Excited-state g-xTB (ΔSCF): occupations, picking S1 and T1, the run and the results."""

import subprocess
from pathlib import Path

import pytest

from apps.chemistry import compute, gxtb
from apps.chemistry.models import ComputeJob

pytestmark = pytest.mark.django_db

S0 = -516.50


def out(e: float, s2: float = 0.0) -> str:
    return (
        "Spin contamination:\n" + "-" * 56 + "\n   <S**2>   expected <S**2>   contamination\n"
        + "-" * 56 + f"\n   {s2:.6f}   0.000000   {s2:.6f}\n"
        f"          | TOTAL ENERGY             {e:.12f} Eh   |\n"
    )  # fmt: skip


def test_occupations_match_the_paper_examples():
    assert gxtb.occupations("S1", "HL") == "1 1 0 1 0 0\n1 1 1 0 0 0\n"
    assert gxtb.occupations("T1", "HL") == "1 1 1 1 0 0\n1 1 0 0 0 0\n"
    assert gxtb.occupations("S1", "H1L1") == "1 0 1 0 1 0\n1 1 1 0 0 0\n"


def test_parse_reads_energy_and_spin():
    r = gxtb.parse(out(-516.462381626996, 1.087722))
    assert r["energy_eh"] == pytest.approx(-516.462381626996)
    assert r["s2"] == pytest.approx(1.087722)
    assert not r["scf_failed"]


def test_pick_skips_collapsed_and_failed_states():
    states = [
        {"config": "HL", "energy_eh": S0 + 0.0005},  # fell back to S0
        {"config": "H1L", "energy_eh": S0 + 0.11, "scf_failed": True},
        {"config": "HL1", "energy_eh": S0 + 0.12},
        {"config": "H1L1", "energy_eh": S0 + 0.13},
    ]
    assert gxtb.pick(states, S0)["config"] == "HL1"


def test_a_run_gives_s1_t1_and_an_inverted_gap(make_user, monkeypatch, tmp_path):
    # an INVEST emitter: S1 (2.10 eV) below T1 (2.15 eV)
    energies = {
        ("S1", "HL"): S0 + 2.10 / gxtb.EV, ("S1", "H1L"): S0 + 2.9 / gxtb.EV,
        ("S1", "HL1"): S0 + 0.001, ("S1", "H1L1"): None,
        ("T1", "HL"): S0 + 2.15 / gxtb.EV, ("T1", "H1L"): S0 + 2.6 / gxtb.EV,
        ("T1", "HL1"): S0 + 3.0 / gxtb.EV, ("T1", "H1L1"): S0 + 3.1 / gxtb.EV,
    }  # fmt: skip
    seen = []

    def fake(args, cwd, **kw):
        d = Path(cwd)
        seen.append((d.name, args, (d / ".UHF").read_text().strip()))
        if d.name == "S0":
            (d / "xtbrestart").write_text("wfn")
            return subprocess.CompletedProcess(args, 0, out(S0), "")
        assert (d / "xtbrestart").read_text() == "wfn"
        e = energies[tuple(d.name.split("_"))]
        if e is None:
            return subprocess.CompletedProcess(args, 1, "SCF not converged", "")
        return subprocess.CompletedProcess(args, 0, out(e, 1.0), "")

    monkeypatch.setattr(compute, "_run_low", fake)
    monkeypatch.setattr(gxtb, "binary", lambda: "/opt/xtb_ST-gxtb")
    monkeypatch.setattr(gxtb, "param", lambda: "/opt/gxtb.toml")
    job = ComputeJob.objects.create(
        user=make_user(), kind="gxtb_st", input_xyz="1\n\nH 0 0 0\n",
        options={"solvent": "toluene", "role": "gxtb"},
    )  # fmt: skip
    gxtb.run(job, tmp_path)
    r = job.results
    assert job.status == "done"
    assert (r["s1_ev"], r["s1_config"]) == (2.1, "HL")
    assert (r["t1_ev"], r["t1_config"]) == (2.15, "HL")
    assert r["delta_est_ev"] == pytest.approx(-0.05)
    assert len(seen) == 9 and seen[0][0] == "S0" and "--spinpol" in seen[0][1]
    assert all("--mom" in a and "--cpcm" in a for _, a, _ in seen[1:])
    assert {u for n, _, u in seen if n.startswith("T1")} == {"2"}
    row = next(x for x in r["runs"] if (x["state"], x["config"]) == ("S1", "HL1"))
    assert row["collapsed"]


def test_without_the_binary_the_job_fails_cleanly(make_user, monkeypatch, tmp_path):
    monkeypatch.setattr(gxtb, "binary", lambda: None)
    job = ComputeJob.objects.create(user=make_user(), kind="gxtb_st", input_xyz="1\n\nH 0 0 0\n")
    gxtb.run(job, tmp_path)
    assert job.status == "failed" and "not installed" in job.error


def test_excited_states_add_gxtb_when_installed(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}" if name == "xtb" else None)
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    monkeypatch.setattr(gxtb, "available", lambda: True)
    api.force_authenticate(make_user())
    r = api.post("/api/chem/excited/", {"structure": "c1ccccc1", "charge": 0}, format="json")
    assert r.status_code == 201, r.content
    job = ComputeJob.objects.get(workflow=r.json()["workflow"], kind="gxtb_st")
    job.status = "done"
    job.results = {"s0_eh": S0, "s1_ev": 2.1, "t1_ev": 2.15, "delta_est_ev": -0.05}
    job.save()
    res = api.get(f"/api/chem/excited/{r.json()['workflow']}/").json()
    assert res["gxtb"]["delta_est_ev"] == -0.05 and "s0_eh" not in res["gxtb"]
