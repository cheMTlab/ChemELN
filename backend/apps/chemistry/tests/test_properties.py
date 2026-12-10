"""BDEs, excited-state estimates and the sTDA parser."""

import uuid

import pytest

from apps.chemistry import compute, properties
from apps.chemistry.models import ComputeJob

pytestmark = pytest.mark.django_db
KCAL = 627.5094740631
EV = 27.211386245988
H_ATOM = "1\nH\nH 0 0 0\n"
METHYL = "4\nCH3\nC 0 0 0\nH 1.08 0 0\nH -0.54 0.935 0\nH -0.54 -0.935 0\n"
METHANE = (
    "5\nCH4\nC 0 0 0\nH 0.63 0.63 0.63\nH -0.63 -0.63 0.63\n"
    "H -0.63 0.63 -0.63\nH 0.63 -0.63 -0.63\n"
)


def test_fragments_for_bond():
    r = properties.fragments_for_bond("CCO", (1, 2))
    names = sorted(f["smiles"] for f in r["fragments"])
    assert names == ["[CH2]C", "[OH]"]
    assert all(f["multiplicity"] == 2 for f in r["fragments"])
    with pytest.raises(ValueError):
        properties.fragments_for_bond("C1CCCCC1", (0, 1))  # ring bond: one piece
    with pytest.raises(ValueError):
        properties.fragments_for_bond("CC=C", (1, 2))  # double bond


def test_start_bde_dedupes_fragments(api, make_user, monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}")
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    u = make_user()
    api.force_authenticate(u)
    # two different C-H bonds of ethane give the same pair of fragments
    r = api.post("/api/chem/bde/", {"structure": "CC", "bonds": [[0, 2], [1, 5]]}, format="json")
    assert r.status_code == 201, r.json()
    jobs = list(ComputeJob.objects.filter(workflow=r.json()["workflow"]).order_by("step"))
    assert [j.options["role"] for j in jobs] == ["parent", "fragment", "fragment"]
    h = next(j for j in jobs if j.input_xyz.strip().startswith("1"))
    assert h.kind == "xtb_sp" and h.options["multiplicity"] == 2 and h.options["spinpol"]
    assert len(jobs[0].options["bonds"]) == 2


def _done(u, wf, step, kind, energy, xyz, freqs=(), **opts):
    return ComputeJob.objects.create(
        user=u,
        kind=kind,
        input_xyz=xyz,
        result_xyz=xyz,
        status="done",
        workflow=wf,
        step=step,
        energy_eh=energy,
        options={"multiplicity": 1, **opts},
        results={"frequencies": [{"freq": f, "ir": 0} for f in freqs]},
    )


