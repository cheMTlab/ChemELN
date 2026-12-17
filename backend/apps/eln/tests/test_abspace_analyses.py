"""Analysis blocks edited on the page (ported from abspace tests/backend/eln/test_analyses.py):
added with "+", changed field by field, linked to a product of the same experiment, removed; the
signature lock, the author's rights, duplicates (not copied). abspace 422 = 400 here."""

import pytest

from apps.eln.models import AnalyticalData

pytestmark = pytest.mark.django_db
E = "/api/experiments/"


@pytest.fixture
def anna(api, make_user, member_of):
    u = make_user("anna.rossi@example.org", first_name="Anna", last_name="Rossi")
    member_of(u, "phd")
    api.force_authenticate(u)
    return u


@pytest.fixture
def experiment(api, anna):
    res = api.post(
        E,
        {
            "title": "Suzuki",
            "components": [
                {"role": "reactant", "name": "Bromobenzene", "is_substrate": True},
                {"role": "product", "name": "Biphenyl"},
                {"role": "product", "name": "Terphenyl"},
            ],
            "analyses": [
                {
                    "name": "ABS-004-grezzo",
                    "document_type": "NMR",
                    "parameters": "MHz: 600, Nucleus: H, Solvent: CDCl3",
                    "result_value": "No substrate.",
                }
            ],
        },
        format="json",
    )
    assert res.status_code == 201, res.json()
    return api.get(f"{E}{res.json()['id']}/").json()


def _component(experiment, name):
    return next(c for c in experiment["components"] if c["name"] == name)


def test_analysis_blocks_are_added_changed_and_removed(api, experiment):
    url = f"{E}{experiment['id']}/analyses/"
    res = api.post(url, {"name": "  TLC  ", "document_type": "TLC"}, format="json")
    assert res.status_code == 201, res.json()
    tlc = res.json()
    assert (tlc["name"], tlc["document_type"], tlc["parameters"], tlc["component_id"]) == (
        "TLC",
        "TLC",
        None,
        None,
    )

    res = api.patch(
        f"{url}{tlc['id']}/",
        {
            "name": "TLC crude",
            "parameters": "Eluent: Hex/EtOAc 9:1, Rf: 0.35",
            "result_type": "Reaction control",
            "result_value": "One spot",
        },
        format="json",
    )
    assert res.status_code == 200, res.json()
    assert res.json()["parameters"] == "Eluent: Hex/EtOAc 9:1, Rf: 0.35"
    res = api.patch(f"{url}{tlc['id']}/", {"name": "TLC crude", "result_type": None}, format="json")
    assert res.json()["result_type"] is None

    detail = api.get(f"{E}{experiment['id']}/").json()
    assert [a["name"] for a in detail["analyses"]] == ["ABS-004-grezzo", "TLC crude"]

    assert api.delete(f"{url}{tlc['id']}/").status_code == 204
    assert api.delete(f"{url}{tlc['id']}/").status_code == 404


def test_imported_analysis_can_be_edited(api, experiment):
    imported = experiment["analyses"][0]
    url = f"{E}{experiment['id']}/analyses/{imported['id']}/"
    res = api.patch(url, {"parameters": "Nucleus: 1H, MHz: 600, Solvent: CDCl3"}, format="json")
    assert res.status_code == 200, res.json()
    assert (res.json()["name"], res.json()["result_value"]) == ("ABS-004-grezzo", "No substrate.")


def test_analysis_linked_to_a_product(api, experiment):
    url = f"{E}{experiment['id']}/analyses/"
    biphenyl, terphenyl = _component(experiment, "Biphenyl"), _component(experiment, "Terphenyl")
    res = api.post(
        url,
        {"name": "1H NMR", "document_type": "NMR", "component_id": biphenyl["id"]},
        format="json",
    )
    assert res.status_code == 201, res.json()
    nmr = res.json()
    assert nmr["component_id"] == biphenyl["id"]

    res = api.patch(f"{url}{nmr['id']}/", {"component_id": terphenyl["id"]}, format="json")
    assert res.json()["component_id"] == terphenyl["id"]
    res = api.patch(f"{url}{nmr['id']}/", {"component_id": None}, format="json")
    assert res.json()["component_id"] is None

    # The product removed from the table leaves the analysis without a product
    api.patch(f"{url}{nmr['id']}/", {"component_id": biphenyl["id"]}, format="json")
    comp_url = f"{E}{experiment['id']}/components/{biphenyl['id']}/"
    assert api.delete(comp_url).status_code == 204
    assert AnalyticalData.objects.get(pk=nmr["id"]).component_id is None


