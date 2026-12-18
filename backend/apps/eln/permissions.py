"""Who may read and write lab books, projects and experiments.

Lab books and experiments follow abspace (spec_backend §0), with ChemELN roles:
abspace admin = staff, manager (supervising professor) = PI, researcher = PostDoc / PhD,
student = Student; technicians and IT technicians have no lab-book access.

- Visibility is decided on the experiment's **author** (`owner`): staff see everyone; others
  see their own experiments and those of every member of the groups where they hold a research
  role (PI, PostDoc, PhD, Student), plus the students they supervise. Inactive users see nothing.
  Trashed experiments exist only for staff. Whatever a user may not see is a 404.
- Editing and signing: the author, or a PI of a group the author belongs to (not an admin), or
  staff. Researchers and students edit only their own experiments (they may duplicate others').
- Projects keep ChemELN's rules (the PI manages them; members link experiments).
"""

from django.db.models import Q

from apps.accounts.models import Capability
from apps.orgs.models import Membership, Role
from apps.orgs.permissions import (
    can_manage_members,
    is_pi,
    research_group_ids,
)

from .models import Experiment, Notebook, Project

# --- roles -----------------------------------------------------------------------------------
ELN_ROLES = frozenset({Role.PI, Role.POSTDOC, Role.PHD, Role.STUDENT})
RANK_STAFF, RANK_PI, RANK_RESEARCHER, RANK_STUDENT = 3, 2, 1, 0


def _active(user) -> bool:
    return bool(user and user.is_authenticated and user.is_active)


def eln_group_ids(user) -> set:
    """Groups where the user holds a lab-book role (PI, PostDoc, PhD, Student)."""
    if not _active(user):
        return set()
    return set(
        Membership.objects.filter(user=user, role__in=list(ELN_ROLES)).values_list(
            "group_id", flat=True
        )
    )


def led_group_ids(user) -> set:
    if not _active(user):
        return set()
    return set(
        Membership.objects.filter(user=user, role=Role.PI).values_list("group_id", flat=True)
    )


def has_eln(user) -> bool:
    """abspace read_eln / edit_eln / sign: staff, PI, PostDoc, PhD, Student."""
    return _active(user) and (user.is_staff or bool(eln_group_ids(user)))


def is_manager(user) -> bool:
    """abspace others_experiments / set_experiment_code / countersign: staff and PIs."""
    return _active(user) and (user.is_staff or bool(led_group_ids(user)))


def sees_trash(user) -> bool:
    """abspace delete_experiments: staff only."""
    return _active(user) and user.is_staff


def can_export(user) -> bool:
    """abspace export: staff, PI, PostDoc, PhD (students do not export)."""
    if not _active(user):
        return False
    return (
        user.is_staff
        or Membership.objects.filter(user=user, role__in=[Role.PI, Role.POSTDOC, Role.PHD]).exists()
    )


def role_rank(user) -> int:
    """For archiving lab books: staff 3 > PI 2 > PostDoc/PhD 1 > Student (and others) 0."""
    if user is None:
        return RANK_STUDENT
    if user.is_staff:
        return RANK_STAFF
    roles = set(Membership.objects.filter(user=user).values_list("role", flat=True))
    if Role.PI in roles:
        return RANK_PI
    if roles & {Role.POSTDOC, Role.PHD}:
        return RANK_RESEARCHER
    return RANK_STUDENT


def supervised_student_ids(user) -> set:
    from apps.projects.models import ProjectMember

    if not _active(user):
        return set()
    return set(ProjectMember.objects.filter(supervisor=user).values_list("user_id", flat=True))


def visible_author_q(user, field: str = "owner"):
    """Q on an author field: the authors whose experiments `user` sees (abspace can_see_author)."""
    if not _active(user):
        return Q(pk__in=[])
    if user.is_staff:
        return Q()
    fid = "pk" if field == "pk" else f"{field}_id"
    members = Membership.objects.filter(group__in=eln_group_ids(user)).values("user_id")
    return (
        Q(**{fid: user.id})
        | Q(**{f"{fid}__in": members})
        | Q(**{f"{fid}__in": supervised_student_ids(user)})
    )


