"""The abspace lab-book rules (ported from abspace tests/backend/eln/*): codes, drafts and
renumbering, status and dates, signing and countersigning, copies, trash, lab books,
visibility, quick notes, text conflicts, product codes, pathway, templates."""

import datetime

import pytest
from django.utils import timezone

from apps.eln import labbook
from apps.eln.models import ElnEvent, Experiment, Notebook

pytestmark = pytest.mark.django_db

E = "/api/experiments/"


@pytest.fixture
def people(make_user, member_of, group):
    """A group: a PI, a PhD researcher, a student; and an outsider in another group."""
    from apps.orgs.models import Department, ResearchGroup

    pi = make_user("paolo.bianchi@example.org", first_name="Paolo", last_name="Bianchi")
    member_of(pi, "pi")
    anna = make_user("anna.rossi@example.org", first_name="Anna", last_name="Rossi")
    member_of(anna, "phd")
    sara = make_user("sara.verdi@example.org", first_name="Sara", last_name="Verdi")
    member_of(sara, "student")
    other = ResearchGroup.objects.create(
        department=Department.objects.get(pk=group.department_id), name="Other lab"
    )
    out = make_user("otto.neri@example.org", first_name="Otto", last_name="Neri")
    member_of(out, "phd", grp=other)
    admin = make_user("admin@example.org", is_staff=True)
    tech = make_user("tina.tech@example.org")
    member_of(tech, "technician")
    return {"pi": pi, "anna": anna, "sara": sara, "out": out, "admin": admin, "tech": tech}


def _as(api, user):
    api.force_authenticate(user)
    return api


def _new(api, **body):
    r = api.post(E, {"title": "Exp", **body}, format="json")
    assert r.status_code == 201, r.json()
    return r.json()


def _patch(api, exp, **body):
    return api.patch(f"{E}{exp['id']}/", body, format="json")


def _code(api, exp):
    return api.get(f"{E}{exp['id']}/").json()["code"]


# --- initials and the personal lab book -------------------------------------------------------


def test_initials_algorithm():
    from apps.eln.identity import initials_candidates, name_and_surname

    assert name_and_surname("alessio.bussolari@unibo.it", "") == ("ALESSIO", "BUSSOLARI")
    assert name_and_surname("niccolò.ré@x.it", "") == ("NICCOLO", "RE")
    assert name_and_surname("ab@x.it", "Ada Bloggs") == ("ADA", "BLOGGS")
    cands = list(initials_candidates("ALBERTO", "BUSI"))
    assert cands[:3] == ["ABU", "ABS", "ABI"]


def test_new_experiment_goes_in_the_personal_lab_book(api, people, make_user, member_of):
    anna = _as(api, people["anna"])
    preview = api.get("/api/eln/next-code/").json()
    assert preview == {"code": "ARO-001", "notebook_code": "ARO"}
    assert not Notebook.objects.filter(prefix="ARO").exists()  # nothing created by a preview
    exp = _new(anna, title="")  # the title is optional
    assert exp["code"] == "ARO-001" and exp["notebook_code"] == "ARO"
    assert exp["status"] == "draft" and exp["title"] == ""
    nb = Notebook.objects.get(prefix="ARO")
    assert nb.owner == people["anna"] and nb.title == "Lab book ARO"
    # initials skip what is taken: Alberto Busi when ABU is taken → ABS
    a = make_user("alessio.bussolari@example.org")
    member_of(a)
    b = make_user("alberto.busi@example.org")
    member_of(b)
    assert _new(_as(api, a))["code"] == "ABU-001"
    assert _new(_as(api, b))["code"] == "ABS-001"


def test_a_lab_book_of_others_with_the_initials_gives_a_clear_error(api, people, group):
    Notebook.objects.create(group=group, prefix="ARO", title="Shared")
    r = _as(api, people["anna"]).post(E, {"title": "x"}, format="json")
    # the initials ARO are skipped when picked (taken by the lab book): ARS
    assert r.status_code == 201 and r.json()["code"].startswith("ARS-")


def test_technicians_have_no_lab_book(api, people):
    r = _as(api, people["tech"]).post(E, {"title": "x"}, format="json")
    assert r.status_code == 403


# --- codes ------------------------------------------------------------------------------------


def test_next_code_rules(api, people, group):
    nb = Notebook.objects.create(group=group, prefix="TST", title="T")

    def make(code, deleted=False):
        Experiment.objects.create(
            code=code,
            group=group,
            notebook=nb,
            owner=people["anna"],
            title=code,
            deleted_at=timezone.now() if deleted else None,
        )

    assert labbook.next_experiment_code(nb) == "TST-001"
    for c in ("TST-007", "TST-099", "TST-184b", "TST-2-1", "TSTX-500"):
        make(c)
    assert labbook.next_experiment_code(nb) == "TST-100"  # gaps are not refilled
    make("TST-999")
    assert labbook.next_experiment_code(nb) == "TST-1000"


