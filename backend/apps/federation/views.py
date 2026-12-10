import json
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor

from django.conf import settings
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import authentication, exceptions, permissions, serializers, viewsets
from rest_framework.decorators import action, api_view, authentication_classes, permission_classes
from rest_framework.response import Response

from apps.inventory.models import USABLE_STATUSES, Container

from . import zenodo
from .models import Partner


# --- partners (admin) ----------------------------------------------------------------------
class PartnerSerializer(serializers.ModelSerializer):
    outbound_token = serializers.CharField(write_only=True, required=False, allow_blank=True)
    has_outbound_token = serializers.SerializerMethodField()

    class Meta:
        model = Partner
        fields = [
            "id",
            "name",
            "url",
            "contact_email",
            "inbound_prefix",
            "outbound_token",
            "has_outbound_token",
            "is_active",
            "last_contact",
        ]
        read_only_fields = ["inbound_prefix", "last_contact"]

    def get_has_outbound_token(self, p) -> bool:
        return bool(p.outbound_token)


class IsStaff(permissions.BasePermission):
    def has_permission(self, request, view):
        return bool(request.user.is_authenticated and request.user.is_staff)


class PartnerViewSet(viewsets.ModelViewSet):
    """Partner institutions (instance administrators only)."""

    serializer_class = PartnerSerializer
    permission_classes = [IsStaff]
    queryset = Partner.objects.all()

    def perform_create(self, serializer):
        p = Partner(**serializer.validated_data)
        self._token = p.new_inbound_token()
        p.save()
        serializer.instance = p

    def create(self, request, *args, **kwargs):
        resp = super().create(request, *args, **kwargs)
        resp.data["inbound_token"] = self._token  # give this to the partner's admin, shown once
        return resp

    @action(detail=True, methods=["post"], url_path="rotate-token")
    def rotate(self, request, pk=None):
        p = self.get_object()
        token = p.new_inbound_token()
        p.save()
        return Response({"inbound_token": token})


# --- catalogue served to partners ----------------------------------------------------------
class PartnerAuth(authentication.BaseAuthentication):
    def authenticate(self, request):
        h = request.headers.get("Authorization", "")
        if not h.startswith("Partner "):
            return None
        p = Partner.by_token(h.split(" ", 1)[1].strip())
        if p is None:
            raise exceptions.AuthenticationFailed("Unknown partner token.")
        request.partner = p
        Partner.objects.filter(pk=p.pk).update(last_contact=timezone.now())
        return (None, p)


def catalogue_results(q: str, limit: int = 50) -> list[dict]:
    from apps.chemistry.models import Compound
    from apps.chemistry.search import text_filter

    comps = text_filter(Compound.objects.all(), q)[:200]
    rows = Container.objects.filter(
        compound__in=comps,
        group__share_with_partners=True,
        status__in=USABLE_STATUSES,
        trashed_at__isnull=True,
    ).select_related("compound", "group__department__institution")
    agg: dict = defaultdict(lambda: {"amounts": defaultdict(float), "containers": 0})
    for c in rows:
        key = (c.compound_id, c.group_id)
        a = agg[key]
        a["compound"] = c.compound.name
        a["cas"] = c.compound.cas
        a["inchikey"] = c.compound.inchikey or ""
        a["group"] = c.group.name
        a["institution"] = c.group.department.institution.name
        a["contact"] = c.group.contact_email
        a["amounts"][c.unit] += float(c.amount)
        a["containers"] += 1
    out = []
    for a in list(agg.values())[:limit]:
        a["amounts"] = {u: round(v, 3) for u, v in a["amounts"].items()}
        out.append(a)
    return out


@api_view(["GET"])
@authentication_classes([PartnerAuth])
@permission_classes([permissions.AllowAny])
def catalogue(request):
    """Called by partner instances: which shared chemicals match `q` (no locations/barcodes)."""
    if not settings.CHEMTLAB.get("ALLOW_FEDERATION"):
        # turning federation off must stop answering partners too, not only asking them
        raise exceptions.PermissionDenied("Federation is not enabled on this instance.")
    if getattr(request, "partner", None) is None:
        raise exceptions.NotAuthenticated("Partner token required.")
    q = (request.query_params.get("q") or "").strip()
    if len(q) < 2:
        raise exceptions.ValidationError({"q": "At least 2 characters."})
    return Response(
        {"instance": settings.CHEMTLAB["INSTANCE_NAME"], "results": catalogue_results(q)}
    )


