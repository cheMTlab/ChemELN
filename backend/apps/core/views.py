import os

from django.conf import settings
from django.views.decorators.csrf import ensure_csrf_cookie
from drf_spectacular.utils import extend_schema, inline_serializer
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

import chemtlab

from . import checks, profiles
from .settings_model import SetupProfile


@extend_schema(
    responses=inline_serializer(
        "Health",
        {"status": serializers.CharField(), "version": serializers.CharField()},
    )
)
@api_view(["GET"])
@permission_classes([AllowAny])
def health(request):
    """Liveness/readiness probe. Deliberately reveals no internals."""
    db = checks.check_database()
    return Response(
        {"status": "ok" if db.ok else "error", "version": chemtlab.__version__},
        status=200 if db.ok else 503,
    )


@extend_schema(
    responses=inline_serializer(
        "InstanceConfig",
        {
            "instance_name": serializers.CharField(),
            "version": serializers.CharField(),
            "structure_editor": serializers.CharField(),
            "sso_providers": serializers.ListField(child=serializers.DictField()),
            "open_signup": serializers.BooleanField(),
            "external_lookups": serializers.BooleanField(),
            "ai_enabled": serializers.BooleanField(),
        },
    )
)
@ensure_csrf_cookie
@api_view(["GET"])
@permission_classes([AllowAny])
def instance_config(request):
    """Public, non-secret configuration the frontend needs before login.

    Also sets the CSRF cookie the SPA needs for login and other POSTs.
    """
    cfg = settings.CHEMTLAB
    providers = [
        {"id": app["provider_id"], "name": app["name"]}
        for app in settings.SOCIALACCOUNT_PROVIDERS.get("openid_connect", {}).get("APPS", [])
    ]
    from .models import SiteSettings

    site = SiteSettings.get()
    return Response(
        {
            # branding set by the distributor (root) wins over the environment default
            "instance_name": site.site_name
            if site.site_name != "CheMTlab"
            else cfg["INSTANCE_NAME"],
            "site_name": site.site_name,
            "tagline": site.tagline,
            "logo_url": _logo_url(site),
            "accent_color": site.accent_color,
            "setup_profile": site.setup_profile,
            "features": profiles.features(site.setup_profile),
            "announcement": site.announcement,
            "announcement_level": site.announcement_level,
            "support_email": site.support_email,
            "version": chemtlab.__version__,
            "structure_editor": cfg["STRUCTURE_EDITOR"],
            "sso_providers": providers,
            "open_signup": settings.CHEMTLAB_OPEN_SIGNUP,
            "external_lookups": cfg["ALLOW_EXTERNAL_LOOKUPS"],
            "ai_enabled": bool(cfg["AI_PROVIDER"]),
        }
    )


# logo formats by their first bytes; SVG is refused (it can carry scripts)
LOGO_TYPES = {
    b"\x89PNG\r\n\x1a\n": "image/png",
    b"\xff\xd8\xff": "image/jpeg",
    b"GIF87a": "image/gif",
    b"GIF89a": "image/gif",
}


def _logo_type(head: bytes) -> str | None:
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    return next((t for sig, t in LOGO_TYPES.items() if head.startswith(sig)), None)


def _logo_url(site) -> str:
    """The logo is served by the API (the file store itself is not public)."""
    if not site.logo:
        return ""
    return f"/api/branding/logo/?v={int(site.updated_at.timestamp()) if site.updated_at else 0}"


@api_view(["GET"])
@permission_classes([AllowAny])
def branding_logo(request):
    """The instance logo, for the sign-in page and the header (public, like the site name)."""
    from django.http import FileResponse, Http404

    from .models import SiteSettings

    site = SiteSettings.get()
    if not site.logo:
        raise Http404
    try:
        f = site.logo.open("rb")
    except OSError as e:
        raise Http404 from e
    kind = _logo_type(f.read(16))
    f.seek(0)
    if kind is None:
        f.close()
        raise Http404
    resp = FileResponse(f, content_type=kind)
    resp["Content-Security-Policy"] = "default-src 'none'"
    resp["Cache-Control"] = "public, max-age=3600"
    return resp


