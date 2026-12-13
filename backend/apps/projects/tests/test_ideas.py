"""Ideas board: the pyramidal flow (docs/project-organizer.md §3).

In the `world` fixture project A has a PostDoc and a student (supervised by the PostDoc);
the PhD works on B, which has no members yet."""

import pytest

from apps.notifications.models import Notification
from apps.projects.models import Idea

pytestmark = pytest.mark.django_db

URL = "/api/organizer/ideas/"


def _idea(api, user, project, **extra):
    api.force_authenticate(user)
    payload = {"project": str(project.id), "title": "Try the Rh catalyst", "kind": "other"}
    payload.update(extra)
    return api.post(URL, payload, format="json")


def _move(api, user, idea_id, to, **extra):
    api.force_authenticate(user)
    return api.post(f"{URL}{idea_id}/transition/", {"to": to, **extra}, format="json")


def test_student_proposes_upward_and_supervisor_decides(api, world):
    p = world["people"]
    res = _idea(api, p["student"], world["a"], recipients=[str(p["postdoc"].id), str(p["pi"].id)])
    assert res.status_code == 201, res.json()
    idea = res.json()
    assert idea["worker_name"] == p["student"].display_name
    # the people it is addressed to are told
    told = set(Notification.objects.filter(kind="idea").values_list("user__email", flat=True))
    assert told == {"postdoc@example.org", "pi@example.org"}
    # the student cannot accept their own proposal
    assert idea["allowed_moves"] == ["discussing"]
    assert _move(api, p["student"], idea["id"], "accepted").status_code == 400
    # the supervising PostDoc can
    res = _move(api, p["postdoc"], idea["id"], "accepted")
    assert res.status_code == 200, res.json()
    assert res.json()["status"] == "accepted"
    assert res.json()["decided_by_name"] == p["postdoc"].display_name
    assert Notification.objects.filter(
        user=p["student"], kind="idea_status", title__contains="accepted"
    ).exists()


def test_students_cannot_hand_work_to_anyone(api, world):
    p = world["people"]
    res = _idea(api, p["student"], world["a"], assignee=str(p["postdoc"].id))
    assert res.status_code == 400
    assert "proposal" in res.json()["detail"]


def test_work_goes_down_and_the_assignee_accepts(api, world):
    p = world["people"]
    res = _idea(api, p["pi"], world["a"], assignee=str(p["student"].id), kind="characterisation")
    assert res.status_code == 201, res.json()
    iid = res.json()["id"]
    # handed down by someone allowed to: the student may accept, start and finish it
    assert _move(api, p["student"], iid, "accepted").status_code == 200
    assert _move(api, p["student"], iid, "in_progress").status_code == 200
    assert _move(api, p["student"], iid, "done").status_code == 400  # needs an outcome
    res = _move(api, p["student"], iid, "done", outcome="HRMS within 2 ppm")
    assert res.status_code == 200 and res.json()["outcome"] == "HRMS within 2 ppm"
    assert res.json()["allowed_moves"] == []


def test_phd_and_postdoc_assign_only_to_themselves_and_their_students(api, world):
    p = world["people"]
    # the PostDoc of A gives work to A's student: fine
    assert _idea(api, p["postdoc"], world["a"], assignee=str(p["student"].id)).status_code == 201
    # …but not to the PI, nor to the PhD, who is not on A
    assert _idea(api, p["postdoc"], world["a"], assignee=str(p["pi"].id)).status_code == 400
    assert _idea(api, p["postdoc"], world["a"], assignee=str(p["phd"].id)).status_code == 400
    # the PhD works on B (no members yet) and may take on their own idea there
    res = _idea(api, p["phd"], world["b"])
    assert res.status_code == 201
    assert _move(api, p["phd"], res.json()["id"], "accepted").status_code == 200
    # on A, where they are not a member, the PhD proposes like everyone who sees it…
    res = _idea(api, p["phd"], world["a"])
    assert res.status_code == 201
    iid = res.json()["id"]
    # …but does not decide there, and cannot be given the work
    assert _move(api, p["phd"], iid, "accepted").status_code == 400
    res = _move(api, p["postdoc"], iid, "accepted")
    assert res.status_code == 400 and "choose who does it" in res.json()["detail"]
    res = _move(api, p["postdoc"], iid, "accepted", assignee=str(p["student"].id))
    assert res.status_code == 200 and res.json()["worker_name"] == p["student"].display_name


def test_who_may_be_assigned_on_people_list(api, world):
    p = world["people"]
    api.force_authenticate(p["postdoc"])
    people = api.get(f"/api/organizer/projects/{world['a'].id}/people/").json()
    can = {x["name"]: x["can_assign"] for x in people}
    assert can[p["student"].display_name] is True
    assert can[p["postdoc"].display_name] is True
    assert can[p["pi"].display_name] is False
    # technicians and IT technicians are never on the list
    names = {x["name"] for x in people}
    assert p["technician"].display_name not in names and p["it"].display_name not in names


