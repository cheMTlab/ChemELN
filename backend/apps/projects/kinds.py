"""Kinds of work and their usual duration, ported from Lab Organizer (`DEF_KINDS`,
`guessKind`). "Computation" and "Screening" are new: Lab Organizer had neither."""

from __future__ import annotations

import re

from .models import ActivityKind

# name, hours, keywords, passive, hands-on minutes of a passive kind
DEFAULT_KINDS = [
    (
        "Synthesis",
        3,
        "synth, reaction, coupling, set up, setup, reflux, prepar, scale-up, scale up, repeat, "
        "stir, protect, deprotect, reduc, oxidi, alkylat, cycliz",
        True,
        60,
    ),
    (
        "Screening",
        4,
        "screen, hte, high-throughput, high throughput, doe, design of experiments, conditions",
        True,
        90,
    ),
    (
        "Computation",
        0.5,
        "xtb, crest, dft, orca, gaussian, conformer, barrier, calculat, comput",
        True,
        15,
    ),
    (
        "Workup / purification",
        2,
        "column, flash, chromatog, recrystal, distil, extract, workup, work-up, filtr, purif, "
        "evapor, rotavap, sublim",
        False,
        0,
    ),
    (
        "Characterization",
        1.5,
        "nmr, hrms, ms, ir, uv, mass spec, x-ray, xray, hplc, gc-ms, characteri, spectr, "
        "melting, elemental, optical rotation, fluoresc, voltammetr",
        False,
        0,
    ),
    ("Meeting", 1, "meeting, call, seminar, discuss, supervisor", False, 0),
    ("Orders & inventory", 0.5, "order, buy, purchase, inventory, stock", False, 0),
    (
        "Writing",
        2,
        "write, draft, report, thesis, manuscript, si, supporting, slides, presentation, "
        "poster, abstract",
        False,
        0,
    ),
    ("Reading", 1, "read, paper, review, literature, reaxys, scifinder", False, 0),
    ("Other", 1, "", False, 0),
]

# what an accepted idea of each kind becomes
IDEA_KIND = {
    "synthesis": "Synthesis",
    "screening": "Screening",
    "computational": "Computation",
    "characterisation": "Characterization",
    "literature": "Reading",
    "analysis": "Other",
    "other": "Other",
}


def kinds_for(group, user=None) -> list[ActivityKind]:
    """The group's kinds (created from the defaults the first time), plus the user's own."""
    from django.db.models import Q

    if not ActivityKind.objects.filter(group=group, user__isnull=True).exists():
        ActivityKind.objects.bulk_create(
            ActivityKind(
                group=group,
                name=name,
                default_hours=hours,
                keywords=keys,
                is_passive=passive,
                active_minutes=minutes,
                position=i,
            )
            for i, (name, hours, keys, passive, minutes) in enumerate(DEFAULT_KINDS)
        )
    q = Q(group=group, user__isnull=True)
    if user is not None:
        q |= Q(user=user)
    return list(ActivityKind.objects.filter(q).order_by("position", "name"))


def _pattern(key: str) -> re.Pattern:
    # a keyword starts a word; short ones (3 characters or fewer) must be the whole word
    tail = r"(?![^\W_])" if len(key) <= 3 else ""
    return re.compile(r"(?:^|[^\w]|_)" + re.escape(key) + tail, re.IGNORECASE)


def guess_kind(title: str, kinds: list[ActivityKind]) -> ActivityKind | None:
    """The kind whose keyword appears earliest in the title; on a tie the first kind in the
    list wins; nothing found: the kind called "Other", else the last one."""
    best, best_at = None, None
    for k in kinds:
        for key in (x.strip().lower() for x in k.keywords.split(",")):
            if not key:
                continue
            m = _pattern(key).search(title or "")
            if m is None:
                continue
            at = m.start()  # like Lab Organizer: where the match (with its separator) starts
            if best_at is None or at < best_at:
                best, best_at = k, at
    if best is not None:
        return best
    return next((k for k in kinds if k.name.lower() == "other"), kinds[-1] if kinds else None)


def kind_named(kinds: list[ActivityKind], name: str) -> ActivityKind | None:
    return next((k for k in kinds if k.name.lower() == name.lower()), None)


# what a task of these kinds opens elsewhere in CheMTlab (by the kind's name)
LINKED = {"synthesis": "experiment", "screening": "campaign", "computation": "calculation"}


def linked_to(kind: ActivityKind | None) -> str:
    """'experiment', 'campaign', 'calculation' or '' for a task of this kind."""
    return LINKED.get((kind.name if kind else "").strip().lower(), "")
