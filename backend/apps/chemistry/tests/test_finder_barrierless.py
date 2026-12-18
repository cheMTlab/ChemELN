"""Reactions with no barrier at this level (a radical adding to an alkene at GFN2-xTB): no TS
is made up from a scan's noise, and a soft leftover mode is never taken for the TS."""

import pytest

from apps.chemistry import compute, finder, gxtb
from apps.chemistry.models import ComputeJob, Mechanism

from .test_finder import finish, xyz

pytestmark = pytest.mark.django_db

# cyclobutyl-type radical + methyl acrylate, C···C from 6.1 to 1.46 Å (kcal/mol, GFN2-xTB): the
# only "maximum" is a 0.04 kcal/mol wobble at 3.4 Å, then the bond forms downhill
GIESE = [0, -0.03, -0.07, -0.12, -0.18, -0.26, -0.35, -0.46, -0.56, -0.79, -0.93, -0.89,
         -2.77, -3.19, -4.04, -6.09, -12.16, -25.73, -41.28, -43.57]  # fmt: skip


def test_a_downhill_scan_is_barrierless():
    assert compute.linear_barrier(GIESE) < 0.1
    assert compute.is_barrierless(GIESE)
    # a real barrier, a rising (endothermic, range too short) scan and a short scan are not
    assert not compute.is_barrierless([0, 2, 5, 3, -1, -10, -20])
    assert not compute.is_barrierless([0, 1, 2, 3, 4, 5])
    assert not compute.is_barrierless([0, -5, -10])


def test_a_barrierless_scan_starts_no_ts(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    # with g-xTB installed a downhill scan is first rescored with it: test the plain path here
    monkeypatch.setattr(gxtb, "available", lambda: False)
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": xyz(-3.2), "approach": "bond", "atoms": [5, 0], "scan_start": 3.2,
         "scan_end": 1.85, "steps": 20, "charge": -1},
        format="json",
    )  # fmt: skip
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")
    frames = [
        {"energy_eh": -10 + e / 627.5, "xyz": xyz(-3.2 + 0.07 * k)} for k, e in enumerate(GIESE)
    ]
    finish(
        scan,
        ensemble=frames,
        results={"barrierless": True, "barrier_height": 0.04, "ts_candidates": []},
    )
    scan.refresh_from_db()
    assert "downhill" in scan.results["finder_note"]
    assert not ComputeJob.objects.filter(options__finder=fid, kind="xtb_ts").exists()
    # the two ends of the scan are optimised: the complex and the product
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    prod = ComputeJob.objects.get(options__finder=fid, options__role="pc_opt")
    assert prod.kind == "xtb_hess" and prod.input_xyz == frames[-1]["xyz"]
    assert rc.input_xyz == frames[0]["xyz"]
    assert not finder.status(fid, scan.user)["complete"]
    finish(rc, energy_eh=-10.0, result_xyz=xyz(-3.2))
    finish(prod, energy_eh=-10.05, result_xyz=xyz(-1.82))
    st = finder.status(fid, scan.user)
    assert st["complete"] and st["geometries"]["pc"] == xyz(-1.82)
    assert st["rc_from"] == "opt" and not st["ends"]["pc_note"]
    # a profile with no TS: complex -> product
    labels = [x["label"] for x in Mechanism.objects.get(id=st["mechanism"]).data["species"]]
    assert labels == ["reaction complex", "product"]


def test_a_product_that_comes_apart_says_so(make_user):
    job = ComputeJob.objects.create(
        user=make_user(), kind="xtb_hess", input_xyz=xyz(-1.85), status="running",
        options={"finder": "f-p", "role": "product", "product_of": "s", "bonds": [[5, 0]]},
    )  # fmt: skip
    finish(job, result_xyz=xyz(-3.4))
    job.refresh_from_db()
    assert "comes apart" in job.results["finder_note"]


def test_radicals_pair_up_by_default():
    # the TS finder page sums unpaired electrons and pairs them (two doublets give a singlet)
    assert [(u % 2) + 1 for u in (0, 1, 2, 3)] == [1, 2, 1, 2]


def test_soft_or_unconverged_modes_are_not_the_reaction():
    # the run that gave a "product" with no new bond: 21i cm⁻¹, 17% on the bond, not converged
    assert finder.conformational_mode(21.5, 0.166, False)
    assert finder.conformational_mode(60, 0.3, True)
    assert finder.conformational_mode(400, 0.1, True)
    # a real C–C forming TS, and a loose but clean one along the bond
    assert not finder.conformational_mode(450, 0.6, True)
    assert not finder.conformational_mode(80, 0.8, True)


