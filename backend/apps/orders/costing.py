"""What a reaction costs: each reagent's amount × its price per gram, and the cost per gram
of product. Uses the price of the bottle actually taken when known (what the group paid),
otherwise the cheapest current price CheMTlab knows for the compound."""

from __future__ import annotations

from decimal import Decimal

from django.conf import settings

from .prices import compare, grams


def _grams_used(c) -> float | None:
    mass = c.used_mass_mg if c.used_mass_mg is not None else c.mass_mg
    if mass:
        return mass / 1000
    vol = c.used_volume_ml if c.used_volume_ml is not None else c.volume_ml
    if vol and c.molarity and c.mw:  # a solution: the dissolved compound
        return vol * c.molarity * c.mw / 1000
    if vol and c.density:
        return vol * c.density
    if c.mmol and c.mw:
        return c.mmol * c.mw / 1000
    return None


def _bottle_price(container, compound) -> tuple[float, str] | None:
    if not container or container.price is None or not container.initial_amount:
        return None
    g = grams(Decimal(container.initial_amount), container.unit, compound)
    if not g:
        return None
    return float(container.price) / float(g), container.currency


def _by_structure(smiles: str):
    """A drawn structure is the same compound as the one in the database with its InChIKey."""
    from apps.chemistry.models import Compound
    from apps.chemistry.rdkit_utils import InvalidStructure, analyse

    try:
        key = analyse(smiles).inchikey
    except (InvalidStructure, Exception):  # noqa: BLE001 - a bad drawing just stays unpriced
        return None
    return Compound.objects.filter(inchikey=key).first() if key else None


def experiment_cost(experiment, user) -> dict:
    home = settings.CHEMTLAB["CURRENCY"]
    rows, missing, total = [], [], 0.0
    product_g, product_name, isolated = 0.0, "", False
    cache: dict = {}
    comps = experiment.components.select_related("compound", "container", "container__compound")
    for c in comps.order_by("step", "position"):
        compound = c.compound or (c.container.compound if c.container else None)
        if compound is None and c.smiles:
            compound = _by_structure(c.smiles)
        name = c.name or (compound.name if compound else "")
        if c.role == "product":
            if c.from_previous:
                continue
            g = (c.actual_mass_mg or 0) / 1000 or None
            if g:
                isolated = True
            else:
                g = (c.mass_mg or 0) / 1000 or None
            if g and c.step == max((x.step for x in comps), default=1):
                product_g += g
                product_name = product_name or name
            continue
        if c.from_previous:
            continue  # the intermediate is not bought
        g = _grams_used(c)
        per_g, source, supplier, cur = None, "", "", home
        if compound is not None:
            bottle = _bottle_price(c.container, compound)
            if bottle and bottle[1] == home:
                per_g, cur, source = bottle[0], bottle[1], "bottle used"
                supplier = c.container.supplier
            else:
                if compound.id not in cache:
                    cache[compound.id] = compare(compound, user)
                data = cache[compound.id]
                fresh = [e for e in data["entries"] if e["per_g"] and e["currency"] == home]
                fresh.sort(key=lambda e: (e["stale"], e["per_g"]))
                if fresh:
                    best = fresh[0]
                    per_g, source, supplier = best["per_g"], best["source"], best["supplier"]
        cost = g * per_g if g is not None and per_g is not None else None
        if cost is None:
            missing.append(name or "unnamed")
        else:
            total += cost
        rows.append(
            {
                "id": str(c.id),
                "name": name,
                "role": c.role,
                "step": c.step,
                "grams": round(g, 5) if g is not None else None,
                "per_g": round(per_g, 4) if per_g is not None else None,
                "cost": round(cost, 2) if cost is not None else None,
                "currency": cur,
                "source": source,
                "supplier": supplier,
                "compound": str(compound.id) if compound else None,
            }
        )
    priced = [r for r in rows if r["cost"] is not None]
    for r in priced:
        r["share"] = round(r["cost"] / total * 100, 1) if total else 0
    return {
        "currency": home,
        "rows": rows,
        "total": round(total, 2),
        "missing": missing,
        "product": {
            "name": product_name,
            "grams": round(product_g, 5) if product_g else None,
            "isolated": isolated,
        },
        "per_g_product": round(total / product_g, 2) if product_g and total else None,
        "biggest": max(priced, key=lambda r: r["cost"])["name"] if priced else None,
    }
