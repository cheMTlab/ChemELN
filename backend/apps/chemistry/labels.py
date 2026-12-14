"""A readable name for every calculation, so geometries can be told apart when you pick one:
what it is (reactant, reaction complex, TS, product, S0, radical cation…), the formula and the
number of atoms, charge and multiplicity, and when it ran.

    "third step — Product · C18H21O3S2⁺ (44 atoms) · 12 Dec 16:28"
"""

from __future__ import annotations

import re
from collections import Counter

# keep in step with ROLE_SPECIES in frontend/src/pages/studio/species.ts
ROLE_NAME = {
    "reactant": "Reactant",
    "planar_confs": "Conformers",
    "scan": "Scan",
    "scan_back": "Scan (backward)",
    "rc": "Reaction complex",
    "rc_opt": "Reaction complex",
    "rc_held": "Reaction complex (held apart)",
    "rc_hold": "Reaction complex (held apart)",
    "rc_free": "Reaction complex",
    "complex": "Reaction complex",
    "gs": "Ground state",
    "ts": "TS",
    "ts_spare": "TS (second guess)",
    "ts_rejected": "Rejected TS guess",
    "irc_plus": "IRC side +",
    "irc_minus": "IRC side −",
    "pc": "Product",
    "pc_opt": "Product",
    "product": "Product",
    # excited states and redox potentials
    "s0": "S₀",
    "t1": "T₁",
    "s0_at_t1": "S₀ at the T₁ geometry",
    "t1_at_s0": "T₁ at the S₀ geometry",
    "uv_s0": "UV-Vis (S₀ geometry)",
    "uv_t1": "UV-Vis (T₁ geometry)",
    "gxtb": "S₁/T₁ (g-xTB)",
    "omnip3x": "Singlets (OMNI-P3x)",
    "logp_water": "logP: in water",
    "logp_octanol": "logP: in octanol",
    "pka_hx": "pKa: acid form",
    "pka_x": "pKa: base form",
    "ref_hx": "pKa: reference acid",
    "ref_x": "pKa: reference base",
    "pka_hx_confs": "pKa: conformers of the acid form",
    "pka_x_confs": "pKa: conformers of the carbanion",
    "ref_hx_confs": "pKa: conformers of the reference acid",
    "ref_x_confs": "pKa: conformers of the reference carbanion",
    "ground": "Ground state",
    "cation": "Radical cation",
    "anion": "Radical anion",
    "triplet": "Higher spin state",
    "parent": "BDE parent",
    "fragment": "BDE fragment",
}
SPECIES_NAME = {
    "rc": "Reaction complex",
    "pc": "Product",
    "rc_replaced": "Reaction complex (replaced)",
    "pc_replaced": "Product (replaced)",
}
KIND_NAME = {
    "xtb_sp": "Single point",
    "xtb_opt": "Optimised",
    "xtb_hess": "Optimised + frequencies",
    "xtb_freq": "Frequencies",
    "xtb_scan": "Scan",
    "xtb_ts": "TS optimisation",
    "xtb_fukui": "Fukui indices",
    "xtb_ipea": "IP / EA",
    "xtb_confs": "Conformer search",
    "crest": "CREST conformers",
    "uvvis": "UV-Vis (sTDA)",
    "gxtb_st": "S₁/T₁ (g-xTB)",
    "mlp": "OMNI-P3x",
}
# calculations whose geometry is a structure to start from (not a scan or a property only)
GEOMETRY_KINDS = (
    "xtb_opt", "xtb_hess", "xtb_sp", "xtb_freq", "xtb_ts", "xtb_confs", "crest", "mlp",
)  # fmt: skip
SUP = str.maketrans("0123456789+-", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻")
SUB = str.maketrans("0123456789", "₀₁₂₃₄₅₆₇₈₉")


def formula(xyz: str) -> tuple[str, int]:
    """Hill formula and atom count of an XYZ block ("", 0 if it cannot be read)."""
    try:
        n = int(xyz.strip().splitlines()[0])
    except (ValueError, IndexError, AttributeError):
        return "", 0
    els = []
    for line in xyz.strip().splitlines()[2 : 2 + n]:
        parts = line.split()
        if parts and re.fullmatch(r"[A-Za-z]{1,3}", parts[0]):
            els.append(parts[0].capitalize())
    c = Counter(els)
    first = ("C", "H") if "C" in c else ()
    order = [e for e in first if e in c] + sorted(e for e in c if e not in first)
    return "".join(f"{e}{c[e] if c[e] > 1 else ''}" for e in order).translate(SUB), len(els)


def what(job) -> str:
    """What the calculation is, in words."""
    o = job.options or {}
    sp = str(o.get("species") or "")
    role = str(o.get("role") or "")
    if sp in SPECIES_NAME and role not in ("rc_held",):
        name = SPECIES_NAME[sp]
    elif role in ROLE_NAME:
        name = ROLE_NAME[role]
    else:
        name = KIND_NAME.get(job.kind, job.kind)
    if role in ("gs", "ts") and o.get("frame") is not None and not o.get("finder"):
        name += f" (scan point {int(o['frame']) + 1})"
    if role == "fragment" and o.get("label"):
        name += f" {o['label']}"
    return name


def job_label(job) -> str:
    o = job.options or {}
    title = str(o.get("reaction_title") or job.title or job.smiles or "Calculation")
    if o.get("reaction_title") and job.title and job.title.startswith(f"{o['reaction_title']}: "):
        title = job.title  # "third step: CS(C)=O" names the reactant
    f, n = formula(job.result_xyz or job.input_xyz or "")
    q = int(o.get("charge") or 0)
    m = int(o.get("multiplicity") or 1)
    # the calculation's code with its owner's initials ("NM-3-TS1", numbering.py) leads; the
    # readable name follows
    code = str(getattr(job, "full_code", None) or getattr(job, "code", "") or "")
    parts = ([code] if code else []) + [f"{title} — {what(job)}"]
    if f:
        charge = "" if q == 0 else (f"{abs(q) if abs(q) > 1 else ''}{'+' if q > 0 else '-'}")
        parts.append(f"{f}{charge.translate(SUP)} ({n} atoms)" + (f", mult. {m}" if m > 1 else ""))
    if (
        job.results
        and job.results.get("imaginary") is not None
        and job.kind in ("xtb_ts", "xtb_hess")
    ):
        k = job.results["imaginary"]
        parts.append("minimum" if k == 0 else f"{k} imaginary")
    if job.created_at:
        from django.utils import timezone

        parts.append(timezone.localtime(job.created_at).strftime("%d %b %H:%M").lstrip("0"))
    return " · ".join(parts)
