"""Privilege boundaries: user managers vs administrators, IT technicians vs PIs."""

import pytest

pytestmark = pytest.mark.django_db


def test_user_manager_cannot_take_over_an_administrator(api, make_user):
    manager = make_user("hr@example.org", capabilities=["user_manager"])
    admin = make_user("admin@example.org", is_staff=True)
    distributor = make_user("root@example.org", capabilities=["root"])
    plain = make_user("plain@example.org")
    api.force_authenticate(manager)
    for target in (admin, distributor):
        for change in ({"password": "Another-strong-pass-9"}, {"email": "evil@example.org"}):
            r = api.patch(f"/api/users/{target.id}/", change, format="json")
            assert r.status_code == 403, (target.email, change)
    admin.refresh_from_db()
    assert admin.check_password("a-Strong-pass-123") and admin.email == "admin@example.org"
    # ordinary accounts stay manageable
    assert api.patch(f"/api/users/{plain.id}/", {"job_title": "Technician"}).status_code == 200
    # an administrator may still help a fellow administrator
    api.force_authenticate(make_user("boss@example.org", is_staff=True))
    assert api.patch(f"/api/users/{admin.id}/", {"job_title": "IT"}).status_code == 200


def test_it_technician_cannot_demote_or_remove_pi(api, make_user, member_of, group):
    it = make_user("it@example.org")
    boss = make_user("boss@example.org")
    member_of(it, "it")
    pi_m = member_of(boss, "pi")
    url = f"/api/groups/{group.id}/members/"
    api.force_authenticate(it)
    assert api.patch(f"{url}{pi_m.id}/", {"role": "phd"}).status_code == 403
    assert api.delete(f"{url}{pi_m.id}/").status_code == 403
    # re-adding by email would also change the role
    r = api.post(url, {"user_email": "boss@example.org", "role": "student"})
    assert r.status_code == 403
    pi_m.refresh_from_db()
    assert pi_m.role == "pi"
    # the IT technician still manages ordinary members
    make_user("new@example.org")
    assert api.post(url, {"user_email": "new@example.org", "role": "phd"}).status_code == 201
    # a PI can change another PI
    api.force_authenticate(boss)
    other = make_user("other@example.org")
    m2 = member_of(other, "pi")
    assert api.patch(f"{url}{m2.id}/", {"role": "postdoc"}).status_code == 200
