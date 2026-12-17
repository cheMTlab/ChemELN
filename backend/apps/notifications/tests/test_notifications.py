from datetime import date, timedelta

import pytest
from django.core import mail

from apps.inventory.models import Container
from apps.notifications.models import Notification
from apps.notifications.services import digest_for, send_reminders

pytestmark = pytest.mark.django_db


def test_order_and_witness_notifications(
    api, make_user, member_of, group, compound, django_capture_on_commit_callbacks
):
    member = make_user("m@example.org")
    pi = make_user("pi@example.org", email_notifications=True)
    member_of(member)
    member_of(pi, "pi")
    api.force_authenticate(member)
    order = api.post(
        "/api/orders/",
        {
            "group": str(group.id),
            "compound": str(compound("EtOH", "CCO").id),
            "package_amount": 1,
            "package_unit": "L",
        },
        format="json",
    ).json()
    with django_capture_on_commit_callbacks(execute=True):
        api.post(f"/api/orders/{order['id']}/transition/", {"action": "submit"}, format="json")
    assert Notification.objects.filter(user=pi, kind="order_submitted").count() == 1
    assert len(mail.outbox) == 1 and "Order to approve" in mail.outbox[0].subject

    api.force_authenticate(pi)
    api.post(
        f"/api/orders/{order['id']}/transition/",
        {"action": "reject", "note": "Use stock"},
        format="json",
    )
    n = Notification.objects.get(user=member, kind="order_rejected")
    assert n.body == "Use stock"

    api.force_authenticate(member)
    exp = api.post(
        "/api/experiments/",
        {"group": str(group.id), "title": "X", "status": "completed"},
        format="json",
    ).json()
    api.post(f"/api/experiments/{exp['id']}/sign/")
    assert Notification.objects.filter(user=pi, kind="witness_needed").exists()
    api.force_authenticate(pi)
    api.post(f"/api/experiments/{exp['id']}/witness/")
    assert Notification.objects.filter(user=member, kind="witnessed").exists()

    api.force_authenticate(member)
    lst = api.get("/api/notifications/").json()["results"]
    assert {x["kind"] for x in lst} == {"order_rejected", "witnessed"}
    assert api.get("/api/notifications/count/").json()["unread"] == 2
    api.post("/api/notifications/read-all/")
    assert api.get("/api/notifications/count/").json()["unread"] == 0


def test_daily_digest(make_user, member_of, group, compound):
    u = make_user("owner@example.org")
    member_of(u)
    thf = compound("THF", "C1CCOC1", is_peroxide_former=True)
    Container.objects.create(
        compound=thf,
        group=group,
        owner=u,
        amount=1,
        unit="L",
        expiry_date=date.today() - timedelta(days=1),
        opened_date=date.today() - timedelta(days=300),
    )
    lines = digest_for(u)
    assert any("past their expiry" in x for x in lines) and any("peroxide" in x for x in lines)
    quiet = make_user("quiet@example.org")
    assert digest_for(quiet) == []
    assert send_reminders() == 1
    assert Notification.objects.get(user=u, kind="digest").title.startswith("2 thing")
