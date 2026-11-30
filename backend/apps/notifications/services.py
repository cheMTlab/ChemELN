"""Create notifications (in-app, optionally by email) and the daily reminder digest."""

from __future__ import annotations

import logging
from datetime import date, timedelta

from django.conf import settings
from django.core.mail import send_mail
from django.db import transaction

from .models import Notification

log = logging.getLogger(__name__)


def _site() -> str:
    return getattr(settings, "CHEMTLAB_SITE_URL", "").rstrip("/")


def notify(
    users, kind: str, title: str, body: str = "", url: str = "", email: bool = True
) -> list[Notification]:
    """Notify one user or many. Emails go out after the transaction commits."""
    if not hasattr(users, "__iter__"):
        users = [users]
    seen, created = set(), []
    for u in users:
        if u is None or not u.is_active or u.pk in seen:
            continue
        seen.add(u.pk)
        n = Notification.objects.create(user=u, kind=kind, title=title[:200], body=body, url=url)
        created.append(n)
        if email and u.email_notifications and u.email:
            transaction.on_commit(lambda n=n: _email(n))
    return created


def _email(n: Notification) -> None:
    link = f"\n\n{_site()}{n.url}" if n.url and _site() else ""
    try:
        send_mail(
            f"[{settings.CHEMTLAB['INSTANCE_NAME']}] {n.title}",
            (n.body or n.title) + link,
            None,
            [n.user.email],
            fail_silently=False,
        )
        Notification.objects.filter(pk=n.pk).update(emailed=True)
    except Exception:  # noqa: BLE001 - mail problems must never break the app
        log.exception("Could not email notification %s", n.pk)


def group_people(group, minimum: str):
    from apps.accounts.models import User
    from apps.orgs.models import ROLE_RANK, Role

    allowed = [r for r, rank in ROLE_RANK.items() if rank >= ROLE_RANK[Role(minimum)]]
    return User.objects.filter(
        memberships__group=group, memberships__role__in=allowed, is_active=True
    )


def digest_for(user) -> list[str]:
    """Lines of the daily reminder for one user (empty: nothing to say)."""
    from apps.eln.models import Experiment
    from apps.inventory.models import Container, ContainerStatus
    from apps.orders.models import Order, OrderStatus
    from apps.orgs.models import Role
    from apps.orgs.permissions import group_ids_with_role, writable_group_ids

    today = date.today()
    lines = []
    mine = Container.objects.filter(owner=user).exclude(
        status__in=[ContainerStatus.DISPOSED, ContainerStatus.EMPTY]
    )
    expired = mine.filter(expiry_date__lt=today)
    soon = mine.filter(expiry_date__gte=today, expiry_date__lte=today + timedelta(days=30))
    perox = mine.filter(
        compound__is_peroxide_former=True, opened_date__lt=today - timedelta(days=180)
    )
    if expired.exists():
        lines.append(
            f"{expired.count()} of your bottles are past their expiry date: "
            + ", ".join(
                f"{c.compound.name} ({c.barcode})" for c in expired.select_related("compound")[:5]
            )
        )
    if soon.exists():
        lines.append(f"{soon.count()} of your bottles expire within 30 days.")
    if perox.exists():
        lines.append(
            f"{perox.count()} peroxide-former bottle(s) opened over 6 months ago need testing: "
            + ", ".join(c.barcode for c in perox[:5])
        )
    pi_groups = group_ids_with_role(user, Role.PI)
    if pi_groups or user.has_capability("order_approver"):
        qs = Order.objects.filter(status=OrderStatus.SUBMITTED)
        if not user.has_capability("order_approver"):
            qs = qs.filter(group__in=pi_groups)
        if qs.exists():
            lines.append(f"{qs.count()} reagent order(s) are waiting for your approval.")
    witness = Experiment.objects.filter(
        signed_at__isnull=False, witnessed_at__isnull=True, group__in=writable_group_ids(user)
    ).exclude(owner=user)
    if witness.exists():
        lines.append(f"{witness.count()} signed experiment(s) in your groups need a witness.")
    unsigned = Experiment.objects.filter(
        owner=user, signed_at__isnull=True, status__in=["completed", "failed"]
    )
    if unsigned.exists():
        lines.append(f"{unsigned.count()} of your finished experiments are not signed yet.")
    return lines


def send_reminders() -> int:
    from apps.accounts.models import User

    sent = 0
    for u in User.objects.filter(is_active=True, daily_digest=True):
        lines = digest_for(u)
        if not lines:
            continue
        notify(
            u,
            "digest",
            f"{len(lines)} thing(s) need your attention",
            "\n".join(f"• {x}" for x in lines),
            "/",
        )
        sent += 1
    return sent
