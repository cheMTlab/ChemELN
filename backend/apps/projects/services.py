"""ORM side of the Project Organizer: what goes into a project's progress and health."""

from __future__ import annotations

from datetime import date

from django.db.models import Max

from apps.eln.models import ComponentRole, Project, ReactionComponent

from . import progress
from .models import ProjectProfile

DAY_HOURS = 8  # until personal work profiles exist (phase 4)


def characterisation_counts(project: Project) -> tuple[int, int]:
    """(fully characterised, all): the compound register checked against the project's
    journal profile; before the register is filled, the product rows of the experiments
    against Lab Organizer's core set (¹H, ¹³C, HRMS)."""
    if project.compounds.exists():
        from .compounds import checklist

        rows = checklist(project)["rows"]
        return sum(1 for r in rows if r["check"]["ok"]), len(rows)
    rows = ReactionComponent.objects.filter(
        experiment__project=project, role=ComponentRole.PRODUCT
    ).values_list("characterization", flat=True)
    rows = list(rows)
    return sum(progress.characterisation_complete(c) for c in rows), len(rows)


def last_activity(project: Project, profile: ProjectProfile) -> date:
    from .models import Idea, Task

    dates = [
        project.experiments.aggregate(m=Max("updated_at"))["m"],
        Idea.objects.filter(project=project).aggregate(m=Max("updated_at"))["m"],
        profile.updated_at,
        project.created_at,
    ]
    dates = [d.date() for d in dates if d]
    done = Task.objects.filter(project=project, done_at__isnull=False).aggregate(m=Max("done_at"))
    if done["m"]:
        dates.append(done["m"])
    return max(dates)


def task_hours(project: Project) -> tuple[float, float, int, int, float]:
    """(hours done, hours in all, open tasks, overdue tasks, hours left), as Lab Organizer."""
    from .models import Task, TaskStatus

    today = date.today()
    done = total = left = 0.0
    open_n = overdue = 0
    for t in (
        Task.objects.filter(project=project)
        .exclude(status=TaskStatus.CANCELLED)
        .select_related("kind")
    ):
        h = t.estimated_hours
        total += h
        if t.status == TaskStatus.DONE:
            done += h
        else:
            open_n += 1
            left += h
            if t.due and t.due < today:
                overdue += 1
    return done, total, open_n, overdue, left


def parts(project: Project, profile: ProjectProfile) -> list[progress.Part]:
    from .models import ROUTE_DONE, Milestone, Paper, RouteNode

    w = profile.effective_weights()
    char_done, char_total = characterisation_counts(project)
    t_done, t_total, *_ = task_hours(project)
    papers = Paper.objects.filter(project=project)
    ms = list(Milestone.objects.filter(project=project))
    route = RouteNode.objects.filter(project=project)
    return [
        progress.Part("tasks", "Tasks (hours)", round(t_done, 2), round(t_total, 2), w["tasks"]),
        progress.Part(
            "characterisation",
            "Characterised compounds",
            char_done,
            char_total,
            w["characterisation"],
        ),
        progress.Part(
            "literature",
            "Literature read",
            papers.exclude(status="to_read").count(),
            papers.count(),
            w["literature"],
        ),
        progress.Part(
            "milestones",
            "Milestones",
            sum(m.weight for m in ms if m.done_at),
            sum(m.weight for m in ms),
            w["milestones"],
        ),
        progress.Part(
            "route",
            "Synthetic route",
            route.filter(status__in=ROUTE_DONE).count(),
            route.count(),
            w["route"],
        ),
    ]


def signals_of(project: Project, today: date) -> list[str]:
    """Extra health badges: accepted ideas never started, characterisation stalled."""
    from datetime import timedelta

    from .models import CharacterisationRequest, Idea, IdeaStatus

    out = []
    idle = Idea.objects.filter(
        project=project, status=IdeaStatus.ACCEPTED, decided_at__date__lt=today - timedelta(days=14)
    ).count()
    if idle:
        out.append(f"{idle} accepted idea{'s' if idle > 1 else ''} not started for 14 d")
    stalled = CharacterisationRequest.objects.filter(
        project=project,
        status__in=["open", "in_progress"],
        updated_at__date__lt=today - timedelta(days=7),
    ).count()
    if stalled:
        out.append(f"{stalled} characterisation request{'s' if stalled > 1 else ''} waiting 7 d")
    return out


def summary(project: Project, today: date | None = None) -> dict:
    today = today or date.today()
    profile = ProjectProfile.for_project(project)
    ps = parts(project, profile)
    computed = progress.overall(ps)
    since = (today - last_activity(project, profile)).days
    _, _, open_n, overdue, left = task_hours(project)
    h = progress.health(
        status=project.status,
        today=today,
        deadline=profile.deadline,
        open_tasks=open_n,
        overdue_tasks=overdue,
        days_since_activity=since,
        hours_left=round(left, 2),
        day_hours=DAY_HOURS,
    )
    return {
        "percent": profile.progress_override if profile.progress_override is not None else computed,
        "computed_percent": computed,
        "override": None
        if profile.progress_override is None
        else {
            "percent": profile.progress_override,
            "note": profile.override_note,
            "by": profile.override_by.display_name if profile.override_by else "",
            "at": profile.override_at,
        },
        "parts": [p.as_dict() for p in ps],
        "health": h.as_dict(),
        "signals": signals_of(project, today),
        "days_since_activity": since,
        "open_tasks": open_n,
        "hours_left": round(left, 2),
    }


