from django.db.models import Count, F, Q, Sum
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import permissions, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.accounts.models import Capability
from apps.chemistry.models import Compound
from apps.inventory.models import Container
from apps.inventory.params import uuid_param
from apps.inventory.serializers import ContainerSerializer
from apps.locations.models import Location
from apps.orgs.models import Role
from apps.orgs.permissions import (
    group_ids_with_role,
    has_group_role,
    visible_group_ids,
    writable_group_ids,
)

from . import prices, services
from .models import CostCentre, Order, OrderStatus, Supplier, SupplierOffer
from .serializers import (
    CostCentreSerializer,
    OrderEventSerializer,
    OrderSerializer,
    ReceiveSerializer,
    SupplierOfferSerializer,
    SupplierSerializer,
    TransitionSerializer,
)


def sees_all_orders(user) -> bool:
    return any(user.has_capability(c) for c in (Capability.PURCHASING, Capability.ORDER_APPROVER))


class PurchasingOrReadOnly(permissions.BasePermission):
    def has_permission(self, request, view):
        if not request.user.is_authenticated:
            return False
        if request.method in permissions.SAFE_METHODS:
            return True
        return request.user.has_capability(Capability.PURCHASING) or bool(
            group_ids_with_role(request.user, Role.PI)
        )


class InventoryEditorOrReadOnly(permissions.BasePermission):
    """Everyone reads; whoever can edit the inventory (a member of a group, purchasing, the
    inventory manager) can add, rename or remove suppliers."""

    def has_permission(self, request, view):
        if not request.user.is_authenticated:
            return False
        if request.method in permissions.SAFE_METHODS:
            return True
        u = request.user
        return (
            u.has_capability(Capability.PURCHASING)
            or u.has_capability(Capability.INVENTORY_MANAGER)
            or bool(writable_group_ids(u))
        )


class SupplierViewSet(viewsets.ModelViewSet):
    """Supplier list: about 50 known suppliers to start with, edited by inventory editors."""

    queryset = Supplier.objects.all()
    serializer_class = SupplierSerializer
    permission_classes = [InventoryEditorOrReadOnly]


@extend_schema(parameters=[OpenApiParameter("compound", str)])
class SupplierOfferViewSet(viewsets.ModelViewSet):
    """Catalogue prices. Everyone reads and adds; the author, purchasing staff and PIs edit."""

    serializer_class = SupplierOfferSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        qs = SupplierOffer.objects.select_related("supplier", "added_by")
        if compound := uuid_param(self.request.query_params, "compound"):
            qs = qs.filter(compound=compound)
        return qs

    def _check(self, offer):
        user = self.request.user
        if offer.added_by_id == user.id or PurchasingOrReadOnly().has_permission(
            self.request, self
        ):
            return
        raise PermissionDenied(
            "Only the person who added this price, or purchasing, can change it."
        )

    def perform_create(self, serializer):
        serializer.save(added_by=self.request.user)

    def perform_update(self, serializer):
        self._check(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance)
        instance.delete()


@extend_schema(responses=dict)
@api_view(["POST"])
def parse_price_text(request):
    """Turn text copied from a supplier's product page into package sizes and prices."""
    text = str(request.data.get("text", ""))[:20000]
    return Response({"rows": prices.parse_price_text(text)})


@extend_schema(responses=dict)
@api_view(["GET"])
def compound_prices(request, pk):
    """Every known price for a compound (offers, past orders, bought bottles), cheapest first."""
    compound = get_object_or_404(Compound, pk=pk)
    return Response(prices.compare(compound, request.user))


class CostCentreViewSet(viewsets.ModelViewSet):
    """Budgets. Group members see their group's; PIs manage them."""

    serializer_class = CostCentreSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        qs = CostCentre.objects.select_related("group")
        user = self.request.user
        if not sees_all_orders(user):
            qs = qs.filter(group__in=visible_group_ids(user))
        if group := uuid_param(self.request.query_params, "group"):
            qs = qs.filter(group=group)
        return qs

    def _check(self, group):
        if not has_group_role(self.request.user, group, Role.PI):
            raise PermissionDenied("Only the group's PI or admin can manage its budgets.")

    def perform_create(self, serializer):
        self._check(serializer.validated_data["group"])
        serializer.save()

    def perform_update(self, serializer):
        self._check(serializer.instance.group)
        new_group = serializer.validated_data.get("group")
        if new_group is not None and new_group.pk != serializer.instance.group_id:
            # its orders stay with the old group: a budget never moves to another group
            raise ValidationError({"group": "A cost centre cannot move to another group."})
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance.group)
        if instance.orders.exists():
            raise ValidationError("Cost centre has orders; deactivate it instead.")
        instance.delete()