def test_trashed_codes_stay_reserved(api, people, group):
    nb = Notebook.objects.create(group=group, prefix="TRS", title="T")
    for n, deleted in ((1, False), (2, False), (3, True), (5, True)):
        Experiment.objects.create(
            code=f"TRS-{n:03d}",
            group=group,
            notebook=nb,
            owner=people["anna"],
            deleted_at=timezone.now() if deleted else None,
        )
    assert labbook.next_experiment_code(nb) == "TRS-004"
    Experiment.objects.create(code="TRS-004", group=group, notebook=nb, owner=people["anna"])
    assert labbook.next_experiment_code(nb) == "TRS-006"
    Experiment.objects.filter(code="TRS-005").delete()
    assert labbook.next_experiment_code(nb) == "TRS-005"


def test_manual_code_rules(api, people, group):
    nb = Notebook.objects.create(group=group, prefix="TST", title="T")
    anna = _as(api, people["anna"])
    r = anna.post(E, {"notebook_code": "tst", "code": "TST-012"}, format="json")
    assert r.status_code == 403  # not her lab book
    pi = _as(api, people["pi"])
    r = pi.post(E, {"notebook_code": "TST", "code": "TST-012"}, format="json")
    assert r.status_code == 201 and r.json()["code"] == "TST-012"
    for bad in ("tst-013", "TST-13", "TST-013b", "ABS-013"):
        r = pi.post(E, {"notebook_code": "TST", "code": bad}, format="json")
        assert r.status_code == 400 and "at least three digits" in r.json()["detail"], bad
    r = pi.post(E, {"notebook_code": "TST", "code": "TST-012"}, format="json")
    assert r.status_code == 409
    assert pi.post(E, {"notebook_code": "TST"}, format="json").json()["code"] == "TST-013"
    r = pi.post(E, {"notebook_code": "NOPE"}, format="json")
    assert r.status_code == 400 and "create it first" in r.json()["detail"]
    # researchers cannot choose codes by hand, even in their own lab book
    anna = _as(api, people["anna"])
    _new(anna)
    r = anna.post(E, {"code": "ARO-050"}, format="json")
    assert r.status_code == 403
    assert nb.prefix == "TST"


# --- status, dates, drafts --------------------------------------------------------------------


def test_status_transitions_and_dates(api, people):
    anna = _as(api, people["anna"])
    exp = _new(anna, started_on="2026-10-01")
    assert _patch(anna, exp, status="closed").status_code == 400
    assert _patch(anna, exp, started_on="2026-10-05").json()["started_on"] == "2026-10-05"
    assert _patch(anna, exp, status="draft").status_code == 200  # no-op
    today = timezone.localdate().isoformat()
    started = _patch(anna, exp, status="in_progress").json()
    assert started["started_on"] == today and started["finished_on"] is None
    assert _patch(anna, exp, started_on="2026-10-07").status_code == 409
    assert _patch(anna, exp, started_on=today).status_code == 200
    done = _patch(anna, exp, status="completed").json()
    assert done["finished_on"] == today
    assert _patch(anna, exp, status="in_progress").json()["finished_on"] is None
    assert _patch(anna, exp, status="discarded").json()["finished_on"] == today
    r = _patch(anna, exp, status="draft")
    assert r.status_code == 409 and "fixed" in r.json()["detail"]


def test_outcome_and_product_outcomes(api, people):
    anna = _as(api, people["anna"])
    exp = _new(anna)
    assert _patch(anna, exp, outcome="worked").json()["outcome"] == "worked"
    assert _patch(anna, exp, outcome="maybe").status_code == 400
    assert _patch(anna, exp, outcome=None).json()["outcome"] is None
    p1 = api.post(
        "/api/reaction-components/",
        {"experiment": exp["id"], "role": "product", "name": "A", "yield_percent": 40},
        format="json",
    ).json()
    p2 = api.post(
        "/api/reaction-components/",
        {
            "experiment": exp["id"],
            "role": "product",
            "name": "B",
            "yield_percent": 75,
            "outcomes": [{"label": " ee ", "value": "92%"}],
        },
        format="json",
    ).json()
    assert p2["outcomes"] == [{"label": "ee", "value": "92%"}] and p1["yield_percent"] == 40
    bad = api.patch(
        f"/api/reaction-components/{p1['id']}/",
        {"outcomes": [{"label": "", "value": "x"}]},
        format="json",
    )
    assert bad.status_code == 400
    _patch(anna, exp, outcome="failed")
    listed = api.get(E, {"outcome": "failed"}).json()["results"]
    assert [e["id"] for e in listed] == [exp["id"]]
    item = listed[0]
    assert item["yield_percent"] == 75 and item["outcomes"] == [{"label": "ee", "value": "92%"}]
    assert api.get(E, {"outcome": "none"}).json()["count"] == 0
    assert api.get(E, {"outcome": "bad"}).status_code == 400


