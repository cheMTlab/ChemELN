"""Rows of the reaction tables edited on the page (abspace service.py: add/update/delete component,
batch, order, inventory link, solvents, conditions) and the experiment-level helpers they need.

Amounts are stored as they are sent, at the scale of their column (4 decimals, yield 2), with no
recalculation: the page computes mmol, mass, volume and yield. ChemELN stores masses in mg and
volumes in mL; the unit the user chose is kept in `mass_unit` / `volume_unit` /
`actual_mass_unit` and the API shows the value in that unit.
"""

from __future__ import annotations

import re
from decimal import ROUND_HALF_UP, Decimal

from django.db import transaction
from django.utils import timezone

from apps.chemistry.models import Compound
from apps.inventory.models import Container

from . import labbook, permissions, scheme
from .labbook import LabBookError
from .models import (
    AnalyticalData,
    ComponentRole,
    Experiment,
    ReactionComponent,
    ReactionCondition,
    ReactionSolvent,
    row_order,
)

MASS_TO_MG = {"mg": 1.0, "g": 1000.0, "kg": 1e6, "ug": 0.001, "µg": 0.001}
VOLUME_TO_ML = {"µL": 0.001, "uL": 0.001, "ul": 0.001, "mL": 1.0, "L": 1000.0}
# abspace name → (model field, decimals)
DECIMALS = {
    "molecular_weight": ("mw", 4),
    "density": ("density", 4),
    "equivalents": ("equivalents", 4),
    "mmol_value": ("mmol", 4),
    "yield_percent": ("yield_percent", 2),
}
# value, unit → stored field, unit field, conversion table
AMOUNTS = {
    "mass_value": ("mass_mg", "mass_unit", MASS_TO_MG),
    "volume_value": ("volume_ml", "volume_unit", VOLUME_TO_ML),
    "actual_mass_value": ("actual_mass_mg", "actual_mass_unit", MASS_TO_MG),
}
TEXTS = (
    "name",
    "alternate_name",
    "purity_or_concentration",
    "concentration_solvent",
    "source_lot_number",
    "source_supplier",
    "scheme_display",
    "scheme_place",
    "scheme_label",
    "notes",
    "addition",
)
FLAGS = {"is_substrate": "is_limiting", "is_internal_standard": "is_internal_standard"}
# ChemELN-only fields of a row that the abspace endpoints also take
CHEMELN = ("characterization", "used_mass_mg", "used_volume_ml", "product_purity", "outcomes")
PRODUCT_IDENTITY = ("name", "alternate_name", "smiles", "molecular_weight")
_PURITY = re.compile(r"^(\d+(?:[.,]\d+)?)\s*(%|M|mol/L)$", re.IGNORECASE)


def quantize(value, decimals: int) -> float | None:
    if value is None:
        return None
    return float(Decimal(str(value)).quantize(Decimal(1).scaleb(-decimals), ROUND_HALF_UP))


def shown_amount(stored: float | None, unit: str, table: dict) -> float | None:
    """A stored amount (mg / mL) in the row's unit, at the column's scale."""
    if stored is None:
        return None
    return quantize(stored / table.get(unit or "", 1.0), 4)


def parse_purity(text: str) -> tuple[float | None, float | None]:
    """'98 %' → (98, None); '1.6 M' / '1,6 mol/L' → (None, 1.6); other texts → (None, None)."""
    m = _PURITY.match((text or "").strip())
    if not m:
        return None, None
    value = float(m.group(1).replace(",", "."))
    if value <= 0:
        return None, None
    return (value, None) if m.group(2) == "%" else (None, value)


# --- checks -------------------------------------------------------------------------------------


def _get(model, pk):
    try:
        return model.objects.filter(pk=pk).first()
    except (ValueError, TypeError, Exception):  # noqa: BLE001 - a malformed id is no row
        return None


def check_inventory_links(compound_id, container_id) -> None:
    if compound_id is not None and _get(Compound, compound_id) is None:
        raise LabBookError(400, f"Compound {compound_id} does not exist in the inventory")
    if container_id is not None:
        container = _get(Container, container_id)
        if container is None:
            raise LabBookError(400, f"Container {container_id} does not exist in the inventory")
        if compound_id is not None and str(container.compound_id) != str(compound_id):
            raise LabBookError(
                400, f"Container {container_id} does not contain compound {compound_id}"
            )


