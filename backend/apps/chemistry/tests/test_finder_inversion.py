"""TS finder, pyramidal inversion: three base atoms then the top; the scan turns the pyramid
inside out through planar, the TS follows the pyramidalization, the IRC checks both pyramids."""

import math

import pytest

from apps.chemistry import compute, finder
from apps.chemistry.models import ComputeJob, Mechanism

from .test_finder import finish

pytestmark = pytest.mark.django_db

BASE_TOP = [1, 2, 3, 0]  # the three H, then N
# the umbrella mode: N through the plane, the three H the other way
UMBRELLA = """ Frequencies --  -850.0000  1600.0000  3400.0000
 Atom AN      X      Y      Z        X      Y      Z        X      Y      Z
   1   7     0.00   0.00   0.90     0.00   0.00   0.0    0.00   0.00   0.0
   2   1     0.00   0.00  -0.25     0.00   0.00   0.0    0.00   0.00   0.0
   3   1     0.00   0.00  -0.25     0.00   0.00   0.0    0.00   0.00   0.0
   4   1     0.00   0.00  -0.25     0.00   0.00   0.0    0.00   0.00   0.0
"""


def nh3(h: float) -> str:
    """Ammonia with N h Å above the plane of the three H (h = 0: planar; −h: inverted)."""
    rows = ["N 0 0 0"]
    for k in range(3):
        phi = math.radians(120 * k)
        rows.append(f"H {0.94 * math.cos(phi):.5f} {0.94 * math.sin(phi):.5f} {-h:.5f}")
    return "4\nammonia\n" + "\n".join(rows) + "\n"


def energy(h: float) -> float:
    return -10 + 0.0088 * ((h / 0.38) ** 2 - 1) ** 2  # a double well, 5.5 kcal/mol at planar


def start(api, monkeypatch, xyz=None, **extra):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    body = {"title": "ammonia", "complex_xyz": xyz or nh3(0.38), "approach": "inversion",
            "atoms": BASE_TOP, "steps": 13, **extra}  # fmt: skip
    return api.post("/api/chem/ts-finder/", body, format="json")


def test_ammonia_inverts_through_its_planar_ts(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    r = start(api, monkeypatch, follow_atoms=[0])
    assert r.status_code == 201, r.json()
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    o = scan.options
    # from the pyramid drawn, through planar, to its mirror image
    theta0 = compute._frame_dihedral(nh3(0.38), BASE_TOP)
    assert o["scan_type"] == "inversion" and o["inversion"] and o["bonds"] == []
    assert o["scan_start"] == round(theta0, 1) and o["scan_end"] == -round(theta0, 1)
    inp = compute.scan_input(o)
    assert f"dihedral: 2,3,4,1,{o['scan_start']:.4f}" in inp
    assert f"{o['scan_start']:.4f},{o['scan_end']:.4f},13" in inp
    hs = [0.38 - 0.76 * k / 12 for k in range(13)]
    frames = [{"xyz": nh3(h), "energy_eh": energy(h)} for h in hs]
    res = compute._read_linear_scan(frames, "inversion", BASE_TOP, o)
    assert res["unit"] == "°" and res["ts_index"] == 6  # planar, in the middle
    assert (
        abs(res["linear_points"][6]["x"]) < 1
        and res["linear_points"][0]["x"] * res["linear_points"][-1]["x"] < 0
    )
    ens = res.pop("_frames")
    finish(scan, ensemble=ens, results=res)
    # the two ends, optimised: the pyramid and the inverted pyramid
    ends = {j.options["role"]: j for j in ComputeJob.objects.filter(options__end_of=str(scan.id))}
    assert set(ends) == {"rc_opt", "pc_opt"}
    finish(ends["rc_opt"], energy_eh=energy(0.38), result_xyz=nh3(0.38))
    finish(ends["pc_opt"], energy_eh=energy(-0.38), result_xyz=nh3(-0.38))
    # the TS follows the improper dihedral (the pyramidalization) and the atoms asked for
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    assert ts.options["ts_coordinate"] == BASE_TOP and ts.options["inversion"]
    assert ts.options["bonds"] == [] and ts.options["follow_atoms"] == [0]
    assert ts.options["auto_irc"]
    finish(ts, energy_eh=energy(0.0), result_xyz=nh3(0.0),
           results={"imaginary": 1, "imaginary_freqs": [-850.0]},
           files={"normal-modes.g98.out": UMBRELLA})  # fmt: skip
    for role, h in (("irc_plus", -0.37), ("irc_minus", 0.37)):
        side = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role)
        assert side.options["inversion"]
        finish(side, energy_eh=energy(h), result_xyz=nh3(h))
    st = finder.status(fid, ts.user)
    assert st["complete"] and st["ts_ok"] and st["irc"] == {"agrees": True, "note": ""}
    labels = [x["label"] for x in Mechanism.objects.get(id=st["mechanism"]).data["species"]]
    assert labels == ["pyramid", "TS", "inverted pyramid"]
    req = st["request"]
    assert req["approach"] == "inversion" and req["atoms"] == BASE_TOP and req["steps"] == 13


