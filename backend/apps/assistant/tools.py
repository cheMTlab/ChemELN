"""Tools the assistant can call. Each runs with the asking user's permissions."""

from __future__ import annotations

import ast
import math
import operator

from django.db.models import Q

from apps.inventory.models import USABLE_STATUSES

SYSTEM_PROMPT = """You are the CheMTlab lab assistant, running offline on the institution's server.
You help chemists and biologists with their electronic lab notebook, chemical inventory, orders,
screening campaigns and calculations.
Rules:
- Use the tools to look up the user's real data; never invent experiments, codes, amounts or stock.
- Cite notebook codes (e.g. AB-0042) and container barcodes you used.
- For numbers, use the calculate tool rather than mental arithmetic.
- Safety first: point out hazards (pyrophoric, toxic, peroxide formers, exotherms) and remind the
  user to read the SDS. You are an aid, not a substitute for a risk assessment.
- For prices use compare_prices; never invent prices. For structures use structure_search.
- Give volumes only for liquids (or solutions); solids are weighed, so give the mass.
- When a tool returns an "answer" field, quote its number and unit exactly (mg vs g matters).
- Be concise; use short bullet points and units. If data is missing, say what is missing."""


def _defs() -> list[dict]:
    def fn(name, desc, props, required=()):
        return {
            "type": "function",
            "function": {
                "name": name,
                "description": desc,
                "parameters": {"type": "object", "properties": props, "required": list(required)},
            },
        }

    s = {"type": "string"}
    return [
        fn(
            "search_experiments",
            "Search the user's lab notebook entries by text, reagent or code.",
            {"query": s, "limit": {"type": "integer"}},
            ["query"],
        ),
        fn(
            "get_experiment",
            "Full details of one experiment by notebook code (e.g. AB-0042).",
            {"code": s},
            ["code"],
        ),
        fn(
            "search_inventory",
            "Find chemical containers in stock by name, CAS or formula.",
            {"query": s},
            ["query"],
        ),
        fn(
            "compound_info",
            "Properties and hazards of a compound in the database.",
            {"name": s},
            ["name"],
        ),
        fn(
            "list_orders",
            "Reagent orders (status: open, submitted, approved, ordered, received).",
            {"status": s},
        ),
        fn(
            "screening_summary",
            "Findings of a screening campaign by title.",
            {"title": s},
            ["title"],
        ),
        fn(
            "calculate",
            "Evaluate an arithmetic expression (+ - * / ** sqrt log ln exp pi).",
            {"expression": s},
            ["expression"],
        ),
        fn(
            "molar_amounts",
            "Mass (and volume for liquids) for an amount of substance. Give the molar mass and "
            "either mmol, or molarity_M with volume_ml for a solution. Density in g/mL for "
            "neat liquids; purity in % (default 100).",
            {
                "mw": {"type": "number", "description": "g/mol"},
                "mmol": {"type": "number"},
                "molarity_M": {"type": "number", "description": "mol/L of the solution"},
                "volume_ml": {"type": "number", "description": "mL of solution to make"},
                "density": {"type": "number", "description": "g/mL"},
                "purity": {"type": "number", "description": "% (e.g. 98)"},
            },
            ["mw"],
        ),
        fn(
            "compare_prices",
            "Known supplier prices for a compound, cheapest per gram first, with links to "
            "each supplier's catalogue.",
            {"name": s},
            ["name"],
        ),
        fn(
            "structure_search",
            "Find compounds and bottles by structure: a SMILES as substructure or similarity.",
            {"smiles": s, "mode": {"type": "string", "enum": ["substructure", "similar"]}},
            ["smiles"],
        ),
        fn(
            "rotational_barrier",
            "Quick MMFF94 estimate of the rotation barrier around a bond (biaryl axis, amide...). "
            "Give a SMILES; optionally the two bonded atom numbers (1-based) to rotate about, "
            "and reaction conditions (temperature_c, hours) to check atropisomer stability.",
            {
                "smiles": s,
                "bond": {"type": "array", "items": {"type": "integer"}},
                "temperature_c": {"type": "number"},
                "hours": {"type": "number"},
            },
            ["smiles"],
        ),
        fn(
            "reaction_cost",
            "Reagent cost of an experiment (by notebook code) and cost per gram of product.",
            {"code": s},
            ["code"],
        ),
    ]


