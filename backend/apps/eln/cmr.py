"""Record of work with carcinogenic, mutagenic and reprotoxic (CMR) substances.

EU Directive 2004/37/EC (as amended in 2022) asks employers to keep, for every worker exposed to
category 1A/1B carcinogens, mutagens and reprotoxic substances, a record of the activity, the
substances and the amounts, for decades after the exposure ended. CheMTlab already knows who ran
which reaction with which bottle; this module turns that into the record.

Sources:
* experiment rows (reagents, solvents, catalysts and products) whose compound carries an
  H340/H350/H360 (category 1) or H341/H351/H361 (category 2) statement;
* withdrawals from bottles of such compounds made outside experiments (inventory "used" events).
"""

from __future__ import annotations

import csv
import io
import re
from datetime import date, datetime, time

from django.utils import timezone

from apps.inventory.models import ContainerEvent, EventKind

from .models import ComponentRole, Experiment, ReactionComponent

CAT1 = re.compile(r"^H(340|350|360)")
CAT2 = re.compile(r"^H(341|351|361)")
EFFECT = {"340": "mutagenic", "341": "mutagenic", "350": "carcinogenic", "351": "carcinogenic"}
EFFECT.update({"360": "reprotoxic", "361": "reprotoxic"})


def classify(h_statements) -> dict | None:
    """{'category': '1A/1B'|'2', 'effects': [...], 'codes': [...]} or None if not CMR."""
    codes = [str(h).strip().upper() for h in (h_statements or [])]
    cmr = [h for h in codes if CAT1.match(h) or CAT2.match(h)]
    if not cmr:
        return None
    effects = sorted({EFFECT[h[1:4]] for h in cmr})
    return {
        "category": "1A/1B" if any(CAT1.match(h) for h in cmr) else "2",
        "effects": effects,
        "codes": cmr,
    }


def _amount(c: ReactionComponent) -> tuple[float | None, str]:
    if c.used_mass_mg:
        return c.used_mass_mg, "mg"
    if c.used_volume_ml:
        return c.used_volume_ml, "mL"
    if c.role == ComponentRole.PRODUCT and c.actual_mass_mg:
        return c.actual_mass_mg, "mg"
    if c.mass_mg and c.role != ComponentRole.SOLVENT:
        return c.mass_mg, "mg"
    if c.volume_ml:
        return c.volume_ml, "mL"
    return None, ""


def _bounds(start: date | None, end: date | None):
    tz = timezone.get_current_timezone()
    lo = timezone.make_aware(datetime.combine(start, time.min), tz) if start else None
    hi = timezone.make_aware(datetime.combine(end, time.max), tz) if end else None
    return lo, hi


def records(user, start: date | None = None, end: date | None = None, include_cat2: bool = True):
    """Every CMR handling by `user` in the period, newest first."""
    lo, hi = _bounds(start, end)
    out = []
    comps = (
        ReactionComponent.objects.filter(experiment__owner=user)
        .select_related("experiment", "compound", "container__compound", "container__location")
        .order_by("-experiment__created_at")
    )
    if lo:
        comps = comps.filter(experiment__created_at__gte=lo)
    if hi:
        comps = comps.filter(experiment__created_at__lte=hi)
    for c in comps:
        compound = c.compound or (c.container.compound if c.container else None)
        if compound is None:
            continue
        cls = classify(compound.h_statements)
        if not cls or (cls["category"] == "2" and not include_cat2):
            continue
        amount, unit = _amount(c)
        exp: Experiment = c.experiment
        out.append(
            {
                "date": (exp.started_on or exp.created_at.date()).isoformat(),
                "source": "experiment",
                "activity": f"{exp.code}: {exp.title}",
                "experiment_id": str(exp.id),
                "role": c.get_role_display(),
                "substance": compound.name,
                "cas": compound.cas or "",
                "compound_id": str(compound.id),
                "category": cls["category"],
                "effects": cls["effects"],
                "h_codes": cls["codes"],
                "amount": round(amount, 3) if amount is not None else None,
                "unit": unit,
                "duration": exp.duration or "",
                "conditions": ", ".join(x for x in (exp.temperature, exp.atmosphere) if x),
                "container": c.container.barcode if c.container else "",
                "location": str(c.container.location)
                if c.container and c.container.location
                else "",
            }
        )
    events = (
        ContainerEvent.objects.filter(user=user, kind=EventKind.USED)
        .exclude(note__startswith="Used in ")  # already counted through the experiment
        .select_related("container__compound", "container__location")
        .order_by("-created_at")
    )
    if lo:
        events = events.filter(created_at__gte=lo)
    if hi:
        events = events.filter(created_at__lte=hi)
    for ev in events:
        compound = ev.container.compound
        cls = classify(compound.h_statements)
        if not cls or (cls["category"] == "2" and not include_cat2):
            continue
        out.append(
            {
                "date": ev.created_at.date().isoformat(),
                "source": "inventory",
                "activity": ev.note or "Taken from the bottle",
                "experiment_id": None,
                "role": "",
                "substance": compound.name,
                "cas": compound.cas or "",
                "compound_id": str(compound.id),
                "category": cls["category"],
                "effects": cls["effects"],
                "h_codes": cls["codes"],
                "amount": abs(float(ev.amount_change)) if ev.amount_change is not None else None,
                "unit": ev.container.unit,
                "duration": "",
                "conditions": "",
                "container": ev.container.barcode,
                "location": str(ev.container.location) if ev.container.location else "",
            }
        )
    out.sort(key=lambda r: r["date"], reverse=True)
    return out


def summary(rows: list[dict]) -> dict:
    by_substance: dict[str, dict] = {}
    for r in rows:
        s = by_substance.setdefault(
            r["compound_id"],
            {
                "substance": r["substance"],
                "cas": r["cas"],
                "category": r["category"],
                "effects": r["effects"],
                "h_codes": r["h_codes"],
                "handlings": 0,
                "first": r["date"],
                "last": r["date"],
                "totals": {},
            },
        )
        s["handlings"] += 1
        s["first"] = min(s["first"], r["date"])
        s["last"] = max(s["last"], r["date"])
        if r["amount"] is not None:
            s["totals"][r["unit"]] = round(s["totals"].get(r["unit"], 0) + r["amount"], 3)
    subs = sorted(by_substance.values(), key=lambda s: (s["category"] != "1A/1B", -s["handlings"]))
    return {
        "handlings": len(rows),
        "days": len({r["date"] for r in rows}),
        "substances": subs,
        "category_1": sum(1 for r in rows if r["category"] == "1A/1B"),
    }


COLUMNS = [
    ("date", "Date"),
    ("substance", "Substance"),
    ("cas", "CAS"),
    ("category", "CMR category"),
    ("effects", "Effects"),
    ("h_codes", "H statements"),
    ("amount", "Amount"),
    ("unit", "Unit"),
    ("activity", "Activity"),
    ("role", "Role"),
    ("duration", "Duration"),
    ("conditions", "Conditions"),
    ("container", "Bottle"),
    ("location", "Location"),
    ("source", "Source"),
]


def to_csv(person: str, rows: list[dict]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([f"CMR exposure record: {person}", f"generated {timezone.now():%Y-%m-%d %H:%M}"])
    w.writerow([label for _, label in COLUMNS])
    for r in rows:
        w.writerow([", ".join(r[k]) if isinstance(r[k], list) else r[k] for k, _ in COLUMNS])
    return buf.getvalue()
