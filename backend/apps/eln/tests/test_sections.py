"""Lab-book sections: role-based quick filters of the Experiment panel, experiments of a project,
the project always editable (also once signed, signature still valid), the exploratory flag,
the data migration of the old free-text project names, and quick screening campaigns."""

import pytest

from apps.eln import services
from apps.eln.models import Experiment, Project

pytestmark = pytest.mark.django_db

E = "/api/experiments/"


@pytest.fixture
def lab(make_user, member_of, group):
    """A PI; a PhD and a PostDoc of the group; a student supervised by the PhD in a project;
    another student; an outsider of another group."""
    from apps.orgs.models import Department, ResearchGroup
    from apps.projects.models import ProjectMember

    def user(email, role, grp=None):
        u = make_user(email, first_name=email.split(".")[0].title(), last_name="X")
        member_of(u, role, grp=grp)
        return u

    pi = user("pia.pi@example.org", "pi")
    phd = user("pedro.phd@example.org", "phd")
    postdoc = user("paula.postdoc@example.org", "postdoc")
    stu = user("sam.student@example.org", "student")
    stu2 = user("sue.student@example.org", "student")
    other = ResearchGroup.objects.create(
        department=Department.objects.get(pk=group.department_id), name="Other lab"
    )
    out = user("otto.out@example.org", "phd", grp=other)
    alpha = Project.objects.create(group=group, name="Alpha")
    beta = Project.objects.create(group=group, name="Beta")
    ProjectMember.objects.create(project=alpha, user=stu, supervisor=phd)
    for u in (phd, postdoc):
        ProjectMember.objects.create(project=alpha, user=u)
    return {
        "pi": pi,
        "phd": phd,
        "postdoc": postdoc,
        "stu": stu,
        "stu2": stu2,
        "out": out,
        "alpha": alpha,
        "beta": beta,
    }


def _as(api, user):
    api.force_authenticate(user)
    return api


def _new(api, user, **body):
    r = _as(api, user).post(E, {"title": user.first_name, **body}, format="json")
    assert r.status_code == 201, r.json()
    return r.json()


def _titles(api, user, **params):
    r = _as(api, user).get(E, params)
    assert r.status_code == 200, r.json()
    return sorted(e["title"] for e in r.json()["results"])


def test_role_based_quick_filters(api, lab):
    for who in ("pi", "phd", "postdoc", "stu", "stu2"):
        _new(api, lab[who])
    _new(api, lab["out"])
    pi, phd, stu = lab["pi"], lab["phd"], lab["stu"]
    # PI: my PhDs, my PostDocs, my students, my group
    assert _titles(api, pi, people="phds") == ["Pedro"]
    assert _titles(api, pi, people="postdocs") == ["Paula"]
    assert _titles(api, pi, people="students") == ["Sam", "Sue"]
    assert _titles(api, pi, people="group") == ["Paula", "Pedro", "Pia", "Sam", "Sue"]
    assert _titles(api, pi, mine="true") == ["Pia"]
    # PhD: the students they supervise; their group
    assert _titles(api, phd, people="students") == ["Sam"]
    assert _titles(api, phd, people="phds") == []
    assert "Otto" not in _titles(api, phd, people="group")
    # student: mine + group
    assert _titles(api, stu, mine="true") == ["Sam"]
    assert len(_titles(api, stu, people="group")) == 5
    assert _as(api, pi).get(E, {"people": "everyone"}).status_code == 400
    # the lab-book list follows the same filters
    books = _as(api, pi).get("/api/notebooks/", {"people": "phds"}).json()["results"]
    assert {nb["owner_name"] for nb in books} == {"Pedro X"}


def test_experiments_of_a_project_across_lab_books(api, lab):
    alpha = str(lab["alpha"].id)
    _new(api, lab["phd"], project=alpha)
    _new(api, lab["postdoc"], project=alpha)
    _new(api, lab["pi"])
    r = _as(api, lab["pi"]).get(E, {"project": alpha}).json()
    assert r["count"] == 2 and len({e["notebook_code"] for e in r["results"]}) == 2
    assert all(e["project_name"] == "Alpha" for e in r["results"])
    assert _titles(api, lab["pi"], project="none") == ["Pia"]
    groups = _as(api, lab["pi"]).get("/api/eln/experiment-groups/", {"by": "project"}).json()
    assert [(g["label"], g["count"]) for g in groups] == [("Alpha", 2), (None, 1)]