@extend_schema(
    parameters=[
        OpenApiParameter("status", str, description="Comma-separated, or 'open'"),
        OpenApiParameter("group", str),
        OpenApiParameter("mine", bool),
        OpenApiParameter("q", str),
        OpenApiParameter("to_approve", bool, description="Orders the user can approve"),
    ]
)
class OrderViewSet(viewsets.ModelViewSet):
    """Reagent orders. Members request for their group; PIs/approvers approve; central
    purchasing (or the PI) places the order and receives it into the inventory."""

    serializer_class = OrderSerializer
    permission_classes = [permissions.IsAuthenticated]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def get_queryset(self):
        user = self.request.user
        qs = Order.objects.select_related(
            "compound", "group", "requested_by", "decided_by", "supplier", "cost_centre"
        ).prefetch_related("containers")
        if not sees_all_orders(user):
            qs = qs.filter(group__in=visible_group_ids(user))
        if self.action != "list":
            return qs
        p = self.request.query_params
        if status := p.get("status"):
            qs = qs.filter(status__in=OrderStatus.OPEN if status == "open" else status.split(","))
        if group := uuid_param(p, "group"):
            qs = qs.filter(group=group)
        if p.get("mine") in ("1", "true"):
            qs = qs.filter(requested_by=user)
        if p.get("to_approve") in ("1", "true"):
            qs = qs.filter(status=OrderStatus.SUBMITTED)
            if not user.has_capability(Capability.ORDER_APPROVER):
                qs = qs.filter(group__in=group_ids_with_role(user, Role.PI))
        if q := p.get("q"):
            qs = qs.filter(
                Q(number__icontains=q)
                | Q(item_name__icontains=q)
                | Q(cas__icontains=q)
                | Q(catalog_number__icontains=q)
                | Q(po_number__icontains=q)
            )
        return qs

    def perform_create(self, serializer):
        serializer.save(requested_by=self.request.user)

    @action(detail=False, methods=["post"])
    def prefill(self, request):
        """Order by structure (or CAS/name): what is in the inventory, and the details of the
        last order of it in the past year (supplier, catalogue no., size, price), to edit."""
        from datetime import timedelta

        from django.utils import timezone

        from apps.chemistry import rdkit_utils
        from apps.chemistry.resolve import resolve
        from apps.inventory.views import visible_containers

        text = (request.data.get("structure") or "").strip()
        compound = None
        if cid := request.data.get("compound"):
            compound = Compound.objects.filter(pk=cid).first()
        elif text:
            try:
                found = resolve(text)
                info = rdkit_utils.analyse(found["structure"] if found else text)
            except Exception as e:  # noqa: BLE001 - unreadable input
                raise ValidationError({"structure": str(e)}) from e
            compound = Compound.objects.filter(inchikey=info.inchikey).first()
            if compound is None:
                return Response(
                    {
                        "compound": None,
                        "smiles": info.smiles,
                        "formula": info.formula,
                        "name": found["name"] if found else "",
                        "cas": found["cas"] if found else "",
                        "in_stock": [],
                        "last_order": None,
                    }
                )
        if compound is None:
            raise ValidationError(
                {"structure": "Draw a structure, or give a CAS number or a name."}
            )
        stock = (
            visible_containers(request.user)
            .filter(compound=compound, trashed_at__isnull=True)
            .exclude(status__in=["finished", "empty", "disposed"])
        )
        since = timezone.now() - timedelta(days=365)
        last = (
            self.get_queryset()
            .filter(compound=compound, created_at__gte=since)
            .exclude(status__in=[OrderStatus.DRAFT, OrderStatus.CANCELLED, OrderStatus.REJECTED])
            .order_by("-created_at")
            .first()
        )
        last_order = None
        if last:
            last_order = {
                "number": last.number,
                "date": last.created_at.date().isoformat(),
                "supplier": str(last.supplier_id) if last.supplier_id else None,
                "supplier_name": last.supplier.name if last.supplier_id else last.supplier_name,
                "catalog_number": last.catalog_number,
                "package_amount": str(last.package_amount),
                "package_unit": last.package_unit,
                "quantity": last.quantity,
                "unit_price": str(last.unit_price) if last.unit_price is not None else None,
                "currency": last.currency,
                "purity": str(last.purity) if last.purity else None,
                "grade": last.grade,
                "cost_centre": str(last.cost_centre_id) if last.cost_centre_id else None,
            }
        return Response(
            {
                "compound": str(compound.id),
                "name": compound.name,
                "cas": compound.cas,
                "smiles": compound.smiles,
                "formula": compound.formula,
                "in_stock": ContainerSerializer(
                    stock[:10], many=True, context={"request": request}
                ).data,
                "last_order": last_order,
            }
        )

    def perform_update(self, serializer):
        order = serializer.instance
        user = self.request.user
        if order.status in (OrderStatus.DRAFT, OrderStatus.REJECTED):
            if order.requested_by_id != user.id and not has_group_role(user, order.group, Role.PI):
                raise PermissionDenied("Only the requester or the PI can edit this order.")
        elif not services.can_receive(user, order):
            raise PermissionDenied("You cannot change this order.")
        serializer.save()

    def perform_destroy(self, order):
        if order.status != OrderStatus.DRAFT or order.requested_by_id != self.request.user.id:
            raise ValidationError("Only your own drafts can be deleted; cancel other orders.")
        order.delete()

    def _run(self, fn):
        try:
            return fn()
        except services.OrderPermissionError as e:
            raise PermissionDenied(str(e)) from e
        except services.OrderError as e:
            raise ValidationError({"detail": str(e)}) from e

    @extend_schema(request=TransitionSerializer, responses=OrderSerializer)
    @action(detail=True, methods=["post"])
    def transition(self, request, pk=None):
        """Workflow step: submit, approve, reject, place (ordered), cancel."""
        s = TransitionSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        order = self._run(
            lambda: services.transition(
                self.get_object(),
                d["action"],
                request.user,
                note=d["note"],
                po_number=d.get("po_number"),
                expected_date=d.get("expected_date"),
                override_budget=d["override_budget"],
            )
        )
        return Response(self.get_serializer(order).data)

    @extend_schema(request=ReceiveSerializer, responses=ContainerSerializer(many=True))
    @action(detail=True, methods=["post"])
    def receive(self, request, pk=None):
        """Book packages in: creates one labelled inventory container per package."""
        s = ReceiveSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        location = get_object_or_404(Location, pk=d["location"]) if d.get("location") else None
        containers = self._run(
            lambda: services.receive(
                self.get_object(),
                request.user,
                quantity=d["quantity"],
                location=location,
                lot_number=d["lot_number"],
                expiry_date=d.get("expiry_date"),
                note=d["note"],
            )
        )
        return Response(ContainerSerializer(containers, many=True).data, status=201)

    @action(detail=True, methods=["get"])
    def events(self, request, pk=None):
        return Response(OrderEventSerializer(self.get_object().events.all(), many=True).data)

    @action(detail=False, methods=["get"])
    def summary(self, request):
        """Counts per status plus open spend, for the dashboard."""
        qs = self.get_queryset()
        counts = dict(qs.values_list("status").annotate(n=Count("id")))
        to_approve = self.get_queryset().filter(status=OrderStatus.SUBMITTED)
        if not request.user.has_capability(Capability.ORDER_APPROVER):
            to_approve = to_approve.filter(group__in=group_ids_with_role(request.user, Role.PI))
        open_spend = qs.filter(
            status__in=[OrderStatus.APPROVED, OrderStatus.ORDERED, OrderStatus.PARTIAL]
        ).aggregate(s=Sum(F("unit_price") * F("quantity")))["s"]
        return Response(
            {
                "by_status": counts,
                "to_approve": to_approve.count(),
                "to_receive": qs.filter(
                    status__in=[OrderStatus.ORDERED, OrderStatus.PARTIAL]
                ).count(),
                "open_spend": open_spend,
            }
        )


@extend_schema(responses=OrderSerializer)
@api_view(["POST"])
def reorder_container(request, pk):
    """Draft a new order from an existing container (same product, supplier, size)."""
    container = get_object_or_404(Container, pk=pk)
    if not has_group_role(request.user, container.group, Role.MEMBER):
        raise PermissionDenied("Only members of the owning group can re-order.")
    order = services.reorder_from_container(container, request.user)
    return Response(OrderSerializer(order, context={"request": request}).data, status=201)
