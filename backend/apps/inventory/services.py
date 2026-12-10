"""Container actions. Each one changes the container and writes an activity event."""

from datetime import date, timedelta
from decimal import Decimal

from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from . import units
from .models import (
    ALMOST_FINISHED_FRACTION,
    GONE_STATUSES,
    USABLE_STATUSES,
    Container,
    ContainerEvent,
    ContainerStatus,
    EventKind,
    StatusOption,
)


class InventoryError(ValueError):
    pass


@transaction.atomic
def move(container: Container, location, user, note: str = "") -> Container:
    old = container.location
    container.location = location
    container.save(update_fields=["location", "updated_at"])
    ContainerEvent.objects.create(
        container=container,
        user=user,
        kind=EventKind.MOVED,
        from_location=old,
        to_location=location,
        note=note,
    )
    return container


@transaction.atomic
def use(container: Container, amount: Decimal, unit: str, user, note: str = "") -> Container:
    container = Container.objects.select_for_update().get(pk=container.pk)
    try:
        used = units.convert(amount, unit, container.unit)
    except units.IncompatibleUnits as exc:
        raise InventoryError(str(exc)) from exc
    if used > container.amount:
        raise InventoryError(
            f"Only {container.amount.normalize()} {container.unit} left in {container.barcode}."
        )
    container.amount -= used
    if container.opened_date is None:
        container.opened_date = date.today()
    container.save()
    ContainerEvent.objects.create(
        container=container, user=user, kind=EventKind.USED, amount_change=-used, note=note
    )
    return refresh_status(container, user)


@transaction.atomic
def book(container: Container, amount: Decimal, unit: str, user, note: str = "") -> Decimal:
    """Take (amount > 0) or give back (amount < 0) part of a bottle for a reaction or a screening
    run, whatever the reaction's status. Never below zero: what is missing is noted, and the
    amount actually booked (in the bottle's unit) is returned."""
    container = Container.objects.select_for_update().get(pk=container.pk)
    try:
        change = units.convert(amount, unit, container.unit)
    except units.IncompatibleUnits as exc:
        raise InventoryError(str(exc)) from exc
    if change == 0 or (change > 0 and container.amount <= 0):
        return Decimal(0)  # nothing left to take: no event (the shortfall was noted already)
    if change > 0:
        taken = min(change, container.amount)
        if taken < change:
            short = (change - taken).normalize()
            note = f"{note} (only {taken.normalize()} {container.unit} left: {short} short)".strip()
        container.amount -= taken
        if container.opened_date is None:
            container.opened_date = date.today()
        kind, delta = EventKind.USED, -taken
    else:
        taken = change  # negative: returned
        container.amount -= change
        revived = (
            container.amount > 0
            and container.status in GONE_STATUSES
            and container.status != ContainerStatus.DISPOSED  # a disposed bottle stays gone
        )
        if revived:
            container.status = ContainerStatus.AVAILABLE
        kind, delta = EventKind.RETURNED, -change
    container.save()
    if change < 0 and revived and container.trashed_at:
        restore(container, user)  # the finished bottle has stock again: out of the trash bin
    ContainerEvent.objects.create(
        container=container, user=user, kind=kind, amount_change=delta, note=note[:500]
    )
    refresh_status(container, user)
    return taken


def refresh_status(container: Container, user=None) -> Container:
    """Below 10% left: 'almost finished (automatic)'; nothing left: finished (and into the trash
    bin when the group has other bottles of the same compound)."""
    frac = container.fraction_remaining
    fields = ["auto_status", "auto_note", "status", "updated_at"]
    if container.amount <= 0:
        container.auto_status, container.auto_note = "", ""
        if container.status not in (ContainerStatus.DISPOSED, ContainerStatus.MISSING):
            container.status = ContainerStatus.FINISHED
    elif frac is not None and frac <= ALMOST_FINISHED_FRACTION:
        pct = round(frac * 100, 1)
        container.auto_status = ContainerStatus.ALMOST_FINISHED_AUTO
        container.auto_note = (
            f"Almost finished: {pct}% left ({container.amount.normalize()} {container.unit})"
        )
        if container.status in (
            ContainerStatus.AVAILABLE,
            ContainerStatus.FINISHED,
            ContainerStatus.EMPTY,
        ):
            container.status = ContainerStatus.ALMOST_FINISHED_AUTO
    else:
        container.auto_status, container.auto_note = "", ""
        if container.status in (
            ContainerStatus.ALMOST_FINISHED_AUTO,
            ContainerStatus.FINISHED,
            ContainerStatus.EMPTY,
        ):
            container.status = ContainerStatus.AVAILABLE
    container.save(update_fields=fields)
    if container.status in (ContainerStatus.FINISHED, ContainerStatus.EMPTY):
        maybe_trash(container, user)
    return container


