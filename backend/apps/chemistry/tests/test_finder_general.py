"""Any reaction type: several bonds with their own ranges and shared atoms ([2+1] carbene,
SN2, [3,3]); and the one-off rescue round when a TS search fails."""

import pytest
from rest_framework.exceptions import ValidationError

from apps.chemistry import compute, finder
from apps.chemistry.models import ComputeJob
from apps.chemistry.studio_views import _check_pairs

from .test_finder import finish, xyz

pytestmark = pytest.mark.django_db


def test_concerted_scan_gives_each_bond_its_own_range():
    # [3,3]: C1...C6 forms (3.0 -> 1.6) while C3-C4 breaks (1.55 -> 2.9)
    o = {
        "atoms": [0, 5],
        "scan_start": 3.0,
        "scan_end": 1.6,
        "scan_steps": 10,
        "pairs": [
            {"atoms": [0, 5], "start": 3.0, "end": 1.6},
            {"atoms": [2, 3], "start": 1.55, "end": 2.9},
        ],
    }
    inp = compute.scan_input(o)
    assert "distance: 1,6,3.0000" in inp and "distance: 3,4,1.5500" in inp
    assert "1: 3.0000,1.6000,10" in inp and "2: 1.5500,2.9000,10" in inp and "concerted" in inp
    # older jobs (atoms2, one range) still work
    old = compute.scan_input({"atoms": [0, 5], "atoms2": [1, 4], "scan_start": 3, "scan_end": 2})
    assert "2: 3.0000,2.0000" in old


def test_an_atom_may_be_in_several_bonds_but_not_bonded_to_itself():
    _check_pairs([[0, 6], [0, 7]], 10)  # the carbene carbon in both bonds of a [2+1]
    _check_pairs([[5, 0], [0, 1], [1, 2]], 10)  # carbene C-H insertion
    for bad in ([[0, 0]], [[0, 6], [6, 0]], [[0, 12]]):
        with pytest.raises(ValidationError):
            _check_pairs(bad, 10)


def test_carbene_cyclopropanation_starts_a_concerted_scan(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    body = {
        "complex_xyz": xyz(-3.2),
        "approach": "concerted",
        "atoms": [5, 0],
        "atoms2": [5, 1],
        "pairs": [
            {"atoms": [5, 0], "start": 3.2, "end": 1.8},
            {"atoms": [5, 1], "start": 3.4, "end": 1.9},
        ],
        "scan_start": 3.2,
        "scan_end": 1.8,
        "charge": -1,  # the SN2 test structure: 61 electrons + 1
    }
    r = api.post("/api/chem/ts-finder/", body, format="json")
    assert r.status_code == 201, r.json()
    scan = ComputeJob.objects.get(options__finder=r.json()["finder"])
    assert scan.options["bonds"] == [[5, 0], [5, 1]] and len(scan.options["pairs"]) == 2
    same = {**body, "pairs": [{"atoms": [5, 5], "start": 3, "end": 2}, body["pairs"][1]]}
    assert api.post("/api/chem/ts-finder/", same, format="json").status_code == 400


def test_a_failed_search_is_rescued_once_within_the_budget(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": xyz(-2.3), "approach": "direct", "atoms": [5, 0], "charge": -1,
         "follow_atoms": [0, 5]},
        format="json",
    )  # fmt: skip
    fid = r.json()["finder"]
    ts = ComputeJob.objects.get(options__finder=fid)
    assert ts.options["follow_atoms"] == [0, 5]  # the direct approach too
    finish(ts, results={"imaginary": 0}, result_xyz=xyz(-2.3))
    tries = []
    for _ in range(10):
        nxt = (
            ComputeJob.objects.filter(options__finder=fid, options__rescue__isnull=False)
            .exclude(id__in=[t.id for t in tries])
            .first()
        )
        if not nxt:
            break
        tries.append(nxt)
        finish(nxt, results={"imaginary": 2}, result_xyz=nxt.input_xyz)
    # moved slightly / bond shortened / bond lengthened; then it stops
    assert [t.options["rescue"] for t in tries] == [1, 2, 3]
    assert all(t.options["follow_atoms"] == [0, 5] for t in tries)  # every rescue follows them
    assert tries[0].options["ts_coordinate"] is None and tries[1].options["ts_coordinate"] == [5, 0]
    assert tries[0].input_xyz != ts.input_xyz
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["complete"] and st["rescue"]["attempts"] == 3


def test_no_rescue_after_the_budget_is_spent(make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    monkeypatch.setattr(finder, "rescue_seconds", lambda f: finder.RESCUE_BUDGET + 1)
    u = make_user()
    ts = ComputeJob.objects.create(
        user=u, kind="xtb_ts", input_xyz=xyz(-2.3), options={"finder": "f1", "auto_irc": True}
    )
    assert finder.rescue(ts, "No luck.") is False


def test_a_finished_search_can_be_edited_and_rerun(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    body = {
        "title": "Carbene + ethene",
        "complex_xyz": xyz(-3.2),
        "approach": "concerted",
        "atoms": [5, 0],
        "pairs": [
            {"atoms": [5, 0], "start": 3.2, "end": 1.8},
            {"atoms": [5, 1], "start": 3.4, "end": 1.9},
        ],
        "scan_start": 3.2,
        "scan_end": 1.8,
        "reactants": [{"xyz": xyz(-3.2), "label": "carbene", "charge": -1, "multiplicity": 1}],
        "charge": -1,
        "solvent": "thf",
    }
    old = api.post("/api/chem/ts-finder/", body, format="json").json()["finder"]
    reactant = ComputeJob.objects.get(options__finder=old, options__role="reactant")
    finish(reactant, energy_eh=-10.0)
    req = api.get(f"/api/chem/ts-finder/{old}/").json()["request"]
    assert req["approach"] == "concerted" and req["solvent"] == "thf"
    assert [p["atoms"] for p in req["pairs"]] == [[5, 0], [5, 1]]
    assert req["reactants"][0]["label"] == "carbene"

    # edit a step (a longer second bond range, more points) and run again, reusing the reactant
    req["pairs"][1]["end"] = 1.7
    req["steps"] = 30
    new = api.post("/api/chem/ts-finder/", {**req, "reuse_from": old}, format="json").json()[
        "finder"
    ]
    reused = ComputeJob.objects.get(options__finder=new, options__role="reactant")
    assert reused.status == "done" and reused.id != reactant.id
    scan = ComputeJob.objects.get(options__finder=new, options__role="scan")
    assert scan.options["pairs"][1]["end"] == 1.7 and scan.options["scan_steps"] == 30
