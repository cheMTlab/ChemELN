"""Accepted ideas become objects in the rest of CheMTlab, and follow them
(docs/project-organizer.md §3). World: project A with a PostDoc and a supervised student."""

import pytest

from apps.eln.models import Attachment, Experiment, Notebook
from apps.notifications.models import Notification
from apps.projects import integration, kinds
from apps.projects.models import ActivityKind, Idea, Task

pytestmark = pytest.mark.django_db

URL = "/api/organizer/ideas/"


def _accepted(api, world, author, kind="synthesis", decider=None, **extra):
    api.force_authenticate(author)
    payload = {"project": str(world["a"].id), "title": "Make 3 by C–H activation", "kind": kind}
    payload.update(extra)
    res = api.post(URL, payload, format="json")
    assert res.status_code == 201, res.json()
    iid = res.json()["id"]
    api.force_authenticate(decider or author)
    res = api.post(f"{URL}{iid}/transition/", {"to": "accepted"}, format="json")
    return iid, res


def _book(world, who, prefix):
    return Notebook.objects.create(
        group=world["group"], owner=world["people"][who], title=f"{who}'s book", prefix=prefix
    )


def test_synthesis_idea_becomes_a_planned_experiment_and_follows_it(api, world):
    p = world["people"]
    book = _book(world, "student", "LN")
    iid, res = _accepted(
        api,
        world,
        p["pi"],
        assignee=str(p["student"].id),
        decider=p["student"],
        smiles="c1ccccc1C(=O)OCC",
        dois=["10.1021/ol0000001"],
    )
    assert res.status_code == 200, res.json()
    task = Task.objects.get(idea_id=iid)
    exp = task.experiment
    assert exp.status == "draft" and exp.notebook == book and exp.project == world["a"]
    assert exp.owner == p["student"] and exp.literature[0]["doi"] == "10.1021/ol0000001"
    assert exp.components.get(role="product").smiles == "c1ccccc1C(=O)OCC"
    assert task.kind.name == "Synthesis" and task.estimated_hours == 3
    assert task.assignee == p["student"] and task.assigned_by == p["student"]
    assert "warnings" in Idea.objects.get(pk=iid).safety  # the safety check ran
    links = res.json()["tasks"][0]
    assert links["experiment_code"] == exp.code
    # the student starts the reaction: the idea is in progress
    exp.status = "in_progress"
    exp.save()
    assert Idea.objects.get(pk=iid).status == "in_progress"
    # …and completes it: task done, idea done with the result, the PI is told
    exp.components.filter(role="product").update(yield_percent=81.6)
    exp.status = "completed"
    exp.save()
    idea = Idea.objects.get(pk=iid)
    assert idea.status == "done" and idea.outcome == f"{exp.code} completed, yield 82%"
    task.refresh_from_db()
    assert task.status == "done" and task.done_at is not None
    assert Notification.objects.filter(user=p["pi"], title__startswith="Idea done").exists()


def test_failed_experiment_fails_the_idea(api, world):
    p = world["people"]
    _book(world, "postdoc", "MB")
    iid, res = _accepted(api, world, p["postdoc"])
    assert res.status_code == 200
    exp = Task.objects.get(idea_id=iid).experiment
    exp.status, exp.outcome = "completed", "failed"  # abspace: "failed" is an outcome
    exp.save()
    assert Idea.objects.get(pk=iid).status == "failed"


def test_no_lab_book_no_acceptance(api, world):
    p = world["people"]
    # the student has no lab book yet
    iid, res = _accepted(api, world, p["pi"], assignee=str(p["student"].id), decider=p["pi"])
    assert res.status_code == 400
    assert "lab book" in res.json()["detail"]
    assert Idea.objects.get(pk=iid).status == "proposed"
    assert not Task.objects.filter(idea_id=iid).exists()


def test_computational_idea_starts_in_the_studio_at_once(
    api, world, monkeypatch, django_capture_on_commit_callbacks
):
    from apps.chemistry import compute

    started = []
    monkeypatch.setattr(compute, "dispatch", lambda job: started.append(job.pk))
    p = world["people"]
    with django_capture_on_commit_callbacks(execute=True):
        iid, res = _accepted(
            api, world, p["postdoc"], kind="computational", smiles="CCO", compute_kind="xtb_opt"
        )
    assert res.status_code == 200, res.json()
    task = Task.objects.get(idea_id=iid)
    job = task.compute_job
    assert job is not None and started == [job.pk]  # in the worker's Studio, running
    assert job.user == p["postdoc"] and job.kind == "xtb_opt" and job.input_xyz.startswith("9\n")
    assert Idea.objects.get(pk=iid).status == "in_progress"
    assert api.post(f"/api/organizer/tasks/{task.id}/launch/").status_code == 400  # only once
    job.status, job.energy_eh = "done", -11.39
    job.save()
    idea = Idea.objects.get(pk=iid)
    assert idea.status == "done" and "-11.390000 Eh" in idea.outcome
    assert Task.objects.get(pk=task.pk).status == "done"


