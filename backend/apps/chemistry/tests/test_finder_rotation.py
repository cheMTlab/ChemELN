"""TS finder, rotation around a bond: a rotational barrier with no complex, product or IRC, and
no TS optimised by itself (the user picks ground states and TSs on the curve)."""

import math

from apps.chemistry import compute
from apps.chemistry.models import ComputeJob

from .test_finder import finish

ETHANE = (
    "8\nethane\nC 0 0 0\nC 1.54 0 0\nH -0.39 1.03 0\nH -0.39 -0.51 0.89\nH -0.39 -0.51 -0.89\n"
    "H 1.93 -1.03 0\nH 1.93 0.51 0.89\nH 1.93 0.51 -0.89\n"
)
THETA0 = round(compute._frame_dihedral(ETHANE, [2, 0, 1, 6]), 1)  # 60°: not at ±180°


def energy(a, shift=0.0):
    return -10 + 0.0045 * (1 + math.cos(math.radians(3 * a))) + shift


def frames(angles, shift=0.0):
    return [{"angle": a, "energy_eh": energy(a, shift)} for a in angles]


def start(api, monkeypatch, direction):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    r = api.post(
        "/api/chem/ts-finder/",
        {"title": "ethane", "complex_xyz": ETHANE, "approach": "dihedral", "atoms": [2, 0, 1, 6],
         "steps": 73, "direction": direction, "depth": "quick"},
        format="json",
    )  # fmt: skip
    assert r.status_code == 201, r.json()
    return r.json()["finder"]


def test_rotation_both_ways_shows_hysteresis_and_no_ends(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, "both")
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    back = ComputeJob.objects.get(options__finder=fid, options__role="scan_back")
    # 5° steps even in a quick search; both sweeps at once, from the same structure and angle:
    # a full turn up, and a full turn down
    assert scan.options["scan_steps"] == back.options["scan_steps"] == 73
    assert abs(THETA0) not in (0.0, 180.0)
    assert (scan.options["scan_start"], scan.options["scan_end"]) == (THETA0, THETA0 + 360)
    assert (back.options["scan_start"], back.options["scan_end"]) == (THETA0, THETA0 - 360)
    assert back.input_xyz == scan.input_xyz
    assert f"{THETA0:.4f},{THETA0 - 360:.4f},73" in compute.scan_input(back.options)
    angles = list(range(-180, 180, 5))
    ens = [{**f, "xyz": ETHANE} for f in frames(angles)]
    sweep = frames([*angles, 180])
    finish(scan, ensemble=ens, results={"sweep": sweep, "ts_angle": 0, "maxima": [-120, 0, 120]})
    # nothing is optimised by itself: no TS, no ends, no IRC
    assert ComputeJob.objects.filter(options__finder=fid).count() == 2
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert not st["complete"]  # the backward sweep still runs
    # backwards, the curve stays 1 kcal/mol higher around 0°: hysteresis
    bsweep = [
        {"angle": a, "energy_eh": energy(a, 0.0016 if abs(a) < 30 else 0.0)}
        for a in range(180, -185, -5)
    ]
    finish(back, ensemble=ens, results={"sweep": bsweep})
    assert ComputeJob.objects.filter(options__finder=fid).count() == 2
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    rot = st["rotation"]
    assert st["complete"] and not st["ts_id"] and not st["mechanism"]
    assert st["geometries"] == {}
    assert rot["start"] == rot["back_start"] == THETA0
    assert len(rot["forward"]) == 73 and len(rot["back"]) == 73
    assert rot["hysteresis_kcal"] == 1.0
    assert abs(rot["summary"]["barrier_kcal"] - 5.65) < 0.1  # the lower curve
    assert st["request"]["direction"] == "both"


def test_reverse_rotation_scans_backwards(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, "reverse")
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    assert (scan.options["scan_start"], scan.options["scan_end"]) == (THETA0, THETA0 - 360)
    assert not ComputeJob.objects.filter(options__finder=fid, options__role="scan_back")


def test_follow_atoms_are_kept_for_the_rotation(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    r = api.post(
        "/api/chem/ts-finder/",
        {"title": "ethane", "complex_xyz": ETHANE, "approach": "dihedral", "atoms": [2, 0, 1, 6],
         "steps": 37, "follow_atoms": [6, 2, 2]},
        format="json",
    )  # fmt: skip
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    assert scan.options["follow_atoms"] == [2, 6]
    angles = list(range(-180, 180, 10))
    ens = [{**f, "xyz": ETHANE} for f in frames(angles)]
    finish(scan, ensemble=ens, results={"sweep": frames(angles), "ts_angle": 0, "maxima": [0]})
    assert not ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts")
    assert api.get(f"/api/chem/ts-finder/{fid}/").json()["request"]["follow_atoms"] == [2, 6]
    bad = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": ETHANE, "approach": "dihedral", "atoms": [2, 0, 1, 6],
         "follow_atoms": [40]},
        format="json",
    )  # fmt: skip
    assert bad.status_code == 400


