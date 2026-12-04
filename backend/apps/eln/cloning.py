"""Clone reactions (as-is or with changes), make variant series, and screen a reaction.

A *target* names one parameter of an experiment:
    temperature | duration | atmosphere | solvent        (conditions, text)
    component:<uuid>:equivalents|mmol|mass_mg|volume_ml|molarity|purity   (a reagent row)
    component:<uuid>:swap        (replace the reagent; value: label, compound id, or
                                  {label, compound, container, equivalents}; "none" leaves it out)
    add:<role>                   (add an extra reagent/catalyst/additive; "none" adds nothing)
    concentration                (molarity of the limiting reagent: sets the solvent volume)
"""

from __future__ import annotations

import re

from django.db import transaction

from apps.chemistry.models import Compound
from apps.inventory import booking
from apps.inventory.models import USABLE_STATUSES

from . import services
from .models import ComponentRole, Experiment, ReactionComponent

CONDITIONS = ("temperature", "duration", "atmosphere", "solvent")
COMPONENT_FIELDS = ("equivalents", "mmol", "mass_mg", "volume_ml", "molarity", "purity")
UNIT = {"temperature": "°C", "duration": "h"}


class CloneError(ValueError):
    pass


def _fmt_condition(target: str, value) -> str:
    if isinstance(value, (int, float)) and target in UNIT:
        return f"{value:g} {UNIT[target]}"
    return str(value)


@transaction.atomic
def clone(
    src: Experiment,
    user,
    *,
    title: str | None = None,
    notebook=None,
    scale_factor: float | None = None,
    keep_amounts: bool = True,
    copy_text: bool = True,
    conditions: dict | None = None,
    changes: dict | None = None,
    note: str = "",
) -> Experiment:
    """New draft from `src`. `changes` maps targets to values (see module doc)."""
    nb = notebook if notebook is not None else src.notebook
    copy = Experiment.objects.create(
        group=nb.group if nb else src.group,
        notebook=nb,
        project=src.project,
        owner=user,
        parent=src,
        title=title or f"{src.title} (repeat)",
        kind=src.kind,
        aim=src.aim if copy_text else "",
        procedure=src.procedure if copy_text else "",
        workup=src.workup if copy_text else "",
        reaction_rxn=src.reaction_rxn,
        reaction_smiles=src.reaction_smiles,
        temperature=src.temperature,
        duration=src.duration,
        atmosphere=src.atmosphere,
        solvent=src.solvent,
        steps=[dict(s) for s in (src.steps or [])],
        reaction_type=src.reaction_type,
        literature=list(src.literature or []),
        tags=list(src.tags),
    )
    copy.references.add(src)
    for k, v in (conditions or {}).items():
        if k not in CONDITIONS:
            raise CloneError(f"Unknown condition {k!r}")
        setattr(copy, k, _fmt_condition(k, v))

    mapping: dict[str, ReactionComponent] = {}
    for c in src.components.all().order_by("position"):
        new = ReactionComponent.objects.create(
            experiment=copy,
            role=c.role,
            position=c.position,
            compound=c.compound,
            container=c.container
            if (
                c.container and c.container.status in USABLE_STATUSES and not c.container.trashed_at
            )
            else None,
            name=c.name,
            smiles=c.smiles,
            mw=c.mw,
            density=c.density,
            purity=c.purity,
            molarity=c.molarity,
            equivalents=c.equivalents,
            is_limiting=c.is_limiting,
            step=c.step,
            from_previous=c.from_previous,
            mmol=(c.mmol if c.is_limiting or c.role == ComponentRole.SOLVENT else None)
            if keep_amounts
            else None,
            mass_mg=(c.mass_mg if c.is_limiting else None) if keep_amounts else None,
            volume_ml=c.volume_ml if keep_amounts and c.role == ComponentRole.SOLVENT else None,
        )
        if scale_factor and keep_amounts:
            for f in ("mmol", "mass_mg", "volume_ml"):
                val = getattr(new, f)
                if val is not None:
                    setattr(new, f, val * scale_factor)
            new.save()
        mapping[str(c.id)] = new

    descr = []
    for target, value in (changes or {}).items():
        descr.append(apply_change(copy, mapping, target, value))
    if scale_factor and scale_factor != 1:
        descr.append(f"scale ×{scale_factor:g}")
    if descr or note:
        copy.aim = (
            (copy.aim + "\n\n" if copy.aim else "")
            + (f"Variant of {src.code}: " + "; ".join(descr) if descr else "")
            + (f"\n{note}" if note else "")
        )
    copy.save()
    services.recalculate(copy)
    booking.sync_experiment(copy, user)  # the copy books its bottles like any reaction
    return copy