def inventory_link(compound_id, container_id) -> tuple:
    """A link chosen by hand: with only the bottle the compound is the bottle's."""
    if compound_id is None and container_id is not None:
        container = _get(Container, container_id)
        compound_id = container.compound_id if container else None
    check_inventory_links(compound_id, container_id)
    return compound_id, container_id


def check_source(source_id, user) -> None:
    """The source of a reagent: a product of an experiment the user sees, not in the trash."""
    source = (
        ReactionComponent.objects.select_related("experiment").filter(pk=source_id).first()
        if source_id is not None
        else None
    )
    if (
        source is None
        or source.role != ComponentRole.PRODUCT
        or not permissions.can_see_author(user, source.experiment.owner_id)
    ):
        raise LabBookError(400, f"Component {source_id} is not the product of an experiment")
    if source.experiment.deleted_at is not None:
        raise LabBookError(400, f"Component {source_id} belongs to an experiment in the trash")


def users_of(component_ids, user, exclude_experiment=None) -> list[str]:
    """Codes of the experiments using these rows as reagents, trashed ones marked; those of
    authors the user does not see are only counted."""
    qs = (
        Experiment.objects.filter(components__source_component__in=list(component_ids))
        .distinct()
        .order_by("code")
    )
    if exclude_experiment is not None:
        qs = qs.exclude(pk=exclude_experiment.pk)
    codes, unseen = [], 0
    for exp in qs.select_related("owner"):
        if permissions.can_see_author(user, exp.owner_id):
            codes.append(exp.code + (" (in the trash)" if exp.deleted_at else ""))
        else:
            unseen += 1
    if unseen:
        codes.append(
            "an experiment you cannot see"
            if unseen == 1
            else f"{unseen} experiments you cannot see"
        )
    return codes


def check_not_used_as_source(comp: ReactionComponent, action: str, user) -> None:
    used = users_of([comp.id], user)
    if used:
        raise LabBookError(
            409, f"Product used as a reactant in {', '.join(used)}: unlink it before {action}"
        )


def _row(exp: Experiment, model, pk, message: str):
    row = _get(model, pk)
    if row is None or row.experiment_id != exp.id:
        raise LabBookError(404, message)
    return row


def _touched(exp: Experiment, user=None, book: bool = False) -> None:
    exp.updated_at = timezone.now()
    exp.save(update_fields=["updated_at"])
    if book and user is not None:
        from apps.inventory import booking

        booking.sync_experiment(exp, user)


def _save_scheme_if_changed(exp: Experiment, before: tuple) -> None:
    if (exp.reaction_smiles, exp.scheme_ket) != before:
        scheme.save_scheme(exp)


def _clear_other_limiting(exp: Experiment, step: int, keep_id=None) -> None:
    qs = ReactionComponent.objects.filter(experiment=exp, step=step, is_limiting=True)
    if keep_id is not None:
        qs = qs.exclude(pk=keep_id)
    qs.update(is_limiting=False)


# --- components ---------------------------------------------------------------------------------


