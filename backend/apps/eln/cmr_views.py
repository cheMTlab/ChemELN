"""API for the CMR exposure record."""

from datetime import date

from django.contrib.auth import get_user_model
from django.http import HttpResponse
from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.accounts.models import Capability
from apps.orgs.models import Membership, Role
from apps.orgs.permissions import group_ids_with_role

from . import cmr

User = get_user_model()


def reportable_people(user):
    """Who `user` may see a CMR record for: self; PIs their groups; safety officers everyone.
    People who have left (inactive accounts) stay in: the record is kept for 40 years."""
    if user.is_staff or user.has_capability(Capability.SAFETY_OFFICER):
        return User.objects.all()
    groups = group_ids_with_role(user, Role.PI)
    ids = set(Membership.objects.filter(group__in=groups).values_list("user_id", flat=True))
    ids.add(user.id)
    return User.objects.filter(pk__in=ids)


def _year_ago(today: date) -> date:
    try:
        return today.replace(year=today.year - 1)
    except ValueError:  # 29 February
        return today.replace(year=today.year - 1, day=28)


def _date(v):
    if not v:
        return None
    try:
        return date.fromisoformat(v)
    except ValueError as e:
        raise ValidationError({"detail": f"Dates as YYYY-MM-DD, not {v!r}."}) from e


@api_view(["GET"])
def cmr_people(request):
    """People whose record the requester can open, with their handlings in the last 12 months."""
    since = _year_ago(timezone.localdate())
    out = []
    for p in reportable_people(request.user).order_by("last_name", "first_name", "email"):
        rows = cmr.records(p, since)
        if not p.is_active and not rows and not cmr.records(p):
            continue  # left, and never handled a CMR substance: nothing to keep
        out.append(
            {
                "id": str(p.id),
                "name": p.display_name,
                "email": p.email,
                "active": p.is_active,
                "handlings_12m": len(rows),
                "category_1_12m": sum(1 for r in rows if r["category"] == "1A/1B"),
                "last": rows[0]["date"] if rows else None,
            }
        )
    out.sort(key=lambda x: (-x["category_1_12m"], -x["handlings_12m"], x["name"]))
    return Response(out)


@api_view(["GET"])
def cmr_report(request):
    """Query: user (default: me), from, to (YYYY-MM-DD), cat2 (1/0), export=csv."""
    p = request.query_params
    person = request.user
    if p.get("user") and p["user"] != str(request.user.id):
        person = reportable_people(request.user).filter(pk=p["user"]).first()
        if person is None:
            raise PermissionDenied("You can only see your own record (PIs: their group members).")
    rows = cmr.records(person, _date(p.get("from")), _date(p.get("to")), p.get("cat2", "1") != "0")
    if p.get("export") == "csv":  # not "format": DRF reserves it for content negotiation
        resp = HttpResponse(cmr.to_csv(person.display_name, rows), content_type="text/csv")
        resp["Content-Disposition"] = (
            f'attachment; filename="cmr-record-{person.email.split("@")[0]}.csv"'
        )
        return resp
    return Response(
        {
            "person": {"id": str(person.id), "name": person.display_name, "email": person.email},
            "period": {"from": p.get("from") or None, "to": p.get("to") or None},
            "generated": timezone.now().isoformat(),
            "summary": cmr.summary(rows),
            "records": rows,
        }
    )