TOOL_DEFS = _defs()

_OPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    # in floating point: an integer power such as 9**9**9 would take the server hours
    ast.Pow: lambda a, b: math.pow(a, b),
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
    ast.Mod: operator.mod,
}
_FUNCS = {
    "sqrt": math.sqrt,
    "log": math.log10,
    "ln": math.log,
    "exp": math.exp,
    "abs": abs,
    "sin": math.sin,
    "cos": math.cos,
    "tan": math.tan,
    "round": round,
}
_CONST = {"pi": math.pi, "e": math.e, "R": 8.314462618, "NA": 6.02214076e23, "F": 96485.33212}


def safe_eval(expr: str) -> float:
    """Arithmetic only: no names except a few functions/constants, no attributes, no calls else."""
    tree = ast.parse(expr.replace("^", "**").replace("×", "*"), mode="eval")

    def ev(n):
        if isinstance(n, ast.Expression):
            return ev(n.body)
        if isinstance(n, ast.Constant) and isinstance(n.value, (int, float)):
            return n.value
        if isinstance(n, ast.BinOp) and type(n.op) in _OPS:
            return _OPS[type(n.op)](ev(n.left), ev(n.right))
        if isinstance(n, ast.UnaryOp) and type(n.op) in _OPS:
            return _OPS[type(n.op)](ev(n.operand))
        if isinstance(n, ast.Name) and n.id in _CONST:
            return _CONST[n.id]
        if (
            isinstance(n, ast.Call)
            and isinstance(n.func, ast.Name)
            and n.func.id in _FUNCS
            and len(n.args) <= 2
        ):
            return _FUNCS[n.func.id](*[ev(a) for a in n.args])
        raise ValueError("Only arithmetic is allowed.")

    val = ev(tree)
    if isinstance(val, (int, float)) and abs(val) < 1e300:
        return val
    raise ValueError("Result out of range.")


def run_tool(name: str, args: dict, user) -> dict:
    try:
        return _TOOLS[name](args or {}, user)
    except KeyError:
        return {"error": f"Unknown tool {name}"}
    except Exception as e:  # noqa: BLE001 - tool errors go back to the model
        return {"error": str(e)[:300]}


def _experiments(user):
    from apps.eln.models import Experiment, Notebook
    from apps.eln.permissions import readable_notebook_filter
    from apps.orgs.permissions import visible_group_ids

    qs = Experiment.objects.select_related("owner")
    if not user.is_staff:
        qs = qs.filter(group__in=visible_group_ids(user)).filter(
            Q(notebook__isnull=True)
            | Q(notebook__in=readable_notebook_filter(Notebook.objects.all(), user))
        )
    return qs


def t_search_experiments(a, user):
    q = a.get("query", "")
    qs = (
        _experiments(user)
        .filter(
            Q(code__icontains=q)
            | Q(title__icontains=q)
            | Q(procedure__icontains=q)
            | Q(components__name__icontains=q)
            | Q(tags__icontains=q)
        )
        .distinct()
        .order_by("-updated_at")[: min(int(a.get("limit", 8)), 20)]
    )
    return {
        "results": [
            {
                "code": e.code,
                "title": e.title,
                "status": e.status,
                "owner": e.owner.display_name,
                "date": e.created_at.date().isoformat(),
            }
            for e in qs
        ]
    }


def t_get_experiment(a, user):
    e = _experiments(user).filter(code__iexact=a.get("code", "")).first()
    if not e:
        return {"error": "No such experiment (or no access)."}
    return {
        "code": e.code,
        "title": e.title,
        "status": e.status,
        "owner": e.owner.display_name,
        "conditions": {
            "temperature": e.temperature,
            "time": e.duration,
            "atmosphere": e.atmosphere,
            "solvent": e.solvent,
        },
        "reaction_smiles": e.reaction_smiles,
        "aim": e.aim[:800],
        "procedure": e.procedure[:2000],
        "observations": e.observations[:800],
        "conclusion": e.conclusion[:600],
        "components": [
            {
                "role": c.role,
                "name": c.name,
                "equiv": c.equivalents,
                "mmol": c.mmol,
                "mass_mg": c.mass_mg,
                "volume_ml": c.volume_ml,
                "yield_percent": c.yield_percent,
                "bottle": c.container.barcode if c.container else None,
            }
            for c in e.components.select_related("container")
        ],
        "signed": e.is_locked,
    }