def apply_component_fields(comp: ReactionComponent, data: dict) -> set[str]:
    """Put the abspace fields of `data` on the row; returns the model fields really changed."""
    before = {f.attname: getattr(comp, f.attname) for f in comp._meta.concrete_fields}
    for key, (field, decimals) in DECIMALS.items():
        if key in data:
            setattr(comp, field, quantize(data[key], decimals))
    for key, (field, unit_field, table) in AMOUNTS.items():
        unit_key = unit_field  # the API name of the unit is the model's
        default = "mg" if table is MASS_TO_MG else "mL"
        old_unit = getattr(comp, unit_field) or default
        new_unit = (data[unit_key] or default) if unit_key in data else old_unit
        if old_unit not in table:
            old_unit = default
        if new_unit not in table:
            raise LabBookError(400, f"Unknown unit {new_unit}")
        if key in data:
            value = quantize(data[key], 4)
            setattr(comp, field, None if value is None else round(value * table[new_unit], 10))
        elif unit_key in data and getattr(comp, field) is not None:
            shown = shown_amount(getattr(comp, field), old_unit, table)
            setattr(comp, field, round(shown * table[new_unit], 10))
        setattr(comp, unit_field, new_unit)
    for key in TEXTS:
        if key in data:
            setattr(comp, key, (data[key] or "").strip() if key != "name" else data[key].strip())
    if "purity_or_concentration" in data:
        comp.purity, comp.molarity = parse_purity(comp.purity_or_concentration)
    if "smiles" in data:
        comp.smiles = data["smiles"] or ""
    for key, field in FLAGS.items():
        if key in data:
            setattr(comp, field, bool(data[key]))
    if "is_overall_limiting" in data:
        comp.is_overall_limiting = bool(data["is_overall_limiting"])
    for key in ("role", "step"):
        if key in data:
            setattr(comp, key, data[key])
    for key in CHEMELN:
        if key in data:
            value = data[key]
            if key == "outcomes" and value is None:
                value = []
            if key == "characterization" and value is None:
                value = {}
            setattr(comp, key, value)
    for key, field in (("compound_id", "compound_id"), ("container_id", "container_id")):
        if key in data:
            setattr(comp, field, data[key])
    if "source_component_id" in data:
        comp.source_component_id = data["source_component_id"]
    after = {f.attname: getattr(comp, f.attname) for f in comp._meta.concrete_fields}
    return {k for k, v in after.items() if before[k] != v}


def add_component(user, pk, data: dict) -> ReactionComponent:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        comp = new_component(exp, data, user)
        before = (exp.reaction_smiles, exp.scheme_ket)
        scheme.draw_new_row(exp, comp)
        _save_scheme_if_changed(exp, before)
        _touched(exp, user, book=True)
    return comp


def new_component(exp: Experiment, data: dict, user) -> ReactionComponent:
    """A row from an abspace ReactionComponentIn (links checked; no scheme drawing)."""
    check_inventory_links(data.get("compound_id"), data.get("container_id"))
    if data.get("source_component_id") is not None:
        check_source(data["source_component_id"], user)
    comp = ReactionComponent(
        experiment=exp, role=data.get("role") or ComponentRole.REACTANT, step=data.get("step") or 1
    )
    comp.position = scheme._next_position(exp)
    apply_component_fields(comp, data)
    if any(data.get(k) is not None for k in ("compound_id", "container_id", "source_component_id")):
        comp.link_rule = scheme.MANUAL
    if comp.is_limiting:
        _clear_other_limiting(exp, comp.step)
    if comp.is_overall_limiting:
        ReactionComponent.objects.filter(experiment=exp, is_overall_limiting=True).update(
            is_overall_limiting=False
        )
    comp.save()
    return comp


def _locked_row(exp, cid) -> ReactionComponent:
    row = _row(exp, ReactionComponent, cid, "Component not found")
    return (
        ReactionComponent.objects.select_for_update(of=("self",))
        .select_related("compound")
        .get(pk=row.pk)
    )


