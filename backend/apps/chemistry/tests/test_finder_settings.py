"""Search settings (quick / thorough, ask / auto when the complex bonds), the spare candidate,
and the TS optimiser giving up early."""

import numpy as np

from apps.chemistry import compute, finder, reactpath, tsopt
from apps.chemistry.models import ComputeJob, Mechanism

from .test_finder import G98, finish, xyz


def start(api, monkeypatch, **extra):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    r = api.post(
        "/api/chem/ts-finder/",
        {"title": "SN2", "complex_xyz": xyz(-3.2), "approach": "bond", "atoms": [5, 0],
         "scan_start": 3.2, "scan_end": 1.85, "steps": 20, "charge": -1, **extra},
        format="json",
    )  # fmt: skip
    assert r.status_code == 201, r.json()
    fid = r.json()["finder"]
    return fid, ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")


def finish_scan(scan, n=12, cands=(7, 5)):
    frames = [{"energy_eh": -10 + 0.01 * (k == 7), "xyz": xyz(-3.2 + 0.1 * k)} for k in range(n)]
    finish(scan, ensemble=frames, results={"ts_index": cands[0], "ts_candidates": list(cands)})


def finish_ends(fid, rc=-3.0, pc=-1.85):
    """The scan's two ends, optimised: the complex keeps Cl far, the product has C-Cl."""
    for role, cl in (("rc_opt", rc), ("pc_opt", pc)):
        job = ComputeJob.objects.get(options__finder=fid, options__role=role)
        finish(job, energy_eh=-10.0, result_xyz=xyz(cl))


def good_ts(ts):
    res = {"imaginary": 1, "imaginary_freqs": [-400.0]}
    finish(
        ts, energy_eh=-9.98, result_xyz=xyz(-2.4), results=res, files={"normal-modes.g98.out": G98}
    )


def bad_ts(ts):
    finish(ts, energy_eh=-9.98, result_xyz=xyz(-2.4), results={"imaginary": 2})


def test_a_quick_search_scans_coarser_and_tries_one_point(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, depth="quick")
    assert scan.options["scan_steps"] == 12 and scan.options["depth"] == "quick"
    finish_scan(scan)
    (ts,) = ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts")
    assert ts.options["candidates"] == [7]
    bad_ts(ts)
    # no second candidate and no rescue round: the search ends and says why
    assert ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts").count() == 1
    finish_ends(fid)
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["complete"] and "No more candidates" in st["stages"]["ts"][0]["note"]


def test_a_complex_that_bonds_is_held_apart(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch)
    finish_scan(scan)
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    finish(rc, energy_eh=-10.0, result_xyz=xyz(-1.9))  # optimised freely, C-Cl formed
    # once more from 1 Å further apart, before anything is held
    rc.refresh_from_db()
    assert rc.options["role"] == "rc_bonded"
    far = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    assert far.options["far_of"] == str(rc.id)
    assert abs(_dist(far.input_xyz, 5, 0) - (_dist(rc.input_xyz, 5, 0) + 1.0)) < 1e-3
    assert not ComputeJob.objects.filter(options__finder=fid, options__role="rc_held").exists()
    finish(far, energy_eh=-10.0, result_xyz=xyz(-1.9))  # bonds again
    held = ComputeJob.objects.get(options__finder=fid, options__role="rc_held")
    assert held.options["held_of"] == str(far.id) and held.input_xyz == rc.input_xyz
    assert held.options["constraints"] == [{"atoms": [5, 0], "value": 3.2}]
    finish(held, energy_eh=-9.99, result_xyz=xyz(-3.2))
    finish(ComputeJob.objects.get(options__finder=fid, options__role="pc_opt"),
           energy_eh=-10.02, result_xyz=xyz(-1.85))  # fmt: skip
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["rc_from"] == "held" and "held at their starting length" in st["ends"]["rc_note"]


def _dist(x, a, b):
    sym, pos = reactpath.parse_xyz(x)
    return float(np.linalg.norm(np.subtract(pos[a], pos[b])))