def t_search_inventory(a, user):
    from apps.chemistry.models import Compound
    from apps.chemistry.search import text_filter
    from apps.inventory.views import visible_containers

    comps = text_filter(Compound.objects.all(), a.get("query", ""))
    qs = (
        visible_containers(user)
        .filter(compound__in=comps, trashed_at__isnull=True)
        .exclude(status="disposed")[:15]
    )
    return {
        "containers": [
            {
                "barcode": c.barcode,
                "compound": c.compound.name,
                "amount": f"{c.amount.normalize()} {c.unit}",
                "location": c.location.path if c.location else "",
                "status": c.status,
                "group": c.group.name,
                "expiry": c.expiry_date.isoformat() if c.expiry_date else None,
            }
            for c in qs
        ]
    }


def t_compound_info(a, user):
    from apps.chemistry.models import Compound
    from apps.chemistry.search import text_filter

    c = text_filter(Compound.objects.all(), a.get("name", "")).first()
    if not c:
        return {"error": "Not in the database."}
    return {
        "name": c.name,
        "cas": c.cas,
        "formula": c.formula,
        "mw": c.mw,
        "smiles": c.smiles,
        "density": float(c.density) if c.density else None,
        "ghs": c.ghs_pictograms,
        "h_statements": c.h_statements,
        "signal_word": c.signal_word,
        "storage_class": c.storage_class,
        "peroxide_former": c.is_peroxide_former,
    }


def t_list_orders(a, user):
    from apps.orders.models import Order, OrderStatus
    from apps.orgs.permissions import visible_group_ids

    qs = (
        Order.objects.filter(group__in=visible_group_ids(user))
        if not user.is_staff
        else Order.objects.all()
    )
    st = a.get("status") or "open"
    qs = qs.filter(status__in=OrderStatus.OPEN) if st == "open" else qs.filter(status=st)
    return {
        "orders": [
            {
                "number": o.number,
                "item": o.display_name,
                "status": o.status,
                "quantity": f"{o.quantity} × {o.package_amount.normalize()} {o.package_unit}",
                "requested_by": o.requested_by.display_name,
            }
            for o in qs.select_related("requested_by")[:15]
        ]
    }


def t_screening_summary(a, user):
    from apps.orgs.permissions import visible_group_ids
    from apps.screening import analysis
    from apps.screening.models import Campaign
    from apps.screening.views import _resps, _runs, _vars

    qs = Campaign.objects.filter(title__icontains=a.get("title", ""))
    if not user.is_staff:
        qs = qs.filter(group__in=visible_group_ids(user))
    c = qs.first()
    if not c:
        return {"error": "No such campaign."}
    return {
        "title": c.title,
        "findings": {
            r["name"]: analysis.analyse(_vars(c), r, _runs(c))["plain"] for r in _resps(c)
        },
    }


def t_calculate(a, user):
    return {"result": safe_eval(str(a.get("expression", "")))}


def _fmt_mass(mg: float) -> str:
    if mg >= 1000:
        return f"{mg / 1000:.4g} g"
    if mg >= 1:
        return f"{mg:.4g} mg"
    return f"{mg * 1000:.4g} µg"


def t_molar_amounts(a, user):
    mw = float(a["mw"])
    if a.get("mmol") not in (None, ""):
        mmol = float(a["mmol"])
    elif a.get("molarity_M") and a.get("volume_ml"):
        mmol = float(a["molarity_M"]) * float(a["volume_ml"])  # mol/L × mL = mmol
    else:
        return {"error": "Give mmol, or molarity_M and volume_ml."}
    p = float(a.get("purity") or 100)
    # models send purity both as a fraction (0.98, 1) and as a percentage (98, 100)
    purity = p if p <= 1 else p / 100
    if not 0 < purity <= 1:
        return {"error": "Purity must be between 0 and 100 %."}
    mg = mmol * mw / purity
    out = {
        "mmol": round(mmol, 4),
        "mass_mg": round(mg, 3),
        "mass_g": round(mg / 1000, 5),
        "answer": f"{_fmt_mass(mg)} ({mmol:.4g} mmol"
        + (f", purity {purity * 100:.3g} %" if purity < 1 else "")
        + ")",
    }
    if a.get("density"):
        out["volume_ml"] = round(mg / 1000 / float(a["density"]), 4)
        out["answer"] += f" = {out['volume_ml']:.4g} mL of the neat liquid"
    return out