def update_component(user, pk, cid, data: dict) -> ReactionComponent:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        comp = _locked_row(exp, cid)
        if (
            "name" in data
            and data["name"] is not None
            and data["name"].strip() == (comp.name or "").strip()
        ):
            data.pop("name")  # the same name without the spaces around is not a change
        if "scheme_label" in data:
            data["scheme_label"] = (data["scheme_label"] or "").strip()
        if comp.role == ComponentRole.PRODUCT:
            if data.get("role", "product") != "product":
                check_not_used_as_source(comp, "changing its role", user)
            if _identity_changes(comp, data):
                check_not_used_as_source(comp, "changing its name or structure", user)
        role = data.get("role", comp.role)
        if data.get("is_substrate", comp.is_limiting) and (
            "is_substrate" in data or "step" in data
        ):
            _clear_other_limiting(exp, data.get("step", comp.step), comp.id)
        if role == ComponentRole.CATALYST and data.get(
            "is_internal_standard", comp.is_internal_standard
        ):
            raise LabBookError(400, "A row is a catalyst or an internal standard, not both")
        if data.get("is_overall_limiting"):
            if role == ComponentRole.PRODUCT:
                raise LabBookError(400, "A product cannot be the limiting reactant of the reaction")
            ReactionComponent.objects.filter(experiment=exp, is_overall_limiting=True).exclude(
                pk=comp.pk
            ).update(is_overall_limiting=False)
        if data.get("role") == ComponentRole.PRODUCT:
            data["is_overall_limiting"] = False
        drawn_as = scheme.scheme_role(comp)
        before = (exp.reaction_smiles, exp.scheme_ket)
        apply_component_fields(comp, data)
        if set(data) - {"scheme_display", "scheme_place"}:
            comp.from_scheme = False  # changed by hand: it stays if its molecule leaves the drawing
        comp.save()
        comp = ReactionComponent.objects.select_related("compound").get(pk=comp.pk)
        if {"scheme_display", "scheme_place"} & set(data) and scheme.scheme_role(comp) != drawn_as:
            scheme.drop_from_scheme(exp, comp, user)
            scheme.draw_new_row(exp, comp)
        if data.get("smiles") or "role" in data:
            scheme.draw_new_row(exp, comp)
        _save_scheme_if_changed(exp, before)
        _touched(exp, user, book=True)
    return comp


def _identity_changes(comp: ReactionComponent, data: dict) -> bool:
    if "name" in data and (data["name"] or "") != (comp.name or ""):
        return True
    if "alternate_name" in data and (data["alternate_name"] or "") != (comp.alternate_name or ""):
        return True
    if "smiles" in data and (data["smiles"] or "") != (comp.smiles or ""):
        return True
    return "molecular_weight" in data and quantize(data["molecular_weight"], 4) != quantize(
        comp.mw, 4
    )


def set_component_link(user, pk, cid, compound_id, container_id) -> ReactionComponent:
    """The inventory link chosen by hand (the automatic linker no longer changes it); {} =
    not in the inventory. Replaces a link to another experiment's product."""
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        comp = _locked_row(exp, cid)
        compound_id, container_id = inventory_link(compound_id, container_id)
        compound = _get(Compound, compound_id) if compound_id is not None else None
        before = (exp.reaction_smiles, exp.scheme_ket)
        if scheme.is_generic(comp.smiles) and compound is not None and compound.smiles:
            scheme.drop_from_scheme(exp, comp, user)
            comp.smiles, comp.name, comp.mw = compound.smiles, compound.name[:300], compound.mw
        comp.compound_id, comp.container_id, comp.link_rule = (
            compound_id,
            container_id,
            scheme.MANUAL,
        )
        comp.source_component_id = None
        comp.from_scheme = False
        comp.save()
        comp = ReactionComponent.objects.select_related("compound").get(pk=comp.pk)
        scheme.draw_new_row(exp, comp)
        _save_scheme_if_changed(exp, before)
        _touched(exp, user, book=True)
    return comp


def delete_component(user, pk, cid) -> None:
    from apps.inventory import booking

    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        comp = _locked_row(exp, cid)
        check_not_used_as_source(comp, "deleting it", user)
        before = (exp.reaction_smiles, exp.scheme_ket)
        scheme.drop_from_scheme(exp, comp, user)
        booking.release_component(comp, user)
        comp.delete()
        _save_scheme_if_changed(exp, before)
        _touched(exp, user, book=True)


BATCH_FIELDS = ("equivalents", "mmol_value", "mass_value", "volume_value", "yield_percent")


