"""Calculation numbers (one per TS search or workflow, per user, never reused) and the codes of
their structures (3-TS1, 3-complex1, 3-sm2)."""

import uuid

from apps.chemistry import numbering
from apps.chemistry.models import CalcCounter, ComputeJob

XYZ = "1\n\nH 0 0 0\n"


def job(user, **o):
    wf = o.pop("workflow", None)
    kind = o.pop("kind", "xtb_opt")
    return ComputeJob.objects.create(user=user, kind=kind, input_xyz=XYZ, options=o, workflow=wf)


def test_a_search_is_one_number_and_its_structures_are_coded(make_user):
    u = make_user()
    r = str(uuid.uuid4())
    sm1 = job(u, reaction=r, role="reactant")
    sm2 = job(u, reaction=r, role="reactant")
    scan = job(u, reaction=r, role="scan", kind="xtb_scan")
    rc = job(u, reaction=r, role="rc_opt", kind="xtb_hess")
    ts1 = job(u, reaction=r, role="ts", kind="xtb_ts")
    ts2 = job(u, reaction=r, role="ts_spare", kind="xtb_ts")
    pc = job(u, reaction=r, role="pc_opt", kind="xtb_hess")
    assert {j.calc_no for j in (sm1, sm2, scan, rc, ts1, ts2, pc)} == {1}
    assert [sm1.code, sm2.code, scan.code, rc.code, ts1.code, ts2.code, pc.code] == [
        "1-sm1", "1-sm2", "1-scan1", "1-complex1", "1-TS1", "1-TS2", "1-product1",
    ]  # fmt: skip
    # the next calculation, a workflow: number 2
    wf = uuid.uuid4()
    a = job(u, workflow=wf)
    b = job(u, workflow=wf, kind="xtb_freq")
    assert (a.code, b.code) == ("2-opt1", "2-freq1")


def test_numbers_are_per_user_and_never_reused(make_user):
    u, v = make_user(), make_user("other@example.org")
    first = job(u)
    assert first.calc_no == 1 and job(v).calc_no == 1
    first.delete()  # gone for good: its number is not given again
    assert job(u).calc_no == 2
    assert CalcCounter.objects.get(user=u).last == 2


def test_a_role_change_renames_the_structure_not_its_number(make_user):
    u = make_user()
    r = str(uuid.uuid4())
    rc = job(u, reaction=r, role="ts", kind="xtb_ts")
    assert rc.code == "1-TS1"
    rc.options = {**rc.options, "role": "rc_bonded"}
    rc.save(update_fields=["options"])
    rc.refresh_from_db()
    assert rc.code == "1-complex1" and rc.calc_no == 1


def test_existing_calculations_are_numbered_in_order(make_user):
    u = make_user()
    r = str(uuid.uuid4())
    jobs = [job(u, reaction=r, role="reactant"), job(u, reaction=r, role="ts", kind="xtb_ts"),
            job(u)]  # fmt: skip
    ComputeJob.objects.update(calc_no=None, code="")
    CalcCounter.objects.all().delete()
    numbering.backfill(ComputeJob, CalcCounter)
    got = [ComputeJob.objects.get(pk=j.pk).code for j in jobs]
    assert got == ["1-sm1", "1-TS1", "2-opt1"]
    assert CalcCounter.objects.get(user=u).last == 2