def test_a_draft_leaving_draft_takes_the_next_number(api, people):
    anna = _as(api, people["anna"])
    first, second, third = (_new(anna, title=f"E{i}") for i in range(3))
    assert _patch(anna, first, status="in_progress").json()["code"] == first["code"]
    started = _patch(anna, third, status="in_progress").json()
    assert started["code"] == second["code"]
    assert _code(anna, second) == third["code"]
    codes = [e["code"] for e in api.get(E, {"mine": "true", "sort": "code"}).json()["results"]]
    assert codes == sorted(codes, reverse=True)


def test_deleting_a_draft_moves_the_later_drafts_down(api, people):
    anna = _as(api, people["anna"])
    first, second, third, fourth = (_new(anna, title=f"Exp {n}") for n in range(1, 5))
    assert [first["code"], fourth["code"]] == ["ARO-001", "ARO-004"]
    assert _patch(anna, second, status="in_progress").status_code == 200
    assert _code(anna, second) == "ARO-001" and _code(anna, first) == "ARO-002"
    assert api.delete(f"{E}{first['id']}/draft/").status_code == 204
    assert api.get(f"{E}{first['id']}/").status_code == 404
    assert [_code(anna, e) for e in (second, third, fourth)] == ["ARO-001", "ARO-002", "ARO-003"]
    assert _new(anna)["code"] == "ARO-004"
    trace = ElnEvent.objects.get(action="deleted")
    assert trace.changes["codice"] == "ARO-002" and trace.changes["quaderno"] == "ARO"
    # only drafts, and only by who may edit them
    r = api.delete(f"{E}{second['id']}/draft/")
    assert r.status_code == 409 and "only a draft can be deleted" in r.json()["detail"]
    r = _as(api, people["sara"]).delete(f"{E}{third['id']}/draft/")
    assert r.status_code == 403


# --- signing ----------------------------------------------------------------------------------


def test_sign_only_when_finished_then_locked(api, people):
    anna = _as(api, people["anna"])
    exp = _new(anna, title="")
    r = _patch(anna, exp, signed=True)
    assert r.status_code == 409 and "Finish the experiment" in r.json()["detail"]
    detail = _patch(anna, exp, status="completed").json()
    assert detail["can_sign"] and detail["can_edit"]
    signed = _patch(anna, exp, signed=True).json()  # an untitled experiment can be signed
    assert signed["signed"] and signed["signed_by_name"] == "Anna Rossi"
    assert not signed["can_edit"] and not signed["can_sign"]
    assert len(signed["signatures"]) == 1  # the ChemELN ledger keeps a record
    assert _patch(anna, exp, signed=True).status_code == 200  # no-op for the editor
    r = _patch(anna, exp, signed=False)
    assert r.status_code == 409 and "cannot be undone" in r.json()["detail"]
    r = _patch(anna, exp, title="New")
    assert r.status_code == 409 and r.json()["detail"] == labbook.SIGNED_LOCKED
    assert _patch(anna, exp, signed=None).status_code == 400
    # sign together with the status in one PATCH
    other = _new(anna)
    r = _patch(anna, other, status="discarded", signed=True)
    assert r.status_code == 200 and r.json()["signed"]


def test_countersign_rules(api, people):
    anna = _as(api, people["anna"])
    exp = _new(anna, status="completed")
    # before signing: a student 403, the PI 409
    assert _patch(_as(api, people["sara"]), exp, counter_signed=True).status_code == 403
    r = _patch(_as(api, people["pi"]), exp, counter_signed=True)
    assert r.status_code == 409 and "already signed" in r.json()["detail"]
    assert _patch(_as(api, people["anna"]), exp, signed=True).status_code == 200
    # the author cannot countersign; a PhD colleague is not a professor
    assert _patch(_as(api, people["anna"]), exp, counter_signed=True).status_code == 403
    pi = _as(api, people["pi"])
    assert pi.get(f"{E}{exp['id']}/").json()["can_countersign"] is True
    done = _patch(pi, exp, counter_signed=True).json()
    assert done["counter_signed"] and done["counter_signed_by"] == "Paolo Bianchi"
    assert len(done["signatures"]) == 2
    assert _patch(pi, exp, counter_signed=False).status_code == 409
    # an outsider PI does not see it at all
    assert _patch(_as(api, people["out"]), exp, counter_signed=True).status_code == 404