def test_a_bonded_complex_pushed_apart_can_stay_a_complex(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch)
    finish_scan(scan)
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    finish(rc, energy_eh=-10.0, result_xyz=xyz(-1.9))  # C-Cl formed
    far = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    finish(far, energy_eh=-10.01, result_xyz=xyz(-3.6))  # from further apart: a loose complex
    assert not ComputeJob.objects.filter(options__finder=fid, options__role="rc_held").exists()
    finish(ComputeJob.objects.get(options__finder=fid, options__role="pc_opt"),
           energy_eh=-10.02, result_xyz=xyz(-1.85))  # fmt: skip
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["rc_from"] != "held"


def test_ask_is_the_default(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch)
    finish_scan(scan)
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    good_ts(ts)
    for role, cl in (("irc_plus", -1.85), ("irc_minus", -1.9)):
        finish(
            ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role),
            energy_eh=-10.0,
            result_xyz=xyz(cl),
        )
    assert not ComputeJob.objects.filter(options__fix_of=str(ts.id)).exists()


def spare_search(api, monkeypatch):
    monkeypatch.setattr(finder, "spares_allowed", lambda o: True)
    fid, scan = start(api, monkeypatch)
    finish_scan(scan)
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    spare = ComputeJob.objects.get(options__finder=fid, options__role="ts_spare")
    assert ts.options["frame"] == 7 and spare.options["frame"] == 5
    return fid, ts, spare


def irc_of(job):
    return ComputeJob.objects.filter(options__irc_of=str(job.id)).count()


