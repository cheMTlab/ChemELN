"""§7 features: route, scope, literature, milestones, samples, supervision, training, report,
screening link, complete progress (docs/project-organizer.md §6–7)."""

from datetime import date, timedelta

import pytest

from apps.eln.models import Experiment, Notebook
from apps.notifications.services import digest_for
from apps.projects import services
from apps.projects.models import (
    Collaborator,
    ExternalSample,
    ProgressSnapshot,
    ProjectMember,
    ProjectProfile,
    Task,
    TrainingItem,
)

pytestmark = pytest.mark.django_db
ORG = "/api/organizer"


def _part(api, world, key):
    d = api.get(f"{ORG}/projects/{world['a'].id}/").json()
    return next(p for p in d["progress"]["parts"] if p["key"] == key), d["progress"]


def test_progress_counts_tasks_literature_milestones_and_route(api, world):
    p, a = world["people"], world["a"]
    api.force_authenticate(p["pi"])
    ProjectProfile.for_project(a)
    ProjectProfile.objects.filter(project=a).update(weights={"milestones": 1, "route": 1})
    Task.objects.create(
        project=a, title="t1", assignee=p["postdoc"], hours=3, status="done", done_at=date.today()
    )
    Task.objects.create(
        project=a, title="t2", assignee=p["postdoc"], hours=1, due=date.today() - timedelta(days=1)
    )
    api.post(
        f"{ORG}/papers/",
        {"project": str(a.id), "doi": "https://doi.org/10.1021/ol1", "status": "read"},
        format="json",
    )
    api.post(f"{ORG}/papers/", {"project": str(a.id), "title": "A review"}, format="json")
    api.post(
        f"{ORG}/milestones/",
        {
            "project": str(a.id),
            "title": "Scope done",
            "weight": 2,
            "done_at": date.today().isoformat(),
        },
        format="json",
    )
    api.post(
        f"{ORG}/milestones/", {"project": str(a.id), "title": "Paper", "weight": 2}, format="json"
    )
    target = api.post(
        f"{ORG}/route/",
        {"project": str(a.id), "label": "Target", "status": "to_try"},
        format="json",
    ).json()
    api.post(
        f"{ORG}/route/",
        {"project": str(a.id), "label": "Step 1", "status": "works", "parent": target["id"]},
        format="json",
    )
    tasks, prog = _part(api, world, "tasks")
    assert (tasks["done"], tasks["total"], tasks["percent"]) == (3, 4, 75)
    assert _part(api, world, "literature")[0]["percent"] == 50
    assert _part(api, world, "milestones")[0]["percent"] == 50
    assert _part(api, world, "route")[0]["percent"] == 50
    # tasks 75 ×3, literature 50 ×1, milestones 50 ×1, route 50 ×1 (no compounds)
    # 375 / 6 = 62.5 → 63: half up, like Lab Organizer's Math.round
    assert prog["computed_percent"] == 63
    assert prog["health"]["label"] == "1 overdue" and prog["open_tasks"] == 1


def test_health_signals(api, world):
    from django.utils import timezone

    from apps.projects.models import CharacterisationRequest, Idea

    p, a = world["people"], world["a"]
    old = timezone.now() - timedelta(days=20)
    Idea.objects.create(project=a, author=p["pi"], title="x", status="accepted", decided_at=old)
    r = CharacterisationRequest.objects.create(project=a, technique="HRMS")
    CharacterisationRequest.objects.filter(pk=r.pk).update(updated_at=old)
    s = services.summary(a)
    assert s["signals"] == [
        "1 accepted idea not started for 14 d",
        "1 characterisation request waiting 7 d",
    ]


def test_only_pi_sets_milestones_and_route_rules(api, world):
    p, a = world["people"], world["a"]
    api.force_authenticate(p["postdoc"])
    assert (
        api.post(
            f"{ORG}/milestones/", {"project": str(a.id), "title": "m"}, format="json"
        ).status_code
        == 403
    )
    assert (
        api.post(f"{ORG}/route/", {"project": str(a.id), "label": "s"}, format="json").status_code
        == 201
    )
    api.force_authenticate(p["phd"])  # reads A, does not work on it
    assert (
        api.post(f"{ORG}/route/", {"project": str(a.id), "label": "s"}, format="json").status_code
        == 403
    )
    assert len(api.get(f"{ORG}/route/?project={a.id}").json()) == 1


