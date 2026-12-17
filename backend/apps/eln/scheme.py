"""The reaction scheme and the tables kept together (abspace spec_backend §8, service.py).

* Scheme → tables: a PATCH of `reaction_smiles` turns new molecules into rows (or solvent rows),
  removes the rows the drawing lost, lets rows made by the drawing follow their side of the arrow,
  and a molecule redrawn on one side keeps its row. Arrow texts become solvents and conditions.
* Tables → scheme: a row added, given a structure, linked, moved by its eye button is drawn into
  the single reaction SMILES (and the Ketcher KET drawing when it still matches); a row deleted
  leaves it.
* GET scheme: the molecules of the scheme matched to the rows by structure.

The experiment's `reaction_smiles` / `scheme_ket` are blank strings when there is none (abspace
NULL). Functions change the experiment in memory; the caller saves it (`save_scheme`).
"""

from __future__ import annotations

import hashlib
import re

from apps.chemistry.models import Compound

from . import ket_merge, permissions
from .chem import (
    DEPICT_REVISION,
    REACTION_ROLES,
    canonical_smiles,
    inchikey,
    molecular_info,
    reaction_problem,
    split_reaction,
)
from .models import (
    ComponentRole,
    Experiment,
    ReactionComponent,
    ReactionCondition,
    ReactionSolvent,
    SynthesisCode,
    row_order,
)
from .scheme_sync import parse_arrow_text, solvent_name, solvent_of_structure

MANUAL = "manual"
GENERIC_ROW_NAME = "Generic structure (R/X): link it to a compound"
_FORMULA_NAME = re.compile(r"^(?:[A-Z][a-z]?\d*)+(?:[+-]\d*)?$")
# rows preferred for each place of the scheme (over the arrow: catalysts, ChemELN reagents,
# solvents)
_PREFERRED_ROWS = {
    "reactant": ("reactant",),
    "agent": ("catalyst", "reagent", "solvent", "reactant"),
    "product": ("product",),
}
# where a row goes in the drawing (solvents are not drawn); "reagent" = ChemELN legacy role
ROW_SCHEME_ROLES = {
    "reactant": "reactant",
    "catalyst": "agent",
    "reagent": "agent",
    "product": "product",
}
_FILLED = ("equivalents", "mmol", "mass_mg", "volume_ml", "actual_mass_mg", "yield_percent")


# --- structures ---------------------------------------------------------------------------------


def structure_keys(smiles: str | None) -> set[str]:
    """InChIKey and canonical SMILES: two spellings of a molecule share at least one key."""
    if not smiles or not (canonical := canonical_smiles(smiles)):
        return set()
    return {k for k in (inchikey(smiles), canonical) if k}


def is_generic(smiles: str | None) -> bool:
    """R, X, Ar drawn in the editor ("*" in the SMILES): a family, not one compound."""
    return bool(smiles) and "*" in smiles


def exact_compound(smiles: str | None) -> Compound | None:
    """The inventory compound with that structure: same canonical SMILES (same stereo) first,
    then the same InChIKey, then the same skeleton (stereo ignored, as abspace's exact search)."""
    if not smiles or is_generic(smiles):
        return None
    canonical = canonical_smiles(smiles)
    if not canonical:
        return None
    qs = Compound.objects.exclude(smiles="")
    hit = qs.filter(smiles=canonical).order_by("name").first()
    key = inchikey(smiles)
    if hit is None and key:
        hit = qs.filter(inchikey=key).first() or (
            qs.filter(inchikey__startswith=key[:14]).order_by("name").first()
        )
    return hit


def internal_code(compound: Compound | None, container=None) -> str | None:
    """abspace compound internal code: ChemELN keeps label codes (C07-12) on the bottles, so the
    code is the linked bottle's, else that of the compound's oldest bottle with one."""
    if container is not None and container.label_code:
        return container.label_code
    if compound is None:
        return None
    from apps.inventory.models import Container

    code = (
        Container.objects.filter(compound=compound, trashed_at__isnull=True)
        .exclude(label_code="")
        .order_by("created_at")
        .values_list("label_code", flat=True)
        .first()
    )
    return code or None


def linked_compound(compound: Compound) -> dict:
    return {
        "id": str(compound.id),
        "internal_code": internal_code(compound),
        "name": compound.name,
        "molecular_weight": compound.mw,
    }