def _set_identity(comp: ReactionComponent, value) -> str:
    """Make a row a different substance (by bottle, compound or plain name)."""
    from apps.inventory.models import Container

    info = value if isinstance(value, dict) else {"label": value}
    label = str(info.get("label") or "")
    if label == comp.name and not (info.get("container") or info.get("compound")):
        # the original substance: keep the row as it is, only the amount may change
        if info.get("equivalents") is not None:
            comp.equivalents = float(info["equivalents"])
        return comp.name
    if _is_uuid(label) and not info.get("compound"):
        info["compound"], label = label, ""
    cont = Container.objects.select_related("compound").filter(pk=info.get("container")).first()
    new = cont.compound if cont else None
    if new is None and info.get("compound"):
        new = Compound.objects.filter(pk=info["compound"]).first()
    if new is None and label:
        new = Compound.objects.filter(name__iexact=label).first()
    comp.container = cont
    comp.compound = new
    comp.purity = comp.molarity = None
    if new is None:
        comp.name, comp.smiles, comp.mw, comp.density = label, "", None, None
    else:
        comp.name = label or new.name
        comp.smiles, comp.mw = new.smiles, new.mw
        comp.density = float(new.density) if new.density else None
    for k in ("smiles", "mw", "density", "molarity"):
        if info.get(k) not in (None, ""):
            setattr(comp, k, info[k])
    services.fill_from_compound(comp)
    if info.get("equivalents") is not None:
        comp.equivalents = float(info["equivalents"])
    return comp.name


def _set_concentration(exp: Experiment, molar: float) -> str:
    rows = list(exp.components.filter(step=1))
    lim = next((c for c in rows if c.is_limiting), None)
    scale = None
    if lim:
        scale = lim.mmol or (
            lim.mass_mg * (lim.purity or 100) / 100 / lim.mw if lim.mass_mg and lim.mw else None
        )
    solvents = [c for c in rows if c.role == ComponentRole.SOLVENT]
    if not scale or not solvents or molar <= 0:
        raise CloneError("A concentration needs a limiting reagent with an amount and a solvent.")
    total = scale / molar
    now = sum(c.volume_ml or 0 for c in solvents)
    for c in solvents:
        c.volume_ml = total * ((c.volume_ml or 0) / now if now else 1 / len(solvents))
        c.save()
    return f"concentration = {molar:g} M ({total:.3g} mL solvent)"


def apply_change(exp: Experiment, mapping: dict[str, ReactionComponent], target: str, value) -> str:
    from apps.screening.materials import is_none

    if target in CONDITIONS:
        setattr(exp, target, _fmt_condition(target, value))
        return f"{target} = {_fmt_condition(target, value)}"
    if target == "concentration":
        return _set_concentration(exp, float(value))
    label = value.get("label") if isinstance(value, dict) else value
    m = re.fullmatch(r"add:(\w+)", target)
    if m:
        if is_none(label):
            return f"no extra {m.group(1)}"
        role = m.group(1) if m.group(1) in ComponentRole.values else ComponentRole.REAGENT
        pos = max((c.position for c in exp.components.all()), default=0) + 1
        comp = ReactionComponent(
            experiment=exp,
            role=role,
            position=pos,
            equivalents=0.05 if role == ComponentRole.CATALYST else 1.0,
        )
        name = _set_identity(comp, value)
        comp.save()
        return f"+ {name}"
    m = re.fullmatch(r"component:([0-9a-f-]{36}):(\w+)", target)
    if not m:
        raise CloneError(f"Unknown target {target!r}")
    comp = mapping.get(m.group(1))
    if comp is None:
        raise CloneError("That reagent is not part of the source experiment.")
    field = m.group(2)
    if field == "swap":
        if is_none(label):
            old = comp.name
            comp.delete()
            return f"without {old}"
        name = _set_identity(comp, value)
        comp.save()
        return f"{comp.role} → {name}"
    if field not in COMPONENT_FIELDS:
        raise CloneError(f"Cannot change {field!r}")
    setattr(comp, field, float(value))
    if field in ("mmol", "mass_mg", "volume_ml") and not comp.is_limiting:
        comp.equivalents = None  # an explicit amount replaces equivalents
    comp.save()
    return f"{comp.name} {field.replace('_', ' ')} = {float(value):g}"