def test_an_irc_to_the_same_pyramid_is_flagged(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    fid = start(api, monkeypatch, depth="quick").json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, options__role="scan")
    hs = [0.38 - 0.76 * k / 11 for k in range(12)]
    frames = [{"xyz": nh3(h), "energy_eh": energy(h)} for h in hs]
    res = compute._read_linear_scan(frames, "inversion", BASE_TOP, scan.options)
    ens = res.pop("_frames")
    finish(scan, ensemble=ens, results=res)
    for j in ComputeJob.objects.filter(options__end_of=str(scan.id)):
        h = 0.38 if j.options["role"] == "rc_opt" else -0.38
        finish(j, energy_eh=energy(h), result_xyz=nh3(h))
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    finish(
        ts,
        energy_eh=energy(0.05),
        result_xyz=nh3(0.05),
        results={"imaginary": 1},
        files={"normal-modes.g98.out": UMBRELLA},
    )
    for role in ("irc_plus", "irc_minus"):
        side = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role)
        finish(side, energy_eh=energy(0.37), result_xyz=nh3(0.37))
    st = finder.status(fid, ts.user)
    assert not st["irc"]["agrees"] and "same pyramid" in st["irc"]["note"]


def test_a_flat_centre_or_a_loose_base_is_refused(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    flat = start(api, monkeypatch, xyz=nh3(0.02))
    assert flat.status_code == 400 and "planar" in str(flat.json())
    far = nh3(0.38).replace("H 0.94000 0.00000", "H 2.94000 0.00000")
    loose = start(api, monkeypatch, xyz=far)
    assert loose.status_code == 400 and "not bonded to the top" in str(loose.json())


def test_a_scan_point_of_an_inversion_is_optimised_as_an_inversion(api, make_user, monkeypatch):
    api.force_authenticate(make_user())
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    r = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": nh3(0.03), "approach": "direct", "atoms": BASE_TOP, "bonds": [],
         "coordinate_kind": "inversion", "reference_xyz": nh3(0.38)},
        format="json",
    )  # fmt: skip
    assert r.status_code == 201, r.json()
    ts = ComputeJob.objects.get(options__finder=r.json()["finder"], kind="xtb_ts")
    assert ts.options["inversion"] and not ts.options.get("rotation") and ts.options["auto_irc"]
    finish(
        ts,
        energy_eh=energy(0.0),
        result_xyz=nh3(0.0),
        results={"imaginary": 1},
        files={"normal-modes.g98.out": UMBRELLA},
    )
    for role, h in (("irc_plus", -0.37), ("irc_minus", 0.37)):
        side = ComputeJob.objects.get(options__irc_of=str(ts.id), options__role=role)
        finish(side, energy_eh=energy(h), result_xyz=nh3(h))
    ts.refresh_from_db()
    rc = ComputeJob.objects.get(id=ts.results["irc_rc"])
    assert (
        compute._frame_dihedral(rc.result_xyz, BASE_TOP)
        * compute._frame_dihedral(nh3(0.38), BASE_TOP)
        > 0
    )  # the pyramid is the side the search started from
    req = finder.status(r.json()["finder"], ts.user)["request"]
    assert req["approach"] == "inversion"