def can_see_author(user, author_id) -> bool:
    if not _active(user):
        return False
    if user.is_staff:
        return True
    if author_id is None:
        return False
    if author_id == user.id:
        return True
    from apps.accounts.models import User

    return User.objects.filter(visible_author_q(user, "pk"), pk=author_id).exists()


def manages_author(user, author) -> bool:
    """abspace manages_author: staff always; a PI if the author is a member of a group they lead
    and the author is not staff."""
    if not _active(user):
        return False
    if user.is_staff:
        return True
    if author is None or getattr(author, "is_staff", False):
        return False
    led = led_group_ids(user)
    return bool(led) and Membership.objects.filter(user=author, group__in=led).exists()


def may_edit_author(user, author) -> bool:
    """abspace _may_edit: the author, or someone with others_experiments managing them."""
    if not has_eln(user):
        return False
    return (author is not None and author.id == user.id) or (
        is_manager(user) and manages_author(user, author)
    )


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


def is_sealed(project) -> bool:
    """A project signed and archived by its PI: nothing in it changes any more."""
    from apps.projects.models import ProjectProfile

    return ProjectProfile.objects.filter(project=project, signed_at__isnull=False).exists()


def can_manage_project(user, project_or_group) -> bool:
    """Create, change, close projects and choose their members: the group's PI (and staff).
    A signed and archived project changes no more."""
    if isinstance(project_or_group, Project) and is_sealed(project_or_group):
        return False
    group = getattr(project_or_group, "group", project_or_group)
    return is_pi(user, group)


def is_project_member(user, project: Project) -> bool:
    from apps.projects.models import ProjectMember

    return ProjectMember.objects.filter(project=project, user=user).exists()


def can_work_on_project(user, project: Project) -> bool:
    """Write in the project (link experiments, add ideas, tasks…): the PI, and the people the
    PI assigned to it. While a project has no members yet, the group's PostDocs and PhDs may
    keep linking their experiments to it, as before the Organizer existed. Nobody writes in
    a signed and archived project."""
    if is_sealed(project):
        return False
    if user.is_staff or is_pi(user, project.group):
        return True
    if is_project_member(user, project):
        return True
    return not project.members.exists() and project.group_id in research_group_ids(user)


# --- lab books -------------------------------------------------------------------------------
def can_manage_notebooks(user, group) -> bool:
    """Onboard people and import lab books for others: the group's PI or IT technician, user
    managers, staff."""
    return user.has_capability(Capability.USER_MANAGER) or can_manage_members(user, group)


def notebook_manage_problem(user, nb: Notebook) -> tuple[int, str] | None:
    """abspace _manage_problem: why the user may not rename/delete (or write in) the lab book."""
    if nb.owner_id is not None and nb.owner_id == user.id:
        return None
    if not is_manager(user):
        return 403, "You can only write in your own lab book: leave the lab book empty"
    if nb.owner_id is not None and not manages_author(user, nb.owner):
        return (
            403,
            "You can only write in your own lab book and in those of members of the groups you "
            "lead",
        )
    return None


def notebook_archived_problem(nb: Notebook) -> tuple[int, str] | None:
    if nb.archived:
        return (
            409,
            f"Lab book {nb.prefix} is archived: unarchive it in Lab Books to add experiments",
        )
    return None


def notebook_write_problem(user, nb: Notebook) -> tuple[int, str] | None:
    if not has_eln(user):
        return 403, "Your role has no access to the lab books"
    return notebook_manage_problem(user, nb) or notebook_archived_problem(nb)


def notebook_archive_problem(user, nb: Notebook) -> tuple[int, str] | None:
    """abspace _archive_problem: by role rank (staff > PI > PostDoc/PhD); students never."""
    rank = role_rank(user) if _active(user) else RANK_STUDENT
    if rank < RANK_RESEARCHER:
        return 403, "Only researchers, supervising professors and administrators archive lab books"
    if nb.owner_id is None or nb.owner_id == user.id:
        return None
    if nb.owner is not None and role_rank(nb.owner) > rank:
        return (
            403,
            f"Lab book {nb.prefix} belongs to {nb.owner.display_name}, whose role is above yours",
        )
    return None