class SiteSettingsSerializer(serializers.Serializer):
    auto_approve_limit = serializers.DecimalField(
        max_digits=12, decimal_places=2, allow_null=True, required=False
    )
    backup_frequency = serializers.ChoiceField(
        choices=["daily", "weekly", "monthly"], required=False
    )
    backup_keep = serializers.IntegerField(min_value=1, max_value=365, required=False)
    site_name = serializers.CharField(max_length=80, required=False)
    tagline = serializers.CharField(max_length=160, required=False, allow_blank=True)
    accent_color = serializers.CharField(max_length=20, required=False)
    setup_profile = serializers.ChoiceField(choices=SetupProfile.choices, required=False)
    support_email = serializers.EmailField(required=False, allow_blank=True)
    announcement = serializers.CharField(max_length=500, required=False, allow_blank=True)
    announcement_level = serializers.ChoiceField(choices=["info", "warning"], required=False)


ADMIN_FIELDS = {"auto_approve_limit", "backup_frequency", "backup_keep"}
ROOT_FIELDS = {"site_name", "tagline", "accent_color", "setup_profile", "support_email"}


def _site_payload(site, user) -> dict:
    out = {
        "site_name": site.site_name,
        "tagline": site.tagline,
        "logo_url": _logo_url(site),
        "accent_color": site.accent_color,
        "setup_profile": site.setup_profile,
        "support_email": site.support_email,
        "announcement": site.announcement,
        "announcement_level": site.announcement_level,
        "features": profiles.features(site.setup_profile),
        "profiles": [
            {"value": v, "label": label, "summary": profiles.SUMMARY[v]}
            for v, label in SetupProfile.choices
        ],
        "can_edit_admin": bool(user.is_staff),
        "can_edit_branding": bool(getattr(user, "is_root", False)),
    }
    if user.is_staff or getattr(user, "is_root", False):
        out.update(
            auto_approve_limit=str(site.auto_approve_limit)
            if site.auto_approve_limit is not None
            else None,
            backup_frequency=site.backup_frequency,
            backup_keep=site.backup_keep,
            last_backup_at=site.last_backup_at,
            last_backup_file=os.path.basename(site.last_backup_file),
        )
    return out


@api_view(["GET", "PATCH", "POST"])
def site_settings(request):
    """GET: the settings (branding for everyone; orders and backups for administrators).
    PATCH: administrators change orders/backups; root (the distributor) changes branding and
    the set-up profile. POST with a file field `logo`: root uploads the logo."""
    from rest_framework.exceptions import PermissionDenied, ValidationError

    from .models import SiteSettings

    site = SiteSettings.get()
    user = request.user
    if request.method == "GET":
        return Response(_site_payload(site, user))
    if request.method == "POST":
        if not user.is_root:
            raise PermissionDenied("Only root (the distributor) can change the logo.")
        f = request.FILES.get("logo")
        if f is None and request.data.get("clear_logo"):
            site.logo = None
        elif f is None:
            raise ValidationError({"logo": "Upload an image."})
        else:
            head = f.read(16)
            f.seek(0)
            if f.size > 2 * 1024 * 1024 or _logo_type(head) is None:
                raise ValidationError({"logo": "A PNG, JPEG, WebP or GIF image of at most 2 MB."})
            site.logo = f
        site.save()
        return Response(_site_payload(site, user))
    s = SiteSettingsSerializer(data=request.data, partial=True)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    if set(d) & ADMIN_FIELDS and not user.is_staff:
        raise PermissionDenied("Only administrators can change orders and backups.")
    if set(d) & {"announcement", "announcement_level"} and not (user.is_staff or user.is_root):
        raise PermissionDenied("Only administrators or root can post an announcement.")
    if set(d) & ROOT_FIELDS and not user.is_root:
        raise PermissionDenied("Only root (the distributor) can change the branding.")
    for k, v in d.items():
        setattr(site, k, v)
    site.save()
    return Response(_site_payload(site, user))


