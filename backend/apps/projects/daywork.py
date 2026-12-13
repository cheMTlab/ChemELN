"""Daily work: build, keep and change a person's plan of the day (docs/project-organizer.md §4).
The planning itself is in `planner.py`; this side reads tasks, kinds, fixed blocks and the
work profile, and stores the result in a `DayPlan`."""

from __future__ import annotations

from datetime import date, datetime

from django.db.models import Q
from django.utils import timezone

from apps.eln.models import ProjectStatus

from . import kinds as K
from . import planner
from .models import DayPlan, FixedBlock, ProjectProfile, Task, TaskStatus, WorkProfile

MIN_ACTIVE = planner.Q


def profile_for(user) -> WorkProfile:
    p, _ = WorkProfile.objects.get_or_create(user=user)
    return p


def _minutes(t) -> int:
    return t.hour * 60 + t.minute


def day_bounds(user) -> tuple[int, int]:
    p = profile_for(user)
    start = _minutes(p.start_time)
    return start, min(24 * 60, start + round(p.day_hours * 60))


def open_tasks(user):
    """What can be planned: the user's open tasks in active projects."""
    return (
        Task.objects.filter(assignee=user, status__in=[TaskStatus.OPEN, TaskStatus.BLOCKED])
        .filter(project__status=ProjectStatus.ACTIVE)
        .select_related("project__group", "kind", "experiment")
        .prefetch_related("depends_on")
    )


def blocks_for(user, day: date) -> list[FixedBlock]:
    groups = user.memberships.values_list("group_id", flat=True)
    qs = FixedBlock.objects.filter(Q(user=user) | Q(group__in=groups, user__isnull=True))
    return [b for b in qs.filter(date__lte=day) if b.on(day)]


def task_kind(task: Task):
    if task.kind_id:
        return task.kind
    ks = K.kinds_for(task.project.group, task.assignee)
    return K.guess_kind(task.title, ks)


def item_for(task: Task, today: date, done_ids: set) -> planner.Item:
    kind = task_kind(task)
    est = (
        round(task.estimated_hours * 60)
        if (task.hours or kind is None)
        else round((kind.default_hours or 1) * 60)
    )
    if kind is not None and kind.is_passive:
        active = max(kind.active_minutes or MIN_ACTIVE, MIN_ACTIVE)
        run = None
        if task.experiment_id:
            run = planner.parse_duration(task.experiment.duration)
        if run is None:
            run = max(est - active, 0)
    else:
        active, run = max(est, MIN_ACTIVE), 0
    deadline = ProjectProfile.for_project(task.project).deadline
    created_days = (timezone.now() - task.created_at).total_seconds() / 86400
    return planner.Item(
        id=str(task.pk),
        title=task.title,
        score=planner.score(
            priority=task.priority,
            must_today=task.must_today == today,
            due=task.due,
            created_days_ago=created_days,
            project_deadline=deadline,
            today=today,
        ),
        position=kind.position if kind is not None else 99,
        active=active,
        run=run,
        deps=tuple(str(d.pk) for d in task.depends_on.all() if str(d.pk) not in done_ids),
    )


def build(user, day: date, now: datetime | None = None, keep: DayPlan | None = None) -> DayPlan:
    """Plan `day` for `user`. With `keep` (re-plan): tasks done today and pinned tasks keep
    their place; tasks taken out by hand stay out; the rest is planned again from `now`."""
    start, end = day_bounds(user)
    excluded = set(keep.excluded) if keep else set()
    kept = {}
    if keep:
        for it in keep.items:
            kept[it["task"]] = it
    done_today = {
        str(pk)
        for pk in Task.objects.filter(
            assignee=user, status=TaskStatus.DONE, done_at=day
        ).values_list("pk", flat=True)
    }
    done_all = {
        str(pk)
        for pk in Task.objects.filter(assignee=user, status=TaskStatus.DONE).values_list(
            "pk", flat=True
        )
    }
    items = []
    for t in open_tasks(user):
        if str(t.pk) in excluded:
            continue
        it = item_for(t, day, done_all)
        k = kept.get(str(t.pk))
        if k and k.get("pinned"):
            it.pinned_at = k["start"]
        items.append(it)
    blocks = [
        planner.Block(_minutes(b.start), _minutes(b.end), b.title) for b in blocks_for(user, day)
    ]
    # what is already done today keeps its slot and its time
    for tid in done_today:
        k = kept.get(tid)
        if k:
            blocks.append(planner.Block(k["start"], k["end"], "done"))
    when = None
    if now is not None and timezone.localdate(now) == day:
        local = timezone.localtime(now)
        when = local.hour * 60 + local.minute
    result = planner.plan(
        items, day_start=start, day_end=end, now=when, blocks=blocks, done=done_all
    )
    rows = [
        {
            "task": p.id,
            "start": p.start,
            "end": p.end,
            "run_end": p.run_end,
            "pinned": p.pinned,
            "overnight": p.overnight,
        }
        for p in result.placed
    ]
    rows += [{**kept[tid], "done": True} for tid in done_today if tid in kept]
    rows.sort(key=lambda r: r["start"])
    plan, _ = DayPlan.objects.update_or_create(
        user=user,
        date=day,
        defaults={
            "day_start": start,
            "day_end": end,
            "items": rows,
            "unplaced": result.unplaced,
            "excluded": sorted(excluded),
        },
    )
    return plan


