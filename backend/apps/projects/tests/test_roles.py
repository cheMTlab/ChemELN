"""Permission matrix of docs/project-organizer.md §1.3, checked on the API for every role:
Admin (staff), PI, PostDoc, PhD, Student, Lab manager, Technician, IT technician."""

import pytest

from apps.eln.models import Experiment, Notebook, NotebookVisibility
from apps.projects.models import ProjectMember

pytestmark = pytest.mark.django_db

ROLES = ["admin", "pi", "postdoc", "phd", "student", "labmanager", "technician", "it"]


def _ids(res):
    data = res.json()
    rows = data["results"] if isinstance(data, dict) and "results" in data else data
    return {r["name"] if "name" in r else r["id"] for r in rows}


SEES_PROJECTS = {
    "admin": {"A", "B", "C"},
    "pi": {"A", "B"},
    "postdoc": {"A", "B"},
    "phd": {"A", "B"},
    "student": {"A"},
    "labmanager": {"A", "B"},
    "technician": set(),
    "it": set(),
}


@pytest.mark.parametrize("role", ROLES)
def test_who_sees_which_projects(api, world, role):
    api.force_authenticate(world["people"][role])
    assert _ids(api.get("/api/organizer/projects/")) == SEES_PROJECTS[role]
    assert _ids(api.get("/api/projects/")) == SEES_PROJECTS[role]


@pytest.mark.parametrize("role", ROLES)
def test_only_pi_and_admin_create_and_change_projects(api, world, role):
    api.force_authenticate(world["people"][role])
    created = api.post(
        "/api/projects/", {"group": str(world["group"].id), "name": f"New {role}"}, format="json"
    )
    patched = api.patch(f"/api/projects/{world['a'].id}/", {"description": "x"}, format="json")
    profile = api.patch(
        f"/api/organizer/projects/{world['a'].id}/profile/",
        {"progress_override": 40, "override_note": "manual"},
        format="json",
    )
    if role in ("admin", "pi"):
        assert created.status_code == 201, created.json()
        assert patched.status_code == 200
        assert profile.status_code == 200
        assert profile.json()["progress"]["percent"] == 40
    else:
        assert created.status_code in (400, 403)
        assert patched.status_code in (403, 404)
        assert profile.status_code in (403, 404)


@pytest.mark.parametrize("role", ROLES)
def test_only_pi_and_admin_choose_members(api, world, role):
    api.force_authenticate(world["people"][role])
    res = api.post(
        "/api/organizer/members/",
        {"project": str(world["b"].id), "user": str(world["people"]["phd"].id)},
        format="json",
    )
    assert res.status_code == (201 if role in ("admin", "pi") else 403), res.json()


READS_EXPERIMENTS = {
    "admin": {"a", "b"},
    "pi": {"a", "b"},
    "postdoc": {"a", "b"},
    "phd": {"a", "b"},
    "student": {"a", "b"},  # abspace lab book: students read their whole group
    "labmanager": {"a", "b"},
    "technician": set(),
    "it": set(),
}


@pytest.mark.parametrize("role", ROLES)
def test_who_reads_which_experiments(api, world, role):
    api.force_authenticate(world["people"][role])
    for key, exp in world["exps"].items():
        res = api.get(f"/api/experiments/{exp.id}/")
        expected = 200 if key in READS_EXPERIMENTS[role] else 404
        assert res.status_code == expected, (role, key)


def test_lab_book_visibility_follows_the_author_group(api, world):
    """abspace: visibility is decided on the author's research group; the old private lab-book
    flag no longer hides entries from the group."""
    student, postdoc = world["people"]["student"], world["people"]["postdoc"]
    priv = Notebook.objects.create(
        group=world["group"],
        owner=postdoc,
        title="secret",
        prefix="PX",
        visibility=NotebookVisibility.PRIVATE,
    )
    exp = Experiment.objects.create(
        group=world["group"], owner=postdoc, notebook=priv, project=world["a"], title="hidden"
    )
    api.force_authenticate(student)
    assert api.get(f"/api/experiments/{exp.id}/").status_code == 200
    api.force_authenticate(world["people"]["outsider"])
    assert api.get(f"/api/experiments/{exp.id}/").status_code == 404


def test_writing_only_in_own_lab_book(api, world):
    exp = world["exps"]["a"]  # the PostDoc's
    for role, ok in [("postdoc", True), ("pi", True), ("phd", False), ("student", False)]:
        api.force_authenticate(world["people"][role])
        res = api.patch(f"/api/experiments/{exp.id}/", {"title": f"by {role}"}, format="json")
        assert (res.status_code == 200) is ok, (role, res.status_code)


