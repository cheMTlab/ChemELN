from django.core.exceptions import ValidationError as DjangoValidationError
from django.db.models import Count
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.accounts.models import Capability, User
from apps.inventory.params import uuid_param
from apps.notifications.services import notify

from .models import SEAT_KINDS, ItemStatus, LabManagerAssignment, LabMap, LabTool, MapItem, Seat

WRITE_ACTIONS = ("create", "update", "partial_update", "destroy")


def _chain(lab_map):
    """The map and every map above it (floor, building, site)."""
    seen = []
    while lab_map is not None and lab_map not in seen:
        seen.append(lab_map)
        lab_map = lab_map.parent
    return seen


def is_manager(user, lab_map=None) -> bool:
    """Instance-wide lab managers (capability) manage every map. A PhD/PostDoc assigned to a
    lab manages that lab and the maps inside it."""
    if user.has_capability(Capability.LAB_MANAGER):
        return True
    if lab_map is None or not user.is_authenticated:
        return False
    return LabManagerAssignment.objects.filter(
        user=user, lab__in=[m.pk for m in _chain(lab_map)]
    ).exists()


def manages_any_lab(user) -> bool:
    return is_manager(user) or (
        user.is_authenticated and LabManagerAssignment.objects.filter(user=user).exists()
    )


def managers(lab_map=None):
    everyone = [
        u
        for u in User.objects.filter(is_active=True)
        if u.is_staff or Capability.LAB_MANAGER in (u.capabilities or [])
    ]
    if lab_map is not None:
        assigned = User.objects.filter(
            is_active=True, managed_labs__lab__in=[m.pk for m in _chain(lab_map)]
        ).distinct()
        everyone += [u for u in assigned if u not in everyone]
    return everyone


class ManagerWrites:
    """Writes need a lab manager of the map concerned (the map itself, or the item's map)."""

    def _map_of(self, obj):
        return obj if isinstance(obj, LabMap) else obj.map

    def check_permissions(self, request):
        super().check_permissions(request)
        if self.action in WRITE_ACTIONS and not manages_any_lab(request.user):
            raise PermissionDenied("Only lab managers can change the maps.")

    def check_object_permissions(self, request, obj):
        super().check_object_permissions(request, obj)
        if self.action in WRITE_ACTIONS and not is_manager(request.user, self._map_of(obj)):
            raise PermissionDenied("You do not manage this lab.")

    def perform_create(self, serializer):
        target = serializer.validated_data.get("map") or serializer.validated_data.get("parent")
        if not is_manager(self.request.user, target):
            raise PermissionDenied("You do not manage this lab.")
        super().perform_create(serializer)

    def perform_update(self, serializer):
        d = serializer.validated_data
        target = d.get("map") or d.get("parent")
        if target is not None and not is_manager(self.request.user, target):
            raise PermissionDenied("You do not manage that lab.")
        super().perform_update(serializer)


class MapItemSerializer(serializers.ModelSerializer):
    people = serializers.SerializerMethodField()
    instrument_name = serializers.CharField(source="instrument.name", read_only=True, default="")
    storage_path = serializers.CharField(source="storage.path", read_only=True, default="")
    storage_kind = serializers.CharField(source="storage.kind", read_only=True, default="")
    link_map_name = serializers.CharField(source="link_map.name", read_only=True, default="")
    inspection_due = serializers.SerializerMethodField()

    class Meta:
        model = MapItem
        fields = [
            "id",
            "map",
            "kind",
            "label",
            "x",
            "y",
            "w",
            "h",
            "capacity",
            "instrument",
            "instrument_name",
            "storage",
            "storage_path",
            "storage_kind",
            "link_map",
            "link_map_name",
            "status",
            "status_note",
            "inspected_on",
            "inspect_every_days",
            "inspection_due",
            "notes",
            "people",
        ]

    def get_people(self, it):
        return [{"id": str(s.user_id), "name": s.user.display_name} for s in it.seats.all()]

    def get_inspection_due(self, it):
        from datetime import timedelta

        if not it.inspect_every_days:
            return None
        if not it.inspected_on:
            return "now"
        return (it.inspected_on + timedelta(days=it.inspect_every_days)).isoformat()

    def validate(self, data):
        m = data.get("map") or getattr(self.instance, "map", None)
        w, h = (
            data.get("w", getattr(self.instance, "w", 1)),
            data.get("h", getattr(self.instance, "h", 1)),
        )
        if w <= 0 or h <= 0:
            raise ValidationError("Width and depth must be positive.")
        for k in ("x", "y"):
            if k in data:
                data[k] = round(data[k], 2)
        if data.get("link_map") is not None and m and data["link_map"].id == m.id:
            raise ValidationError({"link_map": "A room cannot link to its own map."})
        return data


