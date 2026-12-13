"""The method registry: built-in levels, OMNI-P3x as an optimiser, and methods an
administrator adds without code changes (checked end to end with a real xtb run)."""

import json
import os
import subprocess
from pathlib import Path

import pytest

from apps.chemistry import compute, methods, mlp
from apps.chemistry.models import ComputeJob, ComputeMethod

WATER = methods.WATER
XTB = os.environ.get("CHEMTLAB_XTB") or str(Path.home() / "tools/xtb/stage/bin/xtb.exe")
HAS_XTB = Path(XTB).exists()

GFNFF = {
    "key": "gfnff-registry",
    "name": "GFN-FF (added through the registry)",
    "executable": XTB,
    "template": "{xyz} --gfnff --chrg {charge} --uhf {uhf} {opt} {solvent}",
    "opt_flag": "--opt",
    "solvent_flag": "--alpb {name}",
    "output_format": "xtb",
    "capabilities": ["energy", "opt", "solvent"],
    "reference": "S. Spicher, S. Grimme, Angew. Chem. Int. Ed. 2020, 59, 15665",
    "reference_url": "https://doi.org/10.1002/anie.202004239",
}


# --- the pieces ---------------------------------------------------------------------------


def test_template_fills_every_placeholder():
    spec = {**GFNFF, "executable": "/opt/new"}
    o = {"charge": -1, "multiplicity": 2, "solvent": "water", "nprocs": 2}
    assert methods._args(spec, o, opt=True) == [
        "/opt/new", "molecule.xyz", "--gfnff", "--chrg", "-1", "--uhf", "1", "--opt",
        "--alpb", "water",
    ]  # fmt: skip
    assert methods._args(spec, {}, opt=False) == [
        "/opt/new", "molecule.xyz", "--gfnff", "--chrg", "0", "--uhf", "0",
    ]  # fmt: skip


def test_reads_extended_xyz_and_orca_energies(tmp_path):
    f = tmp_path / "out.xyz"
    f.write_text(
        "3\nenergy=-1.0 step=0\nO 0 0 0 0.1 0.1 0.1\nH 0 0 1 0 0 0\nH 0 1 0 0 0 0\n"
        '3\nProperties=species:S:1:pos:R:3 energy=-76.4321 pbc="F F F"\n'
        "O 0 0 0.1 0 0 0\nH 0 0.76 -0.47 0 0 0\nH 0 -0.76 -0.47 0 0 0\n"
    )
    xyz, comment = methods._read_last_frame(f)
    assert xyz.splitlines()[2] == "O 0 0 0.1"  # forces dropped, the last frame kept
    assert methods._energy("extxyz", "", comment) == pytest.approx(-76.4321)
    orca = "FINAL SINGLE POINT ENERGY      -75.9\nFINAL SINGLE POINT ENERGY   -76.01\n"
    assert methods._energy("orca", orca, "") == pytest.approx(-76.01)
    assert methods._energy("xtb", "", " energy: -5.07 gnorm: 0.0001") == pytest.approx(-5.07)


@pytest.mark.django_db
def test_check_refuses_what_a_method_cannot_run(monkeypatch):
    monkeypatch.setattr(mlp, "available", lambda: True)
    methods.check("xtb_hess", "gfn2")  # xtb's own levels run everything
    methods.check("xtb_opt", "omnip3x")
    with pytest.raises(methods.MethodError, match="singlets"):
        methods.check("xtb_opt", "omnip3x", mult=3)
    with pytest.raises(methods.MethodError, match="not this calculation"):
        methods.check("xtb_hess", "omnip3x")
    with pytest.raises(methods.MethodError, match="Unknown"):
        methods.check("xtb_opt", "gfn3")
    m = ComputeMethod.objects.create(**{**GFNFF, "capabilities": ["opt"]})
    with pytest.raises(methods.MethodError, match="not installed"):
        methods.check("xtb_opt", m.key)  # not validated yet
    m.validated = True
    m.save()
    methods.check("xtb_opt", m.key)
    with pytest.raises(methods.MethodError, match="not this calculation"):
        methods.check("xtb_sp", m.key)
    with pytest.raises(methods.MethodError, match="solvent"):
        methods.check("xtb_opt", m.key, solvent="water")


# --- the settings API -----------------------------------------------------------------------


@pytest.mark.django_db
def test_only_an_administrator_adds_methods(api, make_user):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/methods/", GFNFF, format="json")
    assert r.status_code == 403
    keys = [m["key"] for m in api.get("/api/chem/methods/").json()]
    assert {"gfn2", "gfn1", "gfnff", "gxtb", "omnip3x"} <= set(keys)


@pytest.mark.django_db
def test_bad_entries_are_refused(api, make_user):
    api.force_authenticate(make_user(is_superuser=True, is_staff=True))
    r = api.post("/api/chem/methods/", {**GFNFF, "template": "{geom} --opt"}, format="json")
    assert r.status_code == 400 and "placeholder" in str(r.json())
    r = api.post("/api/chem/methods/", {**GFNFF, "key": "gfn2"}, format="json")
    assert r.status_code == 400
    r = api.post("/api/chem/methods/", {**GFNFF, "capabilities": ["solvent"]}, format="json")
    assert r.status_code == 400


