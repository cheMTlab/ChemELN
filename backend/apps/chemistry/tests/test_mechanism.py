"""TS optimiser, quasi-harmonic thermochemistry, bond scans, barrier and photoredox studies."""

import math
import uuid
from pathlib import Path

import numpy as np
import pytest

from apps.chemistry import compute, thermo, tsopt
from apps.chemistry.models import ComputeJob, Mechanism

pytestmark = pytest.mark.django_db
KCAL = 627.5094740631


# --- P-RFO on an analytic saddle ------------------------------------------------------------
def model_energy(x):
    """3 atoms: a minimum in r12 and r23, a maximum in r13 -> a first-order saddle point."""
    p = x.reshape(3, 3)
    r12, r13, r23 = (np.linalg.norm(p[i] - p[j]) for i, j in ((0, 1), (0, 2), (1, 2)))
    return 0.5 * (r12 - 2.0) ** 2 - 0.2 * (r13 - 3.0) ** 2 + 0.5 * (r23 - 2.4) ** 2


def numeric(x, h=1e-5):
    g = np.zeros_like(x)
    hess = np.zeros((len(x), len(x)))
    for i in range(len(x)):
        d = np.zeros_like(x)
        d[i] = h
        g[i] = (model_energy(x + d) - model_energy(x - d)) / (2 * h)
    for i in range(len(x)):
        d = np.zeros_like(x)
        d[i] = 1e-4
        gp = np.array(
            [
                (model_energy(x + d + e) - model_energy(x + d - e)) / 2e-5
                for e in np.eye(len(x)) * 1e-5
            ]
        )
        gm = np.array(
            [
                (model_energy(x - d + e) - model_energy(x - d - e)) / 2e-5
                for e in np.eye(len(x)) * 1e-5
            ]
        )
        hess[:, i] = (gp - gm) / 2e-4
    return g, 0.5 * (hess + hess.T)


def fake_xtb(work: Path):
    def run(extra):
        sym, ang = tsopt.read_xyz((work / "geom.xyz").read_text())
        x = ang.ravel() / tsopt.BOHR
        g, hess = numeric(x)
        if "--hess" in extra:
            (work / "hessian").write_text(
                "$hessian\n" + "\n".join(" ".join(f"{v:.10f}" for v in row) for row in hess)
            )
        if "--grad" in extra:
            lines = [
                "#",
                "# atoms",
                "#",
                " 3",
                "#",
                "# energy",
                "#",
                f" {model_energy(x):.12f}",
                "#",
                "# gradient",
                "#",
                *[f" {v:.12f}" for v in g],
                "#",
                "# coords",
                "#",
                *[" 1 0 0 0"] * 3,
            ]
            (work / "geom.engrad").write_text("\n".join(lines))
        return ""

    return run


def test_prfo_finds_the_saddle_point(tmp_path):
    start = "3\nguess\nH 0.0 0.0 0.0\nH 1.0 0.0 0.0\nH 0.5 1.2 0.0\n"  # Ã…, off the saddle
    res = tsopt.optimise_ts(start, fake_xtb(tmp_path), tmp_path)
    assert res["converged"], res["log"]
    _, ang = tsopt.read_xyz(res["xyz"])
    b = ang / tsopt.BOHR
    r = sorted(round(float(np.linalg.norm(b[i] - b[j])), 2) for i, j in ((0, 1), (0, 2), (1, 2)))
    assert r == pytest.approx([2.0, 2.4, 3.0], abs=0.02)
    assert res["trace"][-1]["negative_modes"] == 1


def test_focus_atoms_steer_and_are_traced(tmp_path):
    start = "3\nguess\nH 0.0 0.0 0.0\nH 1.0 0.0 0.0\nH 0.5 1.2 0.0\n"
    res = tsopt.optimise_ts(start, fake_xtb(tmp_path), tmp_path, focus=[2])
    assert res["converged"], res["log"]
    shares = [t["focus_share"] for t in res["trace"] if "focus_share" in t]
    assert shares and all(0 <= x <= 1 for x in shares)


