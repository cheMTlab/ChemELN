"""2D scans, bond checks of the two sides of a TS, keeping a complex a complex, next steps."""

import math

import pytest

from apps.chemistry import compute, finder, finder_ends, reactpath
from apps.chemistry.models import ComputeJob, Mechanism

from .test_finder import G98, finish, xyz


def grid(fn, n=9):
    d = [k / (n - 1) for k in range(n)]
    return [[fn(x, y) for y in d] for x in d], d, d


def ridge(height):
    """A ridge across the map (x + y = 1) whose height depends on where it is crossed; the
    energy drops beyond it. Corners where one bond runs far ahead are high, as in real scans."""
    return lambda x, y: (
        height(x - y) * math.exp(-((x + y - 1) ** 2) / 0.05) - 20 * max(0.0, x + y - 1)
    )


def test_concerted_map_has_one_saddle_on_the_diagonal():
    E, d1, d2 = grid(ridge(lambda u: 8 + 30 * u**2))
    a = reactpath.analyse_grid(E, d1, d2)
    assert a["kind"] == "concerted" and len(a["saddles"]) == 1
    s = a["saddles"][0]
    assert abs(s["i"] - s["j"]) <= 1 and a["path"][0] == [0, 0] and a["path"][-1] == [8, 8]


def test_stepwise_map_finds_the_intermediate_and_both_saddles():
    # valley at (1, 0): bond 1 forms first (barrier 8), then bond 2 (barrier 6 from the valley)
    def f(x, y):
        return (
            10 * math.exp(-((x - 0.5) ** 2) / 0.02) * (1 - y)
            - 10 * x
            + x * (10 * math.exp(-((y - 0.5) ** 2) / 0.02) - 10 * y)
            + 40 * (1 - x) * y
        )

    a = reactpath.analyse_grid(*grid(f, 11))
    assert a["kind"] == "stepwise", a
    assert len(a["intermediates"]) == 1 and len(a["saddles"]) == 2
    first = next(s for s in a["saddles"] if s["step"] == 1)
    assert first["bond"] == 1  # the first step forms bond 1


def test_asynchronous_and_barrierless():
    asym = reactpath.analyse_grid(*grid(ridge(lambda u: 6 + 30 * (u - 0.5) ** 2)))
    assert asym["kind"] == "asynchronous" and asym["saddles"][0]["i"] > asym["saddles"][0]["j"]
    flat = reactpath.analyse_grid(*grid(lambda x, y: -10 * x - 10 * y))
    assert flat["kind"] == "barrierless" and not flat["saddles"]


# carbene C (atom 6) over an alkene C0=C1; side A: one C–C formed (single adduct), side B: none
ALKENE = "C 0 0 0\nC 1.34 0 0\nH -0.5 0.9 0\nH -0.5 -0.9 0\nH 1.84 0.9 0\nH 1.84 -0.9 0\n"


def carbene(x, z):
    return f"7\ncarbene\n{ALKENE}C {x} 0 {z}\n"


def test_sides_are_told_apart_by_their_bonds():
    start = carbene(0.67, 3.5)
    complex_ = carbene(0.67, 3.2)
    adduct = carbene(-0.2, 1.5)  # bonded to C0 only (1.52 Å), not to C1
    c = reactpath.classify_sides(start, adduct, complex_, [[6, 0], [6, 1]])
    assert c["rc"] == "b" and not c["rc_changed"]
    assert [p["atoms"] for p in c["pc_unchanged"]] == [[6, 1]]  # an intermediate
    # both sides bonded (the complex fell into an adduct): flagged
    other = carbene(1.55, 1.5)
    c = reactpath.classify_sides(start, adduct, other, [[6, 0], [6, 1]])
    assert len(c["rc_changed"]) == 1 and c["rc_changed"][0]["change"] == "formed"


def run_to_irc(api, monkeypatch, plus_xyz, minus_xyz, freq=-400.0, ends=False):
    """Scan → TS → IRC. Without `ends` the scan's ends are not optimised: the IRC alone
    decides (the path of searches without a scan)."""
    if not ends:
        monkeypatch.setattr(finder_ends, "start_ends", lambda scan: None)
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    r = api.post(
        "/api/chem/ts-finder/",
        {"title": "SN2", "complex_xyz": xyz(-3.2), "approach": "bond", "atoms": [5, 0],
         "scan_start": 3.2, "scan_end": 1.85, "steps": 12, "charge": -1},
        format="json",
    )  # fmt: skip
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")
    frames = [{"energy_eh": -10 + 0.01 * (k == 7), "xyz": xyz(-3.2 + 0.1 * k)} for k in range(12)]
    finish(scan, ensemble=frames, results={"ts_index": 7})
    ts = ComputeJob.objects.get(options__finder=fid, kind="xtb_ts")
    res = {"imaginary": 1, "imaginary_freqs": [freq]}
    finish(
        ts, energy_eh=-9.98, result_xyz=xyz(-2.4), results=res, files={"normal-modes.g98.out": G98}
    )
    plus = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role="irc_plus")
    minus = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role="irc_minus")
    finish(plus, energy_eh=-10.02, result_xyz=plus_xyz)
    finish(minus, energy_eh=-10.0, result_xyz=minus_xyz)
    ts.refresh_from_db()
    return fid, ts