def test_linking_experiments_needs_project_membership(api, world):
    people, a, b = world["people"], world["a"], world["b"]
    mine = world["exps"]["b"]  # the PhD's, in B (no members yet)
    api.force_authenticate(people["phd"])
    # A has members and the PhD is not one of them
    res = api.patch(f"/api/experiments/{mine.id}/", {"project": str(a.id)}, format="json")
    assert res.status_code == 400 and "project" in res.json()
    # B has no members yet: linking keeps working as before the Organizer
    exp = Experiment.objects.create(
        group=world["group"], owner=people["phd"], notebook=mine.notebook, title="new"
    )
    res = api.patch(f"/api/experiments/{exp.id}/", {"project": str(b.id)}, format="json")
    assert res.status_code == 200, res.json()
    # once the PI assigns people to B, only they (and the PI) may link to it
    ProjectMember.objects.create(project=b, user=people["postdoc"])
    exp2 = Experiment.objects.create(
        group=world["group"], owner=people["phd"], notebook=mine.notebook, title="newer"
    )
    res = api.patch(f"/api/experiments/{exp2.id}/", {"project": str(b.id)}, format="json")
    assert res.status_code == 400
    # a student links only to their own project
    sb = Notebook.objects.create(
        group=world["group"], owner=people["student"], title="s", prefix="ST"
    )
    se = Experiment.objects.create(
        group=world["group"], owner=people["student"], notebook=sb, title="s1"
    )
    api.force_authenticate(people["student"])
    assert (
        api.patch(f"/api/experiments/{se.id}/", {"project": str(a.id)}, format="json").status_code
        == 200
    )
    assert (
        api.patch(f"/api/experiments/{se.id}/", {"project": str(b.id)}, format="json").status_code
        == 400
    )


def test_students_see_the_lab_books_of_their_group(api, world):
    api.force_authenticate(world["people"]["student"])
    codes = {n["code"] for n in api.get("/api/notebooks/").json()["results"]}
    assert codes == {"PD", "PH"}
    api.force_authenticate(world["people"]["outsider"])
    assert api.get("/api/notebooks/").json()["count"] == 0
    api.force_authenticate(world["people"]["phd"])
    assert api.get("/api/notebooks/").json()["count"] == 2


@pytest.mark.parametrize("role,ok", [("technician", True), ("it", False), ("student", True)])
def test_inventory_for_technicians_not_it(api, world, compound, role, ok):
    ethanol = compound("Ethanol", "CCO")
    api.force_authenticate(world["people"][role])
    res = api.post(
        "/api/containers/",
        {"compound": str(ethanol.id), "group": str(world["group"].id), "amount": "1", "unit": "g"},
        format="json",
    )
    assert (res.status_code == 201) is ok, res.json()


def test_lab_manager_of_one_lab(api, world):
    from apps.labs.models import LabManagerAssignment, LabMap

    lm, admin = world["people"]["labmanager"], world["people"]["admin"]
    mine = LabMap.objects.create(name="Lab 101", kind="lab")
    bench_room = LabMap.objects.create(name="Lab 102", kind="lab")
    # assigning needs an instance-wide lab manager (or staff), and a PhD/PostDoc
    api.force_authenticate(lm)
    assert (
        api.post("/api/lab-managers/", {"user": str(lm.id), "lab": str(mine.id)}).status_code == 403
    )
    api.force_authenticate(admin)
    tech = world["people"]["technician"]
    assert (
        api.post("/api/lab-managers/", {"user": str(tech.id), "lab": str(mine.id)}).status_code
        == 400
    )
    assert (
        api.post("/api/lab-managers/", {"user": str(lm.id), "lab": str(mine.id)}).status_code == 201
    )
    assert LabManagerAssignment.objects.filter(user=lm, lab=mine).exists()
    api.force_authenticate(lm)
    assert api.patch(f"/api/lab-maps/{mine.id}/", {"notes": "ok"}, format="json").status_code == 200
    assert (
        api.patch(f"/api/lab-maps/{bench_room.id}/", {"notes": "no"}, format="json").status_code
        == 403
    )
    item = api.post(
        "/api/lab-map-items/", {"map": str(mine.id), "kind": "bench", "label": "B1"}, format="json"
    )
    assert item.status_code == 201, item.json()
    other_item = api.post(
        "/api/lab-map-items/", {"map": str(bench_room.id), "kind": "bench"}, format="json"
    )
    assert other_item.status_code == 403
    # and they keep their PhD rights
    assert api.get(f"/api/experiments/{world['exps']['a'].id}/").status_code == 200


def test_members_and_supervisors(api, world):
    people, a = world["people"], world["a"]
    api.force_authenticate(people["pi"])
    # a technician cannot work on a project
    res = api.post(
        "/api/organizer/members/", {"project": str(a.id), "user": str(people["technician"].id)}
    )
    assert res.status_code == 400
    # a supervisor must be a PhD/PostDoc member of the project
    res = api.post(
        "/api/organizer/members/",
        {
            "project": str(a.id),
            "user": str(people["phd"].id),
            "supervisor": str(people["postdoc"].id),
        },
    )
    assert res.status_code == 400  # only students have a supervisor
    m = ProjectMember.objects.get(project=a, user=people["student"])
    res = api.patch(f"/api/organizer/members/{m.id}/", {"supervisor": str(people["phd"].id)})
    assert res.status_code == 400  # the PhD is not on project A
    listed = api.get(f"/api/organizer/members/?project={a.id}").json()
    rows = listed["results"] if isinstance(listed, dict) else listed
    assert {r["group_role"] for r in rows} == {"postdoc", "student"}
