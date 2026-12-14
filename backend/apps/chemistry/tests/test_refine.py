"""Refine with DFT (one mechanism for every property) and S₁/T₁ minima with excited-state g-xTB.

The DFT outputs are trimmed ORCA 6 and Gaussian 16 files (tests/data/dft): the lines refine.py
reads, in the programs' own layout. The real g-xTB run at the end needs the excited-state
g-xTB build (skipped without it).
"""

import os
import subprocess
import uuid
from pathlib import Path

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.chemistry import compute, dftout, excited_s1, gxtb, refine, thermo
from apps.chemistry.models import ComputeJob, Mechanism
from apps.chemistry.studio_views import IPEA_SHIFT, SCE_ABS

DATA = Path(__file__).parent / "data" / "dft"
ORCA = (DATA / "formaldehyde-orca-optfreq.out").read_text(encoding="utf-8")
G16 = (DATA / "formaldehyde-cation-g16-optfreq.log").read_text(encoding="utf-8")
G16_TD = (DATA / "formaldehyde-s1-g16-tdopt.log").read_text(encoding="utf-8")

H2CO = (
    "4\nformaldehyde (xtb)\n"
    "C 0.0223 0.0 0.0\nO 1.2215 0.0 0.0\nH -0.5669 0.9259 0.0\nH -0.5669 -0.9259 0.0\n"
)
H2CO_PLUS = (
    "4\nformaldehyde cation (xtb)\n"
    "C 0.0218 0.0 0.0\nO 1.2232 0.0 0.0\nH -0.5673 0.9312 0.0\nH -0.5673 -0.9312 0.0\n"
)
FREQS = [1180.0, 1250.0, 1530.0, 1800.0, 2870.0, 2930.0]


def _job(user, wf, step, role, xyz, e, charge=0, mult=1, freqs=FREQS, **opts):
    return ComputeJob.objects.create(
        user=user,
        kind="xtb_hess",
        title="formaldehyde",
        input_xyz=xyz,
        result_xyz=xyz,
        energy_eh=e,
        status="done",
        workflow=wf,
        step=step,
        results={"frequencies": [{"freq": f} for f in freqs]} if freqs else {},
        options={"role": role, "charge": charge, "multiplicity": mult, "method": "gfn2", **opts},
    )


def _files(*named):
    return {"files": [SimpleUploadedFile(n, t.encode()) for n, t in named]}


# --- reading the outputs ------------------------------------------------------------------------


def test_reads_an_orca_opt_freq_output():
    p = dftout.parse(ORCA)
    assert p["program"] == "orca" and p["ok"]
    assert p["e_elec"] == pytest.approx(-114.468312054712)
    assert (p["charge"], p["mult"]) == (0, 1)
    assert p["freqs"] == [1183.42, 1251.87, 1527.30, 1806.11, 2872.65, 2934.08]
    assert p["solvent"] == "acetonitrile" and p["imaginary"] == 0 and p["has_freq"]
    # the last geometry, not the first
    assert "1.223901" in p["xyz"]


def test_reads_a_gaussian_opt_freq_output_with_a_wrapped_route():
    p = dftout.parse(G16)
    assert p["program"] == "gaussian" and p["ok"]
    assert p["e_elec"] == pytest.approx(-114.125504631)  # the last SCF Done
    assert (p["charge"], p["mult"]) == (1, 2)
    assert "scrf=(smd,solvent=acetonitrile)" in p["route"]
    assert len(p["freqs"]) == 6 and p["imaginary"] == 0
    # the last standard orientation (rotated, same atoms in the same order)
    assert dftout.rmsd(p["xyz"], H2CO_PLUS) < 0.05


def test_a_td_dft_optimisation_gives_the_excited_state_energy():
    p = dftout.parse(G16_TD)
    assert p["excited"] and p["e_elec"] == pytest.approx(-114.267491301)


def test_not_an_output_is_refused():
    with pytest.raises(dftout.OutputError):
        dftout.parse("hello")


def test_thermochemistry_from_the_dft_frequencies_agrees_with_orca():
    """G − E from CheMTlab's own treatment (1 atm, RRHO) is ORCA's to a fraction of a kcal."""
    p = dftout.parse(ORCA)
    th = thermo.thermo(p["xyz"], p["freqs"], p["e_elec"], concentration="1atm")
    assert (th["g"] - p["g_program"]) * refine.KCAL == pytest.approx(0, abs=0.5)
    assert (th["zpe"] - p["zpe_program"]) * refine.KCAL == pytest.approx(0, abs=0.1)