def update_batch(user, pk, items: list[dict]) -> list[ReactionComponent]:
    """Amounts (and the limiting flag) of several rows in one transaction, in the rows' units."""
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        ids = [str(i["component_id"]) for i in items]
        if len(set(ids)) != len(ids):
            raise LabBookError(400, "The same row appears twice")
        rows = {
            str(c.id): c
            for c in ReactionComponent.objects.select_for_update().filter(
                experiment=exp, pk__in=ids
            )
        }
        if len(rows) != len(ids):
            raise LabBookError(404, "Component not found")
        marked = [rows[str(i["component_id"])] for i in items if i.get("is_substrate")]
        if len({c.step for c in marked}) != len(marked):
            raise LabBookError(400, "Two rows of the same step cannot both be the limiting one")
        for item in items:
            comp = rows[str(item["component_id"])]
            data = {k: item[k] for k in BATCH_FIELDS if k in item}
            if "is_substrate" in item:
                data["is_substrate"] = item["is_substrate"]
                if item["is_substrate"]:
                    _clear_other_limiting(exp, comp.step, comp.id)
                    comp.refresh_from_db(fields=["is_limiting"])
            changed = apply_component_fields(comp, data)
            if changed - {"updated_at"}:
                comp.from_scheme = False
            comp.save()
        _touched(exp, user, book=True)
    return list(ReactionComponent.objects.filter(pk__in=ids).order_by("step", "position"))


def reorder_components(user, pk, ids: list) -> Experiment:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        rows = {str(c.id): c for c in ReactionComponent.objects.filter(experiment=exp)}
        order = list(dict.fromkeys(str(i) for i in ids))
        if any(i not in rows for i in order):
            raise LabBookError(404, "Row not found in this experiment")
        rest = [c for c in sorted(rows.values(), key=row_order) if str(c.id) not in set(order)]
        for index, comp in enumerate([*(rows[i] for i in order), *rest]):
            if comp.position != index:
                comp.position = index
                comp.save(update_fields=["position", "updated_at"])
        _touched(exp)
    return exp


# --- solvents and conditions ----------------------------------------------------------------------


def _volume(value) -> Decimal | None:
    return None if value is None else Decimal(str(value)).quantize(Decimal("0.0001"), ROUND_HALF_UP)


SOLVENT_TEXTS = (
    "volume_text",
    "ratio",
    "concentration",
    "concentration_unit",
    "screening",
    "scheme_display",
    "scheme_place",
)


def apply_solvent_fields(solvent: ReactionSolvent, data: dict) -> None:
    for key in ("volume_value", "concentration_value"):
        if key in data:
            setattr(solvent, key, _volume(data[key]))
    for key in SOLVENT_TEXTS:
        if key in data:
            setattr(
                solvent,
                key,
                (data[key] or "").strip() if key != "concentration_unit" else data[key] or "",
            )
    if "volume_unit" in data:
        solvent.volume_unit = data["volume_unit"] or "mL"
    if "name" in data:
        solvent.name = data["name"].strip()
    if "step" in data:
        solvent.step = data["step"]


def new_solvent(exp: Experiment, data: dict) -> ReactionSolvent:
    compound_id, container_id = inventory_link(data.get("compound_id"), data.get("container_id"))
    solvent = ReactionSolvent(experiment=exp, compound_id=compound_id, container_id=container_id)
    apply_solvent_fields(solvent, {"step": 1, **data})
    if not solvent.name and compound_id is not None:
        solvent.name = Compound.objects.get(pk=compound_id).name[:200]
    solvent.save()
    return solvent


def add_solvent(user, pk, data: dict) -> ReactionSolvent:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        solvent = new_solvent(exp, data)
        _touched(exp)
    return solvent


def update_solvent(user, pk, sid, data: dict) -> ReactionSolvent:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        solvent = _row(exp, ReactionSolvent, sid, "Solvent not found")
        old = (solvent.volume_value, solvent.volume_unit)
        apply_solvent_fields(solvent, data)
        if (solvent.volume_value, solvent.volume_unit) != old:
            solvent.volume_text = ""  # the imported text would no longer match the number
        solvent.save()
        _touched(exp)
    return solvent


def set_solvent_link(user, pk, sid, compound_id, container_id) -> ReactionSolvent:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        solvent = _row(exp, ReactionSolvent, sid, "Solvent not found")
        solvent.compound_id, solvent.container_id = inventory_link(compound_id, container_id)
        solvent.save()
        _touched(exp)
    return solvent


def delete_solvent(user, pk, sid) -> None:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        _row(exp, ReactionSolvent, sid, "Solvent not found").delete()
        _touched(exp)


