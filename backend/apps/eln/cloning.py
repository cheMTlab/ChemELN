"""Clone reactions (as-is or with changes), make variant series, and screen a reaction.

A *target* names one parameter of an experiment:
    temperature | duration | atmosphere | solvent        (conditions, text)
    component:<uuid>:equivalents|mmol|mass_mg|volume_ml|molarity|purity   (a reagent row)
    component:<uuid>:swap                                 (replace reagent by compound id)
"""

from __future__ import annotations

import re

from django.db import transaction

from apps.chemistry.models import Compound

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
            container=c.container if (c.container and c.container.status == "available") else None,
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
    return copy


def apply_change(exp: Experiment, mapping: dict[str, ReactionComponent], target: str, value) -> str:
    if target in CONDITIONS:
        setattr(exp, target, _fmt_condition(target, value))
        return f"{target} = {_fmt_condition(target, value)}"
    m = re.fullmatch(r"component:([0-9a-f-]{36}):(\w+)", target)
    if not m:
        raise CloneError(f"Unknown target {target!r}")
    comp = mapping.get(m.group(1))
    if comp is None:
        raise CloneError("That reagent is not part of the source experiment.")
    field = m.group(2)
    if field == "swap":
        new = (
            Compound.objects.filter(pk=value).first()
            if _is_uuid(value)
            else Compound.objects.filter(name__iexact=str(value)).first()
        )
        if new is None:
            comp.name, comp.compound, comp.container = str(value), None, None
            comp.smiles, comp.mw, comp.density = "", None, None
        else:
            comp.compound, comp.container, comp.name = new, None, new.name
            comp.smiles, comp.mw = new.smiles, new.mw
            comp.density = float(new.density) if new.density else None
        comp.save()
        return f"{comp.role} → {comp.name}"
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


def suggest_variables(exp: Experiment) -> list[dict]:
    """Sensible screening variables for a reaction, pre-filled from the experiment."""
    out = []
    t = _num(exp.temperature)
    out.append(
        {
            "name": "Temperature",
            "kind": "continuous",
            "unit": "°C",
            "target": "temperature",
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
            "low": max(0.25, d / 4) if d else 1,
            "high": d * 2 if d else 24,
            "current": d,
        }
    )
    for c in exp.components.exclude(role=ComponentRole.PRODUCT).exclude(is_limiting=True):
        if c.role == ComponentRole.SOLVENT:
            out.append(
                {
                    "name": f"Solvent ({c.name})",
                    "kind": "categorical",
                    "unit": "",
                    "target": f"component:{c.id}:swap",
                    "levels": [c.name, "THF", "Toluene", "DMF", "MeCN", "EtOH"],
                    "current": c.name,
                }
            )
            continue
        eq = c.equivalents or 1.0
        label = "loading" if c.role == ComponentRole.CATALYST else "equiv."
        unit = "equiv"
        out.append(
            {
                "name": f"{c.name} {label}",
                "kind": "continuous",
                "unit": unit,
                "target": f"component:{c.id}:equivalents",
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
    for v in camp.variables.all():
        if v.target and str(v.id) in run.factors:
            changes[v.target] = run.factors[str(v.id)]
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