def test_calculation_without_a_structure_waits_as_a_draft(api, world, monkeypatch):
    from apps.chemistry import compute

    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    p = world["people"]
    iid, res = _accepted(api, world, p["postdoc"], kind="computational")
    assert res.status_code == 200, res.json()
    task = Task.objects.get(idea_id=iid)
    assert task.compute_job is None and task.compute_draft["smiles"] == ""
    # the student may not start the PostDoc's calculation; without a structure it cannot run
    api.force_authenticate(p["student"])
    assert api.post(f"/api/organizer/tasks/{task.id}/launch/").status_code == 403
    api.force_authenticate(p["postdoc"])
    res = api.post(f"/api/organizer/tasks/{task.id}/launch/")
    assert res.status_code == 400 and "structure" in res.json()["detail"]


def test_characterisation_request_closes_on_the_matching_file(api, world):
    p = world["people"]
    exp = world["exps"]["a"]  # the PostDoc's, in A
    iid, res = _accepted(
        api,
        world,
        p["pi"],
        kind="characterisation",
        assignee=str(p["postdoc"].id),
        decider=p["postdoc"],
        technique="¹³C NMR",
        experiment=str(exp.id),
    )
    assert res.status_code == 200, res.json()
    req = Task.objects.get(idea_id=iid).char_request
    assert req.status == "open" and req.technique == "¹³C NMR" and req.experiment == exp
    # a ¹H spectrum is not it
    Attachment.objects.create(experiment=exp, name=f"{exp.code}_1H.jdx", kind="NMR", link="x")
    req.refresh_from_db()
    assert req.status == "open"
    # an NMR file without a nucleus in its name: the assignee confirms
    Attachment.objects.create(experiment=exp, name="spectrum.jdx", kind="NMR", link="y")
    req.refresh_from_db()
    assert req.status == "file_received"
    api.force_authenticate(p["postdoc"])
    res = api.post(f"/api/organizer/char-requests/{req.id}/confirm/")
    assert res.status_code == 200 and res.json()["status"] == "done"
    idea = Idea.objects.get(pk=iid)
    assert idea.status == "done" and "spectrum.jdx" in idea.outcome


def test_matching_file_closes_by_itself(api, world):
    p = world["people"]
    exp = world["exps"]["a"]
    iid, _ = _accepted(
        api, world, p["postdoc"], kind="characterisation", technique="HRMS", experiment=str(exp.id)
    )
    Attachment.objects.create(experiment=exp, name=f"{exp.code}_HRMS.pdf", kind="MS", link="z")
    assert Idea.objects.get(pk=iid).status == "done"


@pytest.mark.parametrize(
    "technique,name,kind,verdict",
    [
        ("¹H NMR", "AB-12_1H.jdx", "NMR", "yes"),
        ("¹H NMR", "AB-12_13C.jdx", "NMR", "no"),
        ("¹³C{¹H} NMR", "AB-12 13C.zip", "", "yes"),
        ("¹H NMR", "AB-12.jdx", "NMR", "maybe"),
        ("HRMS", "AB-12.mzML", "", "maybe"),
        ("HRMS", "AB-12_hrms.pdf", "", "yes"),
        ("X-ray", "AB-12.cif", "", "yes"),
        ("IR", "AB-12_IR.csv", "", "yes"),
        ("IR", "AB-12_photo.jpg", "photo", "no"),
    ],
)
def test_match_file(technique, name, kind, verdict):
    assert integration.match_file(technique, name, kind) == verdict


@pytest.mark.parametrize(
    "title,kind",
    [
        ("Set up the Suzuki coupling", "Synthesis"),
        ("Column of crude 3", "Workup / purification"),
        ("HRMS of 2a", "Characterization"),
        ("Write SI for paper", "Writing"),
        ("Order more Pd(OAc)2", "Orders & inventory"),
        ("Read the Hartwig review before the meeting", "Reading"),
        ("Supervisor meeting", "Meeting"),
        ("Clean the fume hood", "Other"),
        ("Transmission check", "Other"),  # "ms" inside a word is not mass spectrometry
    ],
)
def test_guess_kind_like_lab_organizer(group, title, kind):
    ks = kinds.kinds_for(group)
    assert kinds.guess_kind(title, ks).name == kind


def test_default_kinds_are_created_once(group):
    kinds.kinds_for(group)
    kinds.kinds_for(group)
    assert ActivityKind.objects.filter(group=group).count() == len(kinds.DEFAULT_KINDS)


def test_student_sees_the_tasks_of_their_project(api, world):
    p = world["people"]
    Task.objects.create(project=world["a"], title="in A", assignee=p["postdoc"])
    Task.objects.create(project=world["b"], title="in B", assignee=p["phd"])
    api.force_authenticate(p["student"])
    titles = {t["title"] for t in api.get("/api/organizer/tasks/").json()["results"]}
    assert titles == {"in A"}
    api.force_authenticate(p["technician"])
    assert api.get("/api/organizer/tasks/").json()["results"] == []


def test_experiment_unrelated_to_tasks_is_untouched(world):
    exp = world["exps"]["b"]
    exp.status = "completed"
    exp.save()  # no task, no idea: nothing happens, nothing fails
    assert Experiment.objects.get(pk=exp.pk).status == "completed"
