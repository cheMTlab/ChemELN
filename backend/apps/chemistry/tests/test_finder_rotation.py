"""TS finder, rotation around a bond: a rotational barrier with no complex, product or IRC."""

import math

from apps.chemistry import compute
from apps.chemistry.models import ComputeJob

from .test_finder import finish

ETHANE = (
    "8\nethane\nC 0 0 0\nC 1.54 0 0\nH -0.39 1.03 0\nH -0.39 -0.51 0.89\nH -0.39 -0.51 -0.89\n"
    "H 1.93 -1.03 0\nH 1.93 0.51 0.89\nH 1.93 0.51 -0.89\n"
)


def energy(a, shift=0.0):
    return -10 + 0.0045 * (1 + math.cos(math.radians(3 * a))) + shift


def frames(angles, shift=0.0):
    return [{"angle": a, "energy_eh": energy(a, shift)} for a in angles]


def start(api, monkeypatch, direction):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    r = api.post(
        "/api/chem/ts-finder/",
        {"title": "ethane", "complex_xyz": ETHANE, "approach": "dihedral", "atoms": [2, 0, 1, 5],
         "steps": 73, "direction": direction, "depth": "quick"},
        format="json",
    )  # fmt: skip
    assert r.status_code == 201, r.json()
    return r.json()["finder"]


def test_rotation_both_ways_shows_hysteresis_and_no_ends(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, "both")
    scan = ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")
    # 5° steps even in a quick search, forwards first
    assert scan.options["scan_steps"] == 73
    assert (scan.options["scan_start"], scan.options["scan_end"]) == (-180.0, 180.0)
    angles = list(range(-180, 180, 5))
    ens = [{**f, "xyz": ETHANE} for f in frames(angles)]
    sweep = frames([*angles, 180])
    finish(
        scan,
        ensemble=ens,
        results={"sweep": sweep, "sweep_end_xyz": ETHANE, "ts_angle": 0, "maxima": [-120, 0, 120]},
    )
    back = ComputeJob.objects.get(options__finder=fid, options__role="scan_back")
    assert (back.options["scan_start"], back.options["scan_end"]) == (180.0, -180.0)
    ts = ComputeJob.objects.get(options__finder=fid, kind="xtb_ts")
    assert ts.options["rotation"] and ens[ts.options["frame"]]["angle"] == 0
    assert not ComputeJob.objects.filter(options__finder=fid, options__end_of__isnull=False)
    finish(ts, energy_eh=energy(0) - 0.0002, result_xyz=ETHANE, results={"imaginary": 1})
    assert not ComputeJob.objects.filter(options__finder=fid, options__irc_of__isnull=False)
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert not st["complete"]  # the backward sweep still runs
    # backwards, the curve stays 1 kcal/mol higher around 0°: hysteresis
    bsweep = [
        {"angle": a, "energy_eh": energy(a, 0.0016 if abs(a) < 30 else 0.0)}
        for a in range(180, -185, -5)
    ]
    finish(back, ensemble=ens, results={"sweep": bsweep})
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    rot = st["rotation"]
    assert st["complete"] and st["ts_ok"] and not st["mechanism"]
    assert set(st["geometries"]) == {"ts"}
    assert len(rot["forward"]) == 73 and len(rot["back"]) == 73
    assert rot["hysteresis_kcal"] == 1.0
    assert abs(rot["summary"]["barrier_kcal"] - 5.65) < 0.1  # the lower curve
    assert abs(rot["ts_barrier_kcal"] - 5.52) < 0.05
    assert st["request"]["direction"] == "both"


def test_reverse_rotation_scans_backwards(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, "reverse")
    scan = ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")
    assert (scan.options["scan_start"], scan.options["scan_end"]) == (180.0, -180.0)
    assert compute.scan_input(scan.options).count("180.0000,-180.0000,73") == 1


def test_follow_atoms_reach_every_ts_attempt(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    r = api.post(
        "/api/chem/ts-finder/",
        {"title": "ethane", "complex_xyz": ETHANE, "approach": "dihedral", "atoms": [2, 0, 1, 5],
         "steps": 37, "follow_atoms": [5, 2, 2]},
        format="json",
    )  # fmt: skip
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")
    angles = list(range(-180, 180, 10))
    ens = [{**f, "xyz": ETHANE} for f in frames(angles)]
    finish(scan, ensemble=ens, results={"sweep": frames(angles), "ts_angle": 0, "maxima": [0]})
    ts = ComputeJob.objects.get(options__finder=fid, kind="xtb_ts")
    assert ts.options["follow_atoms"] == [2, 5]
    assert api.get(f"/api/chem/ts-finder/{fid}/").json()["request"]["follow_atoms"] == [2, 5]
    bad = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": ETHANE, "approach": "dihedral", "atoms": [2, 0, 1, 5],
         "follow_atoms": [40]},
        format="json",
    )  # fmt: skip
    assert bad.status_code == 400
