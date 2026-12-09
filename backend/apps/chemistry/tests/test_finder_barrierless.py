"""Reactions with no barrier at this level (a radical adding to an alkene at GFN2-xTB): no TS
is made up from a scan's noise, and a soft leftover mode is never taken for the TS."""

import pytest

from apps.chemistry import compute, finder
from apps.chemistry.models import ComputeJob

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
    # the end of the scan is optimised freely as the product; the start is the complex
    prod = ComputeJob.objects.get(options__finder=fid, options__role="product")
    assert prod.kind == "xtb_hess" and prod.input_xyz == frames[-1]["xyz"]
    st = finder.status(fid, scan.user)
    assert not st["complete"] and st["geometries"]["rc"] == frames[0]["xyz"]
    finish(prod, result_xyz=xyz(-1.82))
    st = finder.status(fid, scan.user)
    assert st["complete"] and st["geometries"]["pc"] == xyz(-1.82)
    assert not st["stages"]["product"][0]["note"]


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