def test_a_professor_who_signed_cannot_countersign(api, people):
    exp = _new(_as(api, people["anna"]), status="completed")
    pi = _as(api, people["pi"])
    assert _patch(pi, exp, signed=True).status_code == 200  # the PI may sign a member's
    r = _patch(pi, exp, counter_signed=True)
    assert r.status_code == 400 and "different person" in r.json()["detail"]
    assert _patch(_as(api, people["admin"]), exp, counter_signed=True).status_code == 200


# --- visibility and edit rights ----------------------------------------------------------------


def test_visibility_and_edit_rights(api, people):
    sara_exp = _new(_as(api, people["sara"]), title="Student work")
    for who, sees in (
        ("anna", True),
        ("pi", True),
        ("out", False),
        ("admin", True),
        ("tech", False),
    ):
        r = _as(api, people[who]).get(f"{E}{sara_exp['id']}/")
        assert (r.status_code == 200) is sees, who
    # a researcher cannot edit a student's experiment, the PI can (and is not the author)
    assert _patch(_as(api, people["anna"]), sara_exp, title="x").status_code == 403
    assert _patch(_as(api, people["anna"]), sara_exp).status_code == 403  # no-op: same rights
    r = _patch(_as(api, people["pi"]), sara_exp, title="Checked")
    assert r.status_code == 200 and r.json()["created_by_name"] == "Sara Verdi"
    anna_view = _as(api, people["anna"]).get(f"{E}{sara_exp['id']}/").json()
    assert anna_view["can_edit"] is False and anna_view["can_sign"] is False
    # anyone who sees it may duplicate it: the copy is theirs, in their lab book
    dup = _as(api, people["anna"]).post(f"{E}{sara_exp['id']}/duplicate/").json()
    assert dup["created_by_name"] == "Anna Rossi" and dup["code"] == "ARO-001"
    assert _as(api, people["out"]).post(f"{E}{sara_exp['id']}/duplicate/").status_code == 404


def test_writing_in_other_peoples_lab_books(api, people):
    sara_exp = _new(_as(api, people["sara"]))
    code = sara_exp["notebook_code"]
    r = _as(api, people["anna"]).post(E, {"notebook_code": code}, format="json")
    assert r.status_code == 403 and "own lab book" in r.json()["detail"]
    r = _as(api, people["pi"]).post(E, {"notebook_code": code.lower()}, format="json")
    assert r.status_code == 201 and r.json()["created_by_name"] == "Paolo Bianchi"
    # the student sees it but cannot edit it
    sara = _as(api, people["sara"])
    assert sara.get(f"{E}{r.json()['id']}/").json()["can_edit"] is False
    assert (
        _as(api, people["pi"])
        .get(f"/api/notebooks/{code}/next-code/")
        .json()["code"]
        .endswith("-003")
    )
    r = _as(api, people["out"]).get(f"/api/notebooks/{code}/next-code/")
    assert r.status_code == 403
    assert api.get("/api/notebooks/NOPE/next-code/").status_code == 404


# --- lab books --------------------------------------------------------------------------------


def test_shared_lab_books_and_flags(api, people):
    r = _as(api, people["anna"]).post("/api/notebooks/", {"code": "proj"}, format="json")
    assert r.status_code == 403
    pi = _as(api, people["pi"])
    r = pi.post("/api/notebooks/", {"code": " proj ", "name": ""}, format="json")
    assert r.status_code == 201, r.json()
    nb = r.json()
    assert nb["code"] == "PROJ" and nb["name"] == "Lab book PROJ" and nb["owner_user_id"] is None
    assert (
        nb["can_write"] and nb["can_manage"] and nb["can_archive"] and nb["experiment_count"] == 0
    )
    assert pi.post("/api/notebooks/", {"code": "PROJ"}, format="json").status_code == 409
    _new(_as(api, people["anna"]))
    people["sara"].initials = "SVE"
    people["sara"].save()
    r = _as(api, people["pi"]).post("/api/notebooks/", {"code": "sve"}, format="json")
    assert r.status_code == 409 and "initials" in r.json()["detail"]
    # PIs list the shared one even empty; the researcher does not
    codes = [n["code"] for n in _as(api, people["pi"]).get("/api/notebooks/").json()["results"]]
    assert "PROJ" in codes and "ARO" in codes
    codes = [n["code"] for n in _as(api, people["anna"]).get("/api/notebooks/").json()["results"]]
    assert "PROJ" not in codes and "ARO" in codes