def test_analysis_product_must_be_a_product_of_the_experiment(api, experiment):
    url = f"{E}{experiment['id']}/analyses/"
    reactant = _component(experiment, "Bromobenzene")
    other = api.post(
        E,
        {"title": "Altro", "components": [{"role": "product", "name": "Elsewhere"}]},
        format="json",
    ).json()
    elsewhere = api.get(f"{E}{other['id']}/").json()["components"][0]
    missing = "00000000-0000-0000-0000-000000000000"
    for component_id in (reactant["id"], elsewhere["id"], missing, "12"):
        res = api.post(url, {"name": "MS", "component_id": component_id}, format="json")
        assert res.status_code == 400
    analysis = experiment["analyses"][0]
    res = api.patch(f"{url}{analysis['id']}/", {"component_id": elsewhere["id"]}, format="json")
    assert res.status_code == 400


@pytest.mark.parametrize(
    "payload",
    [
        {"name": "   "},
        {"name": "x" * 201},
        {"name": "MS", "document_type": "x" * 65},
        {"name": "MS", "result_type": "x" * 101},
    ],
)
def test_invalid_new_blocks(api, experiment, payload):
    res = api.post(f"{E}{experiment['id']}/analyses/", payload, format="json")
    assert res.status_code == 400


@pytest.mark.parametrize("payload", [{"name": None}, {"name": ""}, {"result_type": "x" * 101}])
def test_invalid_changes(api, experiment, payload):
    analysis = experiment["analyses"][0]
    res = api.patch(f"{E}{experiment['id']}/analyses/{analysis['id']}/", payload, format="json")
    assert res.status_code == 400


def test_signed_experiment_locks_the_analyses(api, experiment):
    url = f"{E}{experiment['id']}/"
    analysis = experiment["analyses"][0]
    assert api.patch(url, {"status": "completed"}, format="json").status_code == 200
    assert api.patch(url, {"signed": True}, format="json").status_code == 200
    assert api.post(f"{url}analyses/", {"name": "MS"}, format="json").status_code == 409
    a_url = f"{url}analyses/{analysis['id']}/"
    assert api.patch(a_url, {"result_value": "x"}, format="json").status_code == 409
    assert api.delete(a_url).status_code == 409


def test_analyses_belong_to_their_experiment_and_author(api, make_user, member_of, experiment):
    other = api.post(E, {"title": "Altro"}, format="json").json()
    analysis = experiment["analyses"][0]
    url = f"{E}{other['id']}/analyses/{analysis['id']}/"
    assert api.patch(url, {"result_value": "x"}, format="json").status_code == 404
    assert api.delete(url).status_code == 404

    stranger = make_user("bruno.neri@example.org", first_name="Bruno", last_name="Neri")
    member_of(stranger, "phd")
    api.force_authenticate(stranger)
    res = api.post(f"{E}{experiment['id']}/analyses/", {"name": "MS"}, format="json")
    assert res.status_code in (403, 404)


def test_analyses_are_not_duplicated_and_count_in_the_signature(api, experiment):
    dup = api.post(f"{E}{experiment['id']}/duplicate/").json()
    assert api.get(f"{E}{dup['id']}/").json()["analyses"] == []

    from apps.eln.models import Experiment
    from apps.eln.services import content_hash

    exp = Experiment.objects.get(pk=experiment["id"])
    before = content_hash(exp)
    api.patch(
        f"{E}{experiment['id']}/analyses/{experiment['analyses'][0]['id']}/",
        {"result_value": "Changed"},
        format="json",
    )
    assert content_hash(exp) != before


def test_analysis_keeps_its_product_drawn_away(api, experiment):
    """A product row an analysis points at is not removed when the drawing no longer has it."""
    from apps.eln import scheme
    from apps.eln.models import ReactionComponent

    biphenyl = _component(experiment, "Biphenyl")
    api.post(
        f"{E}{experiment['id']}/analyses/",
        {"name": "MS", "component_id": biphenyl["id"]},
        format="json",
    )
    assert scheme._referenced(ReactionComponent.objects.get(pk=biphenyl["id"]))
