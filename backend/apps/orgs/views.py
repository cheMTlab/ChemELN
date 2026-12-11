from django.http import Http404
from django.shortcuts import get_object_or_404
from rest_framework import mixins, viewsets
from rest_framework.exceptions import PermissionDenied

from .models import Department, Institution, Membership, ResearchGroup, Role
from .permissions import (
    GroupManagerOrReadOnly,
    IsStaffOrReadOnly,
    can_manage_members,
    is_member,
    is_pi,
)
from .serializers import (
    DepartmentSerializer,
    InstitutionSerializer,
    MembershipSerializer,
    ResearchGroupSerializer,
)


class InstitutionViewSet(viewsets.ModelViewSet):
    queryset = Institution.objects.all()
    serializer_class = InstitutionSerializer
    permission_classes = [IsStaffOrReadOnly]


class DepartmentViewSet(viewsets.ModelViewSet):
    queryset = Department.objects.select_related("institution")
    serializer_class = DepartmentSerializer
    permission_classes = [IsStaffOrReadOnly]


class ResearchGroupViewSet(viewsets.ModelViewSet):
    """Staff see every group; other users see only groups they belong to.

    Only staff create or delete groups; PIs and IT technicians may edit their group.
    """

    serializer_class = ResearchGroupSerializer
    permission_classes = [GroupManagerOrReadOnly]

    def get_queryset(self):
        qs = ResearchGroup.objects.select_related("department").prefetch_related("memberships")
        if self.request.user.is_staff:
            return qs
        return qs.filter(memberships__user=self.request.user).distinct()

    def perform_create(self, serializer):
        if not self.request.user.is_staff:
            raise PermissionDenied("Only instance administrators can create groups.")
        serializer.save()

    def perform_destroy(self, instance):
        if not self.request.user.is_staff:
            raise PermissionDenied("Only instance administrators can delete groups.")
        instance.delete()


class MembershipViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Members of one group. Anyone in the group can list; PIs and IT technicians manage.

    Only a PI (or a user manager / staff) may make someone a PI, or change or remove a PI, so
    an IT technician cannot hand themselves research access."""

    serializer_class = MembershipSerializer

    def get_group(self) -> ResearchGroup:
        group = get_object_or_404(ResearchGroup, pk=self.kwargs["group_pk"])
        if self._is_user_manager():
            return group
        if not is_member(self.request.user, group):
            raise Http404  # hide groups the user cannot see
        if self.request.method != "GET" and not can_manage_members(self.request.user, group):
            raise PermissionDenied("Only the group's PI or IT technician can manage members.")
        return group

    def get_queryset(self):
        return Membership.objects.filter(group=self.get_group()).select_related("user")

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        if "group_pk" in self.kwargs:
            ctx["group"] = self.get_group()
        return ctx

    def perform_update(self, serializer):
        self._guard_pi_escalation(serializer.validated_data.get("role"))
        self._guard_pi_target(serializer.instance)
        serializer.save()

    def perform_create(self, serializer):
        self._guard_pi_escalation(serializer.validated_data.get("role"))
        # adding someone who is already in the group changes their role
        existing = Membership.objects.filter(
            group=self.get_group(), user=serializer.validated_data["user_email"]
        ).first()
        self._guard_pi_target(existing)
        serializer.save()

    def perform_destroy(self, instance):
        self._guard_pi_target(instance)
        instance.delete()

    def _can_manage_pis(self) -> bool:
        return self._is_user_manager() or is_pi(self.request.user, self.get_group())

    def _guard_pi_escalation(self, role):
        """Only a PI (or staff / user manager) may make someone a PI."""
        if role == Role.PI and not self._can_manage_pis():
            raise PermissionDenied("Only a PI can make someone a PI.")

    def _guard_pi_target(self, membership):
        """An IT technician cannot demote or remove the group's PIs."""
        if membership is not None and membership.role == Role.PI and not self._can_manage_pis():
            raise PermissionDenied("Only a PI can change or remove another PI.")

    def _is_user_manager(self) -> bool:
        user = self.request.user
        return user.is_authenticated and user.has_capability("user_manager")
