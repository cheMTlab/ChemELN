"""What a screening campaign consumes, run by run, and whether the inventory has it.

Each planned run is the source reaction with that run's settings applied: a different catalyst
or base, other equivalents, an extra additive (or none), another concentration. Amounts are
added up per substance and compared with the available bottles the user can see.
"""

from __future__ import annotations

import re
from decimal import Decimal

from apps.eln.models import ComponentRole
from apps.inventory.models import USABLE_STATUSES
from apps.inventory.units import convert, dimension

NONE_LABELS = {"none", "—", "-", "no additive", "without", "n/a", ""}
LEVEL_KEYS = ("compound", "container", "equivalents", "smiles", "mw", "density", "molarity", "role")


def is_none(label) -> bool:
    return str(label).strip().lower() in NONE_LABELS


def clean_level_info(info) -> dict:
    """{label: {compound, container, equivalents, …}} with only known, simple values."""
    if not isinstance(info, dict):
        return {}
    out = {}
    for label, d in list(info.items())[:60]:
        if not isinstance(d, dict):
            continue
        row = {}
        for k in LEVEL_KEYS:
            v = d.get(k)
            if v in (None, ""):
                continue
            if k in ("equivalents", "mw", "density", "molarity"):
                try:
                    row[k] = float(v)
                except (TypeError, ValueError):
                    continue
            else:
                row[k] = str(v)[:80]
        out[str(label)[:100]] = row
    return out


def _row_from(c) -> dict:
    return {
        "key": str(c.id),
        "name": c.name,
        "role": c.role,
        "compound": str(c.compound_id) if c.compound_id else None,
        "container": str(c.container_id) if c.container_id else None,
        "smiles": c.smiles,
        "mw": c.mw,
        "density": c.density,
        "purity": c.purity,
        "molarity": c.molarity,
        "equivalents": c.equivalents,
        "is_limiting": c.is_limiting,
        "mmol": c.mmol,
        "mass_mg": c.mass_mg,
        "volume_ml": c.volume_ml,
    }


def _identity(row: dict, label: str, info: dict) -> None:
    """Replace what a row is, keeping its role and amount unless the level says otherwise."""
    from apps.chemistry.models import Compound
    from apps.inventory.models import Container

    row.update(name=label, compound=None, container=None, smiles="", mw=None, density=None)
    row.update(purity=None, molarity=None)
    cont = Container.objects.select_related("compound").filter(pk=info.get("container")).first()
    comp = cont.compound if cont else Compound.objects.filter(pk=info.get("compound")).first()
    if cont:
        row["container"] = str(cont.id)
        row["purity"] = float(cont.purity) if cont.purity else None
        if cont.concentration:
            m = re.search(r"(\d+(?:[.,]\d+)?)\s*M\b", cont.concentration)
            row["molarity"] = float(m.group(1).replace(",", ".")) if m else None
    if comp:
        row.update(compound=str(comp.id), smiles=comp.smiles, mw=comp.mw)
        row["density"] = float(comp.density) if comp.density else None
        row["name"] = label or comp.name
    for k in ("smiles", "mw", "density", "molarity"):
        if info.get(k) not in (None, ""):
            row[k] = info[k]
    if info.get("equivalents") is not None:
        row["equivalents"] = info["equivalents"]