def shown_origins(components, user) -> set:
    """Experiments of the source products of these rows that the user sees (author rule, trash)."""
    ids = {
        c.source_component.experiment_id for c in components if c.source_component_id is not None
    }
    if user is None or not ids:
        return ids
    qs = permissions.readable_experiments(Experiment.objects.filter(pk__in=ids), user)
    return set(qs.values_list("id", flat=True))


def source_out(source: ReactionComponent | None, shown: set) -> dict | None:
    """The source product; only the fact that there is one when its experiment is invisible."""
    if source is None:
        return None
    if source.experiment_id not in shown:
        return {"component_id": None, "name": None, "experiment_id": None, "experiment_code": None}
    return {
        "component_id": str(source.id),
        "name": source.name,
        "experiment_id": str(source.experiment_id),
        "experiment_code": source.experiment.code,
    }


def rows_of(exp: Experiment) -> list[ReactionComponent]:
    rows = ReactionComponent.objects.filter(experiment=exp).select_related(
        "compound", "container", "source_component__experiment"
    )
    return sorted(rows, key=row_order)


def scheme_molecules(exp: Experiment, reaction_smiles: str | None, user, components=None):
    """The molecules of the reaction SMILES, each with the row that matches it by structure
    (row SMILES, linked compound's, source product's); each row matches one molecule, first of its
    role. Molecules with no row get the inventory compound with that structure.
    Returns ([(molecule dict, row or None)], rows, {row id: keys})."""
    parts = split_reaction(reaction_smiles or "") or {}
    components = rows_of(exp) if components is None else components
    keys = {
        c.id: structure_keys(c.smiles)
        | structure_keys(c.compound.smiles if c.compound_id else None)
        | structure_keys(c.source_component.smiles if c.source_component_id else None)
        for c in components
    }
    used: set = set()
    shown = shown_origins(components, user)

    def matching(mol_keys: set[str], role: str):
        candidates = [c for c in components if c.id not in used and keys[c.id] & mol_keys]
        candidates.sort(key=lambda c: c.role not in _PREFERRED_ROWS[role])
        return candidates[0] if candidates else None

    pairs: list[tuple[dict, ReactionComponent | None]] = []
    for role in REACTION_ROLES:
        for raw in parts.get(role, []):
            info = molecular_info(raw)
            mol = {
                "index": len(pairs),
                "role": role,
                "smiles": info["smiles"] if info else raw,
                "valid": bool(info),
                "inchikey": None,
                "formula": None,
                "molecular_weight": None,
                "component_id": None,
                "component_name": None,
                "compound": None,
                "source": None,
            }
            comp = None
            if info:
                mol["inchikey"] = info["inchikey"]
                mol["formula"], mol["molecular_weight"] = info["formula"], info["molecular_weight"]
                comp = matching(structure_keys(raw), role)
                if comp is not None:
                    used.add(comp.id)
                    mol["component_id"], mol["component_name"] = str(comp.id), comp.name
                    mol["compound"] = linked_compound(comp.compound) if comp.compound_id else None
                    mol["source"] = source_out(comp.source_component, shown)
                elif found := exact_compound(info["smiles"]):
                    mol["compound"] = linked_compound(found)
            pairs.append((mol, comp))
    return pairs, components, keys


def row_smiles(comp: ReactionComponent) -> str | None:
    """The row's own structure, else its linked compound's (canonical); not the source's."""
    for smiles in (comp.smiles, comp.compound.smiles if comp.compound_id else None):
        if smiles and (canonical := canonical_smiles(smiles)):
            return canonical
    return None


def rows_to_draw(pairs, components, keys) -> dict:
    """{row id: SMILES} of rows that could be drawn: not represented, with a structure that is not
    drawn yet (two rows with the same reagent draw it once)."""
    used = {comp.id for _, comp in pairs if comp is not None}
    drawn: set[str] = set()
    for mol, _ in pairs:
        if mol["valid"]:
            drawn |= structure_keys(mol["smiles"])
    out = {}
    for c in components:
        if c.id in used or not keys[c.id] or keys[c.id] & drawn:
            continue
        if smiles := row_smiles(c):
            out[c.id] = smiles
            drawn |= keys[c.id]
    return out


def experiment_scheme(exp: Experiment, user) -> dict:
    pairs, _, _ = scheme_molecules(exp, exp.reaction_smiles, user)
    molecules = [m for m, _ in pairs]
    return {
        "reaction_smiles": exp.reaction_smiles or None,
        "molecules": molecules,
        "missing": sum(1 for m in molecules if m["valid"] and m["component_id"] is None),
    }