class LabMapSerializer(serializers.ModelSerializer):
    item_count = serializers.IntegerField(read_only=True, default=0)
    people_count = serializers.IntegerField(read_only=True, default=0)
    group_name = serializers.CharField(source="group.name", read_only=True, default="")
    location_path = serializers.CharField(source="location.path", read_only=True, default="")

    class Meta:
        model = LabMap
        fields = [
            "id",
            "parent",
            "kind",
            "name",
            "location",
            "location_path",
            "group",
            "group_name",
            "width",
            "height",
            "level",
            "background",
            "notes",
            "item_count",
            "people_count",
        ]

    def validate(self, data):
        for k in ("width", "height"):
            if k in data and not (1 <= data[k] <= 1000):
                raise ValidationError({k: "Between 1 and 1000 m."})
        node = data.get("parent")
        while node is not None:
            if self.instance and node.pk == self.instance.pk:
                raise ValidationError({"parent": "A map cannot be inside itself."})
            node = node.parent
        return data


class LabMapViewSet(ManagerWrites, viewsets.ModelViewSet):
    """Everyone reads the maps; lab managers draw them."""

    serializer_class = LabMapSerializer
    pagination_class = None

    def get_queryset(self):
        return LabMap.objects.select_related("group", "location").annotate(
            item_count=Count("items", distinct=True), people_count=Count("seats", distinct=True)
        )

    def retrieve(self, request, *args, **kwargs):
        m = self.get_object()
        items = m.items.select_related("instrument", "storage", "link_map").prefetch_related(
            "seats__user"
        )
        unplaced = m.seats.filter(item__isnull=True).select_related("user")
        return Response(
            {
                **self.get_serializer(m).data,
                "items": MapItemSerializer(items, many=True).data,
                "unplaced": [{"id": str(s.user_id), "name": s.user.display_name} for s in unplaced],
                "children": LabMapSerializer(m.children.all(), many=True).data,
            }
        )

    @action(detail=True, methods=["get"])
    def scene(self, request, pk=None):
        """Everything the 3D view draws in one go: the map, its floors (child maps, lowest
        first) with their items, and what is stored in each cabinet and room. ?q= lights up
        the places holding a chemical (name, CAS, formula, synonym)."""
        from apps.inventory.views import visible_containers

        from . import stock

        m = self.get_object()
        floors = list(
            self.get_queryset()
            .filter(parent=m)
            .order_by("level", "name")
            .prefetch_related(
                "items__seats__user", "items__instrument", "items__storage", "items__link_map"
            )
        )
        own = list(
            m.items.select_related("instrument", "storage", "link_map").prefetch_related(
                "seats__user"
            )
        )
        every = own + [it for f in floors for it in f.items.all()]
        q = request.query_params.get("q", "")
        return Response(
            {
                **self.get_serializer(m).data,
                "items": MapItemSerializer(own, many=True).data,
                "floors": [
                    {
                        **LabMapSerializer(f).data,
                        "items": MapItemSerializer(f.items.all(), many=True).data,
                    }
                    for f in floors
                ],
                "stats": stock.item_stats(every, visible_containers(request.user), q),
                "q": q,
            }
        )

    @action(detail=False, methods=["get"])
    def find(self, request):
        """Where is it? ?location=<inventory location id> gives the way there on the maps."""
        from apps.locations.models import Location

        from . import stock

        try:
            loc = Location.objects.filter(pk=request.query_params.get("location") or None).first()
        except (ValueError, DjangoValidationError):
            loc = None
        if loc is None:
            raise ValidationError({"location": "Unknown location."})
        return Response(stock.where_is(loc) or {"trail": [], "rest": loc.path, "path": loc.path})


class MapItemViewSet(ManagerWrites, viewsets.ModelViewSet):
    serializer_class = MapItemSerializer
    pagination_class = None

    def get_queryset(self):
        qs = MapItem.objects.select_related("instrument", "storage", "link_map").prefetch_related(
            "seats__user"
        )
        if map_id := uuid_param(self.request.query_params, "map"):
            qs = qs.filter(map=map_id)
        if self.request.query_params.get("attention") in ("1", "true"):
            qs = qs.exclude(status=ItemStatus.OK)
        return qs

    @action(detail=True, methods=["post"])
    def report(self, request, pk=None):
        """Anyone: flag an item (running low, needs attention, out of order) for the lab
        managers; lab managers also set it back to OK and log an inspection."""
        it = self.get_object()
        status = request.data.get("status", ItemStatus.ATTENTION)
        if status not in ItemStatus.values:
            raise ValidationError({"status": "Unknown status."})
        if status == ItemStatus.OK and not is_manager(request.user, it.map):
            raise PermissionDenied("Only lab managers clear a report.")
        it.status = status
        it.status_note = str(request.data.get("note", ""))[:300]
        if request.data.get("inspected") and is_manager(request.user, it.map):
            from datetime import date

            it.inspected_on = date.today()
        it.save()
        if status != ItemStatus.OK:
            notify(
                [u for u in managers(it.map) if u.id != request.user.id],
                "lab_report",
                f"{it} in {it.map}: {it.get_status_display().lower()}",
                f"{request.user.display_name}: {it.status_note}".strip(": "),
                f"/labs?map={it.map_id}&item={it.id}",
            )
        return Response(self.get_serializer(it).data)


class SeatSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.display_name", read_only=True)
    map_name = serializers.CharField(source="map.name", read_only=True, default="")
    item_label = serializers.SerializerMethodField()

    class Meta:
        model = Seat
        fields = ["id", "user", "user_name", "map", "map_name", "item", "item_label", "updated_at"]

    def get_item_label(self, s):
        return str(s.item) if s.item else ""

    def validate(self, data):
        m = data.get("map", getattr(self.instance, "map", None))
        it = data.get("item", getattr(self.instance, "item", None))
        if it is not None:
            if m is None or it.map_id != m.id:
                raise ValidationError({"item": "Pick a place in the chosen lab."})
            if it.kind not in SEAT_KINDS:
                raise ValidationError({"item": "Pick a fume hood, bench, desk or glovebox."})
        return data


def _check_room(item, user, force=False):
    if item is None or force:
        return
    taken = item.seats.exclude(user=user).count()
    if item.capacity and taken >= item.capacity:
        raise ValidationError(
            {"item": f"{item} is full ({taken}/{item.capacity}). Ask the lab manager."}
        )


class SeatViewSet(viewsets.ModelViewSet):
    """Who works where. Lab managers place anyone; a newcomer chooses their own place once
    (POST/GET /mine/), after which only a lab manager moves them."""

    serializer_class = SeatSerializer
    pagination_class = None

    def get_queryset(self):
        qs = Seat.objects.select_related("user", "map", "item")
        if map_id := uuid_param(self.request.query_params, "map"):
            qs = qs.filter(map=map_id)
        return qs

    def check_permissions(self, request):
        super().check_permissions(request)
        if self.action in WRITE_ACTIONS and not manages_any_lab(request.user):
            raise PermissionDenied("Only lab managers move people.")

    def check_object_permissions(self, request, obj):
        super().check_object_permissions(request, obj)
        if self.action in WRITE_ACTIONS and not is_manager(request.user, obj.map):
            raise PermissionDenied("You do not manage this lab.")

    def _check_target(self, serializer):
        target = serializer.validated_data.get("map")
        if target is None and serializer.validated_data.get("item") is not None:
            target = serializer.validated_data["item"].map
        if not is_manager(self.request.user, target):
            raise PermissionDenied("You do not manage that lab.")

    def perform_create(self, serializer):
        self._check_target(serializer)
        _check_room(serializer.validated_data.get("item"), serializer.validated_data["user"], True)
        serializer.save(assigned_by=self.request.user)

    def perform_update(self, serializer):
        self._check_target(serializer)
        serializer.save(assigned_by=self.request.user)

    @action(detail=False, methods=["get", "post"])
    def mine(self, request):
        seat = Seat.objects.filter(user=request.user).select_related("map", "item").first()
        if request.method == "GET":
            return Response(
                {
                    "seat": SeatSerializer(seat).data if seat else None,
                    "maps_exist": LabMap.objects.filter(kind="lab").exists(),
                    "can_change": seat is None or is_manager(request.user, seat.map),
                }
            )
        if seat is not None and not is_manager(request.user, seat.map):
            raise PermissionDenied("You already have a place: ask a lab manager to move you.")
        data = {k: request.data.get(k) or None for k in ("map", "item")}
        s = SeatSerializer(seat, data={**data, "user": request.user.id})
        s.is_valid(raise_exception=True)
        _check_room(
            s.validated_data.get("item"),
            request.user,
            is_manager(request.user, s.validated_data.get("map")),
        )
        s.save(assigned_by=request.user)
        return Response(s.data, status=201 if seat is None else 200)

    @action(detail=False, methods=["get"])
    def unplaced(self, request):
        """People with no place yet (for lab managers)."""
        if not manages_any_lab(request.user):
            raise PermissionDenied("Only lab managers.")
        people = User.objects.filter(is_active=True, lab_seat__isnull=True)
        return Response(
            [{"id": str(u.id), "name": u.display_name, "email": u.email} for u in people]
        )


