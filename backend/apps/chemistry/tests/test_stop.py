"""Stopping calculations: a queued one never starts, a running one has its program killed, and
nothing that waits for a stopped calculation starts after it."""

import sys
import threading
import time

import pytest

from apps.chemistry import compute, finder
from apps.chemistry.models import ComputeJob

pytestmark = pytest.mark.django_db(transaction=True)


def job(user, **kw):
    return ComputeJob.objects.create(
        user=user, input_xyz="1\nH\nH 0 0 0\n", **{"status": "queued", "kind": "xtb_sp", **kw}
    )


def test_a_queued_calculation_is_stopped_and_never_runs(api, make_user, monkeypatch):
    user = make_user()
    api.force_authenticate(user)
    j = job(user)
    r = api.post(f"/api/compute-jobs/{j.id}/stop/")
    assert r.status_code == 200 and r.json()["stopped"] == 1
    j.refresh_from_db()
    assert j.status == "failed" and j.error == compute.STOPPED
    ran = []
    monkeypatch.setattr(compute, "_args", lambda job: ran.append(job) or ["xtb"])
    compute.run_job(j.id)  # the worker picks it up later: it does nothing
    assert not ran
    assert api.post(f"/api/compute-jobs/{j.id}/stop/").status_code == 400  # not running


def test_stopping_a_step_stops_the_steps_waiting_for_it(api, make_user):
    user = make_user()
    api.force_authenticate(user)
    import uuid

    wf = uuid.uuid4()
    first = job(user, workflow=wf, step=0, status="running")
    second = job(user, workflow=wf, step=1, status="waiting", parent=first)
    assert api.post(f"/api/compute-jobs/{first.id}/stop/").json()["stopped"] == 2
    second.refresh_from_db()
    assert second.status == "failed" and second.error == compute.STOPPED


def test_a_running_program_is_killed(make_user):
    user = make_user()
    j = job(user, status="running")
    out = {}

    def worker():
        compute._job.id = str(j.id)
        t0 = time.monotonic()
        try:
            compute.spawn(
                [sys.executable, "-c", "import time; time.sleep(60)"],
                capture_output=True,
                text=True,
                timeout=120,
            )
        except compute.JobStopped:
            out["stopped"] = True
        out["seconds"] = time.monotonic() - t0
        compute._job.id = None

    t = threading.Thread(target=worker)
    t.start()
    time.sleep(1.5)
    compute.stop_jobs([j])
    t.join(30)
    assert out.get("stopped") and out["seconds"] < 20
    compute._stopped.discard(str(j.id))


def test_a_stopped_finder_job_starts_no_next_stage(make_user, monkeypatch):
    user = make_user()
    j = job(user, kind="xtb_scan", options={"finder": "f1", "role": "scan"})
    compute.stop_jobs([j])
    called = []
    monkeypatch.setattr(finder, "on_finished", lambda job: called.append(job))
    j.status = "queued"  # as if the worker had already taken it
    j.save()
    compute._stopped.add(str(j.id))
    monkeypatch.setattr(compute, "_args", lambda job: ["xtb"])
    monkeypatch.setattr(compute, "spawn", lambda *a, **k: (_ for _ in ()).throw(compute.JobStopped))
    compute.run_job(j.id)
    j.refresh_from_db()
    assert j.status == "failed" and j.error == compute.STOPPED and not called


def test_a_search_is_stopped_whole(api, make_user):
    user = make_user()
    api.force_authenticate(user)
    done = job(user, status="done", options={"finder": "f2", "role": "scan"})
    running = job(user, status="running", options={"finder": "f2", "role": "ts"})
    waiting = job(user, status="queued", options={"finder": "f2", "role": "rc_opt"})
    import uuid

    fid = uuid.uuid5(uuid.NAMESPACE_DNS, "f2")
    for x in (done, running, waiting):
        x.options = {**x.options, "finder": str(fid)}
        x.save()
    r = api.post(f"/api/chem/ts-finder/{fid}/stop/")
    assert r.json()["stopped"] == 2
    done.refresh_from_db()
    assert done.status == "done"
    st = api.get(f"/api/chem/ts-finder/{fid}/").json()
    assert st["stopped"] is True
    for x in (running, waiting):
        compute._stopped.discard(str(x.id))


def test_a_program_fed_on_stdin_gets_its_input(make_user):
    # OMNI-P3x's runner script comes on stdin (input=...), through the same stoppable launcher
    j = job(make_user(), status="running")
    compute._job.id = str(j.id)
    try:
        p = compute.spawn(
            [
                sys.executable,
                "-c",
                "import sys, time; time.sleep(1.5); print(sys.stdin.read()[::-1])",
            ],
            input="abc",
            capture_output=True,
            text=True,
            timeout=60,
        )
    finally:
        compute._job.id = None
    assert p.returncode == 0 and p.stdout.strip() == "cba"
