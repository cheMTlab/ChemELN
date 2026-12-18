"""The project's sections: time line (close, sign and archive), compounds drawn by hand with
numbers and scopes, literature from a DOI or a link, submission and revisions
(docs/project-organizer.md). World: project A with a PostDoc and a supervised student."""

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.projects import doi
from apps.projects.models import ProjectCompound, ProjectProfile

pytestmark = pytest.mark.django_db

P = "/api/organizer/projects/"
C = "/api/organizer/compounds/"


def _as(api, world, who):
    api.force_authenticate(world["people"][who])


# --- time line ---------------------------------------------------------------------------------
def test_close_reopen_sign_and_unseal(api, world):
    a = world["a"]
    _as(api, world, "postdoc")
    body = api.get(f"{P}{a.id}/").json()
    assert body["timeline"]["started_on"] == a.created_at.date().isoformat()
    assert body["timeline"]["can_close"] is False
    assert api.post(f"{P}{a.id}/close/").status_code == 403  # PI or administrator only
    _as(api, world, "pi")
    assert api.post(f"{P}{a.id}/sign/").status_code == 400  # close first
    res = api.post(f"{P}{a.id}/close/", {"closed_on": "2026-12-01"}, format="json")
    assert res.status_code == 200 and res.json()["status"] == "completed"
    t = res.json()["timeline"]
    assert t["closed_on"] == "2026-12-01" and t["closed_percent"] is not None
    # closed, still editable
    _as(api, world, "postdoc")
    assert (
        api.post("/api/organizer/tasks/", {"project": str(a.id), "title": "Write"}).status_code
        == 201
    )
    _as(api, world, "pi")
    assert api.post(f"{P}{a.id}/reopen/").json()["status"] == "active"
    api.post(f"{P}{a.id}/close/")
    res = api.post(f"{P}{a.id}/sign/")
    assert res.status_code == 200 and res.json()["status"] == "archived"
    assert res.json()["my_access"] == "read" and res.json()["timeline"]["sealed"]
    # signed: nobody writes, not even the PI
    for who in ("pi", "postdoc"):
        _as(api, world, who)
        assert (
            api.post("/api/organizer/tasks/", {"project": str(a.id), "title": "x"}).status_code
            == 403
        )
        res = api.post(C, {"project": str(a.id), "smiles": "CCO"}, format="json")
        assert res.status_code == 403
        res = api.post("/api/organizer/ideas/", {"project": str(a.id), "title": "x"})
        assert res.status_code == 400
    assert api.post(f"{P}{a.id}/reopen/").status_code == 403
    _as(api, world, "pi")
    assert api.patch(f"/api/projects/{a.id}/", {"name": "B2"}, format="json").status_code == 403
    assert api.post(f"{P}{a.id}/unseal/").status_code == 403
    _as(api, world, "admin")
    res = api.post(f"{P}{a.id}/unseal/")
    assert res.status_code == 200 and res.json()["status"] == "completed"
    assert not ProjectProfile.objects.get(project=a).is_sealed


# --- compounds ---------------------------------------------------------------------------------
def test_drawn_compounds_numbers_scopes_and_filters(api, world):
    a = world["a"]
    _as(api, world, "postdoc")
    scope = api.post(
        "/api/organizer/scope-sets/", {"project": str(a.id), "name": "Aryl bromides"}
    ).json()
    other = api.post(
        "/api/organizer/scope-sets/", {"project": str(a.id), "name": "Late stage"}
    ).json()
    res = api.post(
        C,
        {
            "project": str(a.id),
            "smiles": "Brc1ccccc1",
            "role": "substrate",
            "scope_sets": [scope["id"]],
        },
        format="json",
    )
    assert res.status_code == 201, res.json()
    assert res.json()["number"] == "1" and res.json()["scope_set_names"] == ["Aryl bromides"]
    # the next number, unless one is given; numbers stay editable
    two = api.post(C, {"project": str(a.id), "smiles": "c1ccccc1O"}, format="json").json()
    assert two["number"] == "2" and two["role"] == "target"
    mine = api.post(
        C, {"project": str(a.id), "smiles": "c1ccccc1N", "number": "3a"}, format="json"
    ).json()
    assert mine["number"] == "3a"
    assert api.patch(f"{C}{two['id']}/", {"number": "2b"}, format="json").json()["number"] == "2b"
    # a compound is in as many scopes as needed
    res = api.patch(f"{C}{two['id']}/", {"scope_sets": [scope["id"], other["id"]]}, format="json")
    assert sorted(res.json()["scope_set_names"]) == ["Aryl bromides", "Late stage"]
    # the same structure twice is refused; an unreadable one too
    assert (
        api.post(C, {"project": str(a.id), "smiles": "c1ccccc1Br"}, format="json").status_code
        == 400
    )
    assert api.post(C, {"project": str(a.id), "smiles": "C1CC"}, format="json").status_code == 400
    # filters
    q = f"{C}?project={a.id}"
    assert [x["number"] for x in api.get(f"{q}&role=substrate").json()] == ["1"]
    assert {x["number"] for x in api.get(f"{q}&scope_set={scope['id']}").json()} == {"1", "2b"}
    assert [x["number"] for x in api.get(f"{q}&scope_set=none").json()] == ["3a"]
    assert len(api.get(f"{q}&data=incomplete").json()) == 3
    # a scope of another project is refused
    b_scope = api.post("/api/organizer/scope-sets/", {"project": str(world["b"].id), "name": "x"})
    res = api.patch(f"{C}{two['id']}/", {"scope_sets": [b_scope.json()["id"]]}, format="json")
    assert res.status_code == 400
    # readers see, do not add
    _as(api, world, "phd")
    assert len(api.get(q).json()) == 3
    assert api.post(C, {"project": str(a.id), "smiles": "CCO"}, format="json").status_code == 403
    assert ProjectCompound.objects.filter(project=a).count() == 3