def reaction_check(exp: Experiment, reaction_smiles: str, user) -> dict:
    """The drawn (even unsaved) scheme compared with the rows (abspace reaction_check)."""
    from .chem import mapped_atoms

    parts = split_reaction(reaction_smiles)
    if parts is None:
        from .labbook import LabBookError

        raise LabBookError(400, "The scheme must have the form reactants>agents>products")
    pairs, components, keys = scheme_molecules(exp, reaction_smiles, user)
    molecules = []
    for mol, comp in pairs:
        if comp is None:
            status = "missing_in_stoichiometry"
        else:
            status = "above_arrow" if mol["role"] == "agent" else "in_scheme"
        molecules.append(
            mol
            | {
                "status": status,
                "name": comp.name if comp else (mol["compound"] or {}).get("name"),
                "component_role": comp.role if comp else None,
                "is_substrate": comp.is_limiting if comp else None,
            }
        )
    by_component = {m["component_id"]: m for m in molecules if m["component_id"]}
    to_draw = rows_to_draw(pairs, components, keys)
    rows = []
    for c in components:
        mol = by_component.get(str(c.id))
        rows.append(
            {
                "component_id": str(c.id),
                "name": c.name,
                "role": c.role,
                "is_substrate": c.is_limiting,
                "status": mol["status"] if mol else "missing_in_scheme",
                "molecule_index": mol["index"] if mol else None,
                "no_structure": not keys[c.id],
                "add_smiles": to_draw.get(c.id),
            }
        )
    weights = {
        role: [
            m["molecular_weight"] for m in molecules if m["role"] == role and m["molecular_weight"]
        ]
        for role in REACTION_ROLES
    }
    economy = None
    if weights["reactant"] and weights["product"]:
        economy = round(100 * weights["product"][0] / sum(weights["reactant"]), 1)
    return {
        "molecules": molecules,
        "rows": rows,
        "mapped_atoms": sum(mapped_atoms(s) for s in parts["reactant"] + parts["product"]),
        "atom_economy": economy,
        "missing_in_scheme": sum(1 for r in rows if r["status"] == "missing_in_scheme"),
        "missing_in_stoichiometry": sum(
            1 for m in molecules if m["valid"] and m["status"] == "missing_in_stoichiometry"
        ),
    }


# --- texts at the arrow, version ----------------------------------------------------------------


def _text_key(text: str | None) -> str:
    return re.sub(r"[\s\-_,.]", "", text or "").lower()


def board_texts(exp: Experiment) -> tuple[str, str]:
    """The texts over and under the arrow as the page's board shows them: typed texts, rows shown
    as text, solvents written as text, conditions, less what the typed texts already say."""
    above_typed = (exp.scheme_above_text or "").strip()
    below_typed = (exp.scheme_below_text or "").strip()
    typed = set()
    for text in (above_typed, below_typed):
        for piece in re.split(r"[;\n]+|,(?=\s)", text):
            piece = piece.strip()
            if piece:
                typed.add(_text_key(piece))
                typed.update(_text_key(part) for part in piece.split("/"))
    above = [above_typed] if above_typed else []
    below = [below_typed] if below_typed else []
    for c in sorted(exp.components.all(), key=row_order):
        if c.scheme_display != "text" or c.scheme_place == "hidden" or c.role == "solvent":
            continue
        place = c.scheme_place or ("above" if c.role == "catalyst" else "side")
        text = (c.scheme_label or "").strip() or c.name
        if place == "above" and text:
            above.append(text)
        elif place == "below" and text:
            below.append(text)
    for sv in exp.solvents.all():
        if sv.scheme_place == "hidden" or sv.scheme_display == "structure" or not sv.name:
            continue
        if not sv.scheme_place and _text_key(sv.name) in typed:
            continue
        text = f"{sv.name} ({sv.ratio})" if sv.ratio else sv.name
        (above if sv.scheme_place == "above" else below).append(text)
    for cd in exp.conditions.all():
        if cd.scheme_place == "hidden":
            continue
        parts = [
            p.strip()
            for p in (cd.temperature, cd.duration, cd.info)
            if p and p.strip() and (cd.scheme_place or _text_key(p) not in typed)
        ]
        if parts:
            (above if cd.scheme_place == "above" else below).append(", ".join(parts))
    return ", ".join(above), ", ".join(below)