def _ask_partner(p: Partner, q: str) -> dict:
    url = p.url.rstrip("/") + "/api/federation/catalogue/?" + urllib.parse.urlencode({"q": q})
    if urllib.parse.urlparse(url).scheme not in ("https", "http"):
        return {"partner": p.name, "error": "invalid URL"}
    req = urllib.request.Request(  # noqa: S310 - scheme checked above
        url,
        headers={
            "Authorization": f"Partner {p.outbound_token}",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=6) as r:  # noqa: S310 - admin-configured partner URL
            data = json.loads(r.read().decode())
        return {"partner": p.name, "contact": p.contact_email, "results": data.get("results", [])}
    except (urllib.error.URLError, OSError, ValueError) as e:
        return {"partner": p.name, "error": str(e)[:200]}


@api_view(["GET"])
def federated_search(request):
    """Search our own shared catalogue and every active partner."""
    if not settings.CHEMTLAB.get("ALLOW_FEDERATION"):
        raise exceptions.PermissionDenied("Federation is not enabled on this instance.")
    q = (request.query_params.get("q") or "").strip()
    if len(q) < 2:
        raise exceptions.ValidationError({"q": "At least 2 characters."})
    partners = list(Partner.objects.filter(is_active=True).exclude(outbound_token=""))
    with ThreadPoolExecutor(max_workers=8) as ex:
        remote = list(ex.map(lambda p: _ask_partner(p, q), partners))
    return Response({"local": catalogue_results(q), "partners": remote})


@api_view(["GET"])
def federation_status(request):
    c = settings.CHEMTLAB
    return Response(
        {
            "federation": bool(c.get("ALLOW_FEDERATION")),
            "publishing": bool(c.get("ALLOW_PUBLISHING")),
            "partners": Partner.objects.filter(is_active=True).count(),
        }
    )


# --- Zenodo --------------------------------------------------------------------------------
class ZenodoSerializer(serializers.Serializer):
    token = serializers.CharField(write_only=True)
    sandbox = serializers.BooleanField(default=True)
    publish = serializers.BooleanField(default=False)
    title = serializers.CharField(required=False, allow_blank=True, default="")
    description = serializers.CharField(required=False, allow_blank=True, default="")


@api_view(["POST"])
def publish_zenodo(request, pk):
    """Deposit a signed experiment on Zenodo. The token is used once and never stored."""
    from apps.eln import rocrate
    from apps.eln.models import Experiment
    from apps.eln.views import ExperimentViewSet

    if not settings.CHEMTLAB.get("ALLOW_PUBLISHING"):
        raise exceptions.PermissionDenied(
            "Publishing is not enabled on this instance (ask an administrator)."
        )
    view = ExperimentViewSet(
        request=request, format_kwarg=None, kwargs={"pk": pk}, action="retrieve"
    )
    exp: Experiment = get_object_or_404(view.get_queryset(), pk=pk)
    if exp.owner_id != request.user.id:
        raise exceptions.PermissionDenied("Only the author can publish this experiment.")
    if not exp.is_locked:
        raise exceptions.ValidationError({"detail": "Sign the experiment before publishing it."})
    s = ZenodoSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    try:
        result = zenodo.deposit(
            exp,
            rocrate.build(exp),
            token=d["token"],
            sandbox=d["sandbox"],
            publish=d["publish"],
            title=d["title"],
            description=d["description"],
        )
    except zenodo.ZenodoError as e:
        raise exceptions.ValidationError({"detail": str(e)}) from e
    from apps.eln.models import Comment

    Comment.objects.create(
        experiment=exp,
        author=request.user,
        is_addendum=True,
        text=f"Deposited on Zenodo{' sandbox' if d['sandbox'] else ''} ({result['state']}): "
        + (result.get("url") or "")
        + (f" DOI {result['doi']}" if result.get("doi") else ""),
    )
    return Response(result, status=201)
