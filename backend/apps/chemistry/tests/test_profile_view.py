"""What a profile shows: points hidden, species summed into one level, kept with the profile."""

import pytest

from apps.chemistry.models import ComputeJob, Mechanism

pytestmark = pytest.mark.django_db


def _mech(u):
    jobs = [
        ComputeJob.objects.create(user=u, kind="xtb_opt", status="done", energy_eh=e)
        for e in (-10.0, -20.0, -29.99, -30.02)
    ]
    sp = [
        {"id": i, "label": i.upper(), "kind": "int", "terms": [{"job": str(j.id), "coef": 1}]}
        for i, j in zip(("a", "b", "rc", "p"), jobs, strict=True)
    ]
    return Mechanism.objects.create(user=u, title="t", data={"species": sp, "cycle": False})


def test_hidden_and_combined_points_are_kept_with_the_profile(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    m = _mech(u)
    body = {"hidden": ["rc", "nope"], "groups": [{"label": "A + B", "members": ["a", "b"]}]}
    r = api.post(f"/api/mechanisms/{m.id}/view/", body, format="json")
    assert r.status_code == 200
    assert r.json() == {"hidden": ["rc"], "groups": [{"label": "A + B", "members": ["a", "b"]}]}
    e = api.get(f"/api/mechanisms/{m.id}/energies/").json()
    assert e["view"]["hidden"] == ["rc"]
    assert e["species"][0]["e_eh"] == -10.0  # absolute energies, for summing in the page
    # a group needs two species; an empty body resets
    r = api.post(f"/api/mechanisms/{m.id}/view/", {"groups": [{"members": ["a"]}]}, format="json")
    assert r.json() == {"hidden": [], "groups": []}
    m.refresh_from_db()
    assert "view" not in m.data and len(m.data["species"]) == 4


def test_someone_elses_profile_is_not_found(api, make_user):
    m = _mech(make_user())
    api.force_authenticate(make_user(email="other@example.org"))
    assert api.post(f"/api/mechanisms/{m.id}/view/", {}, format="json").status_code == 404
