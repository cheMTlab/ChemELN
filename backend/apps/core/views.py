import os

from django.conf import settings
from django.views.decorators.csrf import ensure_csrf_cookie
from drf_spectacular.utils import extend_schema, inline_serializer
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

import chemtlab

from . import checks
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
            "logo_url": site.logo.url if site.logo else "",
            "accent_color": site.accent_color,
            "setup_profile": site.setup_profile,
            "version": chemtlab.__version__,
            "structure_editor": cfg["STRUCTURE_EDITOR"],
            "sso_providers": providers,
            "open_signup": settings.CHEMTLAB_OPEN_SIGNUP,
            "external_lookups": cfg["ALLOW_EXTERNAL_LOOKUPS"],
            "ai_enabled": bool(cfg["AI_PROVIDER"]),
        }
    )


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


ADMIN_FIELDS = {"auto_approve_limit", "backup_frequency", "backup_keep"}
ROOT_FIELDS = {"site_name", "tagline", "accent_color", "setup_profile", "support_email"}


def _site_payload(site, user) -> dict:
    out = {
        "site_name": site.site_name,
        "tagline": site.tagline,
        "logo_url": site.logo.url if site.logo else "",
        "accent_color": site.accent_color,
        "setup_profile": site.setup_profile,
        "support_email": site.support_email,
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
            if f.size > 2 * 1024 * 1024 or not (f.content_type or "").startswith("image/"):
                raise ValidationError({"logo": "An image of at most 2 MB."})
            site.logo = f
        site.save()
        return Response(_site_payload(site, user))
    s = SiteSettingsSerializer(data=request.data, partial=True)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    if set(d) & ADMIN_FIELDS and not user.is_staff:
        raise PermissionDenied("Only administrators can change orders and backups.")
    if set(d) & ROOT_FIELDS and not user.is_root:
        raise PermissionDenied("Only root (the distributor) can change the branding.")
    for k, v in d.items():
        setattr(site, k, v)
    site.save()
    return Response(_site_payload(site, user))