def test_route_cannot_loop(api, world):
    a = world["a"]
    api.force_authenticate(world["people"]["pi"])
    top = api.post(f"{ORG}/route/", {"project": str(a.id), "label": "T"}, format="json").json()
    sub = api.post(
        f"{ORG}/route/", {"project": str(a.id), "label": "S", "parent": top["id"]}, format="json"
    ).json()
    res = api.patch(f"{ORG}/route/{top['id']}/", {"parent": sub["id"]}, format="json")
    assert res.status_code == 400


def test_scope_cell_becomes_a_task_or_an_idea(api, world):
    p, a = world["people"], world["a"]
    api.force_authenticate(p["postdoc"])
    cell = api.post(
        f"{ORG}/scope/",
        {"project": str(a.id), "label": "2c", "substrate_smiles": "Fc1ccccc1"},
        format="json",
    ).json()
    res = api.post(
        f"{ORG}/scope/{cell['id']}/work/",
        {"as": "task", "assignee": str(p["student"].id)},
        format="json",
    )
    assert res.status_code == 200 and res.json()["status"] == "running"
    t = Task.objects.get(pk=res.json()["task"])
    assert (
        t.assignee == p["student"]
        and t.title.startswith("Scope: 2c")
        and t.kind.name == "Synthesis"
    )
    cell2 = api.post(f"{ORG}/scope/", {"project": str(a.id), "label": "2d"}, format="json").json()
    res = api.post(f"{ORG}/scope/{cell2['id']}/work/", {"as": "idea"}, format="json")
    assert res.json()["idea"]
    assert (
        api.post(
            f"{ORG}/scope/",
            {"project": str(a.id), "label": "x", "yield_percent": 140},
            format="json",
        ).status_code
        == 400
    )


def test_supervised_student_needs_approval_to_start(api, world):
    p, a = world["people"], world["a"]
    nb = Notebook.objects.create(group=world["group"], owner=p["student"], title="s", prefix="ST")
    exp = Experiment.objects.create(
        group=world["group"], owner=p["student"], notebook=nb, project=a, title="first reaction"
    )
    api.force_authenticate(p["student"])
    res = api.patch(f"/api/experiments/{exp.id}/", {"status": "in_progress"}, format="json")
    assert res.status_code == 400 and "supervisor" in str(res.json())
    # the PhD is not the supervisor; the PostDoc is
    api.force_authenticate(p["phd"])
    assert api.post(
        f"{ORG}/approvals/", {"experiment": str(exp.id)}, format="json"
    ).status_code in (
        400,
        403,
    )
    api.force_authenticate(p["postdoc"])
    res = api.post(
        f"{ORG}/approvals/", {"experiment": str(exp.id), "note": "ok, at 0 °C"}, format="json"
    )
    assert res.status_code == 201, res.json()
    api.force_authenticate(p["student"])
    assert (
        api.patch(
            f"/api/experiments/{exp.id}/", {"status": "in_progress"}, format="json"
        ).status_code
        == 200
    )
    # without a supervisor no approval is needed
    ProjectMember.objects.filter(user=p["student"]).update(supervisor=None)
    exp2 = Experiment.objects.create(
        group=world["group"], owner=p["student"], notebook=nb, project=a, title="second"
    )
    assert (
        api.patch(
            f"/api/experiments/{exp2.id}/", {"status": "in_progress"}, format="json"
        ).status_code
        == 200
    )