def test_focus_share():
    mode = np.array([0, 0, 0, 0, 0, 0, 3.0, 4.0, 0])
    assert tsopt.focus_share(mode, [2]) == pytest.approx(1.0)
    assert tsopt.focus_share(mode, [0, 1]) == 0.0
    assert tsopt.focus_share(np.zeros(9), [0]) == 0.0


# --- thermochemistry ------------------------------------------------------------------------
WATER = "3\nw\nO 0.000 0.000 0.117\nH 0.000 0.757 -0.469\nH 0.000 -0.757 -0.469\n"


def test_quasi_harmonic_corrections_only_touch_soft_modes():
    stiff = thermo.thermo(WATER, [1600.0, 3650.0, 3750.0], -5.07, concentration="1atm")
    assert stiff["g_qh"] == pytest.approx(stiff["g"], abs=2e-6)
    soft = thermo.thermo(WATER, [15.0, 3650.0, 3750.0], -5.07, concentration="1atm")
    # a 15 cmâ»Â¹ mode has a huge harmonic entropy; qRRHO caps it, so G rises
    assert 0.2 < (soft["g_qh"] - soft["g"]) * KCAL < 1.5
    # 1 M standard state vs 1 atm: RT ln(24.46) = 1.89 kcal/mol at 298.15 K
    one_m = thermo.thermo(WATER, [1600.0, 3650.0, 3750.0], -5.07, concentration="1M")
    assert (one_m["g"] - stiff["g"]) * KCAL == pytest.approx(1.89, abs=0.01)


def test_linear_bond_scan_summary():
    frames = []
    for i, (d, e) in enumerate([(3.0, 0.0), (2.6, 0.01), (2.2, 0.025), (1.8, 0.012), (1.5, -0.02)]):
        frames.append({"energy_eh": -10 + e, "xyz": f"2\nf{i}\nC 0 0 0\nC 0 0 {d}\n"})
    res = compute._read_linear_scan(frames, "distance", [0, 1], {})
    assert res["ts_index"] == 2 and res["ts_value"] == pytest.approx(2.2)
    assert res["barrier_kcal"] == pytest.approx(0.025 * 627.5095, abs=0.01)
    assert res["reaction_kcal"] == pytest.approx(-0.02 * 627.5095, abs=0.01)
    assert len(res["_frames"]) == 5


def test_scan_input_for_bonds_and_dihedrals():
    inp = compute.scan_input(
        {"atoms": [0, 4], "scan_start": 3.2, "scan_end": 1.5, "scan_steps": 18}
    )
    assert "distance: 1,5,3.2000" in inp and "1: 3.2000,1.5000,18" in inp
    assert "dihedral: 1,2,3,4,-180" in compute.scan_input({"dihedral": [0, 1, 2, 3]})


# --- studies ---------------------------------------------------------------------------------
def _done(user, wf, role, energy, freqs, step, kind="xtb_hess", **opts):
    return ComputeJob.objects.create(
        user=user,
        kind=kind,
        input_xyz=WATER,
        result_xyz=WATER,
        status="done",
        workflow=wf,
        step=step,
        energy_eh=energy,
        options={"role": role, "multiplicity": 1, **opts},
        results={
            "frequencies": [{"freq": f, "ir": 0} for f in freqs],
            "imaginary": sum(1 for f in freqs if f < 0),
        },
    )


