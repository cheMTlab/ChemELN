"""Multi-step xtb workflows, with a fake xtb that writes realistic output files."""

import subprocess
from pathlib import Path

import pytest

from apps.chemistry import compute
from apps.chemistry.models import ComputeJob

pytestmark = pytest.mark.django_db

VIB_TS = """$vibrational spectrum
#  mode     symmetry     wave number   IR intensity    selection rules
     1                      -0.00         0.00000          -
     7        a           -412.30        25.00000         YES
     8        a            212.10         1.50000         YES
     9        a           1650.00        80.00000         YES
$end
"""


def fake_xtb(calls, fail_on=None):
    def run(args, cwd, **kw):
        cwd = Path(cwd)
        calls.append(args)
        flags = set(args)
        if fail_on and fail_on in flags:
            return subprocess.CompletedProcess(args, 1, "boom", "")
        xyz = (cwd / "input.xyz").read_text()
        if "--opt" in flags or "--ohess" in flags:
            moved = xyz.replace("water", "optimised")
            (cwd / "xtbopt.xyz").write_text(moved)
            (cwd / "xtbopt.log").write_text(xyz + moved)
        if "--hess" in flags or "--ohess" in flags:
            (cwd / "vibspectrum").write_text(VIB_TS)
            (cwd / "g98.out").write_text(" Entering Gaussian System\n Frequencies --  -412.30\n")
        out = "          | TOTAL ENERGY              -5.070544133933 Eh   |\n"
        out += "          | HOMO-LUMO GAP              14.372944960122 eV   |\n"
        return subprocess.CompletedProcess(args, 0, out, "")

    return run


WATER = "3\nwater\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.469\nH 0.000 -0.757 -0.469\n"


@pytest.fixture
def setup(api, make_user, settings, monkeypatch):
    settings.CHEMTLAB_COMPUTE = "inline"
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    u = make_user()
    api.force_authenticate(u)
    return api


def test_opt_then_frequencies_chain(setup, monkeypatch, django_capture_on_commit_callbacks):
    calls = []
    monkeypatch.setattr(compute.subprocess, "run", fake_xtb(calls))
    with django_capture_on_commit_callbacks(execute=True):
        r = setup.post(
            "/api/chem/workflows/",
            {
                "title": "water",
                "input_xyz": WATER,
                "options": {"method": "gfn1", "solvent": "water", "charge": 0, "multiplicity": 1},
                "steps": [{"kind": "xtb_opt"}, {"kind": "xtb_freq", "start_from": "best"}],
            },
            format="json",
        )
    assert r.status_code == 201, r.json()
    jobs = ComputeJob.objects.order_by("step")
    assert [j.status for j in jobs] == ["done", "done"]
    opt, freq = jobs
    # the frequency step ran on the optimised geometry, with the workflow's options
    assert "optimised" in freq.input_xyz
    assert freq.parent_id == opt.id and freq.workflow == opt.workflow
    assert ["--gfn", "1"] == calls[0][calls[0].index("--gfn") : calls[0].index("--gfn") + 2]
    assert "--hess" in calls[1] and "--alpb" in calls[1]
    # one imaginary frequency: a transition-state candidate, with its normal modes kept
    assert freq.results["imaginary"] == 1
    assert freq.results["imaginary_freqs"] == [-412.3]
    assert [m["freq"] for m in freq.results["frequencies"]] == [-412.3, 212.1, 1650.0]
    assert "normal-modes.g98.out" in freq.files
    assert "opt-trajectory.xyz" in opt.files
    assert freq.results["method"] == "GFN1-xTB"


def test_failed_step_stops_the_chain(setup, monkeypatch, django_capture_on_commit_callbacks):
    monkeypatch.setattr(compute.subprocess, "run", fake_xtb([], fail_on="--opt"))
    with django_capture_on_commit_callbacks(execute=True):
        setup.post(
            "/api/chem/workflows/",
            {
                "input_xyz": WATER,
                "steps": [{"kind": "xtb_opt"}, {"kind": "xtb_hess"}, {"kind": "xtb_sp"}],
            },
            format="json",
        )
    assert [j.status for j in ComputeJob.objects.order_by("step")] == ["failed"] * 3
    assert "earlier step" in ComputeJob.objects.get(step=2).error


def test_pick_geometry_rules():
    job = ComputeJob(
        result_xyz="BEST",
        input_xyz="IN",
        ensemble=[
            {"energy_eh": -10.0, "xyz": "A"},
            {"energy_eh": -9.9, "xyz": "B"},
            {"energy_eh": -9.95, "xyz": "C"},
        ],
        results={},
    )
    assert compute.pick_geometry(job, "best") == "BEST"
    assert compute.pick_geometry(job, "max") == "B"
    assert compute.pick_geometry(job, "frame:2") == "C"
    assert compute.pick_geometry(job, "frame:9") == ""


def test_workflow_validation(setup):
    bad = setup.post(
        "/api/chem/workflows/",
        {"input_xyz": WATER, "steps": [{"kind": "xtb_scan", "options": {"dihedral": [0, 1, 2]}}]},
        format="json",
    )
    assert bad.status_code == 400
    too_many = setup.post(
        "/api/chem/workflows/",
        {"input_xyz": WATER, "steps": [{"kind": "xtb_sp"}] * 7},
        format="json",
    )
    assert too_many.status_code == 400