def scheme_version(exp: Experiment, texts: tuple[str, str] | None = None) -> str:
    """Changes when the scheme image changes: its ETag and the drawing version."""
    digest = hashlib.blake2s(digest_size=8)
    for part in (
        exp.reaction_smiles,
        exp.scheme_ket,
        *(texts or board_texts(exp)),
        DEPICT_REVISION,
    ):
        digest.update((part or "").encode("utf-8") + b"\0")
    return digest.hexdigest()


def is_multi_step(exp: Experiment) -> bool:
    steps = set(exp.components.values_list("step", flat=True))
    steps |= set(exp.solvents.values_list("step", flat=True))
    steps |= set(exp.conditions.values_list("step", flat=True))
    return len({s or 1 for s in steps}) > 1


def save_scheme(exp: Experiment) -> None:
    exp.reaction_rxn = ""  # derived again from the reaction SMILES on output
    exp.save(update_fields=["reaction_smiles", "scheme_ket", "reaction_rxn", "updated_at"])


# --- tables → scheme ----------------------------------------------------------------------------


def scheme_role(comp: ReactionComponent) -> str | None:
    """Where the row's molecule goes in the drawing, as its eye button says: None when shown as
    text or hidden (or a solvent row); over the arrow when placed above or below it."""
    role = ROW_SCHEME_ROLES.get(comp.role)
    if role is None or comp.scheme_display == "text" or comp.scheme_place == "hidden":
        return None
    if comp.scheme_place in ("above", "below"):
        return "agent"
    if comp.scheme_place == "side":
        return "product" if comp.role == ComponentRole.PRODUCT else "reactant"
    return role


def _add_row_molecule(exp: Experiment, comp: ReactionComponent) -> None:
    role = scheme_role(comp)
    if role is None:
        return
    smiles = comp.smiles or (comp.compound.smiles if comp.compound_id else "")
    try:
        canonical = canonical_smiles(smiles) if smiles else None
        keys = structure_keys(canonical)
        parts = split_reaction(exp.reaction_smiles) if exp.reaction_smiles else {}
        if not canonical or not keys or parts is None:
            return
        if any(keys & structure_keys(raw) for mols in parts.values() for raw in mols):
            return  # already in the scheme
        new_smiles, new_ket = ket_merge.add_molecule_to_scheme(
            exp.reaction_smiles or None, exp.scheme_ket or None, canonical, role
        )
        if reaction_problem(new_smiles) is not None:
            return
    except (ValueError, RuntimeError):
        return
    exp.reaction_smiles, exp.scheme_ket = new_smiles or "", new_ket or ""


def draw_new_row(exp: Experiment, comp: ReactionComponent) -> None:
    """The row enters the scheme in the order of the table (reactant after the last reactant,
    catalyst over the arrow, product after the last product), if it has a structure not drawn
    yet. With no scheme the other rows are drawn first. Never fails the row operation."""
    if scheme_role(comp) is None:
        return
    if not exp.reaction_smiles:
        for other in rows_of(exp):
            if other.id != comp.id:
                _add_row_molecule(exp, other)
    _add_row_molecule(exp, comp)


def drop_from_scheme(exp: Experiment, comp: ReactionComponent, user=None) -> None:
    """The row's molecule leaves the reaction SMILES and the drawing (the rest stays where it
    was). Nothing happens if it is not drawn."""
    if not exp.reaction_smiles:
        return
    pairs, _, _ = scheme_molecules(exp, exp.reaction_smiles, user)
    positions = {role: 0 for role in REACTION_ROLES}
    for mol, row in pairs:
        position = positions[mol["role"]]
        positions[mol["role"]] += 1
        if row is None or row.id != comp.id:
            continue
        try:
            new_smiles, new_ket = ket_merge.remove_molecule_from_scheme(
                exp.reaction_smiles, exp.scheme_ket or None, mol["role"], position
            )
        except (ValueError, RuntimeError):
            return
        exp.reaction_smiles, exp.scheme_ket = new_smiles or "", new_ket or ""
        return


# --- scheme → tables ----------------------------------------------------------------------------


def _next_position(exp: Experiment) -> int:
    last = (
        ReactionComponent.objects.filter(experiment=exp)
        .order_by("-position")
        .values_list("position", flat=True)
        .first()
    )
    return (last or 0) + 1


def _referenced(comp: ReactionComponent) -> bool:
    return (
        SynthesisCode.objects.filter(component=comp).exists()
        or ReactionComponent.objects.filter(source_component=comp).exists()
        or comp.registered_container_id is not None
        or comp.analyses.exists()
    )