def apply_run(rows: list[dict], variables, factors: dict) -> list[dict]:
    """The rows of one run: source rows with every variable's value applied."""
    rows = [dict(r) for r in rows]
    by_key = {r["key"]: r for r in rows}
    conc = None
    for v in variables:
        if not v.target or str(v.id) not in factors:
            continue
        value = factors[str(v.id)]
        info = (v.level_info or {}).get(str(value), {})
        t = v.target
        if t == "concentration":
            conc = float(value)
            continue
        m = re.fullmatch(r"component:([0-9a-f-]{36}):(\w+)", t)
        if m and m.group(1) in by_key:
            row = by_key[m.group(1)]
            field = m.group(2)
            if field == "swap":
                if is_none(value):
                    rows.remove(row)
                    by_key.pop(m.group(1))
                elif str(value) == row["name"] and not (
                    info.get("container") or info.get("compound")
                ):
                    if info.get("equivalents") is not None:  # the original substance, as it is
                        row["equivalents"] = info["equivalents"]
                else:
                    _identity(row, str(value), info)
            elif field in ("equivalents", "mmol", "mass_mg", "volume_ml", "molarity", "purity"):
                row[field] = float(value)
                if field in ("mmol", "mass_mg", "volume_ml") and not row["is_limiting"]:
                    row["equivalents"] = None
            continue
        m = re.fullmatch(r"add:(\w+)", t)
        if m and not is_none(value):
            role = m.group(1) if m.group(1) in ComponentRole.values else ComponentRole.REAGENT
            new = {
                "key": f"add-{v.id}",
                "role": role,
                "is_limiting": False,
                "equivalents": 0.05 if role == ComponentRole.CATALYST else 1.0,
                "mmol": None,
                "mass_mg": None,
                "volume_ml": None,
            }
            _identity(new, str(value), info)
            rows.append(new)
    if conc:
        _set_concentration(rows, conc)
    return rows


def scale_of(rows: list[dict]) -> float | None:
    lim = next((r for r in rows if r.get("is_limiting")), None)
    if not lim:
        return None
    if lim.get("mmol"):
        return lim["mmol"]
    if lim.get("mass_mg") and lim.get("mw"):
        return lim["mass_mg"] * (lim.get("purity") or 100) / 100 / lim["mw"]
    return None


def _set_concentration(rows: list[dict], molar: float) -> None:
    scale = scale_of(rows)
    solvents = [r for r in rows if r["role"] == ComponentRole.SOLVENT]
    if not scale or not solvents or molar <= 0:
        return
    total = scale / molar  # mL
    now = sum(r.get("volume_ml") or 0 for r in solvents)
    for r in solvents:
        share = (r.get("volume_ml") or 0) / now if now else 1 / len(solvents)
        r["volume_ml"] = total * share


def amounts(row: dict, scale: float | None) -> tuple[float | None, float | None, float | None]:
    """(mmol, mass mg, volume mL) a row needs in one run."""
    if row["role"] == ComponentRole.SOLVENT:
        return None, None, row.get("volume_ml")
    mmol = row.get("mmol") if row.get("is_limiting") or row.get("equivalents") is None else None
    if mmol is None and scale and row.get("equivalents") is not None:
        mmol = scale * row["equivalents"]
    if mmol is None and row.get("mass_mg") and row.get("mw"):
        mmol = row["mass_mg"] / row["mw"]
    mass = vol = None
    if mmol is not None:
        if row.get("molarity"):
            vol = mmol / row["molarity"]
        elif row.get("mw"):
            mass = mmol * row["mw"] / ((row.get("purity") or 100) / 100)
            if row.get("density"):
                vol = mass / 1000 / row["density"]
    elif row.get("volume_ml"):
        vol = row["volume_ml"]
    return mmol, mass, vol


def _stock(user, compound_id: str, density: float | None) -> dict:
    from apps.inventory.views import visible_containers

    rows, mass_g, vol_ml = [], Decimal(0), Decimal(0)
    qs = visible_containers(user).filter(
        compound=compound_id, status__in=USABLE_STATUSES, trashed_at__isnull=True
    )
    for c in qs.select_related("location", "group")[:40]:
        rows.append(
            {
                "id": str(c.id),
                "barcode": c.barcode,
                "amount": float(c.amount),
                "unit": c.unit,
                "location": str(c.location) if c.location else "",
                "group": c.group.name,
                "concentration": c.concentration,
            }
        )
        try:
            dim = dimension(c.unit)
        except KeyError:
            continue
        if dim == "mass":
            mass_g += convert(c.amount, c.unit, "g")
        elif dim == "volume":
            vol_ml += convert(c.amount, c.unit, "mL")
    mg = float(mass_g) * 1000
    ml = float(vol_ml)
    if density:  # bottles of liquids count either way
        mg_total, ml_total = mg + ml * density * 1000, ml + mg / 1000 / density
    else:
        mg_total, ml_total = mg, ml
    return {"containers": rows, "available_mg": mg_total, "available_ml": ml_total}


