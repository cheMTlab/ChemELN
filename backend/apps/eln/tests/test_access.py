"""Who may read and change the parts of an entry: reagent rows, files, comments, templates."""

import datetime

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.accounts.models import User
from apps.eln.models import Notebook
from apps.orgs.models import Department, ResearchGroup

pytestmark = pytest.mark.django_db


@pytest.fixture
def book(api, make_user, member_of, group):
    """A student's entry with one reagent row, one file and one comment; a colleague."""
    pi = make_user("pi@example.org")
    member_of(pi, "pi")
    student = make_user("student@example.org", initials="ST")
    member_of(student)
    nb = Notebook.objects.create(group=group, owner=student, prefix="ST", created_by=pi)
    api.force_authenticate(student)
    exp = api.post(
        "/api/experiments/",
        {"notebook": str(nb.id), "group": str(group.id), "title": "Esterification"},
        format="json",
    ).json()
    row = api.post(
        "/api/reaction-components/",
        {"experiment": exp["id"], "role": "reactant", "name": "acetic acid", "smiles": "CC(=O)O"},
        format="json",
    ).json()
    att = api.post(
        "/api/attachments/",
        {"experiment": exp["id"], "file": SimpleUploadedFile("nmr.txt", b"1H NMR"), "kind": "NMR"},
        format="multipart",
    ).json()
    api.post("/api/comments/", {"experiment": exp["id"], "text": "Looks good"}, format="json")
    colleague = make_user("colleague@example.org", initials="CO")
    member_of(colleague)
    return {
        "exp": exp,
        "row": row,
        "att": att,
        "nb": nb,
        "student": student,
        "colleague": colleague,
    }


def test_colleague_cannot_change_or_delete_someone_elses_files(api, book):
    api.force_authenticate(book["colleague"])
    att = book["att"]["id"]
    assert api.delete(f"/api/attachments/{att}/").status_code == 403
    assert api.patch(f"/api/attachments/{att}/", {"description": "x"}).status_code == 403


def test_files_cannot_be_swapped_or_moved(api, book):
    api.force_authenticate(book["student"])
    att = book["att"]["id"]
    res = api.patch(
        f"/api/attachments/{att}/",
        {"file": SimpleUploadedFile("other.txt", b"forged")},
        format="multipart",
    )
    assert res.status_code == 400
    res = api.patch(f"/api/attachments/{att}/", {"description": "crude, CDCl3"}, format="json")
    assert res.status_code == 200 and res.json()["description"] == "crude, CDCl3"
    api.patch(f"/api/experiments/{book['exp']['id']}/", {"status": "completed"}, format="json")
    assert api.post(f"/api/experiments/{book['exp']['id']}/sign/").status_code == 201
    assert api.patch(f"/api/attachments/{att}/", {"description": "y"}).status_code == 409


def test_rows_cannot_move_out_of_another_experiment(api, book, group):
    colleague = book["colleague"]
    api.force_authenticate(colleague)
    mine = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Mine"}, format="json"
    ).json()
    res = api.patch(
        f"/api/reaction-components/{book['row']['id']}/",
        {"experiment": mine["id"]},
        format="json",
    )
    assert res.status_code in (400, 403)
    api.force_authenticate(book["student"])
    exp = api.get(f"/api/experiments/{book['exp']['id']}/").json()
    assert [c["id"] for c in exp["components"]] == [book["row"]["id"]]


def test_outsider_sees_no_rows_files_or_comments(api, book, make_user):
    """abspace: visibility follows the author's research group (no private lab books)."""
    api.force_authenticate(make_user("outsider@example.org"))
    exp = book["exp"]["id"]
    for url in ("reaction-components", "attachments", "comments"):
        assert api.get(f"/api/{url}/", {"experiment": exp}).json()["count"] == 0, url
    assert api.get(f"/api/reaction-components/{book['row']['id']}/").status_code == 404
    res = api.post("/api/comments/", {"experiment": exp, "text": "peek"}, format="json")
    assert res.status_code in (400, 403)