def test_the_spare_takes_over_when_it_finished_first(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, ts, spare = spare_search(api, monkeypatch)
    good_ts(spare)  # finished, waits: the first candidate is still running
    assert irc_of(spare) == 0
    bad_ts(ts)
    spare.refresh_from_db()
    assert spare.options["role"] == "ts" and irc_of(spare) == 2
    assert ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts").count() == 2


def test_the_spare_takes_over_when_it_finishes(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, ts, spare = spare_search(api, monkeypatch)
    bad_ts(ts)  # rejected while the spare still runs: no third attempt is started
    assert ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts").count() == 2
    good_ts(spare)
    spare.refresh_from_db()
    assert spare.options["role"] == "ts" and irc_of(spare) == 2


def test_an_unneeded_spare_is_left_alone(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, ts, spare = spare_search(api, monkeypatch)
    good_ts(ts)
    good_ts(spare)
    spare.refresh_from_db()
    assert spare.options["role"] == "ts_spare" and irc_of(spare) == 0 and irc_of(ts) == 2


def test_no_spare_in_a_quick_search():
    assert not finder.spares_allowed({"depth": "quick"})


def test_the_ts_optimiser_gives_up_in_a_minimum(tmp_path, monkeypatch):
    # a plain minimum (positive curvature everywhere): no saddle point to find
    h = np.diag([0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1])
    x0 = np.array([0, 0, 0, 1.8, 0, 0, -0.5, 1.7, 0]) / tsopt.BOHR

    def engrad(path):
        _sym, ang = tsopt.read_xyz((tmp_path / "geom.xyz").read_text())
        d = ang.ravel() / tsopt.BOHR - x0
        return float(0.5 * d @ h @ d), h @ d

    monkeypatch.setattr(tsopt, "read_engrad", engrad)
    monkeypatch.setattr(tsopt, "read_hessian", lambda path, n3: h)
    start_xyz = "3\nx\nO 0.1 0.05 0\nH 1.9 0 0\nH -0.45 1.75 0.05\n"
    res = tsopt.optimise_ts(start_xyz, lambda extra: "", tmp_path, coordinate=[0, 1])
    assert not res["converged"] and res["stopped_early"]
    assert res["iterations"] <= tsopt.LOST_STEPS + 1 and "Stopped early" in res["note"]


def test_a_ts_far_above_the_scan_is_rejected(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, depth="quick")
    finish_scan(scan)
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    res = {"imaginary": 1, "imaginary_freqs": [-400.0]}
    # scan top is -9.99 Eh; this TS is ~25 kcal/mol above it
    finish(
        ts, energy_eh=-9.95, result_xyz=xyz(-2.4), results=res, files={"normal-modes.g98.out": G98}
    )
    ts.refresh_from_db()
    assert "above the highest point of the scan" in ts.results["finder_note"]
    assert not ComputeJob.objects.filter(options__irc_of=str(ts.id)).exists()


def test_the_sides_are_judged_once(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, depth="quick")
    finish_scan(scan)
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    good_ts(ts)
    plus = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role="irc_plus")
    minus = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role="irc_minus")
    finish_ends(fid)
    plus.status, plus.energy_eh, plus.result_xyz = "done", -10.02, xyz(-1.85)
    plus.save()
    finish(minus, energy_eh=-10.0, result_xyz=xyz(-3.0))
    finder.on_finished(plus)  # the first side's own hand-over, arriving after the second's
    assert Mechanism.objects.filter(user=ts.user).count() == 1


TBU = (
    "17\ntBuCl + HO-\nC 0 0 0\nCl 0 0 1.8\nC 1.45 0 -0.5\nC -0.72 1.26 -0.5\nC -0.72 -1.26 -0.5\n"
    "H 1.45 0 -1.6\nH 1.98 0.89 -0.15\nH 1.98 -0.89 -0.15\nH -0.72 1.26 -1.6\nH -1.75 1.26 -0.15\n"
    "H -0.2 2.15 -0.15\nH -0.72 -1.26 -1.6\nH -1.75 -1.26 -0.15\nH -0.2 -2.15 -0.15\n"
    "O 4.2 0 -2.5\nH 4.6 0 -3.4\nX 9 9 9\n"
)


def test_an_h_of_another_methyl_counts_as_the_picked_one():
    start_xyz = TBU.replace("X 9 9 9\n", "").replace("17\n", "16\n", 1)
    lines = start_xyz.splitlines()
    # the base (O14) took H11 from C4 instead of the picked H5 from C2
    lines[2 + 11] = "H -0.72 -1.26 -3.0"
    lines[2 + 14] = "O -0.72 -1.26 -3.97"
    lines[2 + 15] = "H -0.72 -0.4 -4.4"
    product = "\n".join(lines) + "\n"
    pairs = [[14, 5], [2, 5]]
    sub = reactpath.equivalents(start_xyz, product, pairs)
    assert sub == {5: 11, 2: 4}
    states = reactpath.pair_states(start_xyz, product, pairs, sub)
    assert [p["change"] for p in states] == ["formed", "broken"]


def test_a_scan_point_as_ts_guess_follows_one_of_its_bonds(api, make_user, monkeypatch):
    # "Use as TS guess and optimise": the bond followed is also among the bonds watched
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    body = {"complex_xyz": xyz(-2.3), "approach": "direct", "atoms": [5, 0], "charge": -1,
            "bonds": [[5, 0], [0, 1]], "reference_xyz": xyz(-3.2)}  # fmt: skip
    r = api.post("/api/chem/ts-finder/", body, format="json")
    assert r.status_code == 201, r.json()
    bad = api.post("/api/chem/ts-finder/", {**body, "bonds": [[5, 0], [0, 5]]}, format="json")
    assert bad.status_code == 400 and "twice" in str(bad.json())


def test_separate_molecules_are_embedded_apart():
    from rdkit import Chem

    from apps.chemistry import compchem

    g = compchem.embed_3d(Chem.MolFromSmiles("C=C.[CH3]"))
    pos = g.mol.GetConformer().GetPositions()
    a, b = Chem.GetMolFrags(g.mol)
    closest = min(np.linalg.norm(pos[i] - pos[j]) for i in a for j in b)
    assert closest > compchem.FRAGMENT_GAP - 0.5  # not on top of each other


def test_held_bonds_stay_at_their_starting_length_through_the_scan(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, scan = start(api, monkeypatch, hold_bonds=[[0, 1]])
    (held,) = scan.options["hold_bonds"]
    assert held["atoms"] == [0, 1] and held["value"] == round(_dist(scan.input_xyz, 0, 1), 3)
    inp = compute.scan_input(scan.options)
    # after the scanned bond, so the scan keeps its number (1)
    assert inp.index(" distance: 6,1,") < inp.index(f" distance: 1,2,{held['value']:.4f}")
    assert "$scan\n 1: " in inp
    # the ends are optimised freely: nothing held there
    finish_scan(scan)
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    assert not rc.options.get("constraints")