def test_rename_archive_delete(api, people):
    sara_exp = _new(_as(api, people["sara"]))
    code = sara_exp["notebook_code"]
    sara = _as(api, people["sara"])
    assert (
        sara.patch(f"/api/notebooks/{code}/", {"archived": True}, format="json").status_code == 403
    )
    assert sara.patch(f"/api/notebooks/{code}/", {"name": "Mine"}, format="json").status_code == 200
    anna = _as(api, people["anna"])
    listed = {n["code"]: n for n in anna.get("/api/notebooks/").json()["results"]}
    assert listed[code]["can_archive"] and not listed[code]["can_manage"]
    assert (
        anna.patch(f"/api/notebooks/{code}/", {"archived": True}, format="json").status_code == 200
    )
    assert anna.patch(f"/api/notebooks/{code}/", {"name": "X"}, format="json").status_code == 403
    # archived: no new experiments, next-code refused, existing ones still editable
    sara = _as(api, people["sara"])
    r = sara.post(E, {"title": "more"}, format="json")
    assert r.status_code == 409 and "archived" in r.json()["detail"]
    assert sara.get("/api/eln/next-code/").status_code == 409
    assert _patch(sara, sara_exp, title="Still editable").status_code == 200
    pi_exp = _new(_as(api, people["pi"]))
    r = _as(api, people["anna"]).patch(
        f"/api/notebooks/{pi_exp['notebook_code']}/", {"archived": True}, format="json"
    )
    assert r.status_code == 403 and "above yours" in r.json()["detail"]
    pi = _as(api, people["pi"])
    assert (
        pi.patch(f"/api/notebooks/{code}/", {"archived": False}, format="json").status_code == 200
    )
    # delete: only an empty lab book
    r = pi.delete(f"/api/notebooks/{code}/")
    assert r.status_code == 409 and "still has 1 experiment (trash" in r.json()["detail"]
    pi.post("/api/notebooks/", {"code": "EMPTY"}, format="json")
    assert pi.delete("/api/notebooks/empty/").status_code == 204


def test_deactivating_a_user_archives_their_lab_books(api, people):
    _new(_as(api, people["sara"]))
    people["sara"].is_active = False
    people["sara"].save()
    assert Notebook.objects.get(owner=people["sara"]).archived


# --- trash ------------------------------------------------------------------------------------


def test_trash_restore_delete(api, people):
    anna = _as(api, people["anna"])
    exp = _new(anna)
    before = Experiment.objects.get(pk=exp["id"]).updated_at
    assert anna.post(f"{E}{exp['id']}/trash/").status_code == 403  # admins only
    admin = _as(api, people["admin"])
    r = admin.post(f"{E}{exp['id']}/trash/")
    assert r.status_code == 200 and r.json()["deleted_at"]
    assert Experiment.objects.get(pk=exp["id"]).updated_at == before
    assert admin.post(f"{E}{exp['id']}/trash/").status_code == 409
    assert _patch(admin, exp, title="x").status_code == 409
    anna = _as(api, people["anna"])
    assert anna.get(f"{E}{exp['id']}/").status_code == 404  # even for the author
    assert anna.get(E).json()["count"] == 0
    trash = _as(api, people["admin"]).get("/api/eln/trash/").json()
    assert [i["id"] for i in trash["items"]] == [exp["id"]]
    admin = _as(api, people["admin"])
    assert admin.post(f"{E}{exp['id']}/restore/").status_code == 200
    assert admin.post(f"{E}{exp['id']}/restore/").status_code == 409
    r = admin.delete(f"{E}{exp['id']}/")
    assert r.status_code == 409 and "move" in r.json()["detail"]
    admin.post(f"{E}{exp['id']}/trash/")
    assert admin.delete(f"{E}{exp['id']}/").status_code == 204
    assert admin.get("/api/eln/trash/").json()["deleted"][0]["code"] == exp["code"]
    # started experiments are not trashed
    started = _new(_as(api, people["anna"]), status="in_progress")
    r = _as(api, people["admin"]).post(f"{E}{started['id']}/trash/")
    assert r.status_code == 409 and "only a draft" in r.json()["detail"]


# --- copies, templates, screening -------------------------------------------------------------