def _is_uuid(v) -> bool:
    return bool(re.fullmatch(r"[0-9a-f-]{36}", str(v)))


@transaction.atomic
def variants(src: Experiment, user, target: str, values: list, notebook=None) -> list[Experiment]:
    """One clone per value of a single parameter (a quick one-factor series)."""
    if not values or len(values) > 48:
        raise CloneError("Give between 1 and 48 values.")
    out = []
    for i, v in enumerate(values, 1):
        out.append(
            clone(
                src,
                user,
                notebook=notebook,
                title=f"{src.title} [{_label(src, target)} = {v}]",
                changes={target: v},
                note=f"Series {i}/{len(values)}",
            )
        )
    return out


def _label(exp: Experiment, target: str) -> str:
    if target in CONDITIONS:
        return target
    m = re.fullmatch(r"component:([0-9a-f-]{36}):(\w+)", target)
    if m:
        c = exp.components.filter(pk=m.group(1)).first()
        return f"{c.name if c else 'reagent'} {m.group(2)}"
    return target


def _num(text: str) -> float | None:
    m = re.search(r"-?\d+(?:[.,]\d+)?", text or "")
    return float(m.group(0).replace(",", ".")) if m else None


COMMON_SOLVENTS = ["THF", "Toluene", "DMF", "MeCN", "DCM", "1,4-Dioxane", "EtOH", "DMSO"]


def _level(c: ReactionComponent) -> dict:
    info = {}
    if c.container_id:
        info["container"] = str(c.container_id)
    if c.compound_id:
        info["compound"] = str(c.compound_id)
    if c.equivalents is not None and c.role != ComponentRole.SOLVENT:
        info["equivalents"] = c.equivalents
    return info


def suggest_variables(exp: Experiment) -> list[dict]:
    """Everything a chemist might change in this reaction, pre-filled from the experiment.

    Every reagent, catalyst, ligand, base or solvent can change *what* it is (levels picked from
    the inventory) and *how much* is used; conditions include temperature, time, concentration
    and atmosphere. The UI shows the most common ones switched on.
    """
    out = []
    t = _num(exp.temperature)
    out.append(
        {
            "name": "Temperature",
            "kind": "continuous",
            "unit": "°C",
            "target": "temperature",
            "group": "Conditions",
            "low": (t - 20) if t is not None else 20,
            "high": (t + 20) if t is not None else 80,
            "current": t,
        }
    )
    d = _num(exp.duration)
    out.append(
        {
            "name": "Time",
            "kind": "continuous",
            "unit": "h",
            "target": "duration",
            "group": "Conditions",
            "low": max(0.25, d / 4) if d else 1,
            "high": d * 2 if d else 24,
            "current": d,
        }
    )
    rows = list(exp.components.filter(step=1).exclude(role=ComponentRole.PRODUCT))
    lim = next((c for c in rows if c.is_limiting), None)
    solvents = [c for c in rows if c.role == ComponentRole.SOLVENT]
    vol = sum(c.volume_ml or 0 for c in solvents)
    if lim and lim.mmol and vol:
        conc = lim.mmol / vol
        out.append(
            {
                "name": "Concentration",
                "kind": "continuous",
                "unit": "M",
                "target": "concentration",
                "group": "Conditions",
                "low": round(conc / 2, 3),
                "high": round(conc * 2, 3),
                "current": round(conc, 3),
            }
        )
    out.append(
        {
            "name": "Atmosphere",
            "kind": "categorical",
            "unit": "",
            "target": "atmosphere",
            "group": "Conditions",
            "levels": list(dict.fromkeys([exp.atmosphere or "N2", "Ar", "air"])),
            "current": exp.atmosphere or None,
        }
    )
    for c in rows:
        if c.is_limiting:
            continue
        role = c.get_role_display().lower()
        if c.role == ComponentRole.SOLVENT:
            levels = list(dict.fromkeys([c.name, *COMMON_SOLVENTS]))[:6]
            out.append(
                {
                    "name": f"Solvent ({c.name})",
                    "kind": "categorical",
                    "unit": "",
                    "target": f"component:{c.id}:swap",
                    "group": c.name,
                    "role": c.role,
                    "levels": levels,
                    "level_info": {c.name: _level(c)},
                    "current": c.name,
                }
            )
            continue
        out.append(
            {
                "name": f"{c.name} (identity)",
                "kind": "categorical",
                "unit": "",
                "target": f"component:{c.id}:swap",
                "group": c.name,
                "role": c.role,
                "levels": [c.name],
                "level_info": {c.name: _level(c)},
                "current": c.name,
                "hint": f"Swap the {role} for others from the inventory, or 'none' to leave it out",
            }
        )
        eq = c.equivalents or 1.0
        label = "loading" if c.role == ComponentRole.CATALYST else "equiv."
        out.append(
            {
                "name": f"{c.name} {label}",
                "kind": "continuous",
                "unit": "equiv",
                "target": f"component:{c.id}:equivalents",
                "group": c.name,
                "role": c.role,
                "low": round(eq / 2, 4),
                "high": round(eq * 2, 4),
                "current": eq,
            }
        )
    return out