def test_bde_results(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    f4 = [1300.0, 1300.0, 1300.0, 1500.0, 1500.0, 2900.0, 3000.0, 3000.0, 3000.0]
    f3 = [600.0, 1400.0, 1400.0, 3000.0, 3100.0, 3100.0]
    parent = _done(u, wf, 0, "xtb_hess", -4.175, METHANE, f4, role="parent")
    key_c, key_h = "methyl", "hydrogen"
    parent.options["bonds"] = [
        {"label": "C1–H2", "fragments": [key_c, key_h], "names": ["[CH3]", "[H]"]}
    ]
    parent.save()
    _done(u, wf, 1, "xtb_hess", -3.562, METHYL, f3, role="fragment", fragment=key_c, multiplicity=2)
    _done(u, wf, 2, "xtb_sp", -0.393, H_ATOM, (), role="fragment", fragment=key_h, multiplicity=2)
    r = api.get(f"/api/chem/bde/{wf}/").json()
    b = r["bonds"][0]
    assert b["status"] == "done"
    assert b["dE"] == pytest.approx((-3.562 - 0.393 + 4.175) * KCAL, abs=0.1)
    # ZPE is lost on dissociation, so ΔH < ΔE; ΔG < ΔH (two particles: entropy gain)
    assert b["dH"] < b["dE"] and b["dG"] < b["dH"]


def test_excited_results(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    f = [500.0, 1500.0, 3000.0]
    _done(u, wf, 0, "xtb_hess", -30.0, METHANE, f, role="s0")
    _done(u, wf, 1, "xtb_hess", -30.0 + 2.5 / EV, METHANE, f, role="t1", multiplicity=3)
    _done(u, wf, 2, "xtb_sp", -30.0 + 0.4 / EV, METHANE, role="s0_at_t1")
    _done(u, wf, 3, "xtb_sp", -30.0 + 2.9 / EV, METHANE, role="t1_at_s0", multiplicity=3)
    r = api.get(f"/api/chem/excited/{wf}/").json()
    assert r["e_t_adiabatic_ev"] == pytest.approx(2.5, abs=0.01)
    assert r["vertical_s0_t1_ev"] == pytest.approx(2.9, abs=0.01)
    assert r["phosphorescence_ev"] == pytest.approx(2.1, abs=0.01)
    assert r["phosphorescence_nm"] == round(1239.84 / 2.1)


def test_parse_stda():
    text = """ some header
  state    eV      nm       fL        Rv(corr)
    1    3.512    353.0     0.0012    0.0
    2    4.105    302.0     0.4521    0.1
    3    4.700    263.8     0.0870    0.0

 done"""
    exc = properties.parse_stda(text)
    assert [e["state"] for e in exc] == [1, 2, 3]
    assert exc[1]["f"] == pytest.approx(0.4521) and exc[0]["nm"] == pytest.approx(353.0)


def test_bde_row_with_a_failed_radical_says_failed(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    wf = uuid.uuid4()
    parent = _done(u, wf, 0, "xtb_hess", -4.175, METHANE, [1300.0], role="parent")
    parent.options["bonds"] = [
        {"label": "C1–H2", "fragments": ["methyl", "hydrogen"], "names": ["[CH3]", "[H]"]}
    ]
    parent.save()
    _done(u, wf, 1, "xtb_hess", -3.562, METHYL, [600.0], role="fragment", fragment="methyl")
    bad = _done(u, wf, 2, "xtb_sp", None, H_ATOM, (), role="fragment", fragment="hydrogen")
    bad.status, bad.error = "failed", "exit code 1"
    bad.save()
    r = api.get(f"/api/chem/bde/{wf}/").json()
    assert r["bonds"][0]["status"] == "failed" and r["complete"]


def test_a_failed_step_does_not_stop_branches_from_an_earlier_step(make_user, monkeypatch):
    """Photocatalyst profile: a failed radical cation must not cancel the anion and the
    triplet, which start from the ground state (step:0)."""
    started = []
    monkeypatch.setattr(compute, "dispatch", lambda job: started.append(job.options["role"]))
    u = make_user()
    wf = uuid.uuid4()
    ground = _done(u, wf, 0, "xtb_hess", -30.0, METHANE, [500.0], role="ground")
    prev = ground
    jobs = {}
    for i, role in enumerate(("cation", "anion", "triplet"), start=1):
        prev = jobs[role] = ComputeJob.objects.create(
            user=u, kind="xtb_hess", status="waiting", workflow=wf, step=i, parent=prev,
            start_from="step:0", options={"role": role, "charge": 0, "multiplicity": 2},
        )  # fmt: skip
    # a step that needs the failed one (its default start) is still stopped
    after = ComputeJob.objects.create(
        user=u, kind="xtb_sp", status="waiting", workflow=wf, step=4, parent=jobs["anion"],
        options={"role": "after_anion"},
    )  # fmt: skip
    cation = jobs["cation"]
    cation.status = "failed"
    cation.save()
    compute.advance(cation)
    assert started == ["anion"]
    anion = ComputeJob.objects.get(pk=jobs["anion"].pk)
    assert anion.status == "queued" and anion.input_xyz == METHANE
    # the anion fails too: the triplet still runs from the ground state, the sp does not
    anion.status = "failed"
    anion.save()
    compute.advance(anion)
    assert started == ["anion", "triplet"]
    assert ComputeJob.objects.get(pk=after.pk).status == "failed"


def test_a_cascade_still_stops_steps_that_follow_the_failed_one(make_user, monkeypatch):
    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    u = make_user()
    wf = uuid.uuid4()
    a = _done(u, wf, 0, "xtb_hess", -30.0, METHANE, [500.0], role="a")
    a.status = "failed"
    a.save()
    b = ComputeJob.objects.create(
        user=u, kind="xtb_hess", status="waiting", workflow=wf, step=1, parent=a, options={}
    )
    c = ComputeJob.objects.create(
        user=u, kind="xtb_hess", status="waiting", workflow=wf, step=2, parent=b,
        input_xyz=METHANE, options={"independent": True},
    )  # fmt: skip
    compute.advance(a)
    assert ComputeJob.objects.get(pk=b.pk).status == "failed"
    assert ComputeJob.objects.get(pk=c.pk).status == "failed"


@pytest.fixture
def xtb_here(monkeypatch):
    monkeypatch.setattr(compute, "binary", lambda name: f"/opt/{name}" if name == "xtb" else None)
    monkeypatch.setattr(compute, "dispatch", lambda job: None)


def test_bde_parent_keeps_its_charge_and_radical(api, make_user, xtb_here):
    """A drawn radical or ion is the parent as drawn, and each fragment takes its share."""
    api.force_authenticate(make_user())
    # 2-propyl radical: cut a C–H of a methyl group
    r = api.post("/api/chem/bde/", {"structure": "C[CH]C", "bonds": [[0, 3]]}, format="json")
    assert r.status_code == 201, r.json()
    jobs = list(ComputeJob.objects.filter(workflow=r.json()["workflow"]).order_by("step"))
    assert jobs[0].options["multiplicity"] == 2 and jobs[0].options["spinpol"]
    # the carbon fragment now has two unpaired electrons (high spin), H• one
    assert sorted(j.options["multiplicity"] for j in jobs[1:]) == [2, 3]
    # an ammonium ion: the charge stays on the nitrogen fragment
    r = api.post("/api/chem/bde/", {"structure": "C[NH3+]", "bonds": [[0, 1]]}, format="json")
    assert r.status_code == 201, r.json()
    jobs = list(ComputeJob.objects.filter(workflow=r.json()["workflow"]).order_by("step"))
    assert jobs[0].options["charge"] == 1 and jobs[0].options["multiplicity"] == 1
    assert sorted(j.options["charge"] for j in jobs[1:]) == [0, 1]


def test_photoredox_of_a_radical_uses_a_quartet_not_a_triplet(api, make_user, xtb_here):
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/photoredox/",
        {"input_xyz": METHYL, "charge": 0, "multiplicity": 2},
        format="json",
    )
    assert r.status_code == 201, r.json()
    jobs = {
        j.options["role"]: j.options
        for j in ComputeJob.objects.filter(workflow=r.json()["workflow"])
    }
    assert jobs["triplet"]["multiplicity"] == 4
    assert jobs["cation"]["multiplicity"] == jobs["anion"]["multiplicity"] == 1
    # a closed shell keeps its triplet
    r = api.post("/api/chem/photoredox/", {"input_xyz": METHANE}, format="json")
    jobs = {
        j.options["role"]: j.options
        for j in ComputeJob.objects.filter(workflow=r.json()["workflow"])
    }
    assert jobs["triplet"]["multiplicity"] == 3 and jobs["cation"]["multiplicity"] == 2


def test_impossible_charge_and_multiplicity_are_refused(api, make_user, xtb_here):
    api.force_authenticate(make_user())
    r = api.post(
        "/api/chem/photoredox/",
        {"input_xyz": METHANE, "multiplicity": 2},
        format="json",
    )
    assert r.status_code == 400 and "multiplicity" in r.json()
    r = api.post("/api/chem/excited/", {"input_xyz": METHYL}, format="json")
    assert r.status_code == 400  # methyl radical: odd electrons, not a singlet


def test_excited_states_need_a_closed_shell(api, make_user, xtb_here):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/excited/", {"input_xyz": METHANE, "multiplicity": 3}, format="json")
    assert r.status_code == 400 and "closed-shell" in str(r.json())
    r = api.post("/api/chem/excited/", {"input_xyz": METHANE}, format="json")
    assert r.status_code == 201, r.json()
