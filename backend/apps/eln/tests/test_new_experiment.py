"""'New experiment' opens the page at once: nothing is needed (it goes to your personal lab book
as a draft); a template can be applied on the page while the entry is still empty."""

import pytest

from apps.eln.models import ExperimentTemplate

pytestmark = pytest.mark.django_db


@pytest.fixture
def chemist(api, make_user, member_of):
    u = make_user("chem@example.org", initials="CH")
    member_of(u)
    api.force_authenticate(u)
    return u


def test_nothing_is_needed(api, chemist, group):
    res = api.post("/api/experiments/", {}, format="json")
    assert res.status_code == 201, res.json()
    e = res.json()
    assert e["title"] == "" and e["kind"] == "synthesis" and e["status"] == "draft"
    assert e["code"] == "CH-001" and e["notebook_code"] == "CH"  # the personal lab book
    res = api.patch(f"/api/experiments/{e['id']}/", {"title": "Ester"}, format="json")
    assert res.json()["title"] == "Ester"


def test_template_fills_an_empty_entry_only(api, chemist, group):
    tpl = ExperimentTemplate.objects.create(
        group=group,
        name="Fischer esterification",
        kind="synthesis",
        procedure="Reflux in EtOH with H2SO4.",
        components=[
            {"role": "reactant", "name": "benzoic acid", "smiles": "OC(=O)c1ccccc1"},
            {"role": "solvent", "name": "ethanol", "smiles": "CCO"},
        ],
    )
    e = api.post("/api/experiments/", {"group": str(group.id)}, format="json").json()
    url = f"/api/experiments/{e['id']}/apply-template/"
    res = api.post(url, {"template": str(tpl.id)}, format="json")
    assert res.status_code == 200, res.json()
    full = res.json()
    assert full["title"] == "Fischer esterification"
    assert full["procedure"].startswith("Reflux")
    assert [c["name"] for c in full["components"]] == ["benzoic acid", "ethanol"]
    assert api.post(url, {"template": str(tpl.id)}, format="json").status_code == 400


def test_same_number_at_the_same_moment_takes_the_next_one(chemist, group, monkeypatch):
    """Two entries created at once used to get the same code and fail with a server error."""
    from apps.eln import models

    Experiment = models.Experiment
    first = Experiment.objects.create(group=group, owner=chemist, title="")
    calls = []
    real = models.next_code_for_prefix

    def stale(*a, **kw):  # the first try sees the table as it was before `first`
        calls.append(1)
        return first.code if len(calls) == 1 else real(*a, **kw)

    monkeypatch.setattr(models, "next_code_for_prefix", stale)
    second = Experiment.objects.create(group=group, owner=chemist, title="")
    assert second.code != first.code and len(calls) == 2


def test_only_drafts_of_your_own_are_deleted(api, chemist, group, make_user):
    """The bulk "Delete the selected drafts" of the lab book deletes each draft (abspace rule):
    the later drafts move down a number; started experiments keep their code."""

    def new():
        return api.post("/api/experiments/", {}, format="json").json()

    a, b, done = new(), new(), new()
    for status in ("in_progress", "completed"):
        api.patch(f"/api/experiments/{done['id']}/", {"status": status}, format="json")
    assert api.delete(f"/api/experiments/{done['id']}/draft/").status_code == 409

    def code(e):
        return api.get(f"/api/experiments/{e['id']}/").json()["code"]

    # started first, it took the first number; the drafts moved up
    assert (code(done), code(a), code(b)) == ("CH-001", "CH-002", "CH-003")
    assert api.delete(f"/api/experiments/{a['id']}/draft/").status_code == 204
    assert api.get(f"/api/experiments/{a['id']}/").status_code == 404
    assert (code(done), code(b)) == ("CH-001", "CH-002")
    api.force_authenticate(make_user("other@example.org"))
    assert api.delete(f"/api/experiments/{b['id']}/draft/").status_code in (403, 404)
