"""Lab Management → Backups: each group's backup schedule, its history, tests and restores.

Who may do what:
* see a group's backups: its PI and IT technicians, lab managers, administrators;
* change the schedule: the PI, plus lab managers and IT when the group's rule allows;
* restore: the PI, plus lab managers and IT when the group's rule allows;
* change the group's rules ("Policies"): the PI and administrators.
"""

from __future__ import annotations

import os

from django.http import FileResponse, Http404
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.decorators import api_view
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.orgs.models import Membership, ResearchGroup

from . import engine
from .models import BackupPolicy, BackupRun, Destination, RunKind, Who

RULE_FIELDS = {
    "change_roles",
    "restore_roles",
    "min_keep",
    "restore_test_every_days",
    "data_location_note",
    "gdpr_note",
}


def _role(user, group) -> str | None:
    return Membership.objects.filter(user=user, group=group).values_list("role", flat=True).first()


def _lab_side(user, group) -> bool:
    """Lab managers (instance capability) and the group's IT technicians."""
    return user.has_capability("lab_manager") or _role(user, group) == "it"


def can_view(user, group) -> bool:
    return user.is_staff or _role(user, group) in ("pi", "it") or user.has_capability("lab_manager")


def _allowed(user, group, who: str) -> bool:
    if user.is_staff or _role(user, group) == "pi":
        return True
    return who == Who.PI_LAB and _lab_side(user, group)


def can_change(user, policy: BackupPolicy) -> bool:
    return _allowed(user, policy.group, policy.change_roles)


def can_restore(user, policy: BackupPolicy) -> bool:
    return _allowed(user, policy.group, policy.restore_roles)


def can_edit_rules(user, group) -> bool:
    return user.is_staff or _role(user, group) == "pi"


def _policy(request, group_id) -> BackupPolicy:
    group = get_object_or_404(ResearchGroup, pk=group_id)
    if not can_view(request.user, group):
        raise Http404
    policy, created = BackupPolicy.objects.get_or_create(group=group)
    if created:
        policy.next_run_at = None
        policy.save()
    return policy


class PolicySerializer(serializers.ModelSerializer):
    passphrase = serializers.CharField(write_only=True, required=False, allow_blank=True)
    has_passphrase = serializers.SerializerMethodField()
    group_name = serializers.CharField(source="group.name", read_only=True)
    updated_by_name = serializers.CharField(
        source="updated_by.display_name", read_only=True, default=""
    )

    class Meta:
        model = BackupPolicy
        exclude = ["passphrase_enc", "created_at"]
        read_only_fields = ["id", "group", "next_run_at", "updated_at", "updated_by"]

    def get_has_passphrase(self, p) -> bool:
        return bool(p.passphrase_enc)

    def validate(self, attrs):
        p = self.instance
        get = lambda k: attrs.get(k, getattr(p, k))  # noqa: E731
        floor = max(engine.min_keep_instance(), get("min_keep") or 0)
        if get("retention") == "count" and get("keep_count") < floor:
            raise ValidationError(
                {"keep_count": f"Keep at least {floor} backups (the minimum rule)."}
            )
        if (
            get("retention") == "tiers"
            and get("keep_daily") + get("keep_weekly") + get("keep_monthly") < floor
        ):
            raise ValidationError(
                {"keep_daily": f"Daily, weekly and monthly together must keep at least {floor}."}
            )
        if get("frequency") == "custom" and not 1 <= get("interval_days") <= 365:
            raise ValidationError({"interval_days": "Between 1 and 365 days."})
        if not 0 <= get("weekday") <= 6:
            raise ValidationError({"weekday": "0 (Monday) to 6 (Sunday)."})
        if not 1 <= get("day_of_month") <= 31:
            raise ValidationError({"day_of_month": "1 to 31 (a shorter month uses its last day)."})
        if get("destination") == Destination.S3 and not engine.s3_available():
            raise ValidationError(
                {
                    "destination": "S3 storage is not available on this server "
                    "(the boto3 package is not installed)."
                }
            )
        if get("destination") == Destination.SHARE:
            try:
                attrs["destination_path"] = str(engine.check_share(get("destination_path")))
            except engine.BackupError as e:
                raise ValidationError({"destination_path": str(e)}) from e
        phrase = attrs.get("passphrase")
        if phrase is not None and phrase and len(phrase) < 12:
            raise ValidationError({"passphrase": "At least 12 characters."})
        if get("encrypt") and not (phrase or (p and p.passphrase_enc)):
            raise ValidationError({"passphrase": "Choose a passphrase to encrypt the backups."})
        if not (get("include_notebooks") or get("include_inventory")):
            raise ValidationError(
                {"include_notebooks": "Back up the lab books, the inventory or both."}
            )
        return attrs


