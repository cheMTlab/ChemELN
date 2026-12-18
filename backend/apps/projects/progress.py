"""Progress percentage and health of a project, ported from Lab Organizer's `progress()`.

Pure functions on plain numbers: the ORM side (counting tasks, characterised compounds…) is
in `services.py`. Rounding follows JavaScript's Math.round (half up), so the numbers match the
original app.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date

# Lab Organizer: a compound is fully characterised when it has these techniques.
CORE_TECHNIQUES = ("nmr_1h", "nmr_13c", "hrms")
STALE_DAYS = 14  # no activity for this long → warning
TIGHT_FACTOR = 0.6  # hours left / day length > 0.6 × days to deadline → "Tight"


def js_round(x: float) -> int:
    return math.floor(x + 0.5)


def pc(done: float, total: float) -> int:
    return js_round(done / total * 100) if total else 0


@dataclass(frozen=True)
class Part:
    key: str
    label: str
    done: float
    total: float
    weight: float

    @property
    def percent(self) -> int | None:
        return pc(self.done, self.total) if self.total else None

    def as_dict(self) -> dict:
        return {
            "key": self.key,
            "label": self.label,
            "done": self.done,
            "total": self.total,
            "weight": self.weight,
            "percent": self.percent,
        }


def overall(parts: list[Part]) -> int:
    """Weighted mean of the parts' percentages. A part with nothing in it (total 0) or weight 0
    counts neither in the sum nor in the weights; with no part left, 0."""
    used = [p for p in parts if p.total and p.weight]
    weight = sum(p.weight for p in used)
    if not weight:
        return 0
    return js_round(sum(pc(p.done, p.total) * p.weight for p in used) / weight)


@dataclass(frozen=True)
class Health:
    level: str  # ok | warn | bad | muted
    label: str

    def as_dict(self) -> dict:
        return {"level": self.level, "label": self.label}


def health(
    *,
    status: str,
    today: date,
    deadline: date | None,
    open_tasks: int,
    overdue_tasks: int,
    days_since_activity: int,
    hours_left: float,
    day_hours: float,
) -> Health:
    """First match wins, in Lab Organizer's order."""
    if status == "archived":
        return Health("muted", "Signed & archived")
    if status == "completed":
        return Health("muted", "Closed")
    if status == "on_hold":
        return Health("muted", "On hold")
    if deadline and deadline < today and open_tasks:
        return Health("bad", "Past deadline")
    if overdue_tasks:
        return Health("bad", f"{overdue_tasks} overdue")
    if days_since_activity >= STALE_DAYS:
        return Health("warn", f"No activity for {days_since_activity} d")
    if deadline and open_tasks:
        days_left = (deadline - today).days
        need = hours_left / (day_hours or 8)
        if need > days_left * TIGHT_FACTOR:
            return Health("warn", f"Tight: {hours_left:g} h left, {days_left} d to deadline")
    return Health("ok", "On track")


def characterisation_complete(data: dict, required=CORE_TECHNIQUES) -> bool:
    """A product's characterisation (`ReactionComponent.characterization`) has every required
    technique filled in."""
    filled = {k for k, v in (data or {}).items() if str(v or "").strip()}
    # HRMS can be the structured "found" value or the legacy free text
    if "hrms_found" in filled:
        filled.add("hrms")
    return all(t in filled for t in required)
