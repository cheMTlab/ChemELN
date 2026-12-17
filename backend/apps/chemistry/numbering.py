"""A number for every calculation, and a code for each of its structures.

A *calculation* is what "Your calculations" shows as one card: a TS search (all the jobs of one
reaction), or one workflow. Each gets the user's next number, 1, 2, 3…, from a counter that only
goes up, so a number is never given twice, not even after a calculation is deleted.

Each job of a calculation gets a code from its number and what it is, counted in the order the
jobs were made: 1-sm1, 1-sm2 (the starting materials), 1-scan1, 1-complex1, 1-TS1, 1-TS2 (a second
TS attempt), 1-product1, 1-irc1… Pickers and viewers show the code first, so "the TS of 3" is
always 3-TS1, wherever it is listed.

The owner's initials lead the code everywhere it is shown: NM-3-TS1. They are stored with the
number when the calculation is made (`ComputeJob.initials`), so a later change of name or initials
leaves existing codes as they were. The stored `code` stays "3-TS1": a code typed without the
initials still finds the calculation (`lookup`).
"""

from __future__ import annotations

import re

from django.db import transaction

# what a job is → the word in its code (the frontend shows the code the API returns)
ROLE_CODE = {
    "reactant": "sm",
    "scan_rescore": "rescore",
    "rc": "complex",
    "rc_opt": "complex",
    "rc_bonded": "complex",
    "rc_held": "complex",
    "rc_hold": "complex",
    "rc_free": "complex",
    "complex": "complex",
    "ts": "TS",
    "ts_spare": "TS",
    "ts_rejected": "TS",
    "pc": "product",
    "pc_opt": "product",
    "pc_frag": "product",
    "pc_held": "product",
    "pc_bonded": "product",
    "mecp": "MECP",
    "mecp_s0": "S0",
    "product": "product",
    "scan": "scan",
    "scan_back": "scan",
    "irc_plus": "irc",
    "irc_minus": "irc",
    "planar_confs": "confs",
    # property workflows
    "gs": "gs",
    "s0": "S0",
    "t1": "T1",
    "s0_at_t1": "S0",
    "t1_at_s0": "T1",
    "uv_s0": "uv",
    "uv_t1": "uv",
    "gxtb": "ST",
    "ground": "gs",
    "cation": "cation",
    "anion": "anion",
    "triplet": "triplet",
    "parent": "parent",
    "fragment": "frag",
    "omnip3x": "P3x",
    "logp_water": "logP-water",
    "logp_octanol": "logP-octanol",
    "pka_hx": "pKa-HX",
    "pka_x": "pKa-X",
    "ref_hx": "pKa-ref-HX",
    "ref_x": "pKa-ref-X",
    "pka_hx_confs": "pKa-HX-confs",
    "pka_x_confs": "pKa-X-confs",
    "ref_hx_confs": "pKa-ref-HX-confs",
    "ref_x_confs": "pKa-ref-X-confs",
}
KIND_CODE = {
    "xtb_sp": "sp",
    "xtb_opt": "opt",
    "xtb_hess": "opt",
    "xtb_freq": "freq",
    "xtb_scan": "scan",
    "xtb_ts": "TS",
    "xtb_fukui": "fukui",
    "xtb_ipea": "ipea",
    "xtb_confs": "confs",
    "crest": "confs",
    "uvvis": "uv",
    "gxtb_st": "ST",
    "mlp": "mlp",
}


def initials_of(user) -> str:
    """The person's initials: those set in their profile, else from first and last name, else
    from the email they log in with. Letters and digits only, at most 6."""
    if user is None:
        return ""
    raw = (getattr(user, "initials", "") or "").strip()
    if not raw:
        names = [p for p in (user.first_name, user.last_name) if p and p.strip()]
        if names:
            # Nuno Miguel Silva → NS: the first letter of the first and of the last name
            raw = "".join(p.strip()[0] for p in names)
        else:
            login = getattr(user, "email", "") or getattr(user, "username", "") or ""
            raw = re.sub(r"[^A-Za-z0-9]", "", login.split("@")[0])[:2]
    return re.sub(r"[^A-Za-z0-9]", "", raw).upper()[:6]


def full_code(initials: str, code: str) -> str:
    """NM-3-TS1: the initials in front of the code (just the code where there are none)."""
    return f"{initials}-{code}" if initials and code else code


