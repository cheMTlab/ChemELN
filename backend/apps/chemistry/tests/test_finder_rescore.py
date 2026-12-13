"""A downhill xTB scan, looked at again with g-xTB single points."""

import pytest

from apps.chemistry import compute, finder_rescore, gxtb
from apps.chemistry.models import ComputeJob

from .test_finder import finish, xyz
from .test_finder_barrierless import GIESE

pytestmark = pytest.mark.django_db


def test_the_gxtb_profile_finds_a_barrier_or_none():
    up = [{"x": 3.0 - 0.1 * k, "energy_eh": -10 + e / 627.5095} for k, e in
          enumerate([0, 1.0, 2.5, 1.0, -5, -20])]  # fmt: skip
    s = finder_rescore.summary(up)
    assert s["barrier_kcal"] == pytest.approx(2.5, abs=0.01) and s["ts_index"] == 2
    assert s["ts_x"] == pytest.approx(2.8)
    down = [{"x": k, "energy_eh": -10 + e / 627.5095} for k, e in enumerate(GIESE)]
    assert finder_rescore.summary(down)["barrier_kcal"] == 0.0
    assert finder_rescore.summary(up[:2])["points"] == []  # too few points to say


def test_a_downhill_scan_gets_a_gxtb_look(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    monkeypatch.setattr(gxtb, "available", lambda: True)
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
        {"energy_eh": -10 + e / 627.5, "xyz": xyz(-3.2 + 0.07 * k), "x": 3.2 - 0.07 * k}
        for k, e in enumerate(GIESE)
    ]
    finish(scan, ensemble=frames,
           results={"barrierless": True, "barrier_height": 0.04, "ts_candidates": []})  # fmt: skip
    job = ComputeJob.objects.get(options__finder=fid, kind="gxtb_st")
    assert job.options["rescore_of"] == str(scan.id) and job.code.endswith("-rescore1")
    # g-xTB finds a 3 kcal/mol bump at the fourth point
    bumped = [0, 1, 2, 3, 1, -4, *([-8] * 14)]
    pts = [
        {"x": f["x"], "energy_eh": -10 + e / 627.5095} for f, e in zip(frames, bumped, strict=True)
    ]
    finish(job, results=finder_rescore.summary(pts))
    scan.refresh_from_db()
    note = scan.results["finder_note"]
    assert "downhill" in note and "barrier of 3.0 kcal/mol at 2.99 Å" in note
    assert scan.results["gxtb_rescore"]["ts_index"] == 3


def test_no_gxtb_no_rescore(make_user, monkeypatch):
    monkeypatch.setattr(gxtb, "available", lambda: False)
    scan = ComputeJob.objects.create(user=make_user(), kind="xtb_scan", input_xyz=xyz(-3),
                                     ensemble=[{"energy_eh": -1, "xyz": xyz(-3)}] * 5)  # fmt: skip
    assert finder_rescore.start(scan) is None
