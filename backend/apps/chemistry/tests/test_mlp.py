"""OMNI-P3x jobs: the studio's side (the ML environment itself is faked)."""

import json
from pathlib import Path

import pytest

from apps.chemistry import compute, mlp
from apps.chemistry.models import ComputeJob

pytestmark = pytest.mark.django_db
XYZ = "4\n\nC 0 0 0\nO 0 0 1.2\nH 0 0.9 -0.5\nH 0 -0.9 -0.5\n"
OUT = {
    "version": "3.28.1",
    "s0_eh": -114.5,
    "dipole_debye": 2.3,
    "excitations": [
        {"state": "S1", "ev": 4.0, "nm": 310.0, "f": 0.001},
        {"state": "S2", "ev": 7.5, "nm": 165.3, "f": 0.12},
    ],
    "std_ev": [0.05, 0.4],
    "level": "OMNI-P3x",
}


@pytest.fixture
def fake_mlp(monkeypatch, tmp_path):
    exe = tmp_path / "python.cmd"
    exe.write_text("")
    monkeypatch.setenv("CHEMTLAB_MLP", str(exe))
    seen = {}

    def run_low(args, cwd, input, **kw):  # noqa: A002 - the subprocess keyword
        seen["args"], seen["inp"] = args, json.loads((Path(cwd) / "input.json").read_text())
        assert "OMNI-P3x" in input  # the runner script comes on stdin
        out = dict(seen.get("out", OUT))
        if seen["inp"]["task"] == "opt":
            out["xyz"] = XYZ.replace("1.2", "1.21")
        (Path(cwd) / "output.json").write_text(json.dumps(out))

        class P:
            stdout, stderr, returncode = "", "", 0

        return P()

    monkeypatch.setattr(compute, "_run_low", run_low)
    return seen


def test_job_gives_singlets_in_the_studio_shape(make_user, fake_mlp):
    j = ComputeJob.objects.create(
        user=make_user(), kind="mlp", input_xyz=XYZ, status="queued",
        options={"charge": 0, "nstates": 4, "task": "opt"},
    )  # fmt: skip
    compute.run_job(j.id)
    j.refresh_from_db()
    assert j.status == "done", j.error
    assert fake_mlp["inp"]["nstates"] == 5 and fake_mlp["args"][1:] == ["-I", "-"]
    r = j.results
    assert r["s1_ev"] == 4.0 and r["lambda_max_nm"] == 310.0  # 165 nm is below the window
    assert r["excitations"][1]["spread_ev"] == 0.4 and r["uncertain"]
    assert j.energy_eh == -114.5 and "1.21" in j.result_xyz


def test_runner_errors_reach_the_user(make_user, fake_mlp):
    fake_mlp["out"] = {"error": "OMNI-P3x covers closed-shell (singlet) molecules only"}
    j = ComputeJob.objects.create(user=make_user(), kind="mlp", input_xyz=XYZ, status="queued")
    compute.run_job(j.id)
    j.refresh_from_db()
    assert j.status == "failed" and "closed-shell" in j.error


def test_not_installed(monkeypatch):
    monkeypatch.delenv("CHEMTLAB_MLP", raising=False)
    assert not mlp.available() and not compute.availability()["mlp"]


def test_excited_states_add_omnip3x_when_installed(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}" if name == "xtb" else None)
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    monkeypatch.setattr(mlp, "available", lambda: True)
    api.force_authenticate(make_user())
    r = api.post("/api/chem/excited/", {"structure": "c1ccccc1", "charge": 0}, format="json")
    assert r.status_code == 201, r.content
    job = ComputeJob.objects.get(workflow=r.json()["workflow"], kind="mlp")
    assert job.start_from == "step:0" and job.options["role"] == "omnip3x"
    job.status, job.results = "done", mlp.summarise(dict(OUT, excitations=[*OUT["excitations"]]))
    job.save()
    res = api.get(f"/api/chem/excited/{r.json()['workflow']}/").json()
    assert res["omnip3x"]["s1_ev"] == 4.0 and "s0_eh" not in res["omnip3x"]
    assert res["mlp_available"]