def test_a_bonded_complex_is_flagged_and_kept_apart_on_request(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    # both sides have the C–Cl bond: the complex fell into the product
    fid, ts = run_to_irc(api, monkeypatch, xyz(-1.85), xyz(-1.9))
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["check"]["rc_bonded"][0]["atoms"] == [5, 0]
    # the user asks to keep it a complex: held apart first
    r = api.post(f"/api/chem/ts-finder/{fid}/keep-complex/")
    assert r.status_code == 201, r.json()
    hold = ComputeJob.objects.get(id=r.json()["job"])
    assert hold.kind == "xtb_opt" and hold.options["role"] == "rc_hold"
    (c,) = hold.options["constraints"]
    assert c["atoms"] == [5, 0] and c["value"] >= 2.4 + finder.HOLD_MARGIN - 1e-6
    finish(hold, energy_eh=-10.0, result_xyz=xyz(-2.9))
    free = ComputeJob.objects.get(options__fix_of=str(ts.id), options__role="rc_free")
    # released, it bonds again: the held structure is kept, with frequencies while held
    finish(free, energy_eh=-10.03, result_xyz=xyz(-1.86))
    held = ComputeJob.objects.get(options__fix_of=str(ts.id), options__role="rc_held")
    assert (
        held.options["constraints"] == hold.options["constraints"]
        and held.options["verify"] is False
    )
    finish(held, energy_eh=-10.0, result_xyz=xyz(-2.9))
    ts.refresh_from_db()
    assert ts.results["irc_rc"] == str(held.id) and ts.results["rc_fix"]["status"] == "done"
    assert "No complex minimum" in ts.results["rc_fix"]["note"]
    mech = Mechanism.objects.get(id=ts.results["profile_mechanism"])
    rc = next(s for s in mech.data["species"] if s["id"] == "rc")
    assert rc["terms"][0]["job"] == str(held.id)
    assert api.get(f"/api/chem/ts-finder/{fid}/").json()["check"]["rc_bonded"] == []


def test_a_complex_that_stays_apart_after_release_is_used(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, ts = run_to_irc(api, monkeypatch, xyz(-1.85), xyz(-1.9))
    api.post(f"/api/chem/ts-finder/{fid}/keep-complex/")
    hold = ComputeJob.objects.get(options__fix_of=str(ts.id), options__role="rc_hold")
    finish(hold, energy_eh=-10.0, result_xyz=xyz(-2.9))
    free = ComputeJob.objects.get(options__fix_of=str(ts.id), options__role="rc_free")
    finish(free, energy_eh=-10.01, result_xyz=xyz(-3.0))
    ts.refresh_from_db()
    assert ts.results["irc_rc"] == str(free.id)
    assert not ComputeJob.objects.filter(options__role="rc_held").exists()


def test_next_step_from_the_product(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid, ts = run_to_irc(api, monkeypatch, xyz(-1.85), xyz(-3.0))
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["check"]["rc_bonded"] == [] and st["check"]["intermediate"] == []
    nxt = st["next_step"]
    assert (
        nxt["job"] == ts.results["irc_pc"] and nxt["intermediate"] is False and nxt["charge"] == -1
    )


def test_grid_scan_needs_two_bonds_and_starts_ts_from_its_saddle(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    pairs = [
        {"atoms": [6, 0], "start": 3.5, "end": 1.5},
        {"atoms": [6, 1], "start": 3.6, "end": 1.5},
    ]
    base = {"title": "2+1", "complex_xyz": carbene(0.67, 3.5), "approach": "concerted",
            "atoms": [6, 0], "pairs": pairs, "scan_start": 3.5, "scan_end": 1.5,
            "multiplicity": 1}  # fmt: skip
    bad = api.post(
        "/api/chem/ts-finder/", {**base, "approach": "bond", "pairs": [], "grid": 8}, format="json"
    )
    assert bad.status_code == 400
    r = api.post("/api/chem/ts-finder/", {**base, "grid": 8}, format="json")
    assert r.status_code == 201, r.json()
    scan = ComputeJob.objects.get(options__finder=r.json()["finder"], kind="xtb_scan")
    assert scan.options["grid"] == 8
    frames = [{"energy_eh": -10.0, "xyz": carbene(0.67, 3.0)} for _ in range(64)]
    finish(
        scan,
        ensemble=frames,
        results={"ts_candidates": [27, 40], "candidate_bonds": [[6, 1], [6, 0]]},
    )
    ts = ComputeJob.objects.get(options__finder=r.json()["finder"], options__role="ts")
    assert ts.options["frame"] == 27 and ts.options["ts_coordinate"] == [6, 1]
    req = api.get(f"/api/chem/ts-finder/{r.json()['finder']}/").json()["request"]
    assert req["grid"] == 8


@pytest.mark.parametrize("n", [5, 8])
def test_grid_values(n):
    v = compute.grid_values(3.0, 1.5, n)
    assert len(v) == n and v[0] == 3.0 and v[-1] == 1.5


def test_a_soft_saddle_whose_sides_agree_is_rejected(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    # 22i cm⁻¹ and both sides bonded: a rotor in the complex, the next scan point is tried
    fid, ts = run_to_irc(api, monkeypatch, xyz(-1.85), xyz(-1.9), freq=-22.0)
    assert ts.options["role"] == "ts_rejected" and "soft" in ts.results["finder_note"]
    assert ComputeJob.objects.filter(options__finder=fid, options__role="ts").exists()


def test_with_scan_ends_the_irc_only_checks_the_ts(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    # the same soft saddle, but the scan's ends are the complex and product: the TS is kept
    fid, ts = run_to_irc(api, monkeypatch, xyz(-1.85), xyz(-1.9), freq=-22.0, ends=True)
    assert ts.options["role"] == "ts" and not ts.results.get("finder_note")
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["ts_ok"] and st["irc"] and not st["irc"]["agrees"]


# E2: HO- (O0, H1) + ethyl chloride; the picked H is H4 on C3, the base takes H5 (same CH2)
E2_START = (
    "10\nE2\nO -3 0 0\nH -3.9 0 0\nC 0 0 0\nC 1.5 0 0\nH -0.4 1.0 0\nH -0.4 -0.5 0.9\n"
    "H -0.4 -0.5 -0.9\nCl 2.2 1.5 0\nH 1.9 -0.5 0.9\nH 1.9 -0.5 -0.9\n"
)


def _move(xyz_, moves):
    lines = xyz_.strip().splitlines()
    for i, (x, y, z) in moves.items():
        el = lines[2 + i].split()[0]
        lines[2 + i] = f"{el} {x} {y} {z}"
    return "\n".join(lines) + "\n"


def test_an_equivalent_atom_counts_as_the_picked_one():
    # product: O0–H5 formed, C2–H5 broken, C3–Cl7 broken (H4, the picked one, stays on C2)
    prod = _move(E2_START, {5: (-2.4, -0.4, 0.7), 7: (4.5, 2.5, 0)})
    pairs = [[0, 4], [2, 4], [3, 7]]
    assert reactpath.equivalents(E2_START, prod, pairs) == {4: 5}
    c = reactpath.classify_sides(E2_START, E2_START, prod, pairs)
    assert c["rc"] == "a" and not c["extra_pc"] and not c["pc_unchanged"]
    assert [p["atoms"] for p in c["pc_pairs"]][:2] == [[0, 5], [2, 5]]


def test_a_barrierless_map_ends_the_search(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    pairs = [
        {"atoms": [6, 0], "start": 3.5, "end": 1.5},
        {"atoms": [6, 1], "start": 3.6, "end": 1.5},
    ]
    r = api.post(
        "/api/chem/ts-finder/",
        {"title": "2+1", "complex_xyz": carbene(0.67, 3.5), "approach": "concerted",
         "atoms": [6, 0], "pairs": pairs, "scan_start": 3.5, "scan_end": 1.5, "grid": 6},
        format="json",
    )  # fmt: skip
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")
    frames = [{"energy_eh": -10.0, "xyz": carbene(0.67, 3.0)} for _ in range(36)]
    finish(
        scan,
        ensemble=frames,
        results={"ts_candidates": [], "grid_analysis": {"kind": "barrierless"}},
    )
    # the scan's two ends, then the product's separate molecules
    while job := ComputeJob.objects.filter(options__finder=fid, status="queued").first():
        finish(job, energy_eh=-10.0, result_xyz=job.input_xyz)
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["complete"] and "no barrier" in st["stages"]["scan"][0]["note"]
    assert not ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts").exists()
