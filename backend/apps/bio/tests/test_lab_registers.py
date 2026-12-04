"""Antibodies, protein stocks, recipes and the passage log are group-scoped registers."""

import pytest

from apps.bio.models import Strain


@pytest.fixture
def member(api, make_user, member_of):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    return u


def test_registers_create_with_codes(api, member, group):
    ab = api.post(
        "/api/antibodies/",
        {"group": str(group.id), "target": "GFP", "host": "rabbit"},
        format="json",
    )
    assert ab.status_code == 201, ab.json()
    assert ab.json()["code"].startswith("AB")
    pr = api.post(
        "/api/proteins/",
        {"group": str(group.id), "name": "TEV protease", "mw_kda": 27},
        format="json",
    )
    assert pr.status_code == 201 and pr.json()["code"].startswith("PR")
    rc = api.post(
        "/api/recipes/",
        {
            "group": str(group.id),
            "name": "PBS 10X",
            "components": [{"name": "NaCl", "amount": 80, "unit": "g"}],
        },
        format="json",
    )
    assert rc.status_code == 201
    bad = api.post(
        "/api/recipes/",
        {"group": str(group.id), "name": "x", "components": [{"amount": 1}]},
        format="json",
    )
    assert bad.status_code == 400
    assert api.get("/api/antibodies/", {"q": "gfp"}).json()["count"] == 1


def test_passage_log(api, member, group):
    s = Strain.objects.create(group=group, name="HEK293T")
    r = api.post(
        "/api/passages/",
        {
            "group": str(group.id),
            "strain": str(s.id),
            "date": "2026-12-01",
            "passage_number": 12,
            "split_ratio": "1:5",
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    assert r.json()["by_name"] == member.email
    assert api.get("/api/passages/", {"strain": str(s.id)}).json()["count"] == 1