@transaction.atomic
def screen_reaction(
    src: Experiment,
    user,
    *,
    title: str,
    variables: list[dict],
    responses: list[dict],
    design: str = "full_factorial",
    n: int = 12,
    levels: int = 3,
    equipment: str = "manual",
    plate_format: int = 96,
):
    """Create a screening campaign for this reaction (inside its lab book) with a design."""
    from apps.screening import design as doe
    from apps.screening.materials import clean_level_info
    from apps.screening.models import Campaign, Response, Run, Variable

    if not variables:
        raise CloneError("Choose at least one variable to screen.")
    camp = Campaign.objects.create(
        group=src.group,
        notebook=src.notebook,
        source_experiment=src,
        owner=user,
        title=title or f"Screening of {src.code}",
        objective=f"Optimise {src.title}",
        reaction_smiles=src.reaction_smiles,
        reaction_rxn=src.reaction_rxn,
        equipment=equipment,
        plate_format=plate_format,
        status="running",
    )
    vars_ = []
    for i, v in enumerate(variables):
        var = Variable.objects.create(
            campaign=camp,
            name=v["name"],
            kind=v["kind"],
            unit=v.get("unit", ""),
            low=v.get("low"),
            high=v.get("high"),
            levels=v.get("levels") or [],
            level_info=clean_level_info(v.get("level_info")),
            target=v.get("target", ""),
            position=i,
        )
        vars_.append(
            {
                "id": str(var.id),
                "name": var.name,
                "kind": var.kind,
                "low": var.low,
                "high": var.high,
                "levels": var.levels,
            }
        )
    for i, r in enumerate(responses or [{"name": "Yield", "unit": "%", "goal": "maximize"}]):
        Response.objects.create(
            campaign=camp,
            name=r["name"],
            unit=r.get("unit", ""),
            goal=r.get("goal", "maximize"),
            target=r.get("target"),
            weight=r.get("weight", 1.0),
            position=i,
        )
    try:
        points = doe.generate(design, vars_, n, levels)
    except ValueError as e:
        raise CloneError(str(e)) from e
    wells = doe.assign_wells(len(points), plate_format) if equipment == "hte_plate" else None
    Run.objects.bulk_create(
        [
            Run(
                campaign=camp,
                index=i + 1,
                factors=f,
                source=design,
                plate=wells[i][0] if wells else None,
                well=wells[i][1] if wells else "",
            )
            for i, f in enumerate(points)
        ]
    )
    return camp


@transaction.atomic
def run_to_experiment(run, user) -> Experiment:
    """Turn a screening run into a lab-book entry: the source reaction with the run's settings."""
    camp = run.campaign
    src = camp.source_experiment
    if src is None:
        raise CloneError("This campaign is not linked to a source experiment.")
    if run.experiment_id:
        return run.experiment
    changes = {}
    # concentration last: it depends on the scale and the solvents chosen by other variables
    for v in sorted(camp.variables.all(), key=lambda x: x.target == "concentration"):
        if v.target and str(v.id) in run.factors:
            value = run.factors[str(v.id)]
            info = (v.level_info or {}).get(str(value))
            changes[v.target] = {"label": value, **info} if info else value
    label = f"run {run.index}" + (f" ({run.well})" if run.well else "")
    exp = clone(
        src,
        user,
        notebook=camp.notebook,
        title=f"{src.title}: {camp.title}, {label}",
        changes=changes,
        note=f"Screening {camp.title}, {label}",
    )
    exp.kind = "screening"
    exp.save(update_fields=["kind"])
    run.experiment = exp
    run.save(update_fields=["experiment", "updated_at"])
    return exp