def lookup(qs, text: str):
    """Calculations whose code is `text`, with the initials (NM-3-TS1) or without (3-TS1)."""
    text = (text or "").strip()
    m = re.fullmatch(r"(?:([A-Za-z0-9]+)-)?(\d+-[A-Za-z0-9-]+?\d+)", text)
    if not m:
        return qs.none()
    ini, code = m.group(1), m.group(2)
    if ini and not ini.isdigit():
        return qs.filter(code__iexact=code, initials__iexact=ini)
    return qs.filter(code__iexact=text)


def word(job) -> str:
    o = job.options or {}
    role = str(o.get("role") or "")
    if role in ROLE_CODE:
        return ROLE_CODE[role]
    if o.get("species") in ("rc", "rc_replaced"):
        return "complex"
    if o.get("species") in ("pc", "pc_replaced"):
        return "product"
    return KIND_CODE.get(job.kind, "calc")


def group_filter(job) -> dict | None:
    """The jobs of the same calculation as `job` (a TS search's reaction, else its workflow)."""
    o = job.options or {}
    if o.get("reaction"):
        return {"options__reaction": o["reaction"]}
    if job.workflow:
        return {"workflow": job.workflow}
    return None


def assign(job) -> None:
    """Give a new job its calculation number and its code (before it is first saved)."""
    from .models import CalcCounter, ComputeJob

    if job.calc_no or not job.user_id:
        return
    with transaction.atomic():
        counter, _ = CalcCounter.objects.select_for_update().get_or_create(user_id=job.user_id)
        same = group_filter(job)
        peers = (
            ComputeJob.objects.filter(user_id=job.user_id, calc_no__isnull=False, **same)
            if same
            else ComputeJob.objects.none()
        )
        first = peers.order_by("created_at").first()
        if first is not None:
            job.calc_no = first.calc_no
            job.initials = first.initials or initials_of(job.user)
        else:
            job.initials = initials_of(job.user)
            counter.last += 1
            counter.save(update_fields=["last"])
            job.calc_no = counter.last
        w = word(job)
        n = (
            ComputeJob.objects.filter(
                user_id=job.user_id, calc_no=job.calc_no, code__startswith=f"{job.calc_no}-{w}"
            )
            .exclude(pk=job.pk)
            .count()
        )
        job.code = f"{job.calc_no}-{w}{n + 1}"


def renamed(job) -> None:
    """A job whose role changed after it was numbered (a complex that bonded is kept as
    rc_bonded, a TS guess rejected): the code keeps its number, the word may change."""
    if not job.calc_no:
        return
    w = word(job)
    if job.code.split("-", 1)[-1].rstrip("0123456789") == w:
        return
    from .models import ComputeJob

    n = ComputeJob.objects.filter(
        user_id=job.user_id, calc_no=job.calc_no, code__startswith=f"{job.calc_no}-{w}"
    ).count()
    job.code = f"{job.calc_no}-{w}{n + 1}"


def backfill_initials(ComputeJob, User) -> None:  # noqa: N803 - historical models in migrations
    """Existing calculations get their owner's initials as they are now."""
    for user in User.objects.filter(pk__in=ComputeJob.objects.values("user_id")):
        ComputeJob.objects.filter(user_id=user.pk, initials="").update(initials=initials_of(user))


def backfill(ComputeJob, CalcCounter) -> None:  # noqa: N803 - historical models in migrations
    """Number every existing calculation, per user, in the order they were made."""
    counters: dict = {}
    groups: dict = {}
    seen: dict = {}
    for job in ComputeJob.objects.order_by("created_at").iterator():
        o = job.options or {}
        key = (
            job.user_id,
            f"r:{o['reaction']}" if o.get("reaction") else f"w:{job.workflow or job.pk}",
        )
        if key not in groups:
            counters[job.user_id] = counters.get(job.user_id, 0) + 1
            groups[key] = counters[job.user_id]
        no = groups[key]
        w = word(job)
        seen[(no, job.user_id, w)] = seen.get((no, job.user_id, w), 0) + 1
        ComputeJob.objects.filter(pk=job.pk).update(
            calc_no=no, code=f"{no}-{w}{seen[(no, job.user_id, w)]}"
        )
    for user_id, last in counters.items():
        CalcCounter.objects.update_or_create(user_id=user_id, defaults={"last": last})