def test_project_must_be_an_organizer_project(api, lab):
    exp = _new(api, lab["phd"])
    phd = _as(api, lab["phd"])
    # free text is gone: only a project id
    r = phd.patch(f"{E}{exp['id']}/", {"project": "Alpha"}, format="json")
    assert r.status_code == 400
    r = phd.patch(f"{E}{exp['id']}/", {"project_name": "Free"}, format="json")
    assert r.status_code == 200 and r.json()["project_name"] is None  # read-only, ignored
    other = Project.objects.create(group=lab["out"].memberships.first().group, name="Theirs")
    r = phd.patch(f"{E}{exp['id']}/", {"project": str(other.id)}, format="json")
    assert r.status_code == 400 and "another group" in str(r.json())


def test_exploratory_flag(api, lab):
    exp = _new(api, lab["phd"], exploratory=True)
    assert exp["exploratory"] is True and exp["project"] is None
    _new(api, lab["phd"], title="Real", project=str(lab["alpha"].id))
    assert _titles(api, lab["phd"], exploratory="true") == ["Pedro"]
    assert _titles(api, lab["phd"], exploratory="false") == ["Real"]
    phd = _as(api, lab["phd"])
    # linking a project ends the idea test
    r = phd.patch(f"{E}{exp['id']}/", {"project": str(lab["alpha"].id)}, format="json")
    assert r.status_code == 200 and r.json()["exploratory"] is False
    r = phd.patch(f"{E}{exp['id']}/", {"exploratory": True}, format="json")
    assert r.status_code == 400 and "exploratory" in r.json()
    r = phd.patch(f"{E}{exp['id']}/", {"project": None, "exploratory": True}, format="json")
    assert r.status_code == 200 and r.json()["exploratory"] and r.json()["project"] is None


def _signed(api, user, **body):
    exp = _new(api, user, **body)
    c = _as(api, user)
    assert c.patch(f"{E}{exp['id']}/", {"status": "completed"}, format="json").status_code == 200
    r = c.patch(f"{E}{exp['id']}/", {"signed": True}, format="json")
    assert r.status_code == 200 and r.json()["signed"]
    return r.json()


def test_project_stays_editable_after_signing(api, lab):
    exp = _signed(api, lab["phd"], exploratory=True)
    obj = Experiment.objects.get(pk=exp["id"])
    before = services.verify_experiment(obj)
    assert before["intact"] is True
    phd = _as(api, lab["phd"])
    alpha, beta = str(lab["alpha"].id), str(lab["beta"].id)
    r = phd.patch(f"{E}{exp['id']}/", {"project": alpha}, format="json")
    assert r.status_code == 200, r.json()
    assert r.json()["project"] == alpha and r.json()["exploratory"] is False
    assert r.json()["signed"] and not r.json()["can_edit"]
    r = phd.patch(f"{E}{exp['id']}/", {"project": beta, "exploratory": False}, format="json")
    assert r.status_code == 200 and r.json()["project_name"] == "Beta"
    # the signature still verifies: project and flag are not signed content
    after = services.verify_experiment(Experiment.objects.get(pk=exp["id"]))
    assert after["intact"] is True and after["content_hash"] == before["content_hash"]
    # everything else stays locked, also together with the project
    r = phd.patch(f"{E}{exp['id']}/", {"title": "Changed"}, format="json")
    assert r.status_code == 409
    r = phd.patch(f"{E}{exp['id']}/", {"project": alpha, "title": "Changed"}, format="json")
    assert r.status_code == 409
    # the PI managing the author may change it too; someone who may not edit cannot
    r = _as(api, lab["pi"]).patch(f"{E}{exp['id']}/", {"project": None}, format="json")
    assert r.status_code == 200 and r.json()["project"] is None
    r = _as(api, lab["stu"]).patch(f"{E}{exp['id']}/", {"project": alpha}, format="json")
    assert r.status_code == 403
    r = phd.patch(f"{E}{exp['id']}/", {"signed": False, "project": alpha}, format="json")
    assert r.status_code == 409
    assert services.verify_experiment(Experiment.objects.get(pk=exp["id"]))["intact"] is True


def test_signed_project_change_still_allows_countersigning(api, lab):
    exp = _signed(api, lab["phd"])
    r = _as(api, lab["pi"]).patch(
        f"{E}{exp['id']}/", {"project": str(lab["alpha"].id), "counter_signed": True}, format="json"
    )
    assert r.status_code == 200 and r.json()["counter_signed"]
    assert services.verify_experiment(Experiment.objects.get(pk=exp["id"]))["intact"] is True