@pytest.mark.django_db
def test_a_method_that_fails_the_water_test_is_not_offered(api, make_user, monkeypatch):
    monkeypatch.setattr(
        compute, "_run_low", lambda args, **kw: subprocess.CompletedProcess(args, 1, "", "boom")
    )
    api.force_authenticate(make_user(is_superuser=True, is_staff=True))
    r = api.post("/api/chem/methods/", {**GFNFF, "executable": "/opt/nothing"}, format="json")
    assert r.status_code == 201 and r.json()["test_passed"] is False
    assert "exit code 1" in r.json()["validation_log"]
    entry = next(m for m in api.get("/api/chem/methods/").json() if m["key"] == GFNFF["key"])
    assert entry["available"] is False


# --- OMNI-P3x as an optimiser ---------------------------------------------------------------


def test_omnip3x_optimisation_returns_the_geometry(
    api, make_user, settings, monkeypatch, django_capture_on_commit_callbacks
):
    settings.CHEMTLAB_COMPUTE = "inline"
    monkeypatch.setattr(mlp, "binary", lambda: "/opt/mlp-python")
    monkeypatch.setattr(mlp, "available", lambda: True)
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    opt = "3\nOMNI-P3x optimised\nO 0 0 0.12\nH 0 0.76 -0.48\nH 0 -0.76 -0.48\n"
    seen = {}

    def run_low(args, cwd, **kw):
        seen.update(json.loads((Path(cwd) / "input.json").read_text()))
        out = {"s0_eh": -76.4, "xyz": opt, "excitations": [], "level": "x", "opt_steps": 7}
        (Path(cwd) / "output.json").write_text(json.dumps(out))
        return subprocess.CompletedProcess(args, 0, "", "")

    monkeypatch.setattr(compute, "_run_low", run_low)
    api.force_authenticate(make_user())
    with django_capture_on_commit_callbacks(execute=True):
        r = api.post(
            "/api/chem/workflows/",
            {"input_xyz": WATER, "steps": [{"kind": "xtb_opt", "options": {"method": "omnip3x"}}]},
            format="json",
        )
    assert r.status_code == 201, r.json()
    job = ComputeJob.objects.get()
    assert job.status == "done", job.error
    assert seen["task"] == "opt" and seen["ground_only"] is True
    assert job.result_xyz == opt and job.energy_eh == pytest.approx(-76.4)
    assert "OMNI-P3x" in job.results["method"] and "excitations" not in job.results


def test_omnip3x_refuses_a_frequency_job(api, make_user, monkeypatch):
    monkeypatch.setattr(mlp, "available", lambda: True)
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/workflows/",
        {"input_xyz": WATER, "steps": [{"kind": "xtb_hess", "options": {"method": "omnip3x"}}]},
        format="json",
    )
    assert r.status_code == 400 and "not this calculation" in str(r.json())


# --- the proof: an existing program registered as if it were new ---------------------------


@pytest.mark.skipif(not HAS_XTB, reason="needs a real xtb binary")
def test_added_method_runs_an_optimisation_end_to_end(
    api, make_user, settings, monkeypatch, django_capture_on_commit_callbacks
):
    """xtb's GFN-FF entered through the settings API, not through compute.py's built-in
    path: the water test passes, it appears in the registry, and an ethanol optimisation
    runs with it and returns an optimised structure and an energy."""
    settings.CHEMTLAB_COMPUTE = "inline"
    monkeypatch.setenv("CHEMTLAB_XTB", XTB)
    admin = make_user("admin@example.org", is_superuser=True, is_staff=True)
    api.force_authenticate(admin)
    r = api.post("/api/chem/methods/", GFNFF, format="json")
    assert r.status_code == 201, r.json()
    assert r.json()["test_passed"] is True, r.json()["validation_log"]
    assert "optimised O–H" in r.json()["validation_log"]
    entry = next(m for m in api.get("/api/chem/methods/").json() if m["key"] == GFNFF["key"])
    assert entry["available"] and entry["kinds"] == ["xtb_sp", "xtb_opt"]

    built_in = []
    monkeypatch.setattr(compute, "_args", lambda job: built_in.append(job) or [])
    stretched = (
        "9\nethanol, C-O stretched\n"
        "C -0.92 -0.01 0.00\nC 0.58 0.00 0.00\nO 1.30 1.45 0.00\n"
        "H -1.30 1.01 0.00\nH -1.29 -0.53 0.88\nH -1.29 -0.53 -0.88\n"
        "H 0.94 -0.52 0.89\nH 0.94 -0.52 -0.89\nH 2.25 1.25 0.00\n"
    )
    with django_capture_on_commit_callbacks(execute=True):
        r = api.post(
            "/api/chem/workflows/",
            {
                "input_xyz": stretched,
                "smiles": "CCO",
                "steps": [{"kind": "xtb_opt", "options": {"method": GFNFF["key"]}}],
            },
            format="json",
        )
    assert r.status_code == 201, r.json()
    job = ComputeJob.objects.get()
    assert job.status == "done", (job.error, job.log[-2000:])
    assert not built_in  # compute.py's own xtb command line was never built
    assert job.results["method"] == GFNFF["name"]
    assert job.energy_eh is not None and -20 < job.energy_eh < 0
    rows = [ln.split() for ln in job.result_xyz.strip().splitlines()[2:]]
    c, o = (list(map(float, rows[i][1:4])) for i in (1, 2))
    co = sum((a - b) ** 2 for a, b in zip(c, o, strict=True)) ** 0.5
    assert 1.35 < co < 1.50  # the stretched 1.63 Å C–O bond relaxed
