"""Privilege boundaries: user managers vs administrators, PIs vs group admins."""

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


def test_pi_cannot_demote_or_remove_group_admin(api, make_user, member_of, group):
    pi = make_user("pi@example.org")
    boss = make_user("boss@example.org")
    member_of(pi, "pi")
    admin_m = member_of(boss, "admin")
    url = f"/api/groups/{group.id}/members/"
    api.force_authenticate(pi)
    assert api.patch(f"{url}{admin_m.id}/", {"role": "member"}).status_code == 403
    assert api.delete(f"{url}{admin_m.id}/").status_code == 403
    # re-adding by email would also change the role
    r = api.post(url, {"user_email": "boss@example.org", "role": "viewer"})
    assert r.status_code == 403
    admin_m.refresh_from_db()
    assert admin_m.role == "admin"
    # the PI still manages ordinary members
    make_user("new@example.org")
    assert api.post(url, {"user_email": "new@example.org", "role": "member"}).status_code == 201
    # a group admin can change another admin
    api.force_authenticate(boss)
    other = make_user("other@example.org")
    m2 = member_of(other, "admin")
    assert api.patch(f"{url}{m2.id}/", {"role": "pi"}).status_code == 200