# --- one property end to end: redox potentials ---------------------------------------------------


@pytest.mark.django_db
def test_redox_potential_refined_with_orca_and_gaussian_outputs(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    _job(u, wf, 0, "ground", H2CO, -11.40, solvent="acetonitrile")
    _job(u, wf, 1, "cation", H2CO_PLUS, -10.95, charge=1, mult=2, solvent="acetonitrile")

    r = api.get(f"/api/chem/refine/?workflow={wf}")
    assert r.status_code == 200, r.json()
    d = r.json()
    assert d["property"] == "redox" and d["original"] == "GFN2-xTB"
    assert [(s["key"], s["task"], s["charge"], s["mult"]) for s in d["species"]] == [
        ("ground", "optfreq", 0, 1),
        ("cation", "optfreq", 1, 2),
    ]
    # named after the order, the species and the calculation's code with its initials
    assert d["species"][1]["file"] == "02-cation_US-1-cation1"
    assert (
        d["species"][1]["code"] == "US-1-cation1" and d["species"][1]["solvent"] == "acetonitrile"
    )
    e_ox_xtb = next(v for v in d["values"] if v["key"] == "e_ox")["value"]
    assert e_ox_xtb is not None

    # names that say nothing: matched by charge, multiplicity and geometry
    r = api.post(f"/api/chem/refine/?workflow={wf}", _files(("a.out", ORCA), ("b.log", G16)))
    assert r.status_code == 200, r.json()
    d = r.json()
    assert {f["file"]: f["species"] for f in d["files"]} == {"a.out": "ground", "b.log": "cation"}
    assert all("geometry" in f["by"] for f in d["files"])
    assert d["missing"] == []
    # the same formula, without the xtb IP/EA shift, on G from the DFT frequencies (1 M)
    po, pg = dftout.parse(ORCA), dftout.parse(G16)
    g0 = thermo.thermo(po["xyz"], po["freqs"], po["e_elec"])["g_qh"]
    g1 = thermo.thermo(pg["xyz"], pg["freqs"], pg["e_elec"], multiplicity=2)["g_qh"]
    e_ox = next(v for v in d["values"] if v["key"] == "e_ox")
    assert e_ox["dft"] == pytest.approx((g1 - g0) * refine.EV - SCE_ABS, abs=0.006)
    assert e_ox["original"] == pytest.approx(e_ox_xtb)
    assert IPEA_SHIFT["gfn2"] > 4  # the xtb value carries it, the DFT value does not


@pytest.mark.django_db
def test_an_output_for_no_species_is_reported_not_used(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    _job(u, wf, 0, "ground", H2CO, -11.40)
    _job(u, wf, 1, "anion", H2CO, -11.45, charge=-1, mult=2)
    r = api.post(f"/api/chem/refine/?workflow={wf}", _files(("c.log", G16), ("x.txt", "nothing")))
    files = {f["file"]: f for f in r.json()["files"]}
    assert "charge or multiplicity" in files["c.log"]["error"]  # a cation, none here
    assert "Not an ORCA or Gaussian" in files["x.txt"]["error"]
    assert set(r.json()["missing"]) == {
        "the molecule (ground state)",
        "reduced form (radical anion)",
    }


# --- the same mechanism on other properties ------------------------------------------------------


def _ts_output():
    """The ORCA output turned into a 'transition state': one imaginary frequency."""
    return ORCA.replace("     6:      1183.42 cm**-1", "     6:      -412.70 cm**-1").replace(
        "-114.468312054712", "-114.401000000000"
    )


@pytest.mark.django_db
def test_barrier_matches_the_ts_by_its_imaginary_frequency(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    _job(u, wf, 0, "gs", H2CO, -11.40)
    _job(u, wf, 1, "ts", H2CO, -11.35, freqs=[-500.0, *FREQS[1:]])
    d = api.get(f"/api/chem/refine/?workflow={wf}").json()
    assert d["property"] == "barrier"
    assert [s["task"] for s in d["species"]] == ["optfreq", "ts"]
    r = api.post(
        f"/api/chem/refine/?workflow={wf}&energy=e",
        _files(("one.out", _ts_output()), ("two.out", ORCA)),
    )
    d = r.json()
    assert {f["file"]: f["species"] for f in d["files"]} == {"one.out": "ts-1", "two.out": "gs-1"}
    de = next(v for v in d["values"] if v["key"] == "barrier")
    assert de["label"].startswith("ΔE‡")
    assert de["dft"] == pytest.approx((-114.401 + 114.468312054712) * refine.KCAL, abs=0.05)
    assert de["original"] == pytest.approx(0.05 * refine.KCAL, abs=0.05)


@pytest.mark.django_db
def test_file_names_win_over_geometry(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    _job(u, wf, 0, "gs", H2CO, -11.40)
    _job(u, wf, 1, "gs", H2CO, -11.39)
    _job(u, wf, 2, "ts", H2CO, -11.35, freqs=[-500.0, *FREQS[1:]])
    d = api.post(f"/api/chem/refine/?workflow={wf}", _files(("02-gs-2.out", ORCA))).json()
    assert d["files"][0]["species"] == "gs-2" and d["files"][0]["by"] == "file name"


@pytest.mark.django_db
def test_s1_t1_minima_refined_with_a_td_dft_optimisation(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    _job(u, wf, 0, "es_s0", H2CO, -11.40, freqs=None, state="S0")
    _job(u, wf, 1, "es_s1", H2CO, -11.27, freqs=None, state="S1")
    d = api.get(f"/api/chem/refine/?workflow={wf}").json()
    assert d["property"] == "excited_opt" and d["original"].startswith("excited-state g-xTB")
    assert [s["task"] for s in d["species"]] == ["opt", "tdopt"]
    # both singlets with the same atoms: the TD-DFT optimisation is S1
    # no frequencies on the original minima: ΔG and ΔH are not offered, with the reason
    assert (
        d["available"]["original"]["g"] is False
        and "ground state S₀" in d["available"]["original"]["reason"]
    )
    assert all(v["value"] is None for v in d["values"])  # the default choice, ΔG
    d = api.post(
        f"/api/chem/refine/?workflow={wf}&energy=e", _files(("x.log", G16_TD), ("y.out", ORCA))
    ).json()
    assert {f["file"]: f["species"] for f in d["files"]} == {"x.log": "s1", "y.out": "s0"}
    # S0 has frequencies at DFT, the TD-DFT optimisation has none
    assert d["available"]["dft"]["g"] is False and "S₁" in d["available"]["dft"]["reason"]
    s1 = next(v for v in d["values"] if v["key"] == "s1")
    assert s1["dft"] == pytest.approx((-114.267491301 + 114.468312054712) * refine.EV, abs=0.01)
    assert s1["original"] == pytest.approx(0.13 * refine.EV, abs=0.01)


@pytest.mark.django_db
def test_an_energy_profile_is_refined_level_by_level(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    a = _job(u, wf, 0, "gs", H2CO, -11.40)
    t = _job(u, wf, 1, "ts", H2CO, -11.35, freqs=[-500.0, *FREQS[1:]])
    mech = Mechanism.objects.create(
        user=u,
        title="test",
        data={"species": [
            {"id": "r", "label": "R", "kind": "int", "terms": [{"job": str(a.id), "coef": 1}]},
            {"id": "ts", "label": "TS", "kind": "ts", "terms": [{"job": str(t.id), "coef": 1}]},
        ]},
    )  # fmt: skip
    d = api.get(f"/api/chem/refine/?mechanism={mech.id}").json()
    assert d["property"] == "profile" and [s["task"] for s in d["species"]] == ["optfreq", "ts"]
    d = api.post(
        f"/api/chem/refine/?mechanism={mech.id}", _files(("q.out", ORCA), ("w.out", _ts_output()))
    ).json()
    lv = {v["key"]: v for v in d["values"]}
    assert lv["lvl-0"]["dft"] == 0 and lv["lvl-1"]["dft"] > 30  # ΔG‡ of the made-up TS


@pytest.mark.django_db
def test_other_users_and_plain_workflows_have_nothing_to_refine(api, make_user):
    u, v = make_user(), make_user("other@example.org")
    wf = uuid.uuid4()
    _job(u, wf, 0, "ground", H2CO, -11.40)
    api.force_authenticate(v)
    assert api.get(f"/api/chem/refine/?workflow={wf}").status_code == 400
    api.force_authenticate(u)
    wf2 = uuid.uuid4()
    _job(u, wf2, 0, "", H2CO, -11.40)
    r = api.get(f"/api/chem/refine/?workflow={wf2}")
    assert r.status_code == 400 and "no property" in str(r.json())


# --- S₁ and T₁ minima -----------------------------------------------------------------------------


@pytest.mark.django_db
def test_s1_needs_excited_state_gxtb_and_t1_runs_without(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: "/usr/bin/xtb")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    monkeypatch.setattr(gxtb, "available", lambda: False)
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/excited-opt/", {"input_xyz": H2CO, "states": ["S1", "T1"]}, format="json"
    )
    assert r.status_code == 400 and "excited-state g-xTB" in str(r.json())
    r = api.post("/api/chem/excited-opt/", {"input_xyz": H2CO, "states": ["T1"]}, format="json")
    assert r.status_code == 201, r.json()
    jobs = list(ComputeJob.objects.order_by("step"))
    assert [(j.options["role"], j.options["multiplicity"]) for j in jobs] == [
        ("es_s0", 1),
        ("es_t1", 3),
    ]
    assert (
        jobs[1].options["spinpol"]
        and "state" not in jobs[1].options
        and jobs[1].start_from == "step:0"
    )


@pytest.mark.django_db
def test_with_gxtb_s0_s1_and_t1_are_optimised_at_one_level(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: "/usr/bin/xtb")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    monkeypatch.setattr(gxtb, "available", lambda: True)
    api.force_authenticate(make_user())
    r = api.post("/api/chem/excited-opt/", {"input_xyz": H2CO, "solvent": "toluene"}, format="json")
    assert r.status_code == 201 and r.json()["gxtb"]
    jobs = list(ComputeJob.objects.order_by("step"))
    assert [j.options["state"] for j in jobs] == ["S0", "S1", "T1"]
    assert all(j.kind == "xtb_opt" and j.options["solvent"] == "toluene" for j in jobs)


@pytest.mark.django_db
def test_results_give_adiabatic_energies_and_the_emission(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    _job(u, wf, 0, "es_s0", H2CO, -114.514430975842, freqs=None, state="S0")
    s1 = _job(u, wf, 1, "es_s1", H2CO, -114.40, freqs=None, state="S1")
    s1.log = excited_s1._vertical("S1", -114.47)
    s1.save()
    t1 = _job(u, wf, 2, "es_t1", H2CO, -114.389793872370, mult=3, freqs=None, state="T1")
    t1.log = "…" + excited_s1._vertical("T1", -114.49)
    t1.save()
    d = api.get(f"/api/chem/excited-opt/{wf}/").json()
    rows = {r["state"]: r for r in d["states"]}
    assert rows["T1"]["adiabatic_ev"] == pytest.approx(3.39, abs=0.01)  # the real g-xTB numbers
    assert rows["S1"]["vertical_emission_ev"] == pytest.approx(0.07 * refine.EV, abs=0.01)
    assert rows["T1"]["vertical_emission_nm"] > 400
    assert d["delta_st_ev"] == pytest.approx(rows["S1"]["adiabatic_ev"] - 3.39, abs=0.011)
    assert rows["S1"]["xyz"].startswith("4")


def test_t1_runner_uses_a_spin_polarised_triplet_and_s0_at_its_minimum(tmp_path, monkeypatch):
    calls = []

    def spawn(args, **kw):
        calls.append([str(a) for a in args])
        if "--opt" in args:
            (tmp_path / "xtbopt.xyz").write_text(H2CO, encoding="utf-8")
            return subprocess.CompletedProcess(args, 0, "| TOTAL ENERGY  -114.389 Eh", "")
        return subprocess.CompletedProcess(args, 0, "| TOTAL ENERGY  -114.500 Eh", "")

    monkeypatch.setattr(gxtb, "binary", lambda: "/opt/xtb_ST-gxtb")
    monkeypatch.setattr(gxtb, "param", lambda: "/opt/gxtb.toml")
    monkeypatch.setattr(compute, "spawn", spawn)
    args = [
        "xtb",
        "input.xyz",
        "--opt",
        "tight",
        "--gfn",
        "2",
        "--uhf",
        "2",
        "--chrg",
        "0",
        "--tblite",
        "--spinpol",
    ]
    p = excited_s1.run(args, {"cwd": tmp_path}, "T1")
    assert p.returncode == 0
    opt, s0 = calls
    assert opt[opt.index("--uhf") + 1] == "2" and "--spinpol" in opt and "--mom" not in opt
    assert "--gfn" not in opt and "--tblite" not in opt
    assert s0[1] == "xtbopt.xyz" and s0[s0.index("--uhf") + 1] == "0"
    assert excited_s1.VERTICAL.findall(p.stdout) == [("T1", "-114.500000000000")]


# --- the real thing ---------------------------------------------------------------------

GXTB = Path.home() / "tools/gxtb/xtb_ST-gxtb.cmd"
GXTB_PARAM = Path.home() / "tools/gxtb/dl/release-xtb_ST-gxtb/param/gxtb-030926-release.toml"
XTB = os.environ.get("CHEMTLAB_XTB") or str(Path.home() / "tools/xtb/stage/bin/xtb.exe")
REAL = (GXTB.exists() and GXTB_PARAM.exists() and Path(XTB).exists()) or (
    gxtb.available() and bool(compute.binary("xtb"))
)


@pytest.mark.skipif(not REAL, reason="excited-state g-xTB is not installed")
@pytest.mark.django_db
def test_formaldehyde_s1_and_t1_minima_with_real_gxtb(
    api, make_user, settings, monkeypatch, django_capture_on_commit_callbacks
):
    """n→π*: in S1 and T1 the C=O bond lengthens (1.22 → about 1.3 Å); T1 lies below S1."""
    settings.CHEMTLAB_COMPUTE = "inline"
    if GXTB.exists():
        full = str(GXTB_PARAM.resolve())
        monkeypatch.setenv("CHEMTLAB_GXTB_ST", str(GXTB))
        monkeypatch.setenv(
            "CHEMTLAB_GXTB_PARAM", "/mnt/" + full[0].lower() + full[2:].replace("\\", "/")
        )
        monkeypatch.setenv("CHEMTLAB_XTB", XTB)
    api.force_authenticate(make_user())
    with django_capture_on_commit_callbacks(execute=True):
        r = api.post("/api/chem/excited-opt/", {"input_xyz": H2CO, "smiles": "C=O"}, format="json")
    assert r.status_code == 201, r.json()
    d = api.get(f"/api/chem/excited-opt/{r.json()['workflow']}/").json()
    rows = {x["state"]: x for x in d["states"]}
    assert all(x["status"] == "done" for x in rows.values()), [x["error"] for x in rows.values()]

    def co(xyz):
        _sym, pos = dftout.read_xyz(xyz)
        return float(((pos[0] - pos[1]) ** 2).sum() ** 0.5)

    assert co(rows["S0"]["xyz"]) < 1.24
    assert co(rows["S1"]["xyz"]) > 1.25 and co(rows["T1"]["xyz"]) > 1.25
    assert 2.5 < rows["T1"]["adiabatic_ev"] < rows["S1"]["adiabatic_ev"] < 5
    assert rows["S1"]["vertical_emission_ev"] < rows["S1"]["adiabatic_ev"]


@pytest.mark.django_db
def test_a_workflow_step_on_s1_or_t1(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: "/usr/bin/xtb")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())

    def post(state, gx):
        monkeypatch.setattr(gxtb, "available", lambda: gx)
        return api.post(
            "/api/chem/workflows/",
            {"input_xyz": H2CO, "options": {"method": "gxtb"},
             "steps": [{"kind": "xtb_opt", "options": {"state": state}}]},
            format="json",
        )  # fmt: skip

    assert post("S1", False).status_code == 400  # needs excited-state g-xTB
    r = post("T1", False)  # GFN2-xTB triplet instead
    assert r.status_code == 201, r.json()
    o = ComputeJob.objects.get(id=r.json()[0]["id"]).options
    assert "state" not in o and o["multiplicity"] == 3 and o["spinpol"]
    r = post("S1", True)
    o = ComputeJob.objects.get(id=r.json()[0]["id"]).options
    assert o["state"] == "S1" and o["method"] == "gfn2" and o["multiplicity"] == 1
    assert post("S1", True).status_code == 201
    bad = api.post(
        "/api/chem/workflows/",
        {"input_xyz": H2CO, "steps": [{"kind": "xtb_scan", "options": {"state": "S1"}}]},
        format="json",
    )
    assert bad.status_code == 400


# --- the energy choice: ΔE, ΔE+ZPE, ΔH, ΔG, harmonic or quasi-harmonic -------------------------


def _redox(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    _job(u, wf, 0, "ground", H2CO, -11.40)
    _job(u, wf, 1, "cation", H2CO_PLUS, -10.95, charge=1, mult=2)
    return wf


def _post(api, wf, query):
    r = api.post(
        f"/api/chem/refine/?workflow={wf}&{query}", _files(("a.out", ORCA), ("b.log", G16))
    )
    assert r.status_code == 200, r.json()
    return r.json()


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("query", "field"),
    [
        ("energy=e", "e"),
        ("energy=zpe", "zpe"),
        ("energy=h&qh=1", "h_qh"),
        ("energy=h&qh=0", "h"),
        ("energy=g&qh=1", "g_qh"),
        ("energy=g&qh=0", "g"),
    ],
)
def test_the_energy_choice_applies_to_both_levels(api, make_user, query, field):
    """Like for like: the xtb value and the DFT value (ORCA and Gaussian outputs) both from the
    chosen energy, with the same thermochemistry (298.15 K, 1 M, 100 cm⁻¹)."""
    wf = _redox(api, make_user)
    d = _post(api, wf, query)
    po, pg = dftout.parse(ORCA), dftout.parse(G16)

    def level(xyz, freqs, e, mult):
        if field == "e":
            return e
        th = thermo.thermo(xyz, freqs, e, multiplicity=mult)
        return e + th["zpe"] if field == "zpe" else th[field]

    g0 = level(po["xyz"], po["freqs"], po["e_elec"], 1)
    g1 = level(pg["xyz"], pg["freqs"], pg["e_elec"], 2)
    x0 = level(H2CO, FREQS, -11.40, 1)
    x1 = level(H2CO_PLUS, FREQS, -10.95, 2)
    e_ox = next(v for v in d["values"] if v["key"] == "e_ox")
    assert e_ox["dft"] == pytest.approx((g1 - g0) * refine.EV - SCE_ABS, abs=0.006)
    assert e_ox["original"] == pytest.approx(
        (x1 - x0) * refine.EV - IPEA_SHIFT["gfn2"] - SCE_ABS, abs=0.006
    )
    # which energy each number uses: every species, both levels, in Eh
    used = {r["key"]: r for r in d["energies"]}
    assert used["ground"]["dft"] == pytest.approx(g0, abs=1e-6)
    assert used["cation"]["original"] == pytest.approx(x1, abs=1e-6)
    assert d["energy"] == query.split("&")[0].split("=")[1]


@pytest.mark.django_db
def test_quasi_harmonic_and_rrho_differ_and_the_label_says_which_energy(api, make_user):
    """A soft mode (45 cm⁻¹) makes the GoodVibes correction matter; formaldehyde has none."""
    wf = _redox(api, make_user)
    soft = ORCA.replace("     6:      1183.42 cm**-1", "     6:        45.00 cm**-1")

    def post(q):
        r = api.post(
            f"/api/chem/refine/?workflow={wf}&{q}", _files(("a.out", soft), ("b.log", G16))
        )
        return next(v for v in r.json()["values"] if v["key"] == "e_ox"), r.json()

    (qh, d), (rrho, _d) = post("energy=g&qh=1"), post("energy=g&qh=0")
    assert abs(qh["dft"] - rrho["dft"]) > 0.005 and "ΔG" in qh["label"]
    assert qh["original"] == rrho["original"]  # the xtb modes are all above 100 cm⁻¹
    assert "ΔE" in post("energy=e")[0]["label"]
    assert d["available"]["dft"] == {"e": True, "zpe": True, "h": True, "g": True, "reason": ""}


@pytest.mark.django_db
def test_a_dft_output_without_frequencies_only_allows_delta_e(api, make_user):
    wf = _redox(api, make_user)
    no_freq = G16[: G16.index(" Harmonic frequencies")] + " Normal termination of Gaussian 16\n"
    r = api.post(
        f"/api/chem/refine/?workflow={wf}&energy=g", _files(("a.out", ORCA), ("b.log", no_freq))
    ).json()
    assert (
        r["available"]["dft"]["g"] is False and "oxidised form" in r["available"]["dft"]["reason"]
    )
    assert r["available"]["original"]["g"] is True
    e_ox = next(v for v in r["values"] if v["key"] == "e_ox")
    assert e_ox["dft"] is None and e_ox["original"] is not None
    r = api.post(
        f"/api/chem/refine/?workflow={wf}&energy=e", _files(("a.out", ORCA), ("b.log", no_freq))
    ).json()
    assert next(v for v in r["values"] if v["key"] == "e_ox")["dft"] is not None


@pytest.mark.django_db
def test_a_single_point_on_top_keeps_the_frequency_job_corrections(api, make_user):
    """A higher-level single point next to the Opt + Freq: its E, with that job's ZPE, H, G."""
    wf = _redox(api, make_user)
    sp = ORCA.replace("! r2SCAN-3c Opt Freq TightSCF", "! DLPNO-CCSD(T) cc-pVTZ SP").replace(
        "-114.468312054712", "-114.700000000000"
    )
    sp = (
        sp[: sp.index("-----------------------\nVIBRATIONAL")]
        + "****ORCA TERMINATED NORMALLY****\n"
    )
    d = api.post(
        f"/api/chem/refine/?workflow={wf}&energy=zpe",
        _files(("01-ground-opt.out", ORCA), ("01-ground-sp.out", sp), ("b.log", G16)),
    ).json()
    used = {r["key"]: r for r in d["energies"]}
    po = dftout.parse(ORCA)
    zpe = thermo.thermo(po["xyz"], po["freqs"], po["e_elec"])["zpe"]
    assert used["ground"]["dft"] == pytest.approx(-114.7 + zpe, abs=1e-6)
    assert d["species_dft"]["ground"]["single_point_on_top"]


@pytest.mark.django_db
def test_an_unknown_energy_choice_is_refused(api, make_user):
    wf = _redox(api, make_user)
    assert api.get(f"/api/chem/refine/?workflow={wf}&energy=x").status_code == 400


# --- the DFT energies CSV and codes in names ------------------------------------------------------


@pytest.mark.django_db
def test_the_dft_energies_table_has_every_energy_at_both_levels(api, make_user):
    wf = _redox(api, make_user)
    d = _post(api, wf, "energy=g&qh=1")
    t = {r["key"]: r for r in d["energy_table"]}
    g, c = t["ground"], t["cation"]
    assert g["code"] == "US-1-gs1" and g["file"] == "a.out" and g["program"] == "orca"
    assert (g["method"], g["basis"]) == ("r2SCAN-3c", "(built in)")
    assert (c["method"], c["basis"], c["charge"], c["mult"]) == ("UB3LYP", "def2SVP", 1, 2)
    po, pg = dftout.parse(ORCA), dftout.parse(G16)
    th = thermo.thermo(po["xyz"], po["freqs"], po["e_elec"])
    assert g["dft"]["e"] == pytest.approx(po["e_elec"])
    assert g["dft"]["zpe"] == pytest.approx(th["zpe"], abs=1e-8)
    assert g["dft"]["g_qh"] == pytest.approx(th["g_qh"], abs=1e-8)
    assert g["dft"]["g_rrho"] == pytest.approx(th["g"], abs=1e-8)
    assert g["dft"]["h_qh"] == pytest.approx(th["h_qh"], abs=1e-8)
    assert g["dft"]["h_rrho"] == pytest.approx(th["h"], abs=1e-8)
    assert g["dft"]["imaginary"] == 0 and c["dft"]["imaginary"] == 0
    assert c["dft"]["e"] == pytest.approx(pg["e_elec"])
    # the xtb values in the same row, from the same thermochemistry
    tx = thermo.thermo(H2CO, FREQS, -11.40)
    assert g["original"]["e"] == -11.40 and g["original"]["imaginary"] == 0
    assert g["original"]["g_qh"] == pytest.approx(tx["g_qh"], abs=1e-8)
    # the same table whatever the energy choice
    assert _post(api, wf, "energy=e")["energy_table"] == d["energy_table"]


@pytest.mark.django_db
def test_an_output_named_by_its_code_is_matched_by_name(api, make_user):
    wf = _redox(api, make_user)
    # without the initials too, and with the ORCA output given the cation's name: the name wins
    # only where charge and multiplicity agree, so the ground state still goes to "ground"
    d = api.post(
        f"/api/chem/refine/?workflow={wf}", _files(("US-1-gs1.out", ORCA), ("1-cation1.log", G16))
    ).json()
    by = {f["file"]: (f["species"], f["by"]) for f in d["files"]}
    assert by == {"US-1-gs1.out": ("ground", "file name"), "1-cation1.log": ("cation", "file name")}