def _rows_for_new_molecules(exp: Experiment, user) -> None:
    pairs, _, _ = scheme_molecules(exp, exp.reaction_smiles, user)
    position = _next_position(exp)
    for mol, comp in pairs:
        if comp is not None or not mol["valid"]:
            continue
        if (
            mol["role"] == "agent"
            and exp.kind != "screening"
            and solvent_of_structure(mol["smiles"])
        ):
            continue  # a solvent drawn over the arrow: a row of the solvents table
        weight = mol["molecular_weight"]
        generic = is_generic(mol["smiles"])
        compound = mol["compound"]
        name = (
            GENERIC_ROW_NAME
            if generic
            else (compound["name"] if compound else None) or mol["formula"] or mol["smiles"]
        )
        ReactionComponent.objects.create(
            experiment=exp,
            role=(
                ComponentRole.PRODUCT
                if mol["role"] == "product"
                else ComponentRole.CATALYST
                if mol["role"] == "agent"
                else ComponentRole.REACTANT
            ),
            name=name[:300],
            smiles=mol["smiles"],
            mw=None if generic else (weight if weight and weight > 0 else None),
            compound_id=compound["id"] if compound else None,
            link_rule=MANUAL if compound else "",
            from_scheme=True,
            position=position,
        )
        position += 1


def _rows_follow_changed_molecules(exp: Experiment, user, drawn_before: set) -> None:
    """One row lost its molecule and one new molecule appeared on the same side: the same row
    with another structure (its name follows when it was automatic)."""
    if not drawn_before:
        return
    pairs, components, _ = scheme_molecules(exp, exp.reaction_smiles, user)
    drawn_now = {comp.id for _, comp in pairs if comp is not None}
    gone = [c for c in components if c.id in drawn_before and c.id not in drawn_now]
    new = [mol for mol, comp in pairs if comp is None and mol["valid"]]
    side = {"product": "product", "catalyst": "agent", "reagent": "agent"}
    for role in REACTION_ROLES:
        rows = [c for c in gone if side.get(c.role, "reactant") == role]
        molecules = [m for m in new if m["role"] == role]
        if len(rows) != 1 or len(molecules) != 1:
            continue
        row, mol = rows[0], molecules[0]
        if (
            is_generic(mol["smiles"])
            or ReactionComponent.objects.filter(source_component=row).exists()
        ):
            continue
        old_compound_name = row.compound.name if row.compound_id else None
        automatic = (
            row.from_scheme
            or not row.name
            or row.name == old_compound_name
            or row.name == row.smiles
            or bool(_FORMULA_NAME.match(row.name or ""))
        )
        row.smiles = mol["smiles"]
        weight = mol["molecular_weight"]
        row.mw = weight if weight and weight > 0 else None
        new_compound = mol["compound"]["id"] if mol["compound"] else None
        if str(new_compound) != str(row.compound_id or None):
            row.compound_id = new_compound
            row.container_id = None
            row.link_rule = MANUAL if new_compound else ""
        if automatic:
            row.name = (
                (mol["compound"]["name"] if mol["compound"] else None)
                or mol["formula"]
                or mol["smiles"]
            )[:300]
        row.save()


def _rows_left_by_the_drawing(exp: Experiment, user, drawn_before: set = frozenset()) -> None:
    """Rows whose molecule is no longer drawn go: a row the drawing made and nobody filled in,
    or any row drawn before this change, unless something points at it (product code, the source
    of another experiment, a product in the inventory), it is shown as text / hidden, or a piece
    of it is still drawn (a salt pulled apart)."""
    from apps.inventory import booking

    pairs, components, _ = scheme_molecules(exp, exp.reaction_smiles, user)
    drawn = {comp.id for _, comp in pairs if comp is not None}
    pieces: set[str] = set()
    for mol, _ in pairs:
        if mol["valid"]:
            for piece in mol["smiles"].split("."):
                pieces |= structure_keys(piece)
    for comp in components:
        if comp.id in drawn or not (comp.from_scheme or comp.id in drawn_before):
            continue
        if comp.scheme_display == "text" or comp.scheme_place == "hidden":
            continue
        if _referenced(comp):
            continue
        if comp.id in drawn_before:
            structure = row_smiles(comp)
            if structure and any(structure_keys(p) & pieces for p in structure.split(".")):
                continue
        else:
            filled = (
                comp.is_limiting
                or comp.container_id is not None
                or any(getattr(comp, f) is not None for f in _FILLED)
            )
            if filled:
                continue
        booking.release_component(comp, user)
        comp.delete()


