"""Unique lab-book initials, numbering (no zeros, chosen start), admin access, export/import."""

import json

import pytest

pytestmark = pytest.mark.django_db


@pytest.fixture
def pi(api, make_user, member_of):
    u = make_user("pi@example.org", first_name="Paola", last_name="Investigator")
    member_of(u, "pi")
    api.force_authenticate(u)
    return u


def _book(api, group, owner, prefix, **extra):
    return api.post(
        "/api/notebooks/",
        {
            "group": str(group.id),
            "owner": str(owner.id),
            "title": "Book",
            "prefix": prefix,
            **extra,
        },
        format="json",
    )


def _entry(api, nb, group, title="Entry"):
    r = api.post(
        "/api/experiments/",
        {"notebook": nb["id"], "group": str(group.id), "title": title},
        format="json",
    )
    assert r.status_code == 201, r.json()
    return r.json()


def test_initials_are_unique_and_numbering_starts_where_asked(api, pi, group, make_user, member_of):
    a = make_user("a@example.org")
    b = make_user("b@example.org")
    member_of(a)
    member_of(b)
    r = _book(api, group, a, "NMT", start_number=51)
    assert r.status_code == 201, r.json()
    nb = r.json()
    # nobody else may take NMT (any case)
    taken = _book(api, group, b, "nmt")
    assert taken.status_code == 400 and "already used" in str(taken.json())
    assert (
        api.get("/api/notebooks/check-prefix/", {"prefix": "NMT", "owner": str(b.id)}).json()[
            "free"
        ]
        is False
    )
    assert (
        api.get("/api/notebooks/check-prefix/", {"prefix": "NMT", "owner": str(a.id)}).json()[
            "free"
        ]
        is True
    )
    # sequential from the chosen start, three digits (abspace CODE-NNN)
    api.force_authenticate(a)
    assert _entry(api, nb, group)["code"] == "NMT-051"
    assert _entry(api, nb, group)["code"] == "NMT-052"
    # the start can no longer change once there are entries
    api.force_authenticate(pi)
    r = api.patch(f"/api/notebooks/{nb['id']}/", {"start_number": 1}, format="json")
    assert r.status_code == 400


def test_admin_opens_and_edits_any_lab_book(api, pi, group, make_user, member_of):
    owner = make_user("owner@example.org")
    member_of(owner)
    nb = _book(api, group, owner, "OW", visibility="private").json()
    api.force_authenticate(owner)
    e = _entry(api, nb, group)
    admin = make_user("admin@example.org", is_staff=True)  # not a member of the group at all
    api.force_authenticate(admin)
    assert api.get(f"/api/notebooks/{nb['id']}/").status_code == 200
    r = api.patch(
        f"/api/experiments/{e['id']}/", {"observations": "checked by the admin"}, format="json"
    )
    assert r.status_code == 200 and r.json()["observations"] == "<p>checked by the admin</p>"
    assert r.json()["notes"] == "<p>checked by the admin</p>"  # the abspace name


def test_export_and_import_a_lab_book(api, pi, group, make_user, member_of):
    owner = make_user("owner@example.org", first_name="Olga", last_name="Wren")
    member_of(owner)
    nb = _book(api, group, owner, "OW").json()
    api.force_authenticate(owner)
    e = _entry(api, nb, group, "Suzuki coupling")
    api.patch(
        f"/api/experiments/{e['id']}/",
        {"procedure": "Stirred 16 h at 80 °C", "temperature": "80 °C"},
        format="json",
    )
    api.post(
        "/api/reaction-components/",
        {
            "experiment": e["id"],
            "role": "reactant",
            "smiles": "Brc1ccccc1",
            "mmol": 1,
            "is_limiting": True,
        },
        format="json",
    )
    r = api.get(f"/api/notebooks/{nb['id']}/export/")
    assert r.status_code == 200
    data = json.loads(r.content)
    assert (
        data["format"] == "chemtlab-notebook"
        and data["experiments"][0]["title"] == "Suzuki coupling"
    )
    # import it for someone else, under new initials (OW is taken here)
    newbie = make_user("new@example.org")
    member_of(newbie)
    api.force_authenticate(pi)
    bad = api.post(
        "/api/notebooks/import/",
        {"group": str(group.id), "owner": str(newbie.id), "data": json.dumps(data)},
        format="json",
    )
    assert bad.status_code == 400 and "used by someone else" in str(bad.json())
    ok = api.post(
        "/api/notebooks/import/",
        {"group": str(group.id), "owner": str(newbie.id), "prefix": "NB", "data": json.dumps(data)},
        format="json",
    )
    assert ok.status_code == 201, ok.json()
    entries = api.get("/api/experiments/", {"notebook": ok.json()["id"]}).json()["results"]
    assert (
        len(entries) == 1
        and entries[0]["code"] == "NB-001"
        and entries[0]["title"] == "Suzuki coupling"
    )
    full = api.get(f"/api/experiments/{entries[0]['id']}/").json()
    assert full["procedure"] == "<p>Stirred 16 h at 80 °C</p>"
    assert full["components"][0]["smiles"] == "Brc1ccccc1"
