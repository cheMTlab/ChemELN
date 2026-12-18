"""Who may hand work to whom, and who decides on an idea (docs/project-organizer.md §1 and §3).

Ideas are open: everyone who sees a project proposes ideas in it and reads all of them. The
PI, PostDocs and PhDs who work on the project approve or turn them down; an approved idea
becomes a task at once, for the person chosen when approving.

Handing work down (tasks, ideas given as work):
- PI → anyone who can work on the project.
- PostDoc / PhD → themselves and the students of the projects they work on.
- Student → nobody: students only propose upward.
"""

from __future__ import annotations

from apps.eln.permissions import (
    can_work_on_project,
    is_project_member,
    is_sealed,
    readable_projects,
)
from apps.orgs.models import Role
from apps.orgs.permissions import is_pi, role_in_group

from .models import Idea, IdeaStatus

S = IdeaStatus

# status → statuses it may move to
TRANSITIONS: dict[str, set[str]] = {
    S.PROPOSED: {S.DISCUSSING, S.ACCEPTED, S.PARKED, S.REJECTED},
    S.DISCUSSING: {S.ACCEPTED, S.PARKED, S.REJECTED},
    S.PARKED: {S.DISCUSSING, S.ACCEPTED, S.REJECTED},
    S.REJECTED: {S.DISCUSSING},
    S.ACCEPTED: {S.IN_PROGRESS, S.DONE, S.FAILED, S.PARKED},
    S.IN_PROGRESS: {S.DONE, S.FAILED, S.PARKED},
    S.DONE: set(),
    S.FAILED: {S.DISCUSSING},  # try again
}
DECISIONS = {S.ACCEPTED, S.PARKED, S.REJECTED}
WORK = {S.IN_PROGRESS, S.DONE, S.FAILED}


def can_be_given_work(user, project) -> bool:
    """Someone the project's work can go to: its PI, its members, and (while it has no members)
    the group's PostDocs and PhDs. Nobody, once the project is signed and archived."""
    if is_sealed(project):
        return False
    role = role_in_group(user, project.group)
    if role == Role.PI:
        return True
    if role == Role.STUDENT:
        return is_project_member(user, project)
    if role in (Role.POSTDOC, Role.PHD):
        return can_work_on_project(user, project)
    return False


def can_assign(assigner, worker, project) -> bool:
    """May `assigner` create work for `worker` in `project`?"""
    if worker is None or not can_be_given_work(worker, project):
        return False
    if assigner.is_staff or is_pi(assigner, project.group):
        return True
    role = role_in_group(assigner, project.group)
    if role not in (Role.POSTDOC, Role.PHD) or not can_work_on_project(assigner, project):
        return False
    if worker.pk == assigner.pk:
        return True
    return role_in_group(worker, project.group) == Role.STUDENT and is_project_member(
        worker, project
    )


def can_read_idea(user, idea: Idea) -> bool:
    return readable_projects(type(idea.project).objects.filter(pk=idea.project_id), user).exists()


def can_take_part(user, idea: Idea) -> bool:
    """Comment and move the discussion along: everyone who sees the project (until it is
    signed and archived)."""
    if is_sealed(idea.project):
        return False
    return user.is_staff or can_read_idea(user, idea)


DECIDERS = (Role.PI, Role.POSTDOC, Role.PHD)


def is_decider(user, project) -> bool:
    """Approves or turns down the project's ideas: its PI, and the PostDocs and PhDs who work
    on it."""
    if is_sealed(project):
        return False
    if user.is_staff or is_pi(user, project.group):
        return True
    return role_in_group(user, project.group) in DECIDERS and can_work_on_project(user, project)


def can_decide(user, idea: Idea) -> bool:
    """Accept, park or reject. The person an idea was handed to as work may also accept it
    when whoever handed it down was allowed to."""
    if is_sealed(idea.project):
        return False
    if is_decider(user, idea.project):
        return True
    worker = idea.worker
    return user.pk == worker.pk and can_assign(idea.author, worker, idea.project)


def can_assign_on_accept(decider, worker, idea: Idea) -> bool:
    """Whom the approver may give an approved idea to: the person who proposed it, the
    approver, or anyone the approver may hand work to."""
    if worker is None or not can_be_given_work(worker, idea.project):
        return False
    if worker.pk in (idea.author_id, decider.pk):
        return True
    return can_assign(decider, worker, idea.project)


def can_edit(user, idea: Idea) -> bool:
    if user.is_staff or is_pi(user, idea.project.group):
        return True
    return user.pk == idea.author_id and idea.status in (S.PROPOSED, S.DISCUSSING, S.PARKED)


def allowed_moves(user, idea: Idea) -> list[str]:
    moves = []
    for to in TRANSITIONS.get(idea.status, set()):
        if to in DECISIONS or (to == S.DISCUSSING and idea.status in (S.REJECTED, S.FAILED)):
            ok = can_decide(user, idea)
        elif to in WORK:
            ok = user.pk == idea.worker.pk or can_decide(user, idea)
        else:  # proposed → discussing
            ok = can_take_part(user, idea)
        if ok:
            moves.append(str(to))
    order = list(S.values)
    return sorted(moves, key=order.index)


def needs_approval(user, experiment) -> bool:
    """A student with a supervisor on the experiment's project waits for the procedure to be
    approved before starting it (docs/project-organizer.md §7)."""
    from .models import ProcedureApproval, ProjectMember

    if experiment.project_id is None or user.is_staff:
        return False
    supervised = ProjectMember.objects.filter(
        project_id=experiment.project_id, user=user, supervisor__isnull=False
    ).exists()
    if not supervised or role_in_group(user, experiment.group) != Role.STUDENT:
        return False
    return not ProcedureApproval.objects.filter(experiment=experiment).exists()


def can_approve(user, experiment) -> bool:
    """The student's supervisor on that project, or the PI."""
    from .models import ProjectMember

    if user.is_staff or is_pi(user, experiment.group):
        return True
    return ProjectMember.objects.filter(
        project_id=experiment.project_id, user_id=experiment.owner_id, supervisor=user
    ).exists()