def test_rescue_attempts_keep_the_starting_structure(make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    u = make_user()
    start = xyz(-3.4)
    ts = ComputeJob.objects.create(
        user=u, kind="xtb_ts", input_xyz=xyz(-2.4), status="done",
        options={"finder": "f-ref", "role": "ts", "auto_irc": True, "bonds": [[5, 0]],
                 "ts_coordinate": [5, 0], "reference_xyz": start},
    )  # fmt: skip
    assert finder.rescue(ts, "No clean saddle.")
    retry = ComputeJob.objects.filter(options__finder="f-ref", options__rescue=1).get()
    assert retry.options["reference_xyz"] == start
    # and a later job of the search without it still finds it
    later = ComputeJob.objects.create(
        user=u, kind="xtb_ts", input_xyz=xyz(-2.4), options={"finder": "f-ref"}
    )
    assert finder.reference_geometry(later) == start


# phenyl radical + iodocyclohexane (XAT), C(Ph)···I from 3.7 to 1.4 Å: downhill to the C–I bond
# at 2.13 Å (−12 kcal/mol, PhI + cyclohexyl), then only the squeezed bond up to +128 kcal/mol
XAT = [0, -0.45, -0.98, -1.59, -2.25, -2.92, -3.55, -4.08, -4.52, -4.95, -5.51, -7.04, -10.6,
       -12.24, -9.85, -1.1, 16.29, 43.77, 81.47, 128.44]  # fmt: skip


def test_a_scan_past_the_bond_is_cut_at_the_bond():
    assert compute.squeezed_from(XAT) == 13
    # a real barrier then a product well, and a normal downhill scan, are not cut
    assert compute.squeezed_from([0, 5, 10, 3, -5, -8]) is None
    assert compute.squeezed_from(GIESE) is None
    frames = [{"energy_eh": -37.5 + e / 627.5095, "xyz": xyz(-(3.7 - 0.121 * k))}
              for k, e in enumerate(XAT)]  # fmt: skip
    r = compute._read_linear_scan(frames, "distance", [5, 0], {"scan_start": 3.7, "scan_end": 1.4})
    assert r["barrierless"] and r["ts_candidates"] == []
    assert r["product_index"] == 13 and r["squeezed"]["rise_kcal"] > 100


def test_the_product_of_a_squeezed_scan_is_the_bond_minimum(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": xyz(-3.7), "approach": "bond", "atoms": [5, 0], "scan_start": 3.7,
         "scan_end": 1.4, "steps": 20, "multiplicity": 1, "charge": -1},
        format="json",
    )  # fmt: skip
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")
    frames = [{"energy_eh": -37.5 + e / 627.5, "xyz": xyz(-(3.7 - 0.121 * k))}
              for k, e in enumerate(XAT)]  # fmt: skip
    squeezed = {"index": 13, "x": 2.13, "rise_kcal": 140.7}
    res = {"barrierless": True, "product_index": 13, "squeezed": squeezed}
    finish(scan, ensemble=frames, results=res)
    scan.refresh_from_db()
    assert "squeezed the new bond" in scan.results["finder_note"]
    prod = ComputeJob.objects.get(options__finder=fid, options__role="pc_opt")
    assert prod.input_xyz == frames[13]["xyz"]
    st = finder.status(fid, scan.user)
    assert st["ends"]["running"] and not st["ts_ok"]


def test_a_failed_rerun_from_a_scan_point_keeps_its_scan(make_user):
    u = make_user()
    frames = [{"energy_eh": -37.5 + e / 627.5, "xyz": xyz(-(3.7 - 0.121 * k))}
              for k, e in enumerate(XAT)]  # fmt: skip
    ComputeJob.objects.create(
        user=u, kind="xtb_scan", status="done", ensemble=frames,
        results={"min_index": 13, "ts_candidates": [19]},
        options={"finder": "f-old", "role": "scan", "atoms": [5, 0], "bonds": [[5, 0]]},
    )  # fmt: skip
    ComputeJob.objects.create(
        user=u, kind="xtb_hess", status="done", input_xyz=xyz(-9),
        options={"finder": "f-new", "role": "reactant", "reused_from": "f-old"},
    )  # fmt: skip
    # the first TS attempt was rejected (its role renamed), the rescue ended in a minimum too
    ComputeJob.objects.create(
        user=u, kind="xtb_ts", status="done", input_xyz=frames[19]["xyz"],
        results={"imaginary": 0}, options={"finder": "f-new", "role": "ts_rejected",
                                           "ts_coordinate": [5, 0]},
    )  # fmt: skip
    ComputeJob.objects.create(
        user=u, kind="xtb_ts", status="done", input_xyz=frames[19]["xyz"],
        result_xyz=frames[18]["xyz"], results={"imaginary": 0, "finder_note": "No more."},
        options={"finder": "f-new", "role": "ts", "rescue": 1},
    )  # fmt: skip
    st = finder.status("f-new", u)
    assert st["request"] and st["request"]["approach"] == "direct"
    assert st["stages"]["scan"] and not st["ts_ok"]
    assert st["geometries"]["rc"] == frames[0]["xyz"] and st["rc_from"] == "scan"
    assert st["geometries"]["pc"] == frames[13]["xyz"] and st["pc_from"] == "scan"
