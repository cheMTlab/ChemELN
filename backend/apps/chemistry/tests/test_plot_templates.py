"""Plot templates: saved setups, private to their owner, small."""

import pytest

pytestmark = pytest.mark.django_db


def test_save_list_and_change_a_template(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    setup = {
        "view": "overlay",
        "style": {"width": 1200},
        "steps": {"emission": [{"op": "normalise", "params": {"mode": "max"}}]},
    }
    r = api.post(
        "/api/plot-templates/", {"name": "Emission, normalised", "setup": setup}, format="json"
    )
    assert r.status_code == 201
    tid = r.json()["id"]
    assert api.get("/api/plot-templates/").json()["results"][0]["setup"] == setup
    r = api.patch(f"/api/plot-templates/{tid}/", {"name": "Em"}, format="json")
    assert r.json()["name"] == "Em"
    assert api.delete(f"/api/plot-templates/{tid}/").status_code == 204


def test_templates_are_private_and_hold_no_data(api, make_user):
    a = make_user("a@example.org")
    b = make_user("b@example.org")
    api.force_authenticate(a)
    tid = api.post("/api/plot-templates/", {"name": "t", "setup": {}}, format="json").json()["id"]
    api.force_authenticate(b)
    assert api.get("/api/plot-templates/").json()["results"] == []
    assert api.get(f"/api/plot-templates/{tid}/").status_code == 404
    big = {"x": list(range(60_000))}
    assert (
        api.post("/api/plot-templates/", {"name": "t", "setup": big}, format="json").status_code
        == 400
    )
    assert (
        api.post("/api/plot-templates/", {"name": "t", "setup": [1]}, format="json").status_code
        == 400
    )