def test_duplicate_rules(api, people):
    anna = _as(api, people["anna"])
    exp = _new(anna, title="Suzuki", procedure="Mix", notes="secret", reference="Ref")
    _patch(anna, exp, outcome="worked", status="completed", short_note="ok", is_final=True)
    api.post(
        "/api/reaction-components/",
        {"experiment": exp["id"], "role": "product", "name": "P", "yield_percent": 50},
        format="json",
    )
    dup = api.post(f"{E}{exp['id']}/duplicate/").json()
    assert dup["title"] == "Suzuki (copy)" and dup["status"] == "draft"
    assert dup["procedure"] == "<p>Mix</p>" and dup["reference"] == "<p>Ref</p>"
    assert dup["notes"] == "" and dup["outcome"] is None and not dup["is_final"]
    assert dup["short_note"] == "" and dup["started_on"] == timezone.localdate().isoformat()
    assert dup["components"][0]["yield_percent"] is None
    long = _new(anna, title="x" * 300)
    assert len(api.post(f"{E}{long['id']}/duplicate/").json()["title"]) == 300
    scr = api.post(f"{E}{exp['id']}/duplicate-as-screening/")
    assert scr.status_code == 201
    s = scr.json()
    assert s["kind"] == "screening" and s["notes"] == "<p>secret</p>"
    assert s["screening_columns"] == ["Solvent", "Temperature (°C)", "Time"]
    assert [(v["letter"], v["code"]) for v in s["variants"]] == [("A", s["code"] + "A")]
    r = api.post(f"{E}{s['id']}/duplicate-as-screening/")
    assert r.status_code == 400 and "already a screening" in r.json()["detail"]
    again = api.post(f"{E}{s['id']}/duplicate/").json()
    assert again["kind"] == "screening" and [v["letter"] for v in again["variants"]] == ["A"]
    new = api.post("/api/eln/screenings/").json()
    assert new["kind"] == "screening" and new["status"] == "draft"


def test_templates(api, people):
    anna = _as(api, people["anna"])
    exp = _new(anna, title="Suzuki", procedure="Mix", experiment_type="Coupling")
    api.post(
        "/api/reaction-components/",
        {"experiment": exp["id"], "role": "reactant", "name": "PhBr", "smiles": "Brc1ccccc1"},
        format="json",
    )
    r = api.post(f"{E}{exp['id']}/template/", {"name": "  Suzuki std "}, format="json")
    assert r.status_code == 201, r.json()
    tpl = r.json()
    assert tpl["name"] == "Suzuki std" and tpl["component_names"] == ["PhBr"]
    assert tpl["source_experiment_code"] == exp["code"] and tpl["can_delete"]
    made = api.post(f"/api/experiment-templates/{tpl['id']}/experiments/")
    assert made.status_code == 201
    m = made.json()
    assert m["title"] == "Suzuki std" and m["experiment_type"] == "Coupling"
    assert [c["name"] for c in m["components"]] == ["PhBr"] and m["status"] == "draft"
    # the group sees it; the student may not delete it, the PI may
    sara = _as(api, people["sara"])
    assert any(
        t["id"] == tpl["id"] for t in sara.get("/api/experiment-templates/").json()["results"]
    )
    assert sara.delete(f"/api/experiment-templates/{tpl['id']}/").status_code == 403
    out = _as(api, people["out"])
    assert out.get(f"/api/experiment-templates/{tpl['id']}/").status_code == 404
    assert (
        _as(api, people["pi"]).delete(f"/api/experiment-templates/{tpl['id']}/").status_code == 204
    )


# --- quick note and text conflicts ------------------------------------------------------------


def test_quick_note_stamp_and_rules(api, people):
    stamp = labbook.quick_note_stamp(datetime.datetime(2026, 11, 11, 13, 5, tzinfo=datetime.UTC))
    assert stamp == "11 Nov 2026, 14:05"
    anna = _as(api, people["anna"])
    exp = _new(anna, notes="<p>Before</p>")
    r = api.post(f"{E}{exp['id']}/quick-note/", {"text": "a <b>\nb"}, format="json")
    assert r.status_code == 200
    notes = r.json()["notes"]
    assert notes.startswith("<p>Before</p><p><strong>") and notes.endswith(" a &lt;b&gt;<br>b</p>")
    r = api.post(f"{E}{exp['id']}/quick-note/", {"text": "x", "field": "procedure"}, format="json")
    assert r.json()["procedure"].startswith("<p><strong>")
    assert api.post(f"{E}{exp['id']}/quick-note/", {"text": "  "}, format="json").status_code == 400
    r = api.post(f"{E}{exp['id']}/quick-note/", {"text": "x", "field": "title"}, format="json")
    assert r.status_code == 400
    r = _as(api, people["sara"]).post(f"{E}{exp['id']}/quick-note/", {"text": "x"}, format="json")
    assert r.status_code == 403