def _roles_follow_the_drawing(exp: Experiment, user) -> None:
    pairs, _, _ = scheme_molecules(exp, exp.reaction_smiles, user)
    for mol, comp in pairs:
        if comp is None or not comp.from_scheme:
            continue
        if mol["role"] == "agent" and comp.role in ("catalyst", "solvent", "reagent"):
            continue
        role = (
            "product"
            if mol["role"] == "product"
            else "catalyst"
            if mol["role"] == "agent"
            else "reactant"
        )
        if comp.role == role:
            continue
        comp.role = role
        if role != "reactant":
            comp.is_limiting = False
        comp.save(update_fields=["role", "is_limiting", "updated_at"])


def _solvents_for_scheme_molecules(exp: Experiment, user) -> None:
    pairs, _, _ = scheme_molecules(exp, exp.reaction_smiles, user)
    have = {solvent_name(s.name) or s.name.casefold() for s in exp.solvents.all()}
    for mol, comp in pairs:
        name = (
            solvent_of_structure(mol["smiles"])
            if comp is None and mol["valid"] and mol["role"] == "agent"
            else None
        )
        if name is None or name in have:
            continue
        have.add(name)
        ReactionSolvent.objects.create(
            experiment=exp,
            step=1,
            name=name,
            compound_id=mol["compound"]["id"] if mol["compound"] else None,
        )


def _rows_from_arrow_texts(exp: Experiment, data: dict) -> None:
    """Solvents, temperature and time typed at the arrow go into the tables of step 1 when the
    text changes; the text stays as typed."""
    made: list[ReactionCondition] = []
    for key in ("scheme_above_text", "scheme_below_text"):
        if not data.get(key) or data[key] == getattr(exp, key):
            continue
        parsed = parse_arrow_text(data[key])
        have = {solvent_name(s.name) or s.name.casefold() for s in exp.solvents.all()}
        for name, ratio in parsed.solvents:
            if name in have:
                continue
            have.add(name)
            ReactionSolvent.objects.create(experiment=exp, step=1, name=name, ratio=ratio or "")
        if parsed.temperature or parsed.duration:
            conditions = [
                c
                for c in exp.conditions.order_by("created_at")
                if (c.step or 1) == 1 and c not in made
            ] + made
            condition = next(
                (
                    c
                    for c in conditions
                    if (not parsed.temperature or c.temperature in ("", parsed.temperature))
                    and (not parsed.duration or c.duration in ("", parsed.duration))
                ),
                None,
            )
            if condition is None:
                condition = ReactionCondition(experiment=exp, step=1)
                made.append(condition)
            if parsed.temperature:
                condition.temperature = parsed.temperature
            if parsed.duration:
                condition.duration = parsed.duration
            condition.save()


def prepare_update(exp: Experiment, data: dict, user) -> dict:
    """Before the PATCH fields are applied (abspace update_experiment, steps 1–3)."""
    if exp.kind != "screening" and not is_multi_step(exp):
        _rows_from_arrow_texts(exp, data)
    if "reaction_smiles" in data and "scheme_ket" not in data:
        data["scheme_ket"] = ""
    if "reaction_smiles" in data:
        data["reaction_rxn"] = ""
    new = data.get("reaction_smiles") or ""
    changed = bool(new) and new != (exp.reaction_smiles or "")
    emptied = "reaction_smiles" in data and not new and bool(exp.reaction_smiles)
    drawn_before = set()
    if (changed or emptied) and exp.reaction_smiles:
        pairs, _, _ = scheme_molecules(exp, exp.reaction_smiles, user)
        drawn_before = {comp.id for _, comp in pairs if comp is not None}
    return {"changed": changed, "emptied": emptied, "drawn_before": drawn_before}


def finish_update(exp: Experiment, ctx: dict, user) -> None:
    """After the PATCH fields are saved: the tables follow the new scheme."""
    if ctx["emptied"]:
        _rows_left_by_the_drawing(exp, user, ctx["drawn_before"])
    if ctx["changed"]:
        _rows_follow_changed_molecules(exp, user, ctx["drawn_before"])
        _rows_left_by_the_drawing(exp, user, ctx["drawn_before"])
        _roles_follow_the_drawing(exp, user)
        _rows_for_new_molecules(exp, user)
        if exp.kind != "screening":
            _solvents_for_scheme_molecules(exp, user)
