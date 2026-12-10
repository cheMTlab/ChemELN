"""Who may read and write lab books and their entries."""

from apps.accounts.models import Capability
from apps.orgs.models import Role
from apps.orgs.permissions import has_group_role, visible_group_ids, writable_group_ids

from .models import Experiment, Notebook, NotebookVisibility


def can_manage_notebooks(user, group) -> bool:
    """Create lab books for others: the group's PI/admin, user managers, instance staff."""
    return user.has_capability(Capability.USER_MANAGER) or has_group_role(user, group, Role.PI)


def can_read_notebook(user, nb: Notebook) -> bool:
    if user.is_staff or nb.owner_id == user.id or has_group_role(user, nb.group, Role.PI):
        return True
    return nb.visibility == NotebookVisibility.GROUP and nb.group_id in visible_group_ids(user)


def can_write_notebook(user, nb: Notebook) -> bool:
    if not nb.is_active:
        return user.is_staff
    return user.is_staff or nb.owner_id == user.id or has_group_role(user, nb.group, Role.PI)


def can_write_experiment(user, exp: Experiment) -> bool:
    if exp.notebook_id:
        return can_write_notebook(user, exp.notebook)
    return exp.group_id in writable_group_ids(user)


def readable_experiment_ids(user):
    """Experiments the user may read: their groups, minus other people's private lab books.
    For filtering rows that hang off an experiment (reagent rows, files, comments)."""
    from django.db.models import Q

    if user.is_staff:
        return Experiment.objects.values("id")
    return Experiment.objects.filter(
        Q(notebook__isnull=True)
        | Q(notebook__in=readable_notebook_filter(Notebook.objects.all(), user)),
        group__in=visible_group_ids(user),
    ).values("id")


def readable_notebook_filter(qs, user):
    """Restrict a Notebook queryset (or `notebook__` lookups) to what the user may read."""
    if user.is_staff:
        return qs
    from django.db.models import Q

    from apps.orgs.permissions import group_ids_with_role

    pi_groups = group_ids_with_role(user, Role.PI)
    return qs.filter(
        Q(owner=user)
        | Q(group__in=pi_groups)
        | Q(visibility=NotebookVisibility.GROUP, group__in=visible_group_ids(user))
    )