def test_text_conflicts(api, people):
    assert labbook.text_fingerprint(None) == "0-811c9dc5"
    assert labbook.text_fingerprint("a") == "1-e40c292c"
    assert labbook.text_fingerprint("<p>µ</p>") == "9-6d8f0f1f"
    anna = _as(api, people["anna"])
    exp = _new(anna, notes="<p>one</p>")
    base = labbook.text_fingerprint("<p>one</p>")
    url = f"{E}{exp['id']}/"
    r = api.patch(url, {"notes": "<p>two</p>"}, format="json", HTTP_X_TEXT_BASE=f"notes={base}")
    assert r.status_code == 200
    # a quick note arrived meanwhile: the page that loaded "two" is refused
    api.post(f"{url}quick-note/", {"text": "from the phone"}, format="json")
    two = labbook.text_fingerprint("<p>two</p>")
    r = api.patch(url, {"notes": "<p>three</p>"}, format="json", HTTP_X_TEXT_BASE=f"notes={two}")
    assert r.status_code == 409 and "changed elsewhere" in r.json()["detail"]
    # a base for a field not sent is ignored; without the header, last write wins
    r = api.patch(url, {"title": "T"}, format="json", HTTP_X_TEXT_BASE=f"notes={two}")
    assert r.status_code == 200
    assert api.patch(url, {"notes": "<p>three</p>"}, format="json").status_code == 200
    # the signed lock comes first
    _patch(anna, exp, status="completed", signed=True)
    r = api.patch(url, {"notes": "x"}, format="json", HTTP_X_TEXT_BASE=f"notes={two}")
    assert r.status_code == 409 and r.json()["detail"] == labbook.SIGNED_LOCKED


def test_rich_text_is_sanitised(api, people):
    anna = _as(api, people["anna"])
    exp = _new(
        anna,
        procedure='<p onclick="x">Hi<script>alert(1)</script> <a href="javascript:x">l</a></p>',
    )
    assert exp["procedure"] == "<p>Hi l</p>"
    assert _patch(anna, exp, procedure="line1\nline2\n\npara").json()["procedure"] == (
        "<p>line1<br>line2</p><p>para</p>"
    )


@pytest.mark.parametrize(
    "key, kept",
    [
        ("c12", True),
        ("s4", True),
        ("kt5", True),
        ("c3f2b0f9e-8f1a-4c41-9a57-0f6b7b0d2a11", True),
        ("s3f2b0f9e-8f1a-4c41-9a57-0f6b7b0d2a11", True),
        ("k3f2b0f9e-8f1a-4c41-9a57-0f6b7b0d2a11", True),
        ("kt3f2b0f9e-8f1a-4c41-9a57-0f6b7b0d2a11", True),
        ("kd3f2b0f9e-8f1a-4c41-9a57-0f6b7b0d2a11", True),
        ("x3f2b0f9e-8f1a-4c41-9a57-0f6b7b0d2a11", False),
        ("c3f2b0f9e-8f1a", False),
        ("c12 x", False),
    ],
)
def test_reagent_links_keep_numeric_and_uuid_keys(key, kept):
    from apps.eln.rich_text import clean_rich_text

    out = clean_rich_text(f'<p>Add <span data-reagent="{key}">THF (5 mL)</span>.</p>')
    if kept:
        assert out == f'<p>Add <span data-reagent="{key}">THF (5 mL)</span>.</p>'
    else:
        assert out == "<p>Add THF (5 mL).</p>"


# --- product codes ----------------------------------------------------------------------------


def test_product_codes(api, people):
    anna = _as(api, people["anna"])
    exp = _new(anna)

    def product(name):
        return api.post(
            "/api/reaction-components/",
            {"experiment": exp["id"], "role": "product", "name": name},
            format="json",
        ).json()

    p1, p2, p3 = product("A"), product("B"), product("C")
    r1 = api.post("/api/synthesis-codes/", {"component": p1["id"]}, format="json").json()
    assert r1["code"] == f"{exp['code']}-1" and r1["sequence"] == 1
    assert (
        api.post("/api/synthesis-codes/", {"component": p1["id"]}, format="json").status_code == 409
    )
    r2 = api.post("/api/synthesis-codes/", {"component": p2["id"]}, format="json").json()
    r = api.patch(f"/api/synthesis-codes/{r2['id']}/", {"code": "bad code"}, format="json")
    assert r.status_code == 400
    r = api.patch(f"/api/synthesis-codes/{r2['id']}/", {"code": r1["code"].lower()}, format="json")
    assert r.status_code == 409
    api.delete(f"/api/reaction-components/{p2['id']}/")  # the code stays with the experiment
    r3 = api.post("/api/synthesis-codes/", {"component": p3["id"]}, format="json").json()
    assert r3["code"] == f"{exp['code']}-3"
    listed = api.get("/api/synthesis-codes/", {"experiment": exp["id"]}).json()
    assert [c["sequence"] for c in listed] == [1, 2, 3]
    detail = api.get(f"{E}{exp['id']}/").json()
    coded = {c["name"]: c["synthesis_code"] for c in detail["components"]}
    assert coded["A"]["code"] == r1["code"]
    reactant = api.post(
        "/api/reaction-components/",
        {"experiment": exp["id"], "role": "reactant", "name": "R"},
        format="json",
    ).json()
    r = api.post("/api/synthesis-codes/", {"component": reactant["id"]}, format="json")
    assert r.status_code == 400
    # a duplicate copies no code; an experiment with codes is not renumbered
    dup = api.post(f"{E}{exp['id']}/duplicate/").json()
    assert all(c["synthesis_code"] is None for c in dup["components"])
    assert (
        _as(api, people["out"]).get("/api/synthesis-codes/", {"experiment": exp["id"]}).status_code
        == 404
    )