def snapshot_all(today: date | None = None) -> int:
    """Store today's percentage of every active project (the trend chart reads them)."""
    from apps.eln.models import ProjectStatus

    from .models import ProgressSnapshot

    today = today or date.today()
    n = 0
    for project in Project.objects.filter(status=ProjectStatus.ACTIVE):
        s = summary(project, today)
        ProgressSnapshot.objects.update_or_create(
            project=project,
            date=today,
            defaults={"percent": s["percent"], "parts": s["parts"], "health": s["health"]},
        )
        n += 1
    return n


def weekly_report(project: Project, monday: date) -> str:
    """Markdown summary of a week, per person: done, failed, next; new compounds.
    A base for the group-meeting slides."""
    from datetime import timedelta

    from apps.eln.models import Experiment

    from .models import Idea, IdeaStatus, ProjectCompound, Task, TaskStatus

    end = monday + timedelta(days=7)
    lines = [f"# {project.name}: week of {monday:%d %b %Y}", ""]
    s = summary(project, end - timedelta(days=1))
    lines += [f"Progress {s['percent']}% · {s['health']['label']}", ""]
    done = Task.objects.filter(
        project=project, status=TaskStatus.DONE, done_at__gte=monday, done_at__lt=end
    ).select_related("assignee")
    failed = Experiment.objects.filter(
        project=project, outcome="failed", updated_at__date__gte=monday, updated_at__date__lt=end
    ).select_related("owner")
    ideas = Idea.objects.filter(
        project=project,
        status__in=[IdeaStatus.DONE, IdeaStatus.FAILED],
        updated_at__date__gte=monday,
        updated_at__date__lt=end,
    )
    nxt = Task.objects.filter(project=project, status=TaskStatus.OPEN).select_related("assignee")
    people = sorted(
        {t.assignee for t in [*done, *nxt]} | {e.owner for e in failed},
        key=lambda u: u.display_name,
    )
    for u in people:
        lines.append(f"## {u.display_name}")
        d = [t for t in done if t.assignee_id == u.pk]
        f = [e for e in failed if e.owner_id == u.pk]
        n = sorted(
            (t for t in nxt if t.assignee_id == u.pk),
            key=lambda t: (t.due is None, t.due or end, t.priority),
        )[:5]
        if d:
            lines += ["**Done**"] + [f"- {t.title}" for t in d]
        if f:
            lines += ["**Failed**"] + [f"- {e.code} {e.title}" for e in f]
        if n:
            lines += ["**Next**"] + [
                f"- {t.title}" + (f" (due {t.due:%d %b})" if t.due else "") for t in n
            ]
        lines.append("")
    if ideas:
        lines += (
            ["## Ideas closed"]
            + [
                f"- {i.title}: {i.get_status_display().lower()}"
                + (f", {i.outcome}" if i.outcome else "")
                for i in ideas
            ]
            + [""]
        )
    new = ProjectCompound.objects.filter(
        project=project, created_at__date__gte=monday, created_at__date__lt=end
    ).select_related("compound")
    if new:
        lines += (
            ["## New compounds"]
            + [f"- {c.number} {c.display_name} ({c.compound.formula})" for c in new]
            + [""]
        )
    return "\n".join(lines).rstrip() + "\n"


def screens(project: Project) -> list[dict]:
    """Screening campaigns of the project, each with its best run so far."""
    from apps.screening.models import Campaign

    out = []
    for c in Campaign.objects.filter(project=project).prefetch_related(
        "responses", "runs", "variables"
    ):
        resp = c.responses.first()
        names = {str(v.id): v.name for v in c.variables.all()}
        best, factors = None, {}
        runs = list(c.runs.all())
        if resp is not None:
            maximise = getattr(resp, "goal", "max") != "min"
            for r in runs:
                v = (r.results or {}).get(str(resp.id))
                if v is None:
                    continue
                v = float(v)
                if best is None or (v > best if maximise else v < best):
                    best = v
                    factors = {names.get(k, k): val for k, val in (r.factors or {}).items()}
        out.append(
            {
                "id": c.id,
                "title": c.title,
                "status": c.status,
                "runs": len(runs),
                "done": sum(1 for r in runs if r.status == "done"),
                "response": resp.name if resp else "",
                "best": best,
                "best_factors": factors,
            }
        )
    return out


def digest_lines(user) -> list[str]:
    """Project Organizer lines of the daily digest."""
    from .models import ExternalSample, Task, TaskStatus

    today = date.today()
    out = []
    due = ExternalSample.objects.filter(sent_by=user, status="sent", remind_on__lte=today)
    if due.exists():
        out.append(
            f"{due.count()} sample(s) sent to collaborators are due back: "
            + ", ".join(s.what for s in due[:3])
        )
    late = Task.objects.filter(assignee=user, status=TaskStatus.OPEN, due__lt=today).count()
    if late:
        out.append(f"{late} of your project tasks are overdue.")
    return out
