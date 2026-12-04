import hashlib
import re

from django.core.files.base import ContentFile
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import authentication, exceptions, permissions, serializers, viewsets
from rest_framework.decorators import (
    action,
    api_view,
    authentication_classes,
    parser_classes,
    permission_classes,
)
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response

from apps.eln.models import Attachment, Experiment
from apps.orgs.models import Role
from apps.orgs.permissions import has_group_role, visible_group_ids, writable_group_ids

from . import spectra
from .models import InboxFile, InboxStatus, Instrument, hash_token

# lab-book codes: NMT-1, AB-0001, MR2-57 (initials up to 8, any number of digits)
CODE = re.compile(r"(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{0,7}-\d{1,6})(?!\d)")

KIND_BY_EXT = {
    "jdx": "NMR/IR (JCAMP)",
    "zip": "Raw data (zip)",
    "dx": "JCAMP",
    "fid": "NMR",
    "mzml": "MS",
    "mzxml": "MS",
    "raw": "MS",
    "cdf": "Chromatogram",
    "csv": "Data",
    "pdf": "Report",
    "png": "Image",
    "jpg": "Image",
}


class InstrumentTokenAuth(authentication.BaseAuthentication):
    """Header: `Authorization: Instrument ct_…`"""

    def authenticate(self, request):
        header = request.headers.get("Authorization", "")
        if not header.startswith("Instrument "):
            return None
        token = header.split(" ", 1)[1].strip()
        inst = Instrument.objects.filter(token_hash=hash_token(token), is_active=True).first()
        if inst is None:
            raise exceptions.AuthenticationFailed("Unknown or disabled instrument token.")
        request.instrument = inst
        return (None, inst)


class InstrumentSerializer(serializers.ModelSerializer):
    group_name = serializers.CharField(source="group.name", read_only=True, default="")
    pending = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = Instrument
        fields = [
            "id",
            "group",
            "group_name",
            "name",
            "kind",
            "location",
            "token_prefix",
            "is_active",
            "last_seen",
            "pending",
        ]
        read_only_fields = ["token_prefix", "last_seen"]


class InboxSerializer(serializers.ModelSerializer):
    instrument_name = serializers.CharField(source="instrument.name", read_only=True)
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default="")

    class Meta:
        model = InboxFile
        fields = [
            "id",
            "instrument",
            "instrument_name",
            "file",
            "name",
            "size",
            "sha256",
            "status",
            "experiment",
            "experiment_code",
            "created_at",
        ]


def _attach(experiment: Experiment, name: str, data: bytes, user=None) -> Attachment:
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    att = Attachment(
        experiment=experiment,
        name=name,
        kind=KIND_BY_EXT.get(ext, "Instrument"),
        description="Uploaded by instrument",
        uploaded_by=user,
    )
    att.file.save(name, ContentFile(data), save=False)
    att.save()
    return att


class InstrumentViewSet(viewsets.ModelViewSet):
    """Instruments and their upload tokens. PIs (and staff) register instruments."""

    serializer_class = InstrumentSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        from django.db.models import Count, Q

        qs = Instrument.objects.select_related("group").annotate(
            pending=Count("files", filter=Q(files__status=InboxStatus.PENDING))
        )
        u = self.request.user
        if not u.is_staff:
            qs = qs.filter(Q(group__isnull=True) | Q(group__in=visible_group_ids(u)))
        return qs

    def _check(self, group):
        u = self.request.user
        if group is None and not u.is_staff:
            raise exceptions.PermissionDenied("Only administrators manage shared instruments.")
        if group is not None and not has_group_role(u, group, Role.PI):
            raise exceptions.PermissionDenied("Only the group's PI can manage its instruments.")

    def perform_create(self, serializer):
        self._check(serializer.validated_data.get("group"))
        inst = Instrument(**serializer.validated_data)
        self._token = inst.new_token()
        inst.save()
        serializer.instance = inst

    def create(self, request, *args, **kwargs):
        resp = super().create(request, *args, **kwargs)
        resp.data["token"] = self._token  # shown once
        return resp

    def perform_update(self, serializer):
        self._check(serializer.instance.group)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance.group)
        instance.is_active = False
        instance.save(update_fields=["is_active"])

    @action(detail=True, methods=["post"], url_path="rotate-token")
    def rotate_token(self, request, pk=None):
        inst = self.get_object()
        self._check(inst.group)
        token = inst.new_token()
        inst.save()
        return Response({"token": token, "token_prefix": inst.token_prefix})