CONDITION_TEXTS = (
    "event",
    "temperature",
    "duration",
    "heat_cooling_source",
    "info",
    "screening",
    "scheme_display",
    "scheme_place",
)


def apply_condition_fields(condition: ReactionCondition, data: dict) -> None:
    for key in CONDITION_TEXTS:
        if key in data:
            setattr(condition, key, data[key] or "")
    if "step" in data:
        condition.step = data["step"]


def new_condition(exp: Experiment, data: dict) -> ReactionCondition:
    condition = ReactionCondition(experiment=exp)
    apply_condition_fields(condition, {"step": 1, **data})
    condition.save()
    return condition


def add_condition(user, pk, data: dict) -> ReactionCondition:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        condition = new_condition(exp, data)
        _touched(exp)
    return condition


def update_condition(user, pk, cid, data: dict) -> ReactionCondition:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        condition = _row(exp, ReactionCondition, cid, "Conditions row not found")
        apply_condition_fields(condition, data)
        condition.save()
        _touched(exp)
    return condition


def delete_condition(user, pk, cid) -> None:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        _row(exp, ReactionCondition, cid, "Conditions row not found").delete()
        _touched(exp)


# --- analyses (abspace analysis blocks) -----------------------------------------------------------

ANALYSIS_TEXTS = ("document_type", "parameters", "result_type", "result_value")


def _analysis_product(exp: Experiment, component_id):
    """The product an analysis refers to: a product row of the same experiment (None = none)."""
    if component_id is None:
        return None
    comp = _get(ReactionComponent, component_id)
    if comp is None or comp.experiment_id != exp.id or comp.role != ComponentRole.PRODUCT:
        raise LabBookError(400, "The analysis can refer only to a product of this experiment")
    return comp


def apply_analysis_fields(analysis: AnalyticalData, data: dict) -> None:
    if "name" in data:
        analysis.name = data["name"].strip()
    for key in ANALYSIS_TEXTS:
        if key in data:
            setattr(analysis, key, data[key] or "")


def new_analysis(exp: Experiment, data: dict) -> AnalyticalData:
    analysis = AnalyticalData(
        experiment=exp, component=_analysis_product(exp, data.get("component_id"))
    )
    apply_analysis_fields(analysis, data)
    analysis.save()
    return analysis


def add_analysis(user, pk, data: dict) -> AnalyticalData:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        analysis = new_analysis(exp, data)
        _touched(exp)
    return analysis


def update_analysis(user, pk, aid, data: dict) -> AnalyticalData:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        analysis = _row(exp, AnalyticalData, aid, "Analysis not found")
        if "component_id" in data and data["component_id"] != analysis.component_id:
            analysis.component = _analysis_product(exp, data["component_id"])
        apply_analysis_fields(analysis, data)
        analysis.save()
        _touched(exp)
    return analysis


def delete_analysis(user, pk, aid) -> None:
    with transaction.atomic():
        exp = labbook.editable_experiment(user, pk)
        _row(exp, AnalyticalData, aid, "Analysis not found").delete()
        _touched(exp)


# --- stateless calculator -------------------------------------------------------------------------


def calculate_stoichiometry(d: dict) -> dict:
    base = (
        d["limiting_mmol"]
        if d.get("limiting_mmol") is not None
        else (d["limiting_mass_mg"] / d["limiting_mw"])
    )
    target = base / d.get("limiting_equivalents", 1.0) * d.get("equivalents", 1.0)
    pure_mass = target * d["target_mw"]
    vol_ml = None
    if d.get("molarity") is not None:
        mass = pure_mass
        vol_ml = target / d["molarity"]
    else:
        mass = pure_mass / (d.get("purity_percent", 100.0) / 100.0)
        if d.get("density") is not None:
            vol_ml = mass / d["density"] / 1000.0
    return {
        "mmol": round(target, 4),
        "mass_mg": round(mass, 2),
        "volume_uL": round(vol_ml * 1000.0, 1) if vol_ml is not None else None,
        "volume_mL": round(vol_ml, 4) if vol_ml is not None else None,
    }
