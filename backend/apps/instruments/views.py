import hashlib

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
from .folders import _attachment
from .models import InboxFile, InboxStatus, Instrument, WatchFolder, hash_token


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
    instrument_name = serializers.SerializerMethodField()
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default="")

    class Meta:
        model = InboxFile
        fields = [
            "id",
            "instrument",
            "instrument_name",
            "folder",
            "file",
            "link",
            "name",
            "size",
            "sha256",
            "status",
            "experiment",
            "experiment_code",
            "created_at",
        ]

    def get_instrument_name(self, i) -> str:
        if i.instrument_id:
            return i.instrument.name
        return f"Folder: {i.folder}" if i.folder_id else ""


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
        if "group" in serializer.validated_data:
            # moving it hands its files to the new group: the user must manage that one too
            self._check(serializer.validated_data["group"])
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
    from .folders import take_in
    from .models import LINK_ONLY_BYTES

    f = request.FILES.get("file")
    inst.last_seen = timezone.now()
    inst.save(update_fields=["last_seen"])
    if f is None:
        # a large file the agent only links (it stays on the instrument PC or share)
        link, name = str(request.data.get("link", "")).strip(), str(request.data.get("name", ""))
        sha = str(request.data.get("sha256", ""))
        try:
            size = int(request.data.get("size", 0))
        except (TypeError, ValueError):
            size = 0
        if not (link and name and len(sha) == 64):
            raise exceptions.ValidationError(
                {"file": "Missing (or give link, name, size, sha256)."}
            )
        before = InboxFile.objects.filter(instrument=inst, sha256=sha).exists()
        item = take_in(
            name=name,
            rel=str(request.data.get("rel") or name),
            size=size,
            sha=sha,
            data=None,
            link=link,
            instrument=inst,
            group_id=inst.group_id,
        )
        return Response(InboxSerializer(item).data, status=200 if before else 201)
    data = f.read()
    digest = hashlib.sha256(data).hexdigest()
    if InboxFile.objects.filter(instrument=inst, sha256=digest).exists():
        return Response(
            InboxSerializer(InboxFile.objects.filter(instrument=inst, sha256=digest).first()).data,
            status=200,
        )
    big = len(data) > LINK_ONLY_BYTES and request.data.get("link")
    item = take_in(
        name=f.name,
        rel=str(request.data.get("rel") or f.name),
        size=len(data),
        sha=digest,
        data=None if big else data,
        link=str(request.data.get("link", "")) if big else "",
        instrument=inst,
        group_id=inst.group_id,
    )
    return Response(InboxSerializer(item).data, status=201)


class InboxViewSet(viewsets.ReadOnlyModelViewSet):
    """Files from instruments that could not be matched automatically."""

    serializer_class = InboxSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        from django.db.models import Q

        qs = InboxFile.objects.select_related("instrument", "folder", "experiment")
        u = self.request.user
        if not u.is_staff:
            groups = visible_group_ids(u)
            qs = qs.filter(
                Q(instrument__isnull=False, instrument__group__isnull=True)
                | Q(instrument__group__in=groups)
                | Q(folder__group__in=groups)
                | Q(folder__owner=u)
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
        data = None
        if item.file:
            item.file.open("rb")
            data = item.file.read()
            item.file.close()
        item.attachment = _attachment(
            exp,
            item.name,
            data=data,
            link=item.link,
            size=item.size,
            sha=item.sha256,
            user=request.user,
        )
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


class WatchFolderSerializer(serializers.ModelSerializer):
    group_name = serializers.CharField(source="group.name", read_only=True, default="")
    owner_name = serializers.CharField(source="owner.display_name", read_only=True)
    reachable = serializers.SerializerMethodField()
    files_taken = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = WatchFolder
        fields = [
            "id",
            "name",
            "path",
            "pattern",
            "recursive",
            "is_active",
            "group",
            "group_name",
            "owner_name",
            "last_scan",
            "last_error",
            "reachable",
            "files_taken",
            "created_at",
        ]
        read_only_fields = ["last_scan", "last_error"]

    def get_reachable(self, f) -> bool:
        from .folders import can_read

        return can_read(f.path)

    def validate_group(self, g):
        if g is not None and g.id not in writable_group_ids(self.context["request"].user):
            raise serializers.ValidationError("You are not a member of this group.")
        return g

    def validate_path(self, v):
        from .folders import check_path

        try:
            return check_path(v, self.context["request"].user)
        except ValueError as e:
            raise serializers.ValidationError(str(e)) from e


class WatchFolderViewSet(viewsets.ModelViewSet):
    """Folders the server watches for instrument files (files over 10 MB are linked, not
    copied). Everyone sees their own and their groups' folders; owners and staff edit them."""

    serializer_class = WatchFolderSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        from django.db.models import Count, Q

        qs = WatchFolder.objects.select_related("group", "owner").annotate(
            files_taken=Count("files")
        )
        u = self.request.user
        if not u.is_staff:
            qs = qs.filter(Q(owner=u) | Q(group__in=visible_group_ids(u)))
        return qs

    def _own(self, f):
        u = self.request.user
        if not (u.is_staff or f.owner_id == u.id):
            raise exceptions.PermissionDenied(
                "Only who added the folder (or an administrator) changes it."
            )

    def perform_create(self, serializer):
        serializer.save(owner=self.request.user)

    def perform_update(self, serializer):
        self._own(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        self._own(instance)
        instance.delete()

    @action(detail=True, methods=["post"], url_path="scan-now")
    def scan_now(self, request, pk=None):
        from .folders import scan

        f = self.get_object()
        self._own(f)
        n = scan(f)
        f.refresh_from_db()
        return Response({"taken": n, "last_error": f.last_error})
