from django.db.models import Count, Q
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import viewsets
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.accounts.models import Capability
from apps.inventory.params import uuid_param
from apps.orgs.models import Role
from apps.orgs.permissions import has_group_role

from .models import PATH_SEPARATOR, Location
from .serializers import LocationSerializer

# bottles still physically there: not in the trash bin, not disposed
ACTIVE_CONTAINERS = Q(containers__trashed_at__isnull=True) & ~Q(containers__status="disposed")


def is_location_admin(user) -> bool:
    """Instance staff and inventory managers manage every place, shared or not."""
    return user.is_staff or user.has_capability(Capability.INVENTORY_MANAGER)


def can_manage(user, group) -> bool:
    """Shared locations: location admins only. Group locations: that group's PI/admin too."""
    if is_location_admin(user):
        return True
    return group is not None and has_group_role(user, group, Role.PI)


@extend_schema(
    parameters=[
        OpenApiParameter("parent", str, description="Children of this location ('root' for top)"),
        OpenApiParameter("under", str, description="Everything inside this location"),
        OpenApiParameter("q", str, description="Search name, path or barcode"),
    ]
)
class LocationViewSet(viewsets.ModelViewSet):
    """The location tree. Everyone reads it; staff manage shared places (site, buildings,
    shared rooms), group PIs manage their group's places and add places inside them."""

    serializer_class = LocationSerializer

    def get_queryset(self):
        qs = Location.objects.annotate(
            container_count=Count("containers", filter=ACTIVE_CONTAINERS, distinct=True),
            child_count=Count("children", distinct=True),
        ).order_by("path")
        params = self.request.query_params
        if parent := params.get("parent"):
            qs = (
                qs.filter(parent__isnull=True)
                if parent == "root"
                else qs.filter(parent=uuid_param(params, "parent"))
            )
        if under := uuid_param(params, "under"):
            top = Location.objects.filter(pk=under).first()
            qs = qs.filter(path__startswith=top.path + PATH_SEPARATOR) if top else qs.none()
        if q := params.get("q"):
            qs = qs.filter(Q(path__icontains=q) | Q(barcode=q))
        return qs

    def placements(self) -> dict:
        """Where each location is drawn on the lab maps (map items and whole lab maps)."""
        if not hasattr(self, "_placements"):
            from apps.labs.models import LabMap, MapItem

            out: dict = {}
            for it in MapItem.objects.filter(storage__isnull=False).select_related("map"):
                out.setdefault(it.storage_id, []).append(
                    {"item": str(it.id), "map": str(it.map_id), "map_name": it.map.name}
                )
            for m in LabMap.objects.filter(location__isnull=False):
                out.setdefault(m.location_id, []).append(
                    {"item": None, "map": str(m.id), "map_name": m.name}
                )
            self._placements = out
        return self._placements

    def _check_parent(self, parent):
        """Placing something inside a location needs the right to manage that location."""
        if parent is not None and not can_manage(self.request.user, parent.group):
            raise PermissionDenied(f"You cannot add or move places inside {parent.path}.")

    def perform_create(self, serializer):
        group = serializer.validated_data.get("group")
        if not can_manage(self.request.user, group):
            raise PermissionDenied("You cannot create locations here.")
        parent = serializer.validated_data.get("parent")
        if parent is None and not is_location_admin(self.request.user):
            raise PermissionDenied("Only administrators add top-level places (sites, buildings).")
        self._check_parent(parent)
        serializer.save()

    def perform_update(self, serializer):
        new_group = serializer.validated_data.get("group", serializer.instance.group)
        if not (
            can_manage(self.request.user, serializer.instance.group)
            and can_manage(self.request.user, new_group)
        ):
            raise PermissionDenied("You cannot change this location.")
        if "parent" in serializer.validated_data:
            new_parent = serializer.validated_data["parent"]
            if new_parent != serializer.instance.parent:
                if new_parent is None and not is_location_admin(self.request.user):
                    raise PermissionDenied("Only administrators make top-level places.")
                self._check_parent(new_parent)
        serializer.save()

    def perform_destroy(self, instance):
        if not can_manage(self.request.user, instance.group):
            raise PermissionDenied("You cannot delete this location.")
        if instance.children.exists():
            raise ValidationError("Move or delete the places inside it first.")
        n = instance.containers.filter(trashed_at__isnull=True).exclude(status="disposed").count()
        if n:
            raise ValidationError(f"Move its {n} container(s) somewhere else first.")
        instance.delete()