def can_write_notebook(user, nb: Notebook) -> bool:
    return notebook_write_problem(user, nb) is None


def readable_notebook_filter(qs, user, field: str = ""):
    """Lab books listed for the user (abspace list_notebooks, without the experiment count):
    staff all; others those whose owner they see, and (PIs) the shared ones, plus any lab book
    holding an experiment they see."""
    pre = f"{field}__" if field else ""
    if _active(user) and user.is_staff:
        return qs
    if not has_eln(user):
        return qs.none()
    shown = visible_author_q(user, f"{pre}owner")
    if is_manager(user):
        shown |= Q(**{f"{pre}owner__isnull": True})
    with_visible = (
        Experiment.objects.filter(visible_author_q(user), deleted_at__isnull=True)
        .exclude(notebook__isnull=True)
        .values("notebook_id")
    )
    return qs.filter(shown | Q(**{f"{pre}pk__in": with_visible}))


def can_read_notebook(user, nb: Notebook) -> bool:
    return readable_notebook_filter(Notebook.objects.filter(pk=nb.pk), user).exists()


# --- experiments -----------------------------------------------------------------------------
def readable_experiments(qs, user, trash: bool = False):
    """Restrict an Experiment queryset to what the user sees (author rule). Trashed experiments
    are left out, except for staff when `trash` is true."""
    if not has_eln(user):
        return qs.none()
    qs = qs.filter(visible_author_q(user))
    if not (trash and sees_trash(user)):
        qs = qs.filter(deleted_at__isnull=True)
    return qs


def readable_experiment_ids(user):
    """For filtering rows that hang off an experiment (reagent rows, files, comments)."""
    return readable_experiments(Experiment.objects.all(), user, trash=True).values("id")


def can_read_experiment(user, exp: Experiment) -> bool:
    return readable_experiments(Experiment.objects.filter(pk=exp.pk), user, trash=True).exists()


def can_write_experiment(user, exp: Experiment) -> bool:
    """May edit (and sign) the experiment: the author, or a PI/staff managing them; not in the
    trash. Signed experiments are still `can_write`: `is_locked` says what is frozen."""
    return exp.deleted_at is None and may_edit_author(user, exp.owner)


def countersign_problem(user, exp: Experiment) -> tuple[int, str] | None:
    """abspace _countersign_problem."""
    if not is_manager(user):
        return 403, "Only the group's supervising professor and administrators can countersign"
    if exp.signed_by_id is not None and exp.signed_by_id == user.id:
        return (
            400,
            "The countersignature must come from a different person than the one who signed",
        )
    if exp.owner_id == user.id:
        return 400, "The author cannot countersign their own experiment"
    if not manages_author(user, exp.owner):
        return 403, "Only the supervising professor of the author's group can countersign"
    return None


def experiment_actions(user, exp: Experiment) -> dict:
    """can_edit, can_sign, can_countersign of the detail (abspace _actions)."""
    if not _active(user):
        return {"can_edit": False, "can_sign": False, "can_countersign": False}
    open_ = exp.deleted_at is None
    can_edit = open_ and not exp.signed and may_edit_author(user, exp.owner)
    can_countersign = (
        open_
        and exp.signed
        and not exp.counter_signed
        and has_eln(user)
        and countersign_problem(user, exp) is None
    )
    return {"can_edit": can_edit, "can_sign": can_edit, "can_countersign": can_countersign}


def check_project_link(user, project: Project | None, group) -> str | None:
    """Why the user may not file an experiment under `project` (None: allowed)."""
    if project is None:
        return None
    if project.group_id != getattr(group, "id", group):
        return "The project belongs to another group."
    if not can_work_on_project(user, project):
        return "You are not a member of this project."
    return None