def maybe_trash(container: Container, user=None) -> bool:
    """A finished bottle leaves the inventory (into the trash bin, kept for good) when the group
    still has other usable bottles of the same compound."""
    if container.trashed_at:
        return False
    others = Container.objects.filter(
        compound=container.compound,
        group=container.group,
        trashed_at__isnull=True,
        status__in=USABLE_STATUSES,
    ).exclude(pk=container.pk)
    if not others.exists():
        return False
    container.trashed_at = timezone.now()
    container.trash_reason = f"Finished; {others.count()} other bottle(s) of this compound in stock"
    container.save(update_fields=["trashed_at", "trash_reason", "updated_at"])
    ContainerEvent.objects.create(
        container=container, user=user, kind=EventKind.TRASHED, note=container.trash_reason
    )
    return True


@transaction.atomic
def restore(container: Container, user) -> Container:
    container.trashed_at = None
    container.trash_reason = ""
    container.save(update_fields=["trashed_at", "trash_reason", "updated_at"])
    ContainerEvent.objects.create(container=container, user=user, kind=EventKind.RESTORED)
    return container


@transaction.atomic
def adjust(container: Container, amount: Decimal, user, note: str = "") -> Container:
    change = amount - container.amount
    container.amount = amount
    if (
        amount > 0
        and container.status in GONE_STATUSES
        and container.status != ContainerStatus.DISPOSED
    ):
        container.status = ContainerStatus.AVAILABLE
    container.save()
    ContainerEvent.objects.create(
        container=container, user=user, kind=EventKind.ADJUSTED, amount_change=change, note=note
    )
    return refresh_status(container, user)


@transaction.atomic
def weigh(container: Container, gross_g: Decimal, user, tare_g: float | None = None) -> Container:
    """Weigh the bottle: content = gross - tare, converted to the container's unit."""
    container = Container.objects.select_for_update().get(pk=container.pk)
    if tare_g is not None:
        container.tare_g = float(tare_g)
    if container.tare_g is None:
        raise InventoryError("Enter the empty container mass (tare) first.")
    net_g = Decimal(str(gross_g)) - Decimal(str(container.tare_g))
    if net_g < 0:
        raise InventoryError("The gross mass is below the tare: check the numbers.")
    dim = units.dimension(container.unit)
    if dim == "mass":
        amount = units.convert(net_g, "g", container.unit)
    elif dim == "volume" and container.compound.density:
        ml = net_g / Decimal(str(container.compound.density))
        amount = units.convert(ml, "mL", container.unit)
    else:
        raise InventoryError("The density is unknown, so a mass cannot be turned into a volume.")
    container.save(update_fields=["tare_g"])
    return adjust(
        container, amount.quantize(Decimal("0.0001")), user, note=f"Weighed: {gross_g} g gross"
    )


@transaction.atomic
def set_status(container: Container, status: str, user, note: str = "") -> Container:
    """Anyone who can see the bottle may set its status (any active, user-selectable option).
    'In use' records who; 'finished' may send it to the trash bin."""
    opt = StatusOption.objects.filter(key=status, is_active=True).first()
    if opt is None or not opt.user_selectable:
        raise InventoryError(f"'{status}' is not a status you can choose.")
    old = container.status
    container.status = status
    container.status_note = note[:255]
    container.status_by = user if getattr(user, "is_authenticated", False) else None
    container.status_at = timezone.now()
    container.in_use_by = container.status_by if status == ContainerStatus.IN_USE else None
    container.save(
        update_fields=["status", "status_note", "status_by", "status_at", "in_use_by", "updated_at"]
    )
    who = getattr(user, "display_name", "") or ""
    label = f"{opt.label} {who}".strip() if status == ContainerStatus.IN_USE else opt.label
    ContainerEvent.objects.create(
        container=container,
        user=user,
        kind=EventKind.STATUS,
        note=(f"{old} → {label}" + (f": {note}" if note else ""))[:500],
    )
    if status in (ContainerStatus.FINISHED, ContainerStatus.EMPTY):
        maybe_trash(container, user)
    return container


ACTIVE = Q(trashed_at__isnull=True) & ~Q(status__in=GONE_STATUSES)
PEROXIDE_RETEST_DAYS = 180
LOW_STOCK_FRACTION = Decimal("0.1")


def alerts(qs) -> dict:
    """Things that need attention, for the dashboard."""
    today = date.today()
    active = qs.filter(ACTIVE)
    return {
        "expired": active.filter(expiry_date__lt=today),
        "expiring_soon": active.filter(
            expiry_date__gte=today, expiry_date__lte=today + timedelta(days=30)
        ),
        "peroxide_retest": active.filter(
            compound__is_peroxide_former=True,
            opened_date__lte=today - timedelta(days=PEROXIDE_RETEST_DAYS),
        ),
        "low_stock": active.filter(
            initial_amount__gt=0, amount__lte=F("initial_amount") * LOW_STOCK_FRACTION
        ),
        "storage_conflicts": [
            c
            for c in active.exclude(location=None).select_related("location", "compound")
            if c.storage_warning
        ],
    }
