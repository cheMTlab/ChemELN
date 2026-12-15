"""'New experiment' opens the page at once: only the group is needed; a template can be applied
on the page while the entry is still empty."""

import pytest

from apps.eln.models import ExperimentTemplate

pytestmark = pytest.mark.django_db


@pytest.fixture
def chemist(api, make_user, member_of):
    u = make_user("chem@example.org", initials="CH")
    member_of(u)
    api.force_authenticate(u)
    return u


def test_group_is_all_it_takes(api, chemist, group):
    res = api.post("/api/experiments/", {"group": str(group.id)}, format="json")
    assert res.status_code == 201, res.json()
    e = res.json()
    assert e["title"] == "" and e["kind"] == "synthesis" and e["code"]
    assert api.post("/api/experiments/", {}, format="json").status_code == 400  # no group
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
    real = models.next_code

    def stale(*a, **kw):  # the first try sees the table as it was before `first`
        calls.append(1)
        return first.code if len(calls) == 1 else real(*a, **kw)

    monkeypatch.setattr(models, "next_code", stale)
    second = Experiment.objects.create(group=group, owner=chemist, title="")
    assert second.code != first.code and len(calls) == 2


def test_only_planned_experiments_of_your_own_are_deleted(api, chemist, group, make_user):
    def new(**extra):
        return api.post(
            "/api/experiments/", {"group": str(group.id), **extra}, format="json"
        ).json()

    a, b, done = new(), new(), new(status="completed")
    res = api.post(
        "/api/experiments/bulk-delete/", {"ids": [a["id"], b["id"], done["id"]]}, format="json"
    )
    assert res.status_code == 200
    assert sorted(res.json()["deleted"]) == sorted([a["code"], b["code"]])
    assert [s["code"] for s in res.json()["skipped"]] == [done["code"]]
    assert api.delete(f"/api/experiments/{done['id']}/").status_code == 400
    assert api.get(f"/api/experiments/{a['id']}/").status_code == 404