def get_or_build(user, day: date, now: datetime | None = None) -> DayPlan:
    plan = DayPlan.objects.filter(user=user, date=day).first()
    return plan or build(user, day, now=now)


def set_pin(plan: DayPlan, task_id: str, pinned: bool, start: int | None = None) -> DayPlan:
    for it in plan.items:
        if it["task"] == task_id:
            it["pinned"] = pinned
            if pinned and start is not None:
                length = it["end"] - it["start"]
                run = it["run_end"] - it["end"]
                it["start"], it["end"] = start, start + length
                it["run_end"] = it["end"] + run
    plan.save(update_fields=["items", "made_at"])
    return plan


def exclude(plan: DayPlan, task_id: str, out: bool = True) -> DayPlan:
    ex = set(plan.excluded)
    if out:
        ex.add(task_id)
    else:
        ex.discard(task_id)
    plan.excluded = sorted(ex)
    plan.items = [it for it in plan.items if it["task"] != task_id or not out]
    plan.save(update_fields=["excluded", "items", "made_at"])
    return plan


# --- reagents --------------------------------------------------------------------------------
def reagent_check(task: Task) -> list[dict]:
    """Are the reagents of the task's experiment in stock? One row per starting material,
    reagent, catalyst and solvent: ok, missing or unknown (no structure to look for)."""
    from apps.chemistry.rdkit_utils import analyse
    from apps.eln.models import ComponentRole
    from apps.inventory.models import USABLE_STATUSES, Container

    exp = task.experiment
    if exp is None:
        return []
    out = []
    for c in exp.components.exclude(role=ComponentRole.PRODUCT).select_related(
        "compound", "container"
    ):
        row = {"component": str(c.pk), "name": c.name or c.smiles, "role": c.role}
        if c.container_id:
            ok = c.container.status in USABLE_STATUSES and c.container.trashed_at is None
            row.update(
                status="ok" if ok else "missing",
                detail=f"bottle {c.container.barcode}" + ("" if ok else " is not usable"),
            )
            out.append(row)
            continue
        compound = c.compound
        key = compound.inchikey if compound else ""
        if not key and c.smiles:
            try:
                key = analyse(c.smiles).inchikey
            except Exception:  # noqa: BLE001 - a drawing RDKit cannot read
                key = ""
        if not key:
            row.update(status="unknown", detail="no structure to look for")
            out.append(row)
            continue
        bottles = Container.objects.filter(
            compound__inchikey=key,
            group=exp.group,
            status__in=USABLE_STATUSES,
            trashed_at__isnull=True,
        )
        n = bottles.count()
        row.update(
            status="ok" if n else "missing",
            detail=f"{n} bottle{'s' if n != 1 else ''} in the group" if n else "none in stock",
        )
        out.append(row)
    return out


def draft_order(task: Task, component_id: str, user):
    """A draft reagent order for a missing component (the user completes and submits it)."""
    from decimal import Decimal

    from apps.chemistry.models import Compound
    from apps.chemistry.rdkit_utils import analyse
    from apps.orders.models import Order

    c = task.experiment.components.get(pk=component_id)
    compound = c.compound
    if compound is None and c.smiles:
        try:
            compound = Compound.objects.filter(inchikey=analyse(c.smiles).inchikey).first()
        except Exception:  # noqa: BLE001
            compound = None
    liquid = bool(c.volume_ml) and not c.mass_mg
    need = (c.volume_ml or 0) if liquid else (c.mass_mg or 0) / 1000
    sizes = [1, 5, 10, 25, 100, 250, 500, 1000]
    size = next((s for s in sizes if s >= need * 2), sizes[-1]) if need else 5
    return Order.objects.create(
        group=task.experiment.group,
        requested_by=user,
        compound=compound,
        item_name="" if compound else (c.name or c.smiles)[:255],
        package_amount=Decimal(size),
        package_unit="mL" if liquid else "g",
        justification=f"For {task.experiment.code}: {task.title}"[:1000],
    )
