"""TS finder pipeline: scan -> TS -> quasi-IRC -> reaction complex, product and profile."""

import pytest

from apps.chemistry import compute, finder
from apps.chemistry.models import ComputeJob, Mechanism

pytestmark = pytest.mark.django_db


def xyz(cl_z: float) -> str:
    return (
        "6\nSN2\nC 0 0 0\nBr 0 0 1.95\nH 1.03 0 -0.36\nH -0.515 0.892 -0.36\n"
        f"H -0.515 -0.892 -0.36\nCl 0 0 {cl_z}\n"
    )


G98 = """ Frequencies --  -350.0000  200.0000  300.0000
 Atom AN      X      Y      Z        X      Y      Z        X      Y      Z
   1   6     0.00   0.00   0.50     0.00   0.00   0.0    0.00   0.00   0.0
   2  35     0.00   0.00   0.30     0.00   0.00   0.0    0.00   0.00   0.0
   3   1     0.00   0.00   0.00     0.00   0.00   0.0    0.00   0.00   0.0
   4   1     0.00   0.00   0.00     0.00   0.00   0.0    0.00   0.00   0.0
   5   1     0.00   0.00   0.00     0.00   0.00   0.0    0.00   0.00   0.0
   6  17     0.00   0.00  -0.40     0.00   0.00   0.0    0.00   0.00   0.0
"""


def finish(job, **fields):
    for k, v in fields.items():
        setattr(job, k, v)
    job.status = "done"
    job.save()
    finder.on_finished(job)