def _policy_payload(policy: BackupPolicy, user) -> dict:
    data = PolicySerializer(policy).data
    data["permissions"] = {
        "change": can_change(user, policy),
        "restore": can_restore(user, policy),
        "rules": can_edit_rules(user, policy.group),
    }
    data["effective_min_keep"] = engine.effective_min_keep(policy)
    return data


@api_view(["GET"])
def options(request):
    """What this server offers: destinations, the instance minimum, where local backups go."""
    return Response(
        {
            "min_keep": engine.min_keep_instance(),
            "local_folder": str(engine.root_dir() / "groups"),
            "shares": [str(p) for p in engine.share_roots()],
            "s3": engine.s3_available(),
        }
    )


@api_view(["GET"])
def groups(request):
    """The groups whose backups this person may see, with a one-line state each."""
    u = request.user
    qs = (
        ResearchGroup.objects.all()
        if (u.is_staff or u.has_capability("lab_manager"))
        else ResearchGroup.objects.filter(
            memberships__user=u, memberships__role__in=["pi", "it"]
        ).distinct()
    )
    out = []
    for g in qs.order_by("name"):
        p = BackupPolicy.objects.filter(group=g).first()
        last = p.runs.filter(kind=RunKind.BACKUP).order_by("-created_at").first() if p else None
        out.append(
            {
                "id": str(g.id),
                "name": g.name,
                "enabled": bool(p and p.enabled),
                "next_run_at": p.next_run_at if p else None,
                "last_status": last.status if last else None,
                "last_at": last.created_at if last else None,
            }
        )
    return Response(out)


@api_view(["GET", "PATCH"])
def policy(request, group_id):
    p = _policy(request, group_id)
    if request.method == "GET":
        return Response(_policy_payload(p, request.user))
    touched = set(request.data)
    if touched & RULE_FIELDS and not can_edit_rules(request.user, p.group):
        raise PermissionDenied(
            "Only the PI (or an administrator) changes the group's backup rules."
        )
    if touched - RULE_FIELDS and not can_change(request.user, p):
        raise PermissionDenied("The group's rules do not let you change the backup schedule.")
    s = PolicySerializer(p, data=request.data, partial=True)
    s.is_valid(raise_exception=True)
    phrase = s.validated_data.pop("passphrase", None)
    p = s.save(updated_by=request.user)
    if phrase:
        engine.store_passphrase(p, phrase)
    p.next_run_at = engine.next_run(p) if p.enabled else None
    p.save()
    return Response(_policy_payload(p, request.user))


class RunSerializer(serializers.ModelSerializer):
    file_name = serializers.SerializerMethodField()
    by_name = serializers.CharField(source="by.display_name", read_only=True, default="")
    duration_s = serializers.FloatField(read_only=True)
    kind_label = serializers.CharField(source="get_kind_display", read_only=True)

    class Meta:
        model = BackupRun
        fields = [
            "id",
            "kind",
            "kind_label",
            "status",
            "trigger",
            "format",
            "source",
            "file_name",
            "size",
            "encrypted",
            "started_at",
            "finished_at",
            "duration_s",
            "counts",
            "message",
            "pruned",
            "by_name",
            "created_at",
        ]

    def get_file_name(self, r) -> str:
        return os.path.basename(r.file_path)


