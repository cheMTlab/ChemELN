"""Bottles used in reactions and screening runs are booked out automatically.

As soon as a reaction row (or a screening run) names a bottle and has an amount, that amount
leaves the bottle, whatever the status of the reaction. Changing the amount books the
difference; removing the row, or the bottle, gives it back. Products are never booked."""

from __future__ import annotations

from decimal import Decimal

from . import units
from .models import Container
from .services import InventoryError, book


def _to_bottle(
    amount: Decimal, unit: str, bottle: Container, density: float | None
) -> Decimal | None:
    """`amount unit` in the bottle's unit; mass↔volume through the density when needed."""
    try:
        return units.convert(amount, unit, bottle.unit)
    except units.IncompatibleUnits:
        pass
    d = density or (float(bottle.compound.density) if bottle.compound.density else None)
    if not d:
        return None
    d = Decimal(str(d))
    try:
        if units.dimension(unit) == "mass":  # mg → mL
            return units.convert(units.convert(amount, unit, "mg") / 1000 / d, "mL", bottle.unit)
        return units.convert(units.convert(amount, unit, "mL") * d * 1000, "mg", bottle.unit)
    except (units.IncompatibleUnits, KeyError):
        return None


def component_need(c) -> tuple[Decimal, str] | None:
    """What a reaction row takes from its bottle: what was actually weighed/added wins over the
    plan; solutions and liquids by volume when the bottle is a liquid."""
    if c.role == "product" or c.from_previous:
        return None
    liquid_bottle = bool(c.container and c.container.unit in ("mL", "L", "uL"))
    if c.used_volume_ml and (liquid_bottle or not c.used_mass_mg):
        return Decimal(str(c.used_volume_ml)), "mL"
    if c.used_mass_mg:
        return Decimal(str(c.used_mass_mg)), "mg"
    if liquid_bottle and c.volume_ml:
        return Decimal(str(c.volume_ml)), "mL"
    if c.mass_mg:
        return Decimal(str(c.mass_mg)), "mg"
    if c.volume_ml:
        return Decimal(str(c.volume_ml)), "mL"
    return None


def sync_component(c, user) -> None:
    """Book the difference between what the row needs now and what is already booked."""
    target = c.container
    need = component_need(c) if target else None
    desired = Decimal(0)
    if target and need:
        desired = _to_bottle(need[0], need[1], target, c.density) or Decimal(0)
    exp = c.experiment
    note = f"Used in {exp.code}" + (f" ({c.name})" if c.name else "")
    # rows booked out the old, manual way: take that as already booked
    if c.booked_amount is None and c.consumed and target:
        c.booked_amount, c.booked_container = desired, target
        c.save(update_fields=["booked_amount", "booked_container"])
        return
    booked = c.booked_amount or Decimal(0)
    old = c.booked_container
    if old is not None and (target is None or old.pk != target.pk) and booked:
        book(old, -booked, old.unit, user, note=f"Returned from {exp.code}")
        booked = Decimal(0)
    if target is not None:
        delta = desired - booked
        if delta:
            booked += book(target, delta, target.unit, user, note=note)
    c.booked_amount = booked if target is not None else None
    c.booked_container = target if target is not None else None
    c.consumed = bool(booked)
    c.save(update_fields=["booked_amount", "booked_container", "consumed"])


def release_component(c, user) -> None:
    if c.booked_container_id and c.booked_amount:
        bottle = Container.objects.get(pk=c.booked_container_id)
        book(
            bottle,
            -c.booked_amount,
            bottle.unit,
            user,
            note=f"Returned: row removed from {c.experiment.code}",
        )


def sync_experiment(exp, user) -> list[str]:
    """Every row of a reaction; returns notes for rows that could not be booked."""
    problems = []
    for c in exp.components.select_related("container__compound", "booked_container"):
        try:
            sync_component(c, user)
        except InventoryError as e:
            problems.append(f"{c.name}: {e}")
    return problems


# --- screening runs --------------------------------------------------------------------------


def run_need(run, base_rows, variables) -> dict[str, Decimal]:
    """{bottle id: amount in the bottle's unit} one run takes. Skipped runs take nothing."""
    from apps.screening import materials

    if run.status == "skipped" or run.experiment_id:
        return {}  # skipped: nothing used; with its own lab-book entry, the entry books it
    rows = materials.apply_run(base_rows, variables, run.factors or {})
    scale = materials.scale_of(rows)
    out: dict[str, Decimal] = {}
    for r in rows:
        cid = r.get("container")
        if not cid:
            continue
        bottle = Container.objects.select_related("compound").filter(pk=cid).first()
        if bottle is None:
            continue
        _mmol, mass, vol = materials.amounts(r, scale)
        liquid = bottle.unit in ("mL", "L", "uL")
        amt = None
        if vol and (liquid or not mass):
            amt = _to_bottle(Decimal(str(round(vol, 6))), "mL", bottle, r.get("density"))
        elif mass:
            amt = _to_bottle(Decimal(str(round(mass, 6))), "mg", bottle, r.get("density"))
        if amt:
            out[cid] = out.get(cid, Decimal(0)) + amt
    return out


def sync_campaign(campaign, user) -> None:
    """Book every run of a campaign started from a reaction (difference to what is booked)."""
    from apps.screening import materials

    src = campaign.source_experiment
    if src is None:
        return
    base = [
        materials._row_from(c)
        for c in src.components.filter(step=1)
        .exclude(role="product")
        .select_related("compound", "container")
    ]
    variables = list(campaign.variables.all())
    for run in campaign.runs.all():
        sync_run(run, user, base, variables)


def sync_run(run, user, base_rows, variables) -> None:
    want = run_need(run, base_rows, variables)
    have = {k: Decimal(str(v)) for k, v in (run.booked or {}).items()}
    label = f"{run.campaign.title} run {run.index}"
    for cid in set(want) | set(have):
        delta = want.get(cid, Decimal(0)) - have.get(cid, Decimal(0))
        if not delta:
            continue
        bottle = Container.objects.filter(pk=cid).first()
        if bottle is None:
            have.pop(cid, None)
            continue
        taken = book(
            bottle,
            delta,
            bottle.unit,
            user,
            note=f"{'Used in' if delta > 0 else 'Returned from'} {label}",
        )
        have[cid] = have.get(cid, Decimal(0)) + taken
        if have[cid] == 0:
            have.pop(cid)
    run.booked = {k: str(v) for k, v in have.items()}
    run.save(update_fields=["booked"])


def release_run(run, user) -> None:
    for cid, amt in (run.booked or {}).items():
        bottle = Container.objects.filter(pk=cid).first()
        if bottle is not None and Decimal(str(amt)):
            book(
                bottle,
                -Decimal(str(amt)),
                bottle.unit,
                user,
                note=f"Returned: run {run.index} deleted",
            )
    run.booked = {}