def test_finder_runs_every_stage(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/ts-finder/",
        {
            "title": "SN2",
            "complex_xyz": xyz(-3.2),
            "approach": "bond",
            "atoms": [5, 0],
            "scan_start": 3.2,
            "scan_end": 1.85,
            "steps": 12,
            "charge": -1,
            "reactants": [{"xyz": "1\nCl\nCl 0 0 0\n", "charge": -1, "label": "Cl-"}],
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    fid = r.json()["finder"]
    reactant, scan = ComputeJob.objects.filter(options__finder=fid).order_by("step")
    assert scan.kind == "xtb_scan" and scan.options["charge"] == -1
    finish(reactant, energy_eh=-4.0, result_xyz="1\nCl\nCl 0 0 0\n")
    # the scan finishes: the TS search starts from its maximum, following C-Cl
    frames = [{"energy_eh": -10 + 0.01 * (k == 7), "xyz": xyz(-3.2 + 0.1 * k)} for k in range(12)]
    finish(scan, ensemble=frames, results={"ts_index": 7})
    ts = ComputeJob.objects.get(options__finder=fid, kind="xtb_ts")
    assert ts.options["ts_coordinate"] == [5, 0] and ts.input_xyz == frames[7]["xyz"]
    # ...and the two ends of the scan are optimised: the reaction complex and the product
    rc = ComputeJob.objects.get(options__finder=fid, options__role="rc_opt")
    pc = ComputeJob.objects.get(options__finder=fid, options__role="pc_opt")
    assert rc.input_xyz == frames[0]["xyz"] and pc.input_xyz == frames[-1]["xyz"]
    finish(rc, energy_eh=-10.01, result_xyz=xyz(-3.0))
    finish(pc, energy_eh=-10.02, result_xyz=xyz(-1.85))
    assert not Mechanism.objects.exists()  # the TS is still running
    # the TS is a clean saddle point: both IRC sides are optimised, as a check
    finish(
        ts,
        energy_eh=-9.98,
        result_xyz=xyz(-2.4),
        results={"imaginary": 1},
        files={"normal-modes.g98.out": G98},
    )
    sides = list(ComputeJob.objects.filter(options__irc_of=str(ts.id)))
    assert sorted(j.options["role"] for j in sides) == ["irc_minus", "irc_plus"]
    plus = next(j for j in sides if j.options["role"] == "irc_plus")
    minus = next(j for j in sides if j.options["role"] == "irc_minus")
    finish(plus, energy_eh=-10.02, result_xyz=xyz(-1.85))
    assert not Mechanism.objects.exists()  # waits for the other side
    finish(minus, energy_eh=-10.01, result_xyz=xyz(-3.0))
    ts.refresh_from_db()
    assert ts.results["irc_rc"] == str(minus.id) and ts.results["irc_pc"] == str(plus.id)
    # the profile runs through the scan's optimised ends, not the IRC minima
    mech = Mechanism.objects.get()
    terms = {s["id"]: s["terms"][0]["job"] for s in mech.data["species"]}
    labels = [s["label"] for s in mech.data["species"]]
    assert labels[1:] == ["reaction complex", "TS", "product"]
    assert terms["rc"] == str(rc.id) and terms["pc"] == str(pc.id) and terms["ts"] == str(ts.id)
    # every calculation of this reaction carries the same reaction id
    every = list(ComputeJob.objects.filter(options__reaction=fid))
    assert len(every) == 7 and {j.options["reaction_title"] for j in every} == {"SN2"}
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["complete"] and st["mechanism"] == str(mech.id)
    # the IRC agrees with the scan: its structures are not shown
    assert st["irc"]["agrees"] and set(st["geometries"]) == {"ts", "rc", "pc"}
    assert st["rc_from"] == "opt" and st["pc_from"] == "opt"


def test_finder_stops_without_a_clean_ts(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/ts-finder/",
        {"complex_xyz": xyz(-2.3), "approach": "direct", "atoms": [5, 0], "charge": -1},
        format="json",
    )
    assert r.status_code == 201
    ts = ComputeJob.objects.get(options__finder=r.json()["finder"])
    finish(ts, results={"imaginary": 0}, result_xyz=xyz(-2.3))
    ts.refresh_from_db()
    assert "No clean" in ts.results["finder_note"]
    assert not ComputeJob.objects.filter(options__irc_of=str(ts.id)).exists()
    assert (
        api.post(
            "/api/chem/ts-finder/",
            {"complex_xyz": xyz(-2.3), "approach": "concerted", "atoms": [5, 0]},
            format="json",
        ).status_code
        == 400
    )


# 5-hexenyl radical C6...C2 scan (kcal/mol): a folding bump early on, the real barrier at
# the last small maximum before the steep drop into the ring.
HEXENYL = [
    0.0,
    0.8,
    3.7,
    -0.1,
    0.1,
    0.8,
    1.6,
    2.1,
    1.9,
    1.1,
    0.3,
    -0.3,
    -0.7,
    -0.8,
    -0.7,
    -1.4,
    -5.3,
    -14.1,
    -24.5,
    -29.5,
]


def test_ts_candidates_prefer_the_bond_forming_region():
    c = compute.ts_candidates(HEXENYL)
    assert c[0] == 14  # 2.47 Å, just before the drop
    assert 2 in c  # the folding bump is only a fallback


def test_conformational_saddle_is_rejected_and_retried(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/ts-finder/",
        {
            "complex_xyz": xyz(-3.2),
            "approach": "bond",
            "atoms": [5, 0],
            "scan_start": 3.2,
            "scan_end": 1.85,
            "steps": 12,
            "charge": -1,
        },
        format="json",
    )
    fid = r.json()["finder"]
    scan = ComputeJob.objects.get(options__finder=fid, kind="xtb_scan")
    energies = [0, 1, 2, 1, 0.5, 1.5, 0.8, -1, -4, -8, -9, -9.5]
    frames = [
        {"energy_eh": -10 + e / 627.5, "xyz": xyz(-3.2 + 0.12 * k)} for k, e in enumerate(energies)
    ]
    finish(scan, ensemble=frames, results={"ts_candidates": compute.ts_candidates(energies)})
    ts = ComputeJob.objects.get(options__finder=fid, options__role="ts")
    first = ts.options["frame"]
    # a soft torsion: only hydrogens move, the C-Cl bond does not
    torsion = G98.replace("   3   1     0.00   0.00   0.00", "   3   1     0.90   0.00   0.00")
    torsion = (
        torsion.replace("0.00   0.00   0.50", "0.00   0.00   0.00")
        .replace("0.00   0.00   0.30", "0.00   0.00   0.00")
        .replace("0.00   0.00  -0.40", "0.00   0.00   0.00")
    )
    finish(
        ts,
        energy_eh=-9.99,
        result_xyz=frames[first]["xyz"],
        results={"imaginary": 1},
        files={"normal-modes.g98.out": torsion},
    )
    ts.refresh_from_db()
    assert ts.options["role"] == "ts_rejected" and "conformational" in ts.results["finder_note"]
    # the next candidate (started as a spare alongside the first) takes over
    retry = ComputeJob.objects.get(options__finder=fid, kind="xtb_ts", options__attempt=1)
    assert retry.options["attempt"] == 1 and retry.options["frame"] != first
    # set aside, not thrown away: it has one imaginary mode, so its IRC runs as a check and it
    # can still be chosen as the TS
    assert ComputeJob.objects.filter(options__irc_of=str(ts.id)).count() == 2