def campaign_materials(campaign, user, scale_mmol: float | None = None, margin: float = 0.1):
    src = campaign.source_experiment
    if src is None:
        raise ValueError("Materials can be worked out for campaigns started from a reaction.")
    base = [
        _row_from(c)
        for c in src.components.filter(step=1)
        .exclude(role=ComponentRole.PRODUCT)
        .select_related("compound", "container")
    ]
    variables = list(campaign.variables.all())
    runs = list(campaign.runs.filter(status__in=["planned", "running"]))
    totals: dict[str, dict] = {}
    scale_used = None
    for run in runs:
        rows = apply_run(base, variables, run.factors or {})
        scale = scale_mmol or scale_of(rows)
        scale_used = scale_used or scale
        if scale_mmol:
            for r in rows:
                if r.get("is_limiting"):
                    r["mmol"], r["mass_mg"] = scale_mmol, None
        for r in rows:
            mmol, mass, vol = amounts(r, scale)
            key = r.get("compound") or (r.get("name") or "?").strip().lower()
            t = totals.setdefault(
                key,
                {
                    "name": r.get("name"),
                    "compound": r.get("compound"),
                    "smiles": r.get("smiles") or "",
                    "role": r["role"],
                    "density": r.get("density"),
                    "solution": bool(r.get("molarity")),
                    "mmol": 0.0,
                    "mass_mg": 0.0,
                    "volume_ml": 0.0,
                    "runs": 0,
                    "unknown_runs": 0,
                },
            )
            t["runs"] += 1
            if mmol is None and mass is None and vol is None:
                t["unknown_runs"] += 1
            t["mmol"] += mmol or 0
            t["mass_mg"] += mass or 0
            t["volume_ml"] += vol or 0
    items = []
    for t in totals.values():
        need_mg = t["mass_mg"] * (1 + margin)
        need_ml = t["volume_ml"] * (1 + margin)
        t["need_mg"], t["need_ml"] = round(need_mg, 3), round(need_ml, 4)
        t["note"] = ""
        if t["compound"]:
            if not t["density"]:
                from apps.chemistry.models import Compound

                comp = Compound.objects.filter(pk=t["compound"]).first()
                t["density"] = float(comp.density) if comp and comp.density else None
            s = _stock(user, t["compound"], t["density"])
            t.update(s)
            by_volume = t["solution"] or (t["role"] == ComponentRole.SOLVENT and need_ml)
            if by_volume:
                t["enough"] = s["available_ml"] >= need_ml if need_ml else None
            elif need_mg:
                if s["available_mg"] == 0 and s["available_ml"] > 0:
                    # stock is in mL and the density is unknown: cannot compare honestly
                    t["enough"] = None
                    t["note"] = "Stock is a liquid and the density is unknown"
                else:
                    t["enough"] = s["available_mg"] >= need_mg
            else:
                t["enough"] = None
        else:
            t.update(containers=[], available_mg=None, available_ml=None, enough=None)
        for k in ("mmol", "mass_mg", "volume_ml"):
            t[k] = round(t[k], 4)
        items.append(t)
    order = {"reactant": 0, "catalyst": 1, "reagent": 2, "solvent": 3}
    items.sort(key=lambda x: (order.get(x["role"], 9), (x["name"] or "").lower()))
    return {
        "runs": len(runs),
        "scale_mmol": scale_used,
        "margin": margin,
        "items": items,
    }