# --- literature --------------------------------------------------------------------------------
@pytest.mark.parametrize(
    "text,expected",
    [
        ("10.1021/jacs.9b13069", ("10.1021/jacs.9b13069", "")),
        ("doi: 10.1021/acs.orglett.1c00001.", ("10.1021/acs.orglett.1c00001", "")),
        ("https://doi.org/10.1002/anie.202012345", ("10.1002/anie.202012345", "")),
        (
            "https://pubs.acs.org/doi/full/10.1021/jacs.9b13069",
            ("10.1021/jacs.9b13069", "https://pubs.acs.org/doi/full/10.1021/jacs.9b13069"),
        ),
        (
            "https://www.nature.com/articles/s41586-020-2142-y",
            ("10.1038/s41586-020-2142-y", "https://www.nature.com/articles/s41586-020-2142-y"),
        ),
        ("https://example.org/paper/42", ("", "https://example.org/paper/42")),
    ],
)
def test_split_reference(text, expected):
    assert doi.split_reference(text) == expected


def test_split_reference_refuses_other_text():
    with pytest.raises(ValueError):
        doi.split_reference("a nice paper")


def test_citation_tags_of_a_page():
    page = """<html><head>
    <meta name="citation_title" content="Ni-catalysed coupling &amp; more">
    <meta name="citation_author" content="Rossi, Anna B.">
    <meta name="citation_author" content="Jean-Luc Martin">
    <meta name="citation_journal_title" content="Organic Letters">
    <meta name="citation_publication_date" content="2024/05/02">
    </head></html>"""
    out = doi.parse_page(doi.citation_tags(page), "https://example.org/x")
    assert out["title"] == "Ni-catalysed coupling & more"
    assert out["authors"] == "A. B. Rossi, J.-L. Martin"
    assert out["journal"] == "Organic Letters" and out["year"] == 2024 and out["doi"] == ""


def test_private_addresses_are_never_opened():
    assert not doi._public("localhost")
    assert not doi._public("127.0.0.1")
    assert not doi._public("10.1.2.3")


def test_papers_from_a_reference_marked_and_annotated(api, world, settings, monkeypatch):
    from apps.chemistry import pubchem

    monkeypatch.setattr(
        pubchem,
        "fetch_json",
        lambda url, data=None: {
            "message": {
                "title": ["A paper"],
                "container-title": ["Org. Lett."],
                "issued": {"date-parts": [[2022]]},
            }
        },
    )
    settings.CHEMTLAB = {**settings.CHEMTLAB, "ALLOW_EXTERNAL_LOOKUPS": True}
    _as(api, world, "postdoc")
    url = "/api/organizer/papers/"
    res = api.post(
        url, {"project": str(world["a"].id), "ref": "https://pubs.acs.org/doi/10.1021/ol.1"}
    )
    assert res.status_code == 201, res.json()
    paper = res.json()
    assert paper["doi"] == "10.1021/ol.1" and paper["title"] == "A paper" and paper["year"] == 2022
    again = api.post(url, {"project": str(world["a"].id), "ref": "doi:10.1021/OL.1"})
    assert again.status_code == 400  # already in the list
    assert api.post(url, {"project": str(world["a"].id), "ref": "hello"}).status_code == 400
    res = api.patch(f"{url}{paper['id']}/", {"important": True, "notes": "the Ni conditions"})
    assert res.json()["important"] is True and res.json()["notes"] == "the Ni conditions"


# --- submission --------------------------------------------------------------------------------
def test_submission_and_rounds_of_revision(api, world):
    a = world["a"]
    _as(api, world, "postdoc")
    rounds = api.get(f"/api/organizer/submission-rounds/?project={a.id}").json()
    assert [(r["number"], r["title"]) for r in rounds] == [(0, "Submission")]
    first = api.post(
        "/api/organizer/submission-rounds/", {"project": str(a.id)}, format="json"
    ).json()
    assert first["number"] == 1 and first["title"] == "First round of revision"
    up = api.post(
        "/api/organizer/submission-documents/",
        {"round": first["id"], "kind": "reviews", "file": SimpleUploadedFile("rev.txt", b"R1")},
        format="multipart",
    )
    assert up.status_code == 201, up.json()
    doc = up.json()
    res = api.get(f"/api/organizer/submission-documents/{doc['id']}/download/")
    assert res.status_code == 200 and b"".join(res.streaming_content) == b"R1"
    # a round with documents, or the submission itself, is not deleted
    assert api.delete(f"/api/organizer/submission-rounds/{first['id']}/").status_code == 400
    assert api.delete(f"/api/organizer/submission-rounds/{rounds[0]['id']}/").status_code == 400
    # readers download, do not upload
    _as(api, world, "phd")
    assert api.get(f"/api/organizer/submission-documents/{doc['id']}/download/").status_code == 200
    up = api.post(
        "/api/organizer/submission-documents/",
        {"round": first["id"], "kind": "main", "file": SimpleUploadedFile("m.txt", b"M")},
        format="multipart",
    )
    assert up.status_code == 403
    _as(api, world, "outsider")
    assert api.get(f"/api/organizer/submission-documents/{doc['id']}/download/").status_code == 404