@extend_schema(request=serializers.Serializer, responses=InboxSerializer)
@api_view(["POST"])
@authentication_classes([InstrumentTokenAuth])
@permission_classes([permissions.AllowAny])
@parser_classes([MultiPartParser, FormParser])
def instrument_upload(request):
    """Called by chemtlab-agent. Files whose name contains a notebook code (e.g. AB-0042) are
    attached to that experiment directly; the rest wait in the inbox."""
    inst = getattr(request, "instrument", None)
    if inst is None:
        raise exceptions.NotAuthenticated("Instrument token required.")
    f = request.FILES.get("file")
    if f is None:
        raise exceptions.ValidationError({"file": "Missing."})
    data = f.read()
    digest = hashlib.sha256(data).hexdigest()
    inst.last_seen = timezone.now()
    inst.save(update_fields=["last_seen"])
    existing = InboxFile.objects.filter(instrument=inst, sha256=digest).first()
    if existing:
        return Response(InboxSerializer(existing).data, status=200)

    item = InboxFile(instrument=inst, name=f.name, size=len(data), sha256=digest)
    item.file.save(f.name, ContentFile(data), save=False)
    m = CODE.search(f.name)
    exp = Experiment.objects.filter(code__iexact=m.group(1)).first() if m else None
    if exp and not exp.is_locked and (inst.group_id is None or inst.group_id == exp.group_id):
        item.attachment = _attach(exp, f.name, data)
        item.experiment, item.status = exp, InboxStatus.ASSIGNED
    item.save()
    return Response(InboxSerializer(item).data, status=201)


class InboxViewSet(viewsets.ReadOnlyModelViewSet):
    """Files from instruments that could not be matched automatically."""

    serializer_class = InboxSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        from django.db.models import Q

        qs = InboxFile.objects.select_related("instrument", "experiment")
        u = self.request.user
        if not u.is_staff:
            qs = qs.filter(
                Q(instrument__group__isnull=True) | Q(instrument__group__in=visible_group_ids(u))
            )
        if s := self.request.query_params.get("status"):
            qs = qs.filter(status=s)
        return qs

    @action(detail=True, methods=["post"])
    def assign(self, request, pk=None):
        item = self.get_object()
        exp = get_object_or_404(Experiment, pk=request.data.get("experiment"))
        if exp.group_id not in writable_group_ids(request.user):
            raise exceptions.PermissionDenied("You cannot add files to this experiment.")
        if exp.is_locked:
            raise exceptions.ValidationError({"detail": "The experiment is signed."})
        item.file.open("rb")
        data = item.file.read()
        item.file.close()
        item.attachment = _attach(exp, item.name, data, request.user)
        item.experiment, item.status, item.assigned_by = exp, InboxStatus.ASSIGNED, request.user
        item.save()
        return Response(InboxSerializer(item).data)

    @action(detail=True, methods=["post"])
    def ignore(self, request, pk=None):
        item = self.get_object()
        item.status = InboxStatus.IGNORED
        item.save(update_fields=["status", "updated_at"])
        return Response(InboxSerializer(item).data)


@api_view(["GET"])
def attachment_spectrum(request, pk):
    """Spectrum data (x/y points) of a JCAMP-DX or CSV attachment, for the viewer."""
    att = get_object_or_404(Attachment.objects.select_related("experiment"), pk=pk)
    if not request.user.is_staff and att.experiment.group_id not in visible_group_ids(request.user):
        raise exceptions.NotFound()
    att.file.open("rb")
    try:
        data = att.file.read()
    finally:
        att.file.close()
    try:
        return Response(spectra.read_spectrum(att.name, data))
    except (spectra.SpectrumError, ValueError, IndexError) as e:
        raise exceptions.ValidationError({"detail": f"Cannot read spectrum: {e}"}) from e