# --- pathway, lists ---------------------------------------------------------------------------


def test_pathway(api, people):
    anna = _as(api, people["anna"])
    first = _new(anna, title="Step 1")
    api.post(
        "/api/reaction-components/",
        {"experiment": first["id"], "role": "product", "name": "Int", "smiles": "CCO"},
        format="json",
    )
    nxt = api.post(f"{E}{first['id']}/next-step/").json()
    assert nxt["previous_step"]["code"] == first["code"] and nxt["title"] == ""
    assert [c["name"] for c in nxt["components"]] == ["Int"]
    assert nxt["components"][0]["role"] == "reactant" and nxt["components"][0]["is_limiting"]
    assert api.get(f"{E}{first['id']}/").json()["next_steps"][0]["code"] == nxt["code"]
    steps = api.get(f"{E}{nxt['id']}/pathway/").json()["steps"]
    assert [(s["code"], s["depth"]) for s in steps] == [(first["code"], 0), (nxt["code"], 1)]
    r = api.put(f"{E}{first['id']}/previous/", {"code": nxt["code"]}, format="json")
    assert r.status_code == 409 and "cannot be its previous step" in r.json()["detail"]
    r = api.put(f"{E}{nxt['id']}/previous/", {"code": "NOPE-001"}, format="json")
    assert r.status_code == 400
    r = api.put(f"{E}{nxt['id']}/previous/", {"code": None}, format="json")
    assert r.json()["previous_step"] is None
    assert _as(api, people["out"]).post(f"{E}{first['id']}/next-step/").status_code == 404


def test_lists_groups_values_products_and_export(api, people, group):
    from apps.eln.models import Project

    alpha = Project.objects.create(group=group, name="Alpha")
    anna = _as(api, people["anna"])
    a = _new(anna, title="A", project=str(alpha.id), experiment_type="Coupling")
    _new(anna, title="B", project=str(alpha.id), experiment_type="")
    _new(anna, title="C")
    api.post(
        "/api/reaction-components/",
        {"experiment": a["id"], "role": "product", "name": "Biaryl"},
        format="json",
    )
    groups = api.get("/api/eln/experiment-groups/", {"by": "project"}).json()
    assert [(g["value"], g["label"], g["count"]) for g in groups] == [
        (str(alpha.id), "Alpha", 2),
        (None, None, 1),
    ]
    assert groups[0]["research_groups"] == ["Synthesis Lab"]
    assert api.get("/api/eln/experiment-groups/", {"by": "x"}).status_code == 400
    vals = api.get("/api/eln/experiment-values/").json()
    assert vals["types"] == ["Coupling"] and "Alpha" in vals["projects"]
    assert api.get(E, {"type_is": ""}).json()["count"] == 2
    assert api.get(E, {"project_is": str(alpha.id)}).json()["count"] == 2
    assert api.get(E, {"project_is": ""}).json()["count"] == 1
    assert api.get(E, {"project": "none"}).json()["count"] == 1
    assert api.get(E, {"project_is": "Alpha"}).status_code == 400  # an id, not a name
    hits = api.get("/api/eln/products/", {"q": "biar"}).json()
    assert [h["experiment_code"] for h in hits] == [a["code"]]
    assert _as(api, people["out"]).get("/api/eln/products/", {"q": "biar"}).json() == []
    sara = _as(api, people["sara"])
    assert sara.get(f"{E}export.xlsx/", {"ids": a["id"]}).status_code == 403  # students
    anna = _as(api, people["anna"])
    r = anna.get(f"{E}export.xlsx/", {"ids": a["id"]})
    assert r.status_code == 200 and r.content[:2] == b"PK"
    assert anna.get(f"{E}export.xlsx/").status_code == 400
    # people filter: the PI's students
    _new(_as(api, people["sara"]), title="S")
    pi = _as(api, people["pi"])
    titles = [e["title"] for e in pi.get(E, {"people": "students"}).json()["results"]]
    assert titles == ["S"]
    assert pi.get(E, {"people": "nobody"}).status_code == 400