@api_view(["GET", "POST"])
def backups(request):
    """Administrators: the list of lab-book and inventory backups (GET) or a backup now (POST)."""
    from rest_framework.exceptions import PermissionDenied

    from . import backup

    if not request.user.is_staff:
        raise PermissionDenied("Only administrators see the backups.")
    if request.method == "POST":
        p = backup.make_backup()
        return Response({"name": p.name, "backups": backup.list_backups()}, status=201)
    return Response({"backups": backup.list_backups(), "folder": str(backup.backup_dir())})


@api_view(["GET"])
def backup_download(request, name: str):
    from django.http import FileResponse, Http404
    from rest_framework.exceptions import PermissionDenied

    from . import backup

    if not request.user.is_staff:
        raise PermissionDenied("Only administrators download backups.")
    p = backup.backup_dir() / os.path.basename(name)
    if not p.name.startswith("chemtlab-backup-") or not p.is_file():
        raise Http404
    return FileResponse(p.open("rb"), as_attachment=True, filename=p.name)


def _folder_size(path, limit=200_000) -> int | None:
    """Bytes under a folder (stops after `limit` files to stay quick)."""
    total, n = 0, 0
    try:
        for root, _dirs, files in os.walk(path):
            for f in files:
                n += 1
                if n > limit:
                    return None
                try:
                    total += os.path.getsize(os.path.join(root, f))
                except OSError:
                    pass
    except OSError:
        return None
    return total


@api_view(["GET"])
def instance_overview(request):
    """Root (the distributor) and administrators: how the instance is doing, in numbers only.
    Never names, structures, notebook text or anything else from the labs' records."""
    import shutil
    from datetime import timedelta

    from django.contrib.auth import get_user_model
    from django.utils import timezone
    from rest_framework.exceptions import PermissionDenied

    from apps.assistant import llm
    from apps.chemistry.compute import binary
    from apps.chemistry.models import Compound, ComputeJob
    from apps.eln.models import Experiment
    from apps.inventory.models import Container
    from apps.orgs.models import Department, Institution, ResearchGroup

    from . import backup
    from .models import SiteSettings

    user = request.user
    if not (user.is_staff or user.is_root):
        raise PermissionDenied("Only root or administrators.")
    User = get_user_model()
    month = timezone.now() - timedelta(days=30)
    site = SiteSettings.get()
    media = settings.MEDIA_ROOT
    disk = shutil.disk_usage(media) if os.path.isdir(media) else None
    ai = llm.status()
    due = backup.is_due(site)
    return Response(
        {
            "version": chemtlab.__version__,
            "database": checks.check_database().detail,
            "setup_profile": site.setup_profile,
            "counts": {
                "users": User.objects.filter(is_active=True).count(),
                "active_last_30_days": User.objects.filter(last_login__gte=month).count(),
                "institutions": Institution.objects.count(),
                "departments": Department.objects.count(),
                "groups": ResearchGroup.objects.count(),
                "experiments": Experiment.objects.count(),
                "experiments_last_30_days": Experiment.objects.filter(
                    created_at__gte=month
                ).count(),
                "compounds": Compound.objects.count(),
                "bottles": Container.objects.count(),
                "calculations": ComputeJob.objects.count(),
            },
            "storage": {
                "files_bytes": _folder_size(media),
                "disk_free_bytes": disk.free if disk else None,
                "disk_total_bytes": disk.total if disk else None,
            },
            "backups": {
                "frequency": site.backup_frequency,
                "last": site.last_backup_at,
                "overdue": bool(due and site.last_backup_at),
                "count": len(backup.list_backups()),
            },
            "assistant": {k: ai.get(k) for k in ("enabled", "reachable", "model", "local")},
            "programs": {k: bool(binary(k)) for k in ("xtb", "crest", "orca", "stda")},
            "checks": [{"name": c.name, "ok": c.ok, "detail": c.detail} for c in checks.run_all()],
        }
    )