_TOOLS = {
    "search_experiments": t_search_experiments,
    "get_experiment": t_get_experiment,
    "search_inventory": t_search_inventory,
    "compound_info": t_compound_info,
    "list_orders": t_list_orders,
    "screening_summary": t_screening_summary,
    "calculate": t_calculate,
    "molar_amounts": t_molar_amounts,
    "compare_prices": lambda a, u: t_compare_prices(a, u),
    "structure_search": lambda a, u: t_structure_search(a, u),
    "rotational_barrier": lambda a, u: t_rotational_barrier(a, u),
    "reaction_cost": lambda a, u: t_reaction_cost(a, u),
}


def t_reaction_cost(a, user):
    from apps.orders.costing import experiment_cost

    exp = _experiments(user).filter(code__iexact=a.get("code", "").strip()).first()
    if not exp:
        return {"error": "No experiment with that code that you can read."}
    d = experiment_cost(exp, user)
    return {
        "experiment": exp.code,
        "total": d["total"],
        "currency": d["currency"],
        "per_g_product": d["per_g_product"],
        "biggest_cost": d["biggest"],
        "without_price": d["missing"],
        "rows": [
            {k: r[k] for k in ("name", "grams", "per_g", "cost", "source")} for r in d["rows"]
        ],
    }


def t_compare_prices(a, user):
    from apps.chemistry.models import Compound
    from apps.chemistry.search import text_filter
    from apps.orders.prices import compare

    c = text_filter(Compound.objects.all(), a.get("name", "")).first()
    if not c:
        return {"error": "Not in the database."}
    data = compare(c, user)
    keep = (
        "source",
        "supplier",
        "catalog_number",
        "package_amount",
        "package_unit",
        "price",
        "currency",
        "per_g",
        "date",
        "stale",
    )
    return {
        "compound": c.name,
        "prices": [{k: e[k] for k in keep} for e in data["entries"][:12]],
        "catalogues": [x["name"] for x in data["sites"]],
        "notes": data["notes"],
    }


def t_structure_search(a, user):
    from apps.chemistry import search
    from apps.chemistry.models import Compound
    from apps.inventory.views import visible_containers

    smi = a.get("smiles", "")
    qs = Compound.objects.all()
    if a.get("mode") == "similar":
        scores = search.similarity_scores(qs, smi, 0.5)
        ids = sorted(scores, key=scores.get, reverse=True)[:10]
        hits = list(Compound.objects.filter(id__in=ids))
    else:
        hits = list(search.substructure_filter(qs, smi)[:10])
    out = []
    for c in hits:
        # only bottles this user may see (inventory visibility can be per group)
        stock = (
            visible_containers(user)
            .filter(compound=c, status__in=USABLE_STATUSES, trashed_at__isnull=True)
            .count()
        )
        out.append({"name": c.name, "cas": c.cas, "smiles": c.smiles, "bottles_in_stock": stock})
    return {"matches": out}


def t_rotational_barrier(a, user):
    from apps.chemistry import torsion

    smi = a.get("smiles", "")
    options = torsion.dihedrals(smi)["dihedrals"]
    if not options:
        return {"error": "No rotatable bond found."}
    pick = options[0]
    bond = a.get("bond") or []
    if len(bond) == 2:
        want = {int(bond[0]) - 1, int(bond[1]) - 1}
        pick = next((o for o in options if set(o["bond"]) == want), pick)
    r = torsion.scan(smi, pick["atoms"], 15)
    out_extra = {}
    if a.get("temperature_c") is not None:
        t_k = float(a["temperature_c"]) + 273.15
        half = torsion.eyring_half_life(r["barrier_kcal"], t_k)
        out_extra["half_life_at_temperature_s"] = half
        if a.get("hours") is not None:
            import math

            k = math.log(2) / half
            out_extra["ee_left_percent"] = round(
                100 * math.exp(-2 * k * float(a["hours"]) * 3600), 2
            )
    return {
        **out_extra,
        "bond": pick["label"],
        "kind": pick["kind"],
        "barrier_kcal_mol": r["barrier_kcal"],
        "half_life_25C_s": r["half_life_s_25C"],
        "class": r["class"],
        "method": r["method"] + " relaxed scan (rough; xtb is better)",
    }
