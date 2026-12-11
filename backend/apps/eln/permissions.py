"""Who may read and write lab books, projects and experiments (docs/project-organizer.md §1).

- PI: everything in the group.
- PostDoc / PhD: read the whole group (except other people's private lab books); write in
  their own lab book; link experiments only to projects they are a member of (or to projects
  that have no members yet).
- Student: their own lab book, plus read the experiments of the projects they are assigned to.
- Technician / IT technician: no research data.
"""

from django.db.models import Q

from apps.accounts.models import Capability
from apps.orgs.permissions import (
    can_manage_members,
    contributor_group_ids,
    is_pi,
    pi_group_ids,
    research_group_ids,
)

from .models import Experiment, Notebook, NotebookVisibility, Project


# --- projects --------------------------------------------------------------------------------
def my_project_ids(user) -> set:
    """Projects the user has been assigned to by a PI."""
    if not user.is_authenticated:
        return set()
    from apps.projects.models import ProjectMember

    return set(ProjectMember.objects.filter(user=user).values_list("project_id", flat=True))


def readable_projects(qs, user):
    """Restrict a Project queryset to what the user may see."""
    if user.is_staff:
        return qs
    return qs.filter(Q(group__in=research_group_ids(user)) | Q(pk__in=my_project_ids(user)))


def can_read_project(user, project: Project) -> bool:
    return readable_projects(Project.objects.filter(pk=project.pk), user).exists()


def can_manage_project(user, project_or_group) -> bool:
    """Create, change, archive projects and choose their members: the group's PI."""
    group = getattr(project_or_group, "group", project_or_group)
    return is_pi(user, group)


def is_project_member(user, project: Project) -> bool:
    from apps.projects.models import ProjectMember

    return ProjectMember.objects.filter(project=project, user=user).exists()


def can_work_on_project(user, project: Project) -> bool:
    """Write in the project (link experiments, add ideas, tasks…): the PI, and the people the
    PI assigned to it. While a project has no members yet, the group's PostDocs and PhDs may
    keep linking their experiments to it, as before the Organizer existed."""
    if user.is_staff or is_pi(user, project.group):
        return True
    if is_project_member(user, project):
        return True
    return not project.members.exists() and project.group_id in research_group_ids(user)


# --- lab books -------------------------------------------------------------------------------
def can_manage_notebooks(user, group) -> bool:
    """Create lab books for others: the group's PI or IT technician, user managers, staff."""
    return user.has_capability(Capability.USER_MANAGER) or can_manage_members(user, group)


def can_read_notebook(user, nb: Notebook) -> bool:
    if user.is_staff or nb.owner_id == user.id or is_pi(user, nb.group):
        return True
    return nb.visibility == NotebookVisibility.GROUP and nb.group_id in research_group_ids(user)


def can_write_notebook(user, nb: Notebook) -> bool:
    if not nb.is_active:
        return user.is_staff
    return user.is_staff or nb.owner_id == user.id or is_pi(user, nb.group)


def readable_notebook_filter(qs, user):
    """Restrict a Notebook queryset (or `notebook__` lookups) to what the user may read."""
    if user.is_staff:
        return qs
    return qs.filter(
        Q(owner=user)
        | Q(group__in=pi_group_ids(user))
        | Q(visibility=NotebookVisibility.GROUP, group__in=research_group_ids(user))
    )


# --- experiments -----------------------------------------------------------------------------
def readable_experiments(qs, user):
    """Restrict an Experiment queryset to what the user may read:
    - their own entries;
    - in groups where they read research (PI, PostDoc, PhD): every entry, except those in
      other people's private lab books (PIs read those too);
    - in projects they are assigned to: the project's entries, except private lab books."""
    if user.is_staff:
        return qs
    readable_books = readable_notebook_filter(Notebook.objects.all(), user)
    not_private = Q(notebook__isnull=True) | Q(notebook__visibility=NotebookVisibility.GROUP)
    return qs.filter(
        Q(owner=user)
        | (
            Q(group__in=research_group_ids(user))
            & (Q(notebook__isnull=True) | Q(notebook__in=readable_books))
        )
        | (Q(project__in=my_project_ids(user)) & not_private)
        | Q(group__in=pi_group_ids(user))
    )


def readable_experiment_ids(user):
    """For filtering rows that hang off an experiment (reagent rows, files, comments)."""
    return readable_experiments(Experiment.objects.all(), user).values("id")


def can_read_experiment(user, exp: Experiment) -> bool:
    return readable_experiments(Experiment.objects.filter(pk=exp.pk), user).exists()


def can_write_experiment(user, exp: Experiment) -> bool:
    if exp.notebook_id:
        return can_write_notebook(user, exp.notebook)
    if user.is_staff or is_pi(user, exp.group):
        return True
    return exp.group_id in contributor_group_ids(user) and exp.owner_id == user.id


def check_project_link(user, project: Project | None, group) -> str | None:
    """Why the user may not file an experiment under `project` (None: allowed)."""
    if project is None:
        return None
    if project.group_id != getattr(group, "id", group):
        return "The project belongs to another group."
    if not can_work_on_project(user, project):
        return "You are not a member of this project."
    return None