def test_training_checklist(api, world):
    p, group = world["people"], world["group"]
    api.force_authenticate(p["postdoc"])
    assert (
        api.post(
            f"{ORG}/training/", {"group": str(group.id), "title": "Fire safety"}, format="json"
        ).status_code
        == 403
    )
    api.force_authenticate(p["pi"])
    item = api.post(
        f"{ORG}/training/", {"group": str(group.id), "title": "Fire safety"}, format="json"
    ).json()
    TrainingItem.objects.create(group=group, title="Glovebox", required_for=["phd"])
    api.force_authenticate(p["student"])
    mine = api.get(f"{ORG}/training/mine/").json()
    assert [m["item"]["title"] for m in mine] == ["Fire safety"]  # only what students need
    assert mine[0]["done_on"] is None
    assert api.post(f"{ORG}/training/{item['id']}/done/").status_code == 204
    # the supervisor signs it off for the student; a PhD who does not supervise cannot
    api.force_authenticate(p["phd"])
    assert (
        api.post(
            f"{ORG}/training/{item['id']}/done/", {"user": str(p["student"].id)}, format="json"
        ).status_code
        == 403
    )
    api.force_authenticate(p["postdoc"])
    assert (
        api.post(
            f"{ORG}/training/{item['id']}/done/", {"user": str(p["student"].id)}, format="json"
        ).status_code
        == 204
    )
    status = api.get(f"{ORG}/training/mine/?user={p['student'].id}").json()[0]
    assert status["done_on"] and status["signed_off_by"] == p["postdoc"].display_name


def test_external_samples_and_digest(api, world):
    p, a, group = world["people"], world["a"], world["group"]
    api.force_authenticate(p["postdoc"])
    c = api.post(
        f"{ORG}/collaborators/", {"group": str(group.id), "name": "Dr X-ray"}, format="json"
    ).json()
    res = api.post(
        f"{ORG}/samples/",
        {
            "project": str(a.id),
            "collaborator": c["id"],
            "what": "5 mg of 3",
            "purpose": "X-ray",
            "sent_on": (date.today() - timedelta(days=30)).isoformat(),
            "remind_on": date.today().isoformat(),
        },
        format="json",
    )
    assert res.status_code == 201
    assert ExternalSample.objects.get().sent_by == p["postdoc"]
    assert any("5 mg of 3" in line for line in digest_for(p["postdoc"]))
    api.force_authenticate(p["student"])  # students do not keep the collaborator list
    assert (
        api.post(
            f"{ORG}/collaborators/", {"group": str(group.id), "name": "Y"}, format="json"
        ).status_code
        == 403
    )
    assert Collaborator.objects.count() == 1


def test_weekly_report(api, world):
    p, a = world["people"], world["a"]
    Task.objects.create(
        project=a, title="Column of 3", assignee=p["postdoc"], status="done", done_at=date.today()
    )
    Task.objects.create(
        project=a, title="NMR of 4", assignee=p["student"], due=date.today() + timedelta(days=2)
    )
    api.force_authenticate(p["pi"])
    md = api.get(f"{ORG}/projects/{a.id}/report/").json()["markdown"]
    assert md.startswith(f"# {a.name}: week of")
    assert "**Done**\n- Column of 3" in md and "**Next**\n- NMR of 4" in md


def test_screening_campaign_best_run(api, world):
    from apps.screening.models import Campaign, Response, Run, Variable

    a = world["a"]
    camp = Campaign.objects.create(
        group=world["group"], project=a, title="Ligand screen", owner=world["people"]["postdoc"]
    )
    v = Variable.objects.create(campaign=camp, name="T", kind="continuous", low=20, high=80)
    r = Response.objects.create(campaign=camp, name="yield")
    for i, (t, y) in enumerate([(20, 40), (60, 82), (80, 75)]):
        Run.objects.create(
            campaign=camp,
            index=i + 1,
            factors={str(v.id): t},
            results={str(r.id): y},
            status="done",
        )
    api.force_authenticate(world["people"]["student"])
    s = api.get(f"{ORG}/projects/{a.id}/screens/").json()[0]
    assert s["best"] == 82 and s["best_factors"] == {"T": 60} and s["done"] == 3


def test_daily_snapshots(api, world):
    assert services.snapshot_all() == 3  # A, B and the other group's C are active
    assert services.snapshot_all() == 3  # once a day
    assert ProgressSnapshot.objects.count() == 3
    api.force_authenticate(world["people"]["pi"])
    hist = api.get(f"{ORG}/projects/{world['a'].id}/history/").json()
    assert hist[0]["date"] == date.today().isoformat()