@api_view(["GET"])
def runs(request, group_id):
    p = _policy(request, group_id)
    qs = p.runs.select_related("by")
    if k := request.query_params.get("kind"):
        qs = qs.filter(kind=k)
    return Response(RunSerializer(qs[:200], many=True).data)


@api_view(["POST"])
def run_now(request, group_id):
    """Back up now ({"kind": "backup"}) or test a backup ({"kind": "test", "source": id})."""
    p = _policy(request, group_id)
    if not can_change(request.user, p):
        raise PermissionDenied("The group's rules do not let you start backups.")
    kind = request.data.get("kind", "backup")
    if kind not in (RunKind.BACKUP, RunKind.TEST):
        raise ValidationError({"kind": "backup or test"})
    extra = {}
    if kind == RunKind.TEST and request.data.get("source"):
        extra["source"] = str(get_object_or_404(BackupRun, pk=request.data["source"], policy=p).id)
    run = engine.start(p, kind, user=request.user, **extra)
    run.refresh_from_db()
    return Response(RunSerializer(run).data, status=202)


@api_view(["GET"])
def contents(request, group_id, run_id):
    """What a backup holds (for choosing what to restore)."""
    p = _policy(request, group_id)
    run = get_object_or_404(BackupRun, pk=run_id, policy=p, kind=RunKind.BACKUP)
    try:
        m = engine.read_manifest(run)
    except engine.BackupError as e:
        raise ValidationError({"detail": str(e)}) from e
    return Response(
        {
            "created": m["created"],
            "kind": m["kind"],
            "counts": m.get("counts", {}),
            "inventory": "inventory.json" in m["files"],
            "notebooks": [
                {
                    "id": n["id"],
                    "title": n["title"],
                    "prefix": n["prefix"],
                    "experiments": len(n["experiments"]),
                }
                for n in m["notebooks"]
            ],
        }
    )


@api_view(["POST"])
def restore(request, group_id):
    """Restore from a backup: {"source": run id, "notebooks": "all" | [ids], "inventory": bool,
    "confirm": the group's name}. A fresh backup is always taken first."""
    p = _policy(request, group_id)
    if not can_restore(request.user, p):
        raise PermissionDenied("The group's rules do not let you restore.")
    if (request.data.get("confirm") or "").strip().casefold() != p.group.name.strip().casefold():
        raise ValidationError({"confirm": "Type the group's name to confirm the restore."})
    src = get_object_or_404(
        BackupRun, pk=request.data.get("source"), policy=p, kind=RunKind.BACKUP, status="ok"
    )
    wanted = request.data.get("notebooks", "all")
    if wanted != "all" and not (
        isinstance(wanted, list) and all(isinstance(x, str) for x in wanted)
    ):
        raise ValidationError({"notebooks": '"all" or a list of lab-book ids'})
    inventory = bool(request.data.get("inventory"))
    if wanted == [] and not inventory:
        raise ValidationError({"notebooks": "Choose something to restore."})
    run = BackupRun.objects.create(
        policy=p,
        kind=RunKind.RESTORE,
        by=request.user,
        source=src,
        counts={"notebooks": wanted, "inventory": inventory},
    )
    engine.start_existing(run)
    run.refresh_from_db()
    return Response(RunSerializer(run).data, status=202)


@api_view(["GET"])
def download(request, group_id, run_id):
    """The backup file itself (encrypted ones stay encrypted)."""
    p = _policy(request, group_id)
    if not can_restore(request.user, p):
        raise PermissionDenied("Only those who may restore download backups.")
    run = get_object_or_404(BackupRun, pk=run_id, policy=p, kind=RunKind.BACKUP)
    path = run.file_path
    if run.pruned or not path or not os.path.isfile(path):
        raise Http404
    return FileResponse(open(path, "rb"), as_attachment=True, filename=os.path.basename(path))  # noqa: SIM115
