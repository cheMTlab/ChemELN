"""Daily work planner: Lab Organizer's `buildPlan()` / `planScore()`, then improved
(docs/project-organizer.md §4). Pure functions on plain data, in minutes from midnight.

1. **Score** (`score`): ported exactly from `planScore()`.
2. **Selection** (`select`): 0/1 knapsack over quarter hours, as in Lab Organizer, but on the
   *hands-on* time only: a 16 h reaction costs its set-up, not the day.
3. **Order**: by kind (reactions first, so they run while you do the rest; desk work last),
   then by score, as in Lab Organizer.
4. **Schedule** (`plan`): each task gets a slot on a 15-minute grid around fixed blocks
   (meetings, seminars) and pinned tasks. A passive task (reaction, calculation, drying) runs
   on a second lane after its set-up; a task that depends on it waits for it to finish.
   A run that cannot end before the end of the day is suggested as an overnight start, with
   its set-up placed as late as possible.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date

Q = 15  # minutes in a slot


# --- 1. score (Lab Organizer's planScore) ---------------------------------------------------
def score(
    *,
    priority: int | None,
    must_today: bool,
    due: date | None,
    created_days_ago: float,
    project_deadline: date | None,
    today: date,
) -> float:
    s = {1: 30, 2: 15, 3: 6}.get(priority or 2, 15)
    if must_today:
        s += 1000
    if due is not None:
        d = (due - today).days
        if d < 0:
            s += 80 + min(-d, 14) * 4
        elif d == 0:
            s += 70
        elif d <= 14:
            s += 45 / (d + 0.5)
    s += min(max(created_days_ago, 0), 20) * 0.4
    if project_deadline is not None:
        d = (project_deadline - today).days
        if 0 <= d <= 21:
            s += 12 * (1 - d / 21)
    return s


# --- inputs and outputs ----------------------------------------------------------------------
@dataclass
class Item:
    id: str
    title: str = ""
    score: float = 0
    position: int = 99  # kind order (Lab Organizer: unknown kinds last)
    active: int = 60  # hands-on minutes
    run: int = 0  # minutes it then runs on its own (0: an active task)
    deps: tuple = ()  # ids that must be done (or finish earlier today) first
    pinned_at: int | None = None  # kept at this time


@dataclass
class Block:
    start: int
    end: int
    title: str = ""


@dataclass
class Placed:
    id: str
    start: int
    end: int  # end of the hands-on part
    run_end: int  # end of the passive run (== end for active tasks)
    pinned: bool = False
    overnight: bool = False


@dataclass
class Plan:
    placed: list[Placed] = field(default_factory=list)
    unplaced: list[str] = field(default_factory=list)  # chosen but no slot left
    blocked: list[str] = field(default_factory=list)  # waiting for another task


def quarters(minutes: int) -> int:
    return max(1, math.ceil(minutes / Q))


def round_up(minute: int) -> int:
    return math.ceil(minute / Q) * Q


# --- 2. selection (Lab Organizer's knapsack) ------------------------------------------------
def select(items: list[Item], capacity: int) -> list[Item]:
    """Most total score in `capacity` quarter hours. Weights are clamped to [1, capacity];
    strict improvement, so on a tie the earlier item wins."""
    if capacity <= 0 or not items:
        return []
    n = len(items)
    w = [min(max(quarters(it.active), 1), capacity) for it in items]
    best = [0.0] * (capacity + 1)
    keep = [[False] * (capacity + 1) for _ in range(n)]
    for i, it in enumerate(items):
        for c in range(capacity, w[i] - 1, -1):
            if best[c - w[i]] + it.score > best[c]:
                best[c] = best[c - w[i]] + it.score
                keep[i][c] = True
    picked, c = [], capacity
    for i in range(n - 1, -1, -1):
        if keep[i][c]:
            picked.append(items[i])
            c -= w[i]
    return list(reversed(picked))


# --- 3/4. order and schedule -----------------------------------------------------------------
def _free(busy: list[tuple[int, int]], start: int, end: int) -> bool:
    return all(end <= b0 or start >= b1 for b0, b1 in busy)


def _fit(busy, earliest: int, length: int, day_end: int, latest: bool = False) -> int | None:
    slots = range(round_up(earliest), day_end - length + 1, Q)
    for t in reversed(slots) if latest else slots:
        if _free(busy, t, t + length):
            return t
    return None


def plan(
    items: list[Item],
    *,
    day_start: int,
    day_end: int,
    now: int | None = None,
    blocks: list[Block] = (),
    done: set = frozenset(),
) -> Plan:
    """Plan the day. `done`: ids already finished (their dependents are free to go)."""
    out = Plan()
    begin = max(day_start, round_up(now)) if now is not None else day_start
    busy: list[tuple[int, int]] = [(b.start, b.end) for b in blocks]
    ends: dict[str, int] = {}

    # pinned tasks keep their place
    for it in items:
        if it.pinned_at is not None:
            s, e = it.pinned_at, it.pinned_at + it.active
            busy.append((s, e))
            ends[it.id] = e + it.run
            out.placed.append(Placed(it.id, s, e, e + it.run, pinned=True))
    rest = [it for it in items if it.pinned_at is None]

    def free_quarters() -> int:
        total = 0
        for t in range(round_up(begin), day_end, Q):
            if _free(busy, t, t + Q):
                total += 1
        return total

    ready = set(done) | set(ends)
    capacity = free_quarters()
    # candidates: tasks free to start, and tasks waiting only for those (they can follow
    # them today: a work-up after its reaction); all compete in the same knapsack
    first = [it for it in rest if set(it.deps) <= ready]
    first_ids = {it.id for it in first}
    second = [it for it in rest if it.id not in first_ids and set(it.deps) <= ready | first_ids]
    chosen = select(first + second, capacity)
    # a follower whose predecessor was not chosen cannot come today
    while True:
        ids_ = {it.id for it in chosen}
        drop = [it for it in chosen if not set(it.deps) <= ready | ids_]
        if not drop:
            break
        chosen = [it for it in chosen if it not in drop]
    # fill what dropping freed with the best of the free-to-start tasks
    left = capacity - sum(quarters(it.active) for it in chosen)
    picked = {it.id for it in chosen}
    for it in sorted(first, key=lambda x: (-x.score, x.position)):
        if it.id not in picked and quarters(it.active) <= left:
            chosen.append(it)
            picked.add(it.id)
            left -= quarters(it.active)
    out.blocked = [it.id for it in rest if not set(it.deps) <= ready and it.id not in picked]

    order = sorted(chosen, key=lambda it: (it.position, -it.score))

    # runs that cannot end today start in the evening: place them after everything else,
    # in the latest free slot, so they do not take the room of the day's work
    def _overnight(it):
        return it.run > 0 and begin + it.active + it.run > day_end and not it.deps

    order = [it for it in order if not _overnight(it)] + [it for it in order if _overnight(it)]
    # dependents after what they wait for
    placed_ids: set = set()
    pending = list(order)
    while pending:
        progressed = False
        for it in list(pending):
            waits = [d for d in it.deps if d in picked and d not in placed_ids]
            if waits:
                continue
            pending.remove(it)
            progressed = True
            earliest = max([begin] + [ends[d] for d in it.deps if d in ends])
            overnight = it.run > 0 and (earliest + it.active + it.run) > day_end
            t = _fit(busy, earliest, it.active, day_end, latest=overnight)
            if t is None:
                out.unplaced.append(it.id)
                continue
            busy.append((t, t + it.active))
            ends[it.id] = t + it.active + it.run
            placed_ids.add(it.id)
            out.placed.append(
                Placed(it.id, t, t + it.active, t + it.active + it.run, overnight=overnight)
            )
        if not progressed:  # a dependency could not be placed
            out.unplaced += [it.id for it in pending]
            break
    out.placed.sort(key=lambda p: (p.start, p.id))
    return out


def parse_duration(text: str) -> int | None:
    """Minutes from an experiment's duration: '16 h', '30 min', '2 d', 'overnight'."""
    import re

    t = (text or "").strip().lower()
    if not t:
        return None
    if "overnight" in t or t in ("o/n", "on"):
        return 16 * 60
    m = re.match(r"^(\d+(?:[.,]\d+)?)\s*(h|hr|hrs|hours?|min|mins|minutes?|d|days?)\b", t)
    if not m:
        return None
    n = float(m.group(1).replace(",", "."))
    unit = m.group(2)
    if unit.startswith("min"):
        return round(n)
    if unit.startswith("d"):
        return round(n * 24 * 60)
    return round(n * 60)