def test_rotation_ts_guess_from_a_scan_point(api, make_user, monkeypatch):
    """A scan point (or the TS) of a rotation, optimised directly: a rotational TS with no IRC,
    shown with the rotation it came from and edited again as a rotation."""
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, "both")
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    angles = list(range(-180, 180, 5))
    ens = [{**f, "xyz": ETHANE} for f in frames(angles)]
    finish(scan, ensemble=ens, results={"sweep": frames([*angles, 180]), "ts_angle": 0})
    back = ComputeJob.objects.get(options__finder=fid, options__role="scan_back")
    finish(back, ensemble=ens, results={"sweep": frames(list(range(180, -185, -5)))})
    r = api.post(
        "/api/chem/ts-finder/",
        {"title": "ethane (scan point 37)", "complex_xyz": ETHANE, "approach": "direct",
         "atoms": [2, 0, 1, 6], "bonds": [], "reference_xyz": ETHANE, "rerun_of": fid,
         "follow_atoms": [2, 5]},
        format="json",
    )  # fmt: skip
    assert r.status_code == 201, r.json()
    new = r.json()["finder"]
    ts = ComputeJob.objects.get(options__finder=new, kind="xtb_ts")
    assert ts.options["rotation"] and ts.options["bonds"] == [] and ts.options["follow_atoms"]
    finish(ts, energy_eh=energy(0) - 0.0002, result_xyz=ETHANE, results={"imaginary": 1})
    assert not ComputeJob.objects.filter(options__finder=new, options__irc_of__isnull=False)
    st = api.get(f"/api/chem/ts-finder/{new}/").json()
    assert st["complete"] and st["ts_ok"] and not st["mechanism"] and not st["next_step"]
    rot = st["rotation"]
    assert len(rot["forward"]) == 73 and len(rot["back"]) == 73
    assert abs(rot["ts_barrier_kcal"] - 5.52) < 0.05
    req = st["request"]
    assert req["approach"] == "dihedral" and req["atoms"] == [2, 0, 1, 6]
    assert req["direction"] == "both" and req["steps"] == 73


def test_rotation_scan_from_before_the_sweep_was_recorded(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, "forward")
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    angles = list(range(-180, 180, 5))
    ens = [{**f, "xyz": ETHANE} for f in frames(angles)]
    finish(scan, ensemble=list(reversed(ens)), results={"ts_angle": 0})
    rot = api.get(f"/api/chem/ts-finder/{fid}/").json()["rotation"]
    assert [p["angle"] for p in rot["forward"]] == angles
    assert abs(rot["summary"]["barrier_kcal"] - 5.65) < 0.1


def test_a_rerun_of_a_rerun_keeps_the_first_scan(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, "forward")
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    angles = list(range(-180, 180, 5))
    ens = [{**f, "xyz": ETHANE} for f in frames(angles)]
    finish(scan, ensemble=ens, results={"sweep": frames([*angles, 180]), "ts_angle": 0})
    body = {"complex_xyz": ETHANE, "approach": "direct", "atoms": [2, 0, 1, 6]}
    one = api.post("/api/chem/ts-finder/", {**body, "rerun_of": fid}, format="json").json()
    two = api.post(
        "/api/chem/ts-finder/", {**body, "rerun_of": one["finder"]}, format="json"
    ).json()
    st = api.get(f"/api/chem/ts-finder/{two['finder']}/").json()
    assert st["stages"]["scan"][0]["id"] == str(scan.id) and st["rotation"]["forward"]
    assert st["request"]["approach"] == "dihedral" and st["request"]["steps"] == 73


def test_several_barriers_from_a_rotation(api, make_user, monkeypatch):
    """Ground states and TSs picked on either sweep: barrier studies listed with the rotation,
    outside the search (they never hold it up)."""
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, "both")
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    angles = list(range(-180, 180, 5))
    ens = [{**f, "xyz": ETHANE} for f in frames(angles)]
    finish(scan, ensemble=ens, results={"sweep": frames([*angles, 180]), "ts_angle": 0})
    back = ComputeJob.objects.get(options__finder=fid, options__role="scan_back")
    finish(back, ensemble=ens, results={"sweep": frames(list(range(180, -185, -5)))})
    rot = api.get(f"/api/chem/ts-finder/{fid}/").json()["rotation"]
    assert rot["scan_id"] == str(scan.id) and rot["back_id"] == str(back.id)
    assert rot["studies"] == []
    r = api.post(f"/api/compute-jobs/{scan.id}/study/", {"gs": [12, 36], "ts": [0, 24]})
    assert r.status_code == 201, r.json()
    api.post(f"/api/compute-jobs/{back.id}/study/", {"gs": [12], "ts": [24]})
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["complete"]  # the studies run outside the search
    got = {(x["sweep"], x["gs"], x["ts"], x["done"]) for x in st["rotation"]["studies"]}
    assert got == {("forward", 2, 2, False), ("back", 1, 1, False)}