def test_rejections_need_a_reason_and_stay_on_record(api, world):
    p = world["people"]
    iid = _idea(api, p["student"], world["a"], recipients=[str(p["pi"].id)]).json()["id"]
    assert _move(api, p["pi"], iid, "rejected").status_code == 400
    res = _move(api, p["pi"], iid, "rejected", reason="Known to fail: see 10.1021/ol0000000")
    assert res.status_code == 200
    api.force_authenticate(p["student"])
    rows = api.get(f"{URL}?project={world['a'].id}&status=rejected").json()["results"]
    assert rows[0]["status_reason"].startswith("Known to fail")
    # a rejected idea can be reopened for discussion by someone who decides
    assert _move(api, p["pi"], iid, "discussing").status_code == 200


def test_commenting_opens_the_discussion(api, world):
    p = world["people"]
    iid = _idea(api, p["student"], world["a"], recipients=[str(p["postdoc"].id)]).json()["id"]
    api.force_authenticate(p["postdoc"])
    res = api.post(f"{URL}{iid}/comments/", {"text": "Which ligand?"}, format="json")
    assert res.status_code == 201
    assert Idea.objects.get(pk=iid).status == "discussing"
    assert Notification.objects.filter(user=p["student"], kind="idea_comment").exists()
    assert len(api.get(f"{URL}{iid}/comments/").json()) == 1


def test_who_sees_and_who_takes_part(api, world):
    p = world["people"]
    iid = _idea(api, p["postdoc"], world["a"]).json()["id"]
    # the PhD reads every project of the group: the board is open, they join in
    api.force_authenticate(p["phd"])
    assert api.get(f"{URL}{iid}/").status_code == 200
    res = api.post(f"{URL}{iid}/comments/", {"text": "hi"}, format="json")
    assert res.status_code == 201
    # technicians see no research at all
    api.force_authenticate(p["technician"])
    assert api.get(f"{URL}{iid}/").status_code == 404
    # a student of another project does not see it either
    api.force_authenticate(world["people"]["outsider"])
    assert api.get(f"{URL}{iid}/").status_code == 404


def test_editing_and_withdrawing(api, world):
    p = world["people"]
    iid = _idea(api, p["student"], world["a"], recipients=[str(p["postdoc"].id)]).json()["id"]
    api.force_authenticate(p["student"])
    assert api.patch(f"{URL}{iid}/", {"text": "more detail"}, format="json").status_code == 200
    _move(api, p["postdoc"], iid, "accepted")
    api.force_authenticate(p["student"])
    assert api.patch(f"{URL}{iid}/", {"text": "changed"}, format="json").status_code == 403
    assert api.delete(f"{URL}{iid}/").status_code == 403
    api.force_authenticate(p["pi"])
    assert api.patch(f"{URL}{iid}/", {"priority": 1}, format="json").status_code == 200
    # a fresh proposal can be withdrawn by its author
    fresh = _idea(api, p["student"], world["a"]).json()["id"]
    assert api.delete(f"{URL}{fresh}/").status_code == 204


def test_dois_and_structures_are_cleaned(api, world):
    p = world["people"]
    res = _idea(
        api,
        p["postdoc"],
        world["a"],
        dois=["https://doi.org/10.1021/jacs.0c00001", "10.1021/jacs.0c00001"],
        molfile="CCO",
    )
    assert res.status_code == 201, res.json()
    assert res.json()["dois"] == ["10.1021/jacs.0c00001"]
    assert res.json()["smiles"] == "CCO"
    assert _idea(api, p["postdoc"], world["a"], dois=["not a doi"]).status_code == 400


def test_ideas_open_to_all_approved_by_pi_postdoc_phd(api, world):
    """Everyone on the project proposes; PI, PostDocs and PhDs working on it approve, and the
    approved idea is a task at once for whoever was chosen."""
    from apps.projects.models import ProjectMember, Task

    p = world["people"]
    ProjectMember.objects.create(project=world["a"], user=p["phd"])
    res = _idea(api, p["student"], world["a"])  # addressed to nobody: the project
    assert res.status_code == 201
    iid = res.json()["id"]
    # whoever approves ideas on A is told; the PhD outside A's members would not be
    told = set(Notification.objects.filter(kind="idea").values_list("user__email", flat=True))
    assert told == {"pi@example.org", "postdoc@example.org", "phd@example.org"}
    assert _move(api, p["student"], iid, "accepted").status_code == 400  # students propose
    # the PhD, a member of A, approves and gives it back to the student who proposed it
    res = _move(api, p["phd"], iid, "accepted", assignee=str(p["student"].id))
    assert res.status_code == 200, res.json()
    task = Task.objects.get(idea_id=iid)
    assert task.assignee == p["student"] and task.assigned_by == p["phd"]
    # a PostDoc's idea: the PhD approves it and gives it to its author
    iid = _idea(api, p["postdoc"], world["a"]).json()["id"]
    api.force_authenticate(p["phd"])
    people = api.get(f"/api/organizer/projects/{world['a'].id}/people/?idea={iid}").json()
    can = {x["name"]: x["can_assign"] for x in people}
    assert can[p["postdoc"].display_name] and can[p["phd"].display_name]
    assert not can[p["pi"].display_name]
    assert _move(api, p["phd"], iid, "accepted").status_code == 200
    assert Task.objects.get(idea_id=iid).assignee == p["postdoc"]