def test_the_api_shows_the_code(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    j = job(u)
    data = api.get(f"/api/compute-jobs/{j.id}/").json()
    assert data["code"] == "US-1-opt1" and data["calc_no"] == 1  # user@… without a name
    assert data["short_code"] == "1-opt1" and data["initials"] == "US"
    listed = api.get("/api/compute-jobs/").json()["results"][0]
    assert listed["code"] == "US-1-opt1"


def test_several_calculations_go_to_the_bin_at_once(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    r = str(uuid.uuid4())
    a = job(u, reaction=r, role="reactant")
    b = job(u, reaction=r, role="ts", kind="xtb_ts")  # same search: goes with a
    c = job(u)
    d = job(u)
    ComputeJob.objects.filter(pk__in=[a.pk, b.pk, c.pk, d.pk]).update(status="done")
    res = api.post("/api/compute-jobs/bin/", {"ids": [str(a.id), str(c.id)]}, format="json")
    assert res.status_code == 200 and res.json()["binned"] == 3
    live = {j.id for j in ComputeJob.objects.filter(deleted_at__isnull=True)}
    assert live == {d.id}
    # restored from the bin as before
    api.post(f"/api/compute-jobs/{a.id}/restore/", {}, format="json")
    assert ComputeJob.objects.get(pk=b.pk).deleted_at is None


def test_delete_all_leaves_running_calculations(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    r = str(uuid.uuid4())
    done = job(u, reaction=r, role="reactant")
    running = job(u, reaction=r, role="ts", kind="xtb_ts")
    other = job(u)
    ComputeJob.objects.filter(pk__in=[done.pk, other.pk]).update(status="done")
    ComputeJob.objects.filter(pk=running.pk).update(status="running")
    res = api.post("/api/compute-jobs/bin/", {"all": True}, format="json").json()
    assert res == {"binned": 1, "kept_running": 1, "kept_pinned": 0}
    assert ComputeJob.objects.get(pk=done.pk).deleted_at is None  # its search still runs
    assert ComputeJob.objects.get(pk=other.pk).deleted_at is not None
    assert api.post("/api/compute-jobs/bin/", {}, format="json").status_code == 400


def test_delete_all_leaves_pinned_calculations(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    pinned, other = job(u), job(u)
    ComputeJob.objects.filter(pk__in=[pinned.pk, other.pk]).update(status="done")
    ComputeJob.objects.filter(pk=pinned.pk).update(options={"keep": True})
    res = api.post("/api/compute-jobs/bin/", {"all": True}, format="json").json()
    assert res == {"binned": 1, "kept_running": 0, "kept_pinned": 1}
    assert ComputeJob.objects.get(pk=pinned.pk).deleted_at is None
    # ticked on purpose: it goes
    api.post("/api/compute-jobs/bin/", {"ids": [str(pinned.id)]}, format="json")
    assert ComputeJob.objects.get(pk=pinned.pk).deleted_at is not None


# --- the owner's initials in front of the code ----------------------------------------------------


def test_initials_from_the_name_profile_or_email(make_user):
    from apps.chemistry.numbering import initials_of

    assert initials_of(make_user(email="a@x.org", first_name="Nuno", last_name="Miguel")) == "NM"
    assert initials_of(make_user(email="b@x.org", first_name="Ana")) == "A"
    assert initials_of(make_user(email="c@x.org", first_name="Ze", initials="jds")) == "JDS"
    assert initials_of(make_user(email="o.k@x.org")) == "OK"  # no name: from the email


def test_the_code_keeps_its_initials_when_the_name_changes(make_user):
    u = make_user(first_name="Nuno", last_name="Miguel")
    a = job(u)
    assert a.full_code == "NM-1-opt1"
    u.first_name, u.last_name = "Maria", "Silva"
    u.save()
    a.refresh_from_db()
    a.save()  # a later save does not re-number or re-letter it
    assert a.full_code == "NM-1-opt1"
    assert job(u).full_code == "MS-2-opt1"  # a new calculation: the new initials


def test_every_job_of_a_calculation_has_the_same_initials(make_user):
    u = make_user(first_name="Nuno", last_name="Miguel")
    r = str(uuid.uuid4())
    a = job(u, reaction=r, role="reactant")
    u.first_name = "Pedro"
    u.save()
    b = job(u, reaction=r, role="ts", kind="xtb_ts")  # joins calculation 1: its initials stay
    assert (a.full_code, b.full_code) == ("NM-1-sm1", "NM-1-TS1")


def test_lookup_by_code_with_or_without_initials(api, make_user):
    u = make_user(first_name="Nuno", last_name="Miguel")
    api.force_authenticate(u)
    j, other = job(u), job(u)
    for q in ("NM-1-opt1", "1-opt1", "nm-1-OPT1"):
        ids = [x["id"] for x in api.get(f"/api/compute-jobs/?code={q}").json()["results"]]
        assert ids == [str(j.id)], q
    assert api.get("/api/compute-jobs/?code=XY-1-opt1").json()["results"] == []
    assert other.full_code == "NM-2-opt1"


def test_the_migration_backfills_initials(make_user):
    from django.contrib.auth import get_user_model

    from apps.chemistry.numbering import backfill_initials

    u = make_user(first_name="Nuno", last_name="Miguel")
    j = job(u)
    ComputeJob.objects.filter(pk=j.pk).update(initials="")  # as before the migration
    backfill_initials(ComputeJob, get_user_model())
    j.refresh_from_db()
    assert j.full_code == "NM-1-opt1"