def test_templates_only_in_your_own_groups(api, make_user, member_of, group):
    me = make_user("me@example.org")
    member_of(me)
    other = ResearchGroup.objects.create(
        department=Department.objects.get(pk=group.department_id), name="Other lab"
    )
    api.force_authenticate(me)
    body = {"name": "Suzuki", "kind": "synthesis", "components": []}
    assert api.post("/api/experiment-templates/", body, format="json").status_code == 400
    res = api.post("/api/experiment-templates/", {**body, "group": str(other.id)}, format="json")
    assert res.status_code == 400
    res = api.post("/api/experiment-templates/", {**body, "group": str(group.id)}, format="json")
    assert res.status_code == 201, res.json()


def test_onboarding_with_taken_initials_leaves_no_account(api, make_user, member_of, group):
    pi = make_user("pi@example.org")
    member_of(pi, "pi")
    Notebook.objects.create(group=group, owner=pi, prefix="MR", created_by=pi)
    api.force_authenticate(pi)
    res = api.post(
        "/api/notebooks/onboard/",
        {"email": "new@example.org", "initials": "MR", "group": str(group.id)},
        format="json",
    )
    assert res.status_code == 400
    assert not User.objects.filter(email="new@example.org").exists()


def test_cmr_people_on_29_february_and_leavers(api, make_user, member_of, monkeypatch):
    from apps.eln import cmr_views

    monkeypatch.setattr(cmr_views.timezone, "localdate", lambda: datetime.date(2028, 2, 29))
    officer = make_user("so@example.org", capabilities=["safety_officer"])
    gone = make_user("gone@example.org")
    gone.is_active = False
    gone.save()
    api.force_authenticate(officer)
    res = api.get("/api/safety/cmr-people/")
    assert res.status_code == 200
    # A leaver with no handlings is not listed, but their record still opens
    assert all(p["id"] != str(gone.id) for p in res.json())
    assert api.get("/api/safety/cmr-report/", {"user": str(gone.id)}).status_code == 200


def test_entry_and_book_say_who_can_write(api, book):
    exp, nb = book["exp"]["id"], book["nb"].id
    api.force_authenticate(book["student"])
    assert api.get(f"/api/experiments/{exp}/").json()["can_write"] is True
    assert api.get(f"/api/notebooks/{nb}/").json()["can_write"] is True
    api.force_authenticate(book["colleague"])
    assert api.get(f"/api/experiments/{exp}/").json()["can_write"] is False
    assert api.get(f"/api/notebooks/{nb}/").json()["can_write"] is False


def test_table_first_reaction_gets_a_limiting_reagent(api, book):
    """Built row by row (no drawing): the first starting material sets the scale."""
    api.force_authenticate(book["student"])
    exp, acid = book["exp"]["id"], book["row"]["id"]

    def add(**body):
        res = api.post("/api/reaction-components/", {"experiment": exp, **body}, format="json")
        assert res.status_code == 201, res.json()
        return res.json()["id"]

    def rows():
        return {c["id"]: c for c in api.get(f"/api/experiments/{exp}/").json()["components"]}

    thf = add(role="solvent", name="THF", smiles="C1CCOC1", volume_ml=10)
    etoh = add(role="reactant", name="ethanol", smiles="CCO", equivalents=2)
    assert rows()[acid]["is_limiting"] and not rows()[thf]["is_limiting"]
    api.patch(f"/api/reaction-components/{acid}/", {"mmol": 5}, format="json")
    r = rows()
    assert r[etoh]["mmol"] == pytest.approx(10) and not r[etoh]["is_limiting"]
    # The chemist's choice wins, and only one row is limiting
    api.patch(f"/api/reaction-components/{etoh}/", {"is_limiting": True}, format="json")
    r = rows()
    assert r[etoh]["is_limiting"] and not r[acid]["is_limiting"]
    # Remove the limiting row: the remaining starting material takes over
    api.delete(f"/api/reaction-components/{etoh}/")
    assert rows()[acid]["is_limiting"]