def test_barrier_study_results(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    freqs = [1600.0, 3650.0, 3750.0]
    _done(u, wf, "gs", -10.000, freqs, 0)
    _done(u, wf, "gs", -10.002, freqs, 1)  # the lower ground state counts
    _done(u, wf, "ts", -9.970, [-400.0, *freqs], 2, kind="xtb_ts")
    r = api.get(f"/api/chem/studies/{wf}/").json()
    assert r["complete"] is True
    assert r["delta"]["dE"] == pytest.approx(0.032 * KCAL, abs=0.01)
    # same frequencies apart from the imaginary mode: Î”Gâ€¡ â‰ˆ Î”Eâ€¡
    assert r["delta"]["dG_qh"] == pytest.approx(r["delta"]["dE"], abs=0.3)
    assert r["half_life_s"] > 0
    hot = api.get(f"/api/chem/studies/{wf}/", {"T": 373.15}).json()
    assert hot["half_life_s"] < r["half_life_s"]


def test_start_study_from_scan(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    u = make_user()
    api.force_authenticate(u)
    scan = ComputeJob.objects.create(
        user=u,
        kind="xtb_scan",
        input_xyz=WATER,
        status="done",
        title="biaryl",
        options={"dihedral": [0, 1, 2, 0], "charge": 0, "multiplicity": 1, "method": "gfn2"},
        ensemble=[{"energy_eh": -10 + i / 100, "xyz": WATER, "angle": i} for i in range(5)],
    )
    r = api.post(f"/api/compute-jobs/{scan.id}/study/", {"gs": [0], "ts": [3]}, format="json")
    assert r.status_code == 201, r.json()
    jobs = list(ComputeJob.objects.filter(workflow=r.json()["workflow"]).order_by("step"))
    assert [(j.kind, j.status, j.options["role"]) for j in jobs] == [
        ("xtb_hess", "queued", "gs"),
        ("xtb_ts", "waiting", "ts"),
    ]
    assert jobs[1].options["ts_coordinate"] == [0, 1, 2, 0] and jobs[1].input_xyz
    bad = api.post(f"/api/compute-jobs/{scan.id}/study/", {"gs": [0], "ts": []}, format="json")
    assert bad.status_code == 400


def test_photoredox_potentials(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    freqs = [1600.0, 3650.0, 3750.0]
    ev = 27.211386245988
    _done(u, wf, "ground", -50.0, freqs, 0)
    _done(u, wf, "cation", -50.0 + 6.0 / ev, freqs, 1)  # +6.0 eV to oxidise
    _done(u, wf, "anion", -50.0 - 2.5 / ev, freqs, 2)  # 2.5 eV gained on reduction
    _done(u, wf, "triplet", -50.0 + 2.6 / ev, freqs, 3)
    r = api.get(f"/api/chem/photoredox/{wf}/").json()
    assert r["complete"]
    # GFN2's IP/EA shift (4.8455 eV, as xtb --vipea) then the absolute SCE potential
    assert r["e_ox"] == pytest.approx(6.0 - 4.8455 - 4.681, abs=0.02)
    assert r["e_red"] == pytest.approx(2.5 - 4.8455 - 4.681, abs=0.02)
    assert r["e_t"] == pytest.approx(2.6, abs=0.02)
    assert r["e_ox_excited"] == pytest.approx(r["e_ox"] - 2.6, abs=0.02)
    assert r["e_red_excited"] == pytest.approx(r["e_red"] + 2.6, abs=0.02)
    assert math.isfinite(r["e_ox"])


def test_mechanism_profile(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    freqs = [1600.0, 3650.0, 3750.0]
    cat = _done(u, wf, "x", -100.0, freqs, 0)
    sub = _done(u, wf, "x", -20.0, freqs, 1)
    adduct = _done(u, wf, "x", -120.01, freqs, 2)
    ts = _done(u, wf, "x", -119.98, [-300.0, *freqs], 3, kind="xtb_ts")
    species = [
        {
            "id": "a",
            "label": "cat + S",
            "kind": "int",
            "terms": [{"job": str(cat.id), "coef": 1}, {"job": str(sub.id), "coef": 1}],
        },
        {
            "id": "b",
            "label": "catÂ·S",
            "kind": "int",
            "terms": [{"job": str(adduct.id), "coef": 1}],
        },
        {"id": "c", "label": "TS1", "kind": "ts", "terms": [{"job": str(ts.id), "coef": 1}]},
        {"id": "d", "label": "?", "kind": "int", "terms": [{"job": str(uuid.uuid4()), "coef": 1}]},
    ]
    m = api.post(
        "/api/mechanisms/", {"title": "cycle", "data": {"species": species}}, format="json"
    )
    assert m.status_code == 201, m.json()
    e = api.get(f"/api/mechanisms/{m.json()['id']}/energies/").json()["species"]
    assert e[0]["g"] == 0
    assert e[1]["e"] == pytest.approx(-0.01 * KCAL, abs=0.01)
    assert e[2]["e"] == pytest.approx(0.02 * KCAL, abs=0.01)
    assert e[3]["ok"] is False and e[3]["g"] is None
    other = make_user("other@example.org")
    api.force_authenticate(other)
    assert api.get(f"/api/mechanisms/{m.json()['id']}/").status_code == 404


def test_concerted_scan_input():
    inp = compute.scan_input(
        {"atoms": [2, 3], "atoms2": [4, 5], "scan_start": 1.55, "scan_end": 3.2, "scan_steps": 15}
    )
    assert "mode=concerted" in inp
    assert "distance: 3,4,1.5500" in inp and "distance: 5,6,1.5500" in inp
    assert " 2: 1.5500,3.2000,15" in inp


def test_reaction_profile_builds_the_chain(api, make_user, monkeypatch):
    from apps.chemistry.studio_views import continue_profile

    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    u = make_user()
    api.force_authenticate(u)
    a = "1\nCl-\nCl 0 0 0\n"
    body = "C 0 0 0\nBr 0 0 1.95\nH 1.03 0 -0.36\nH -0.515 0.892 -0.36\nH -0.515 -0.892 -0.36\n"
    b = "5\nCH3Br\n" + body
    cplx = "6\nRC\n" + body + "Cl 0 0 -3.3\n"
    r = api.post(
        "/api/chem/reaction-profile/",
        {
            "title": "SN2",
            "a_xyz": a,
            "b_xyz": b,
            "complex_xyz": cplx,
            "a_charge": -1,
            "bond": [5, 0],
            "d_start": 3.3,
            "d_end": 1.8,
            "steps": 12,
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    jobs = list(ComputeJob.objects.filter(workflow=r.json()["workflow"]).order_by("step"))
    assert [j.kind for j in jobs] == ["xtb_hess", "xtb_hess", "xtb_scan"]
    scan = jobs[2]
    assert scan.options["charge"] == -1 and scan.options["auto_profile"]["a_job"] == str(jobs[0].id)
    # the scan finishes: RC, TS and PC are queued and the profile is assembled
    scan.status = "done"
    scan.ensemble = [{"energy_eh": -10 + 0.01 * (i == 6), "xyz": cplx} for i in range(12)]
    scan.results = {"ts_index": 6}
    scan.save()
    continue_profile(scan)
    scan.refresh_from_db()
    mech = Mechanism.objects.get(id=scan.results["profile_mechanism"])
    assert [sp["label"] for sp in mech.data["species"]] == ["A + B", "RC", "TS", "PC"]
    study = list(ComputeJob.objects.filter(workflow=scan.results["profile_study"]).order_by("step"))
    assert [(j.kind, j.options["frame"]) for j in study] == [
        ("xtb_hess", 0),
        ("xtb_hess", 11),
        ("xtb_ts", 6),
    ]
    # labelled by what they are and tied to one reaction
    assert [j.options["species"] for j in study] == ["rc", "pc", "ts"]
    rxn = jobs[0].options["reaction"]
    assert all(j.options["reaction"] == rxn for j in jobs + study)
    assert [j.title for j in jobs] == ["SN2: reactant A", "SN2: reactant B", "SN2: scan"]
    continue_profile(scan)  # only once
    assert Mechanism.objects.count() == 1


def test_photoredox_without_a_calibration_gives_no_potentials(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    freqs = [1600.0, 3650.0, 3750.0]
    g = _done(u, wf, "ground", -50.0, freqs, 0)
    g.options = {**g.options, "method": "gfn1"}
    g.save()
    _done(u, wf, "cation", -50.0 + 6.0 / 27.211386245988, freqs, 1)
    r = api.get(f"/api/chem/photoredox/{wf}/").json()
    assert "e_ox" not in r and "GFN1" in r["uncalibrated"]