# --- lab tools added by lab managers --------------------------------------------------------

import re  # noqa: E402

EXPR = re.compile(r"^[\w\s+\-*/^().,]{1,500}$")
KEY = re.compile(r"^[A-Za-z_]\w{0,30}$")


class LabToolSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(
        source="created_by.get_full_name", read_only=True, default=""
    )

    class Meta:
        model = LabTool
        fields = [
            "id",
            "kind",
            "name",
            "category",
            "description",
            "keywords",
            "builtin",
            "spec",
            "created_by_name",
            "updated_at",
        ]

    def validate(self, data):
        kind = data.get("kind") or getattr(self.instance, "kind", None)
        spec = data.get("spec", getattr(self.instance, "spec", {})) or {}
        if len(str(spec)) > 200_000:
            raise ValidationError({"spec": "Too large (200 kB at most)."})
        if kind == "hide":
            if not (data.get("builtin") or getattr(self.instance, "builtin", "")):
                raise ValidationError({"builtin": "Which built-in tool to hide?"})
            return data
        if not (data.get("name") or getattr(self.instance, "name", "")):
            raise ValidationError({"name": "Give the tool a name."})
        if kind == "calc":
            inputs, outputs = spec.get("inputs") or [], spec.get("outputs") or []
            if not outputs or len(inputs) > 30 or len(outputs) > 20:
                raise ValidationError({"spec": "1-20 results and up to 30 inputs."})
            keys = set()
            for i in inputs:
                if not KEY.match(str(i.get("key", ""))):
                    raise ValidationError(
                        {"spec": f"Input key {i.get('key')!r}: letters, digits, _"}
                    )
                keys.add(i["key"])
            for o in outputs:
                if not EXPR.match(str(o.get("expr", ""))):
                    raise ValidationError(
                        {"spec": f"Formula {o.get('expr')!r}: use + - * / ^ ( ) only"}
                    )
        elif kind == "table":
            cols, rows = spec.get("columns") or [], spec.get("rows") or []
            if not cols or len(cols) > 30 or len(rows) > 5000:
                raise ValidationError({"spec": "1-30 columns and up to 5000 rows."})
        elif kind == "link":
            url = str(spec.get("url", ""))
            if not re.match(r"^(https?://|/)", url):
                raise ValidationError({"spec": "The link must start with http(s):// or /"})
        return data


class LabToolViewSet(viewsets.ModelViewSet):
    """Everyone reads; lab managers add, change, remove, or hide built-in tools."""

    serializer_class = LabToolSerializer
    queryset = LabTool.objects.select_related("created_by")
    pagination_class = None

    def check_permissions(self, request):
        super().check_permissions(request)
        if request.method not in ("GET", "HEAD", "OPTIONS") and not is_manager(request.user):
            raise PermissionDenied("Only lab managers can change the lab tools.")

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)


# --- lab managers of single labs ------------------------------------------------------------


class LabManagerAssignmentSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.display_name", read_only=True)
    lab_name = serializers.CharField(source="lab.name", read_only=True)

    class Meta:
        model = LabManagerAssignment
        fields = ["id", "user", "user_name", "lab", "lab_name", "created_at"]

    def validate_lab(self, lab):
        if lab.kind != "lab":
            raise ValidationError("Choose a lab, not a site, building or floor.")
        return lab

    def validate_user(self, user):
        from apps.orgs.models import Role

        if not user.memberships.filter(role__in=[Role.PHD, Role.POSTDOC]).exists():
            raise ValidationError("A lab manager must be a PhD or PostDoc of a group.")
        return user


class LabManagerAssignmentViewSet(viewsets.ModelViewSet):
    """Who manages which lab. Everyone reads; instance-wide lab managers and user managers
    assign."""

    serializer_class = LabManagerAssignmentSerializer
    pagination_class = None
    http_method_names = ["get", "post", "delete", "head", "options"]

    def get_queryset(self):
        qs = LabManagerAssignment.objects.select_related("user", "lab")
        if lab := uuid_param(self.request.query_params, "lab"):
            qs = qs.filter(lab=lab)
        if user := uuid_param(self.request.query_params, "user"):
            qs = qs.filter(user=user)
        return qs

    def check_permissions(self, request):
        super().check_permissions(request)
        u = request.user
        if request.method not in ("GET", "HEAD", "OPTIONS") and not (
            is_manager(u) or u.has_capability(Capability.USER_MANAGER)
        ):
            raise PermissionDenied("Only instance lab managers and user managers assign labs.")

    def perform_create(self, serializer):
        serializer.save(assigned_by=self.request.user)