def test_duplicate_keeps_project_and_flag(api, lab):
    a = _new(api, lab["phd"], project=str(lab["alpha"].id))
    b = _new(api, lab["phd"], exploratory=True)
    phd = _as(api, lab["phd"])
    assert phd.post(f"{E}{a['id']}/duplicate/").json()["project"] == str(lab["alpha"].id)
    assert phd.post(f"{E}{b['id']}/duplicate/").json()["exploratory"] is True


def test_export_and_pdf_show_the_project(api, lab):
    exp = _new(api, lab["phd"], project=str(lab["alpha"].id))
    from apps.eln.export import row

    obj = Experiment.objects.select_related("project", "owner", "notebook").get(pk=exp["id"])
    assert "Alpha" in row(obj)


# --- quick screening campaigns ----------------------------------------------------------------


def test_campaign_with_no_title_no_group_no_reaction(api, lab, make_user, group):
    c = _as(api, lab["stu"]).post("/api/campaigns/", {}, format="json")
    assert c.status_code == 201, c.json()
    assert c.json()["title"] == "Untitled screening" and c.json()["group"] == str(group.id)
    # from a lab-book reaction: its code in the title, its group
    src = _new(api, lab["phd"])
    c = _as(api, lab["phd"]).post(
        "/api/campaigns/", {"source_experiment": src["id"], "title": "  "}, format="json"
    )
    assert c.status_code == 201 and c.json()["title"] == f"Screening of {src['code']}"
    # staff without a group still create one
    admin = make_user("root@example.org", is_staff=True)
    c = _as(api, admin).post("/api/campaigns/", {"exploratory": True}, format="json")
    assert c.status_code == 201 and c.json()["group"] and c.json()["exploratory"]
    # renaming to nothing is refused; a project ends the exploratory flag
    cid = c.json()["id"]
    assert (
        _as(api, admin).patch(f"/api/campaigns/{cid}/", {"title": ""}, format="json").status_code
        == 400
    )
    r = _as(api, admin).patch(
        f"/api/campaigns/{cid}/", {"project": str(lab["alpha"].id)}, format="json"
    )
    assert r.status_code == 200 and r.json()["project_name"] == "Alpha"
    assert r.json()["exploratory"] is False


def test_campaign_project_of_another_group_refused(api, lab):
    theirs = Project.objects.create(group=lab["out"].memberships.first().group, name="Theirs")
    r = _as(api, lab["phd"]).post("/api/campaigns/", {"project": str(theirs.id)}, format="json")
    assert r.status_code == 400 and "project" in r.json()


# --- data migration of the free-text project names ---------------------------------------------


@pytest.mark.django_db(transaction=True)
def test_migration_links_project_names(make_user, group):
    from django.db import connection
    from django.db.migrations.executor import MigrationExecutor

    executor = MigrationExecutor(connection)
    executor.migrate([("eln", "0013_analyses")])
    old = executor.loader.project_state([("eln", "0013_analyses")]).apps
    OldExp = old.get_model("eln", "Experiment")
    OldProject = old.get_model("eln", "Project")
    owner = make_user("mig@example.org")
    alpha = OldProject.objects.create(group_id=group.id, name="Alpha")

    def make(code, name, **extra):
        return OldExp.objects.create(
            code=code, group_id=group.id, owner_id=owner.id, project_name=name, **extra
        )

    make("MIG-001", " alpha ")
    make("MIG-002", "Gamma", tags=["x"])
    make("MIG-003", "")
    make("MIG-004", "Delta", project_id=alpha.id)
    executor = MigrationExecutor(connection)
    executor.loader.build_graph()
    executor.migrate(executor.loader.graph.leaf_nodes())
    got = {e.code: e for e in Experiment.objects.filter(code__startswith="MIG-")}
    assert got["MIG-001"].project_id == alpha.id and got["MIG-001"].tags == []
    assert got["MIG-002"].project_id is None and got["MIG-002"].tags == ["x", "Project: Gamma"]
    assert got["MIG-003"].project_id is None and got["MIG-003"].tags == []
    assert got["MIG-004"].project_id == alpha.id and got["MIG-004"].tags == ["Project: Delta"]
    assert not hasattr(got["MIG-001"], "project_name")
