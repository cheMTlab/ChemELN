"""The ideas board: creating ideas, moving them through their states, discussing them, and
telling the people involved (docs/project-organizer.md §3)."""

from __future__ import annotations

from django.db import transaction
from django.utils import timezone

from apps.eln.permissions import can_read_project
from apps.notifications.services import notify

from . import access
from .models import Idea, IdeaComment, IdeaStatus

S = IdeaStatus


class IdeaError(ValueError):
    """A request that breaks the rules; the message says why."""


def url(idea: Idea) -> str:
    return f"/projects/{idea.project_id}?tab=ideas&idea={idea.id}"


def people_involved(idea: Idea) -> list:
    """Author, recipients, assignee and everyone who commented."""
    people = [idea.author, *idea.recipients.all()]
    if idea.assignee_id:
        people.append(idea.assignee)
    people += [c.author for c in idea.comments.select_related("author")]
    seen, out = set(), []
    for p in people:
        if p is not None and p.pk not in seen:
            seen.add(p.pk)
            out.append(p)
    return out


def tell(idea: Idea, actor, kind: str, title: str, body: str = "", people=None) -> None:
    """Notify the people involved, except whoever did it (`actor`; None: the system)."""
    people = people if people is not None else people_involved(idea)
    skip = actor.pk if actor is not None else None
    notify([p for p in people if p.pk != skip], kind, title, body, url(idea))


def check_people(user, project, recipients, assignee) -> None:
    for r in recipients:
        if not can_read_project(r, project):
            raise IdeaError(f"{r.display_name} cannot see this project.")
    if assignee is not None and assignee.pk != user.pk:
        if not access.can_assign(user, assignee, project):
            raise IdeaError(
                f"You cannot give work to {assignee.display_name}: send the idea to them "
                "as a proposal instead (leave 'who does it' empty)."
            )
    if assignee is not None and not access.can_be_given_work(assignee, project):
        raise IdeaError(f"{assignee.display_name} does not work on this project.")


def deciders(project) -> list:
    """The people who approve the project's ideas: its PI(s), and the PostDocs and PhDs among
    its members."""
    from apps.orgs.models import Membership, Role

    from .models import ProjectMember

    pis = Membership.objects.filter(group=project.group, role=Role.PI).values_list(
        "user_id", flat=True
    )
    members = ProjectMember.objects.filter(project=project).values_list("user_id", flat=True)
    out = []
    for m in Membership.objects.filter(group=project.group).select_related("user"):
        if not m.user.is_active:
            continue
        if m.user_id in pis or (m.user_id in members and m.role in access.DECIDERS):
            out.append(m.user)
    return out


def created(idea: Idea, actor) -> None:
    who = actor.display_name
    for_whom = list(idea.recipients.all())
    if idea.assignee_id and idea.assignee not in for_whom:
        for_whom.append(idea.assignee)
    if not for_whom:  # proposed to the project: whoever approves ideas hears of it
        for_whom = [p for p in deciders(idea.project) if p.pk != actor.pk]
    tell(
        idea,
        actor,
        "idea",
        f"{who}: new idea in {idea.project.name}",
        idea.title,
        people=for_whom,
    )


@transaction.atomic
def move(idea: Idea, user, to: str, reason: str = "", outcome: str = "", assignee=None) -> Idea:
    idea = Idea.objects.select_for_update().get(pk=idea.pk)
    if to not in access.allowed_moves(user, idea):
        raise IdeaError(f"You cannot move this idea from {idea.status} to {to}.")
    if to == S.REJECTED and not reason.strip():
        raise IdeaError("Say why it is rejected: negative results are worth keeping.")
    if to in (S.DONE, S.FAILED) and not outcome.strip():
        raise IdeaError("Write the outcome in a line or two.")
    if assignee is not None and assignee.pk != idea.worker.pk:
        if to != S.ACCEPTED:
            raise IdeaError("Choose who does the work when accepting the idea.")
        if not access.can_assign_on_accept(user, assignee, idea):
            raise IdeaError(f"You cannot give work to {assignee.display_name}.")
        idea.assignee = assignee
    before = idea.status
    idea.status = to
    if to in access.DECISIONS:
        idea.decided_by, idea.decided_at = user, timezone.now()
    if to in (S.REJECTED, S.PARKED):
        idea.status_reason = reason.strip()[:500]
    if to in (S.DONE, S.FAILED):
        idea.outcome = outcome.strip()
    idea.save()
    if to == S.ACCEPTED and not access.can_be_given_work(idea.worker, idea.project):
        raise IdeaError(
            f"{idea.worker.display_name} does not work on this project: choose who does it."
        )
    if to == S.ACCEPTED and not idea.tasks.exists():
        from .integration import AcceptError, on_accept

        try:
            on_accept(idea, user)
        except AcceptError as e:
            raise IdeaError(str(e)) from e
    label = S(to).label.lower()
    tell(
        idea,
        user,
        "idea_status",
        f"{user.display_name} {_verb(to)}: {idea.title}",
        (reason or outcome or f"{S(before).label} → {label}").strip(),
    )
    return idea


def _verb(to: str) -> str:
    return {
        S.DISCUSSING: "opened a discussion",
        S.ACCEPTED: "accepted an idea",
        S.PARKED: "parked an idea",
        S.REJECTED: "rejected an idea",
        S.IN_PROGRESS: "started on an idea",
        S.DONE: "finished an idea",
        S.FAILED: "reports a failed idea",
    }.get(to, f"moved an idea to {to}")


@transaction.atomic
def comment(idea: Idea, user, text: str) -> IdeaComment:
    if not text.strip():
        raise IdeaError("Write something.")
    if not access.can_take_part(user, idea):
        raise IdeaError("You are not part of this discussion.")
    c = IdeaComment.objects.create(idea=idea, author=user, text=text.strip())
    if idea.status == S.PROPOSED:
        Idea.objects.filter(pk=idea.pk).update(status=S.DISCUSSING, updated_at=timezone.now())
        idea.status = S.DISCUSSING
    snippet = c.text if len(c.text) < 140 else c.text[:137] + "…"
    tell(idea, user, "idea_comment", f"{user.display_name} on “{idea.title}”", snippet)
    return c
