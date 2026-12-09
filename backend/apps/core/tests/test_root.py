"""Root (the distributor): branding, set-up profile, announcement, numbers-only overview."""

import pytest

from apps.core.models import SiteSettings

pytestmark = pytest.mark.django_db


def test_overview_is_numbers_only_and_restricted(api, make_user, member_of, group):
    root = make_user("root@example.org", capabilities=["root"])
    member = make_user("m@example.org")
    member_of(member)
    api.force_authenticate(member)
    assert api.get("/api/instance-overview/").status_code == 403
    api.force_authenticate(root)
    r = api.get("/api/instance-overview/").json()
    assert r["counts"]["users"] == 2 and r["counts"]["groups"] == 1
    # nothing that names people or records
    flat = str(r)
    assert "m@example.org" not in flat and "Synthesis Lab" not in flat


def test_announcement_and_profile_features(api, make_user):
    admin = make_user("admin@example.org", is_staff=True)
    root = make_user("root@example.org", capabilities=["root"])
    plain = make_user("p@example.org")
    api.force_authenticate(plain)
    assert api.patch("/api/site-settings/", {"announcement": "x"}, format="json").status_code == 403
    api.force_authenticate(admin)
    r = api.patch(
        "/api/site-settings/",
        {"announcement": "Upgrade on Friday 18:00", "announcement_level": "warning"},
        format="json",
    )
    assert r.status_code == 200
    cfg = api.get("/api/config/").json()
    assert cfg["announcement"] == "Upgrade on Friday 18:00" and cfg["features"]["messages"]
    api.force_authenticate(root)
    api.patch("/api/site-settings/", {"setup_profile": "single_user"}, format="json")
    f = api.get("/api/config/").json()["features"]
    assert not f["messages"] and not f["order_approval"] and not f["lab_maps"]
    assert SiteSettings.get().setup_profile == "single_user"


def test_single_user_orders_are_approved_on_submit(api, make_user, member_of, group, compound):
    SiteSettings.objects.update_or_create(pk=1, defaults={"setup_profile": "single_user"})
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    o = api.post(
        "/api/orders/",
        {
            "group": str(group.id),
            "compound": str(compound("EtOH", "CCO").id),
            "package_amount": 1,
            "package_unit": "L",
        },
        format="json",
    ).json()
    r = api.post(f"/api/orders/{o['id']}/transition/", {"action": "submit"}, format="json")
    assert r.json()["status"] == "approved"


def test_logo_is_served_by_the_api_and_svg_is_refused(api, make_user):
    from django.core.files.uploadedfile import SimpleUploadedFile

    png = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    api.force_authenticate(make_user("root@example.org", capabilities=["root"]))
    svg = SimpleUploadedFile("x.svg", b"<svg onload='alert(1)'/>", content_type="image/svg+xml")
    assert api.post("/api/site-settings/", {"logo": svg}, format="multipart").status_code == 400
    ok = SimpleUploadedFile("logo.png", png, content_type="image/png")
    r = api.post("/api/site-settings/", {"logo": ok}, format="multipart")
    assert r.status_code == 200
    url = r.json()["logo_url"]
    assert url.startswith("/api/branding/logo/")
    api.logout()  # the sign-in page shows it too
    res = api.get(url)
    assert res.status_code == 200 and res["Content-Type"] == "image/png"
    assert b"".join(res.streaming_content) == png
