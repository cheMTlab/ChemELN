"""Who may do what in a research group.

Every check goes through a named predicate below; no code compares roles by rank. The roles
are listed in `apps.orgs.models.Role`, and which role gives what is decided by the sets
RESEARCH_READERS, CONTRIBUTORS, INVENTORY_USERS and MEMBER_MANAGERS in that module.
Instance staff (the developers' Admin) passes every check.

Students are contributors of their group, but research apps narrow what they *read* to their
own records and their projects (see `apps.eln.permissions`).
"""

from rest_framework.permissions import SAFE_METHODS, BasePermission

from .models import (
    CONTRIBUTORS,
    INVENTORY_USERS,
    MEMBER_MANAGERS,
    RESEARCH_READERS,
    Membership,
    ResearchGroup,
    Role,
)


def role_in_group(user, group) -> str | None:
    if not user.is_authenticated:
        return None
    group_id = getattr(group, "id", group)
    return (
        Membership.objects.filter(user=user, group_id=group_id)
        .values_list("role", flat=True)
        .first()
    )


def _in(user, group, roles) -> bool:
    if user.is_authenticated and user.is_staff:
        return True
    return role_in_group(user, group) in roles


def _group_ids(user, roles) -> set:
    if not user.is_authenticated:
        return set()
    qs = ResearchGroup.objects.all()
    if not user.is_staff:
        qs = qs.filter(memberships__user=user, memberships__role__in=list(roles))
    return set(qs.values_list("id", flat=True))


# --- one group -------------------------------------------------------------------------------
def is_member(user, group) -> bool:
    """Has any role in the group (or is staff)."""
    return _in(user, group, set(Role))


def can_read_research(user, group) -> bool:
    """Reads every research record of the group: PI, PostDoc, PhD."""
    return _in(user, group, RESEARCH_READERS)


def can_contribute(user, group) -> bool:
    """Creates their own research records in the group: PI, PostDoc, PhD, Student."""
    return _in(user, group, CONTRIBUTORS)


def can_use_inventory(user, group) -> bool:
    """Sees and uses the group's chemicals, requests orders: contributors and technicians."""
    return _in(user, group, INVENTORY_USERS)


def is_pi(user, group) -> bool:
    return _in(user, group, {Role.PI})


def can_manage_members(user, group) -> bool:
    """Adds, changes and removes the group's members: PI and IT technician."""
    return _in(user, group, MEMBER_MANAGERS)


# --- sets of groups (for filtering querysets) ------------------------------------------------
def member_group_ids(user) -> set:
    return _group_ids(user, set(Role))


def research_group_ids(user) -> set:
    """Groups whose research records the user reads in full (PI, PostDoc, PhD)."""
    return _group_ids(user, RESEARCH_READERS)


def contributor_group_ids(user) -> set:
    """Groups where the user may create research records (PI, PostDoc, PhD, Student)."""
    return _group_ids(user, CONTRIBUTORS)


def inventory_group_ids(user) -> set:
    """Groups whose chemicals and orders the user sees and uses."""
    return _group_ids(user, INVENTORY_USERS)


def pi_group_ids(user) -> set:
    return _group_ids(user, {Role.PI})


def member_manager_group_ids(user) -> set:
    return _group_ids(user, MEMBER_MANAGERS)


# --- DRF permission classes ------------------------------------------------------------------
class GroupScopedPermission(BasePermission):
    """For research models with a `group` (or `object_group_id` on the view). Contributors
    read and write their groups' objects; what a student actually sees is narrowed by the
    view's queryset."""

    def has_permission(self, request, view):
        if not request.user.is_authenticated:
            return False
        if request.method in SAFE_METHODS:
            return True
        return request.user.is_staff or bool(contributor_group_ids(request.user))

    def has_object_permission(self, request, view, obj):
        group_id = getattr(view, "object_group_id", lambda o: o.group_id)(obj)
        return group_id in contributor_group_ids(request.user) or request.user.is_staff


class IsContributorOrReadOnly(BasePermission):
    """Logged-in users read; anyone who uses a group's inventory or research may write
    (compounds are shared by both)."""

    def has_permission(self, request, view):
        if not request.user.is_authenticated:
            return False
        if request.method in SAFE_METHODS:
            return True
        return request.user.is_staff or bool(inventory_group_ids(request.user))


class IsStaffOrReadOnly(BasePermission):
    """Logged-in users can read; only instance staff can write."""

    def has_permission(self, request, view):
        if not request.user.is_authenticated:
            return False
        return request.method in SAFE_METHODS or request.user.is_staff


class GroupManagerOrReadOnly(BasePermission):
    """Members can read their group; PIs and IT technicians (and staff) can change it."""

    def has_permission(self, request, view):
        return request.user.is_authenticated

    def has_object_permission(self, request, view, obj: ResearchGroup):
        if request.method in SAFE_METHODS:
            return is_member(request.user, obj)
        return can_manage_members(request.user, obj)
