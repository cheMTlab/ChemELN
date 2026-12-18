"""ELN business logic: stoichiometry, reaction import, inventory links, signing."""

import hashlib
import json
from decimal import Decimal

from django.db import transaction
from django.db.models import Max
from django.utils import timezone
from rdkit import Chem
from rdkit.Chem import rdChemReactions

from apps.chemistry import rdkit_utils
from apps.chemistry.common_names import common_name
from apps.chemistry.models import Compound
from apps.inventory.models import Container, ContainerEvent, EventKind
from apps.orgs.models import Role

from .chem import split_reaction
from .models import ComponentRole, Experiment, ReactionComponent, Signature, SignatureKind


class ElnError(ValueError):
    pass


# --- stoichiometry -------------------------------------------------------------------------


def _r(x, nd=4):
    return None if x is None else round(x, nd)


AMOUNT_FIELDS = ("mass_mg", "volume_ml", "mmol")
STEP_FIELDS = (
    "title",
    "reaction_smiles",
    "reaction_rxn",
    "temperature",
    "duration",
    "atmosphere",
    "solvent",
    "procedure",
)


def empty_step(title: str = "") -> dict:
    return {f: "" for f in STEP_FIELDS} | {"title": title}


def step_count(experiment: Experiment) -> int:
    return 1 + len(experiment.steps or [])


def recalculate(
    experiment: Experiment, typed: ReactionComponent | None = None, typed_field: str = ""
) -> None:
    """Fill in mmol / mass / volume from the limiting reagent and equivalents, step by step.

    Rules (as chemists do it on paper):
    * In every step the limiting reactant sets the scale: its mmol comes from what was typed
      (mass, volume or mmol), or from the previous step's product when it is carried over.
    * Every other row with equivalents gets mmol = scale × eq; mass = mmol × MW / purity;
      volume = mass / density, or mmol / molarity for solutions.
    * When an amount is typed for any other row, its equivalents are worked out instead.
    * Products: theoretical mmol = scale × eq (default 1); yield = actual mass / theoretical.
    """
    # query afresh: the experiment may carry a prefetched (stale) component list
    rows = list(ReactionComponent.objects.filter(experiment=experiment))
    if typed is not None and typed_field in AMOUNT_FIELDS:
        typed = next((c for c in rows if c.pk == typed.pk), None)
        if typed is not None:
            for f in AMOUNT_FIELDS:  # the typed amount wins over the stale ones
                if f != typed_field:
                    setattr(typed, f, None)
            typed.from_previous = False
    previous_products: dict[str, ReactionComponent] = {}
    for n in sorted({c.step for c in rows} | {1}):
        step_rows = [c for c in rows if c.step == n]
        _recalculate_step(step_rows, typed, previous_products)
        previous_products = {
            c.smiles: c for c in step_rows if c.role == ComponentRole.PRODUCT and c.smiles
        }
    for c in rows:
        c.mmol, c.mass_mg, c.volume_ml = _r(c.mmol), _r(c.mass_mg, 3), _r(c.volume_ml, 4)
        if c.equivalents is not None:
            c.equivalents = _r(c.equivalents, 4)
        c.save()


def _pick_limiting(rows) -> ReactionComponent | None:
    """The row that sets the step's scale, marked so the table shows it.

    The one the chemist chose wins. Otherwise: the starting material carried over from the
    previous step, else the first one with an amount, else the first one in the table. Only
    one row per step is limiting, and never a product or a solvent."""
    for c in rows:
        if c.is_limiting and c.role in (ComponentRole.PRODUCT, ComponentRole.SOLVENT):
            c.is_limiting = False
    chosen = [c for c in rows if c.is_limiting]
    starting = [c for c in rows if c.role == ComponentRole.REACTANT]
    limiting = (
        (chosen[0] if chosen else None)
        or next((c for c in starting if c.from_previous), None)
        or next((c for c in starting if c.mmol or c.mass_mg or c.volume_ml), None)
        or (starting[0] if starting else None)
    )
    for c in rows:
        c.is_limiting = c is limiting
    return limiting


def _recalculate_step(rows, typed, previous_products) -> None:
    limiting = _pick_limiting(rows)
    scale = None
    if limiting:
        prev = previous_products.get(limiting.smiles)
        if limiting.from_previous and prev is not None:
            purity = (prev.product_purity or 100.0) / 100.0
            if prev.actual_mass_mg and prev.mw:
                limiting.mmol = prev.actual_mass_mg * purity / prev.mw
            else:
                limiting.mmol = prev.mmol
            limiting.mass_mg = limiting.volume_ml = None
        _fill_from_amount(limiting)
        limiting.equivalents = 1.0
        scale = limiting.mmol
    for c in rows:
        if c is limiting:
            continue
        if scale is None:
            _fill_from_amount(c)
        elif c.role == ComponentRole.PRODUCT:
            c.mmol = scale * (c.equivalents or 1.0)
            c.mass_mg = c.mmol * c.mw if c.mw else None  # theoretical
        elif c is typed or (c.equivalents is None and any(getattr(c, f) for f in AMOUNT_FIELDS)):
            _fill_from_amount(c)
            if c.mmol and c.role != ComponentRole.SOLVENT:
                c.equivalents = c.mmol / scale
        elif c.equivalents is not None:
            c.mmol = scale * c.equivalents
            _fill_mass_volume(c)
        else:
            _fill_from_amount(c)
    for c in rows:
        if c.role == ComponentRole.PRODUCT:
            # computed from the isolated mass when it can be; otherwise a typed yield stays
            if c.actual_mass_mg and c.mass_mg:
                purity = (c.product_purity or 100.0) / 100.0
                c.yield_percent = _r(100.0 * c.actual_mass_mg * purity / c.mass_mg, 1)


def _fill_from_amount(c: ReactionComponent) -> None:
    """Derive mmol from whatever amount the user typed."""
    purity = (c.purity or 100.0) / 100.0
    if c.mass_mg and c.mw:
        c.mmol = c.mass_mg * purity / c.mw
    elif c.volume_ml and c.molarity:
        c.mmol = c.volume_ml * c.molarity
    elif c.volume_ml and c.density and c.mw:
        c.mass_mg = c.volume_ml * c.density * 1000
        c.mmol = c.mass_mg * purity / c.mw
    elif c.mmol:
        _fill_mass_volume(c)
    if c.mass_mg and c.density and not c.volume_ml and c.role != ComponentRole.PRODUCT:
        c.volume_ml = c.mass_mg / 1000 / c.density


def _fill_mass_volume(c: ReactionComponent) -> None:
    purity = (c.purity or 100.0) / 100.0
    if c.molarity:
        c.volume_ml = c.mmol / c.molarity
        c.mass_mg = c.mmol * c.mw if c.mw else None
        return
    if c.mw:
        c.mass_mg = c.mmol * c.mw / purity
        c.volume_ml = c.mass_mg / 1000 / c.density if c.density else None


def fill_from_compound(c: ReactionComponent) -> None:
    if c.compound:
        c.name = c.name or c.compound.name
        c.smiles = c.smiles or c.compound.smiles
        c.mw = c.mw or c.compound.mw
        if c.density is None and c.compound.density:
            c.density = float(c.compound.density)
    if c.container:
        c.compound = c.compound or c.container.compound
        if c.purity is None and c.container.purity:
            c.purity = float(c.container.purity)
        if not c.molarity and c.container.concentration:
            c.molarity = _parse_molarity(c.container.concentration)
        fill = c.container.compound
        c.name = c.name or fill.name
        c.smiles = c.smiles or fill.smiles
        c.mw = c.mw or fill.mw
        if c.density is None and fill.density:
            c.density = float(fill.density)
    if c.smiles and not c.mw:
        try:
            c.mw = rdkit_utils.analyse(c.smiles).mw
        except rdkit_utils.InvalidStructure:
            pass


def _parse_molarity(text: str) -> float | None:
    """'1.0 M in THF' → 1.0"""
    import re

    m = re.search(r"(\d+(?:[.,]\d+)?)\s*M\b", text)
    return float(m.group(1).replace(",", ".")) if m else None


# --- reaction import -----------------------------------------------------------------------


def parse_reaction(text: str) -> tuple[list[str], list[str], list[str]]:
    """RXN block or reaction SMILES → (reactant SMILES, agent SMILES, product SMILES)."""
    text = rdkit_utils.unwrap(text or "")
    try:
        if "$RXN" in text:
            rxn = rdChemReactions.ReactionFromRxnBlock(text)
        else:
            rxn = rdChemReactions.ReactionFromSmarts(text.strip(), useSmiles=True)
    except Exception as exc:  # RDKit raises various types
        raise ElnError(f"Could not read the reaction: {exc}") from exc
    if rxn is None:
        raise ElnError("Could not read the reaction.")

    def smiles(mols):
        out = []
        for m in mols:
            try:
                m = Chem.Mol(m)
                Chem.SanitizeMol(m)
                out.append(Chem.MolToSmiles(m))
            except Exception:  # noqa: S112 - skip unparseable fragments (e.g. arrows/text)
                continue
        return [s for s in out if s]

    return (
        smiles(rxn.GetReactants()),
        smiles(rxn.GetAgents()),
        smiles(rxn.GetProducts()),
    )


def _canon(smi: str) -> str:
    m = Chem.MolFromSmiles(smi or "")
    return Chem.MolToSmiles(m) if m else (smi or "")


def _sides(reaction_smiles: str) -> list[list[str]]:
    """Molecules of each side (reactants, agents, products) of a reaction SMILES. A salt or
    other group drawn as one species, "(A.B)", stays one molecule "A.B"."""
    parts = split_reaction(reaction_smiles or "")
    if parts is None:
        parts = split_reaction((reaction_smiles or "") + ">>") or {}
    return [list(parts.get(role, [])) for role in ("reactant", "agent", "product")]


def _join(molecules: list[str]) -> str:
    """One side of a reaction SMILES; a species of several fragments is written "(A.B)"."""
    return ".".join(f"({m})" if "." in m else m for m in molecules if m)


def reaction_smiles_of(reactants: list[str], agents: list[str], products: list[str]) -> str:
    return ">".join(_join(side) for side in (reactants, agents, products))


def rxn_from_smiles(reaction_smiles: str) -> str:
    """MDL RXN (V2000, with 2D coordinates) for a reaction SMILES, so editors can load it
    without a conversion service. Laid out tidily on one line, starting materials left and
    products right with room for the plus signs and the arrow between them. Reagents and
    catalysts stay out of the drawing (they are written above the arrow by name)."""
    from rdkit.Chem import AllChem

    reactants, _, products = _sides(reaction_smiles)
    rxn = rdChemReactions.ChemicalReaction()
    x = 0.0

    def place(smi: str, gap: float) -> Chem.Mol | None:
        nonlocal x
        m = Chem.MolFromSmiles(smi)
        if m is None or not m.GetNumAtoms():
            return None
        AllChem.Compute2DCoords(m)
        conf = m.GetConformer()
        xs = [conf.GetAtomPosition(i).x for i in range(m.GetNumAtoms())]
        ys = [conf.GetAtomPosition(i).y for i in range(m.GetNumAtoms())]
        dx, dy = x - min(xs), -(min(ys) + max(ys)) / 2
        for i in range(m.GetNumAtoms()):
            pos = conf.GetAtomPosition(i)
            conf.SetAtomPosition(i, (pos.x + dx, pos.y + dy, 0.0))
        x += max(xs) - min(xs) + gap
        return m

    for i, smi in enumerate(reactants):
        m = place(smi, 5.0 if i == len(reactants) - 1 else 2.0)
        if m is not None:
            rxn.AddReactantTemplate(m)
    for smi in products:
        m = place(smi, 2.0)
        if m is not None:
            rxn.AddProductTemplate(m)
    if not (rxn.GetNumReactantTemplates() or rxn.GetNumProductTemplates()):
        return ""
    try:
        return rdChemReactions.ReactionToRxnBlock(rxn)
    except Exception:  # noqa: BLE001
        return ""


def _step_reaction(experiment: Experiment, step: int) -> tuple[str, str]:
    if step == 1:
        return experiment.reaction_smiles, experiment.reaction_rxn
    d = (experiment.steps or [])[step - 2] if step - 2 < len(experiment.steps or []) else {}
    return d.get("reaction_smiles", ""), d.get("reaction_rxn", "")


def _set_step_reaction(experiment: Experiment, step: int, smiles: str, rxn: str) -> None:
    if step == 1:
        experiment.reaction_smiles, experiment.reaction_rxn = smiles, rxn
        experiment.save(update_fields=["reaction_smiles", "reaction_rxn", "updated_at"])
        return
    steps = list(experiment.steps)
    steps[step - 2] = {
        **empty_step(),
        **steps[step - 2],
        "reaction_smiles": smiles,
        "reaction_rxn": rxn,
    }
    experiment.steps = steps
    experiment.save(update_fields=["steps", "updated_at"])


SCHEME_SIDE = {
    ComponentRole.REACTANT: 0,
    ComponentRole.REAGENT: 1,
    ComponentRole.CATALYST: 1,
    ComponentRole.PRODUCT: 2,
}


def sync_scheme(experiment: Experiment, step: int, removed: tuple[str, str] | None = None) -> None:
    """Keep a step's scheme in line with its reagent table: starting materials and products in
    the table are drawn, reagents and catalysts go over the arrow (solvents under it, by name).
    `removed` (role, SMILES) is a row that just left the table or changed: it leaves the scheme
    unless another row still has it. Molecules drawn without a row stay; new ones are added at
    the end. The drawing is only redrawn when its molecules change."""
    if not 1 <= step <= step_count(experiment):
        return
    old_smiles, old_rxn = _step_reaction(experiment, step)
    old = _sides(old_smiles or "")
    rows: list[list[str]] = [[], [], []]
    for c in experiment.components.filter(step=step).exclude(smiles="").order_by("position"):
        if (side := SCHEME_SIDE.get(c.role)) is not None:
            rows[side].append(c.smiles)
    new = []
    for side in range(3):
        have = {_canon(s) for s in rows[side]}
        gone = (
            _canon(removed[1])
            if removed and removed[1] and SCHEME_SIDE.get(removed[0]) == side
            else None
        )
        seen, out = set(), []
        for smi in [*old[side], *rows[side]]:
            k = _canon(smi)
            if k in seen or (k == gone and k not in have):
                continue
            seen.add(k)
            out.append(smi)
        new.append(out)
    smiles = reaction_smiles_of(*new) if any(new) else ""
    if smiles == (old_smiles or ""):
        return
    same_drawing = all(
        sorted(map(_canon, old[side])) == sorted(map(_canon, new[side])) for side in (0, 2)
    )
    rxn = old_rxn if same_drawing and old_rxn else (rxn_from_smiles(smiles) if smiles else "")
    _set_step_reaction(experiment, step, smiles, rxn)


@transaction.atomic
def import_reaction(experiment: Experiment, text: str, replace: bool = True, step: int = 1) -> None:
    if not 1 <= step <= step_count(experiment):
        raise ElnError(f"There is no step {step}.")
    reactants, agents, products = parse_reaction(text)
    if not (reactants or products):
        raise ElnError("The drawing contains no reactants or products.")
    if replace:
        # molecules from the old drawing go; reagents, catalysts and solvents typed into the
        # table (they are not part of the drawing) and rows with a bottle stay
        experiment.components.filter(
            step=step,
            container__isnull=True,
            consumed=False,
            role__in=[ComponentRole.REACTANT, ComponentRole.PRODUCT],
        ).delete()
    kept: dict[str, set[str]] = {}
    for c in experiment.components.filter(step=step).exclude(smiles=""):
        side = "agent" if c.role in (ComponentRole.REAGENT, ComponentRole.CATALYST) else c.role
        kept.setdefault(side, set()).add(_canon(c.smiles))
    pos = experiment.components.aggregate(m=Max("position"))["m"] or 0
    previous = {
        c.smiles: c
        for c in experiment.components.filter(step=step - 1, role=ComponentRole.PRODUCT)
        if c.smiles
    }
    carried = next((s for s in reactants if rdkit_utils.analyse(s).smiles in previous), None)
    first = (
        carried is None and not experiment.components.filter(step=step, is_limiting=True).exists()
    )
    for role, items in (
        (ComponentRole.REACTANT, reactants),
        (ComponentRole.REAGENT, agents),
        (ComponentRole.PRODUCT, products),
    ):
        for smi in items:
            pos += 1
            info = rdkit_utils.analyse(smi)
            side = "agent" if role == ComponentRole.REAGENT else role
            if _canon(info.smiles) in kept.get(side, set()) or _canon(smi) in kept.get(side, set()):
                continue  # already in the table (e.g. taken from a bottle)
            compound = Compound.objects.filter(inchikey=info.inchikey).first()
            prev = previous.get(info.smiles) if role == ComponentRole.REACTANT else None
            is_carried = smi == carried
            c = ReactionComponent(
                experiment=experiment,
                role=role,
                step=step,
                position=pos,
                smiles=info.smiles,
                mw=info.mw,
                compound=compound,
                name=(prev.name if prev else "")
                or (compound.name if compound else (common_name(info.smiles) or info.formula)),
                equivalents=1.0,
                is_limiting=role == ComponentRole.REACTANT and (first or is_carried),
                from_previous=is_carried,
            )
            if role == ComponentRole.REACTANT:
                first = False
            fill_from_compound(c)
            c.save()
    smiles = reaction_smiles_of(reactants, agents, products)
    rxn = text if "$RXN" in (text or "") else rxn_from_smiles(smiles)
    _set_step_reaction(experiment, step, smiles, rxn)
    sync_scheme(experiment, step)  # bottles and typed-in reagents that stayed are drawn too


@transaction.atomic
def add_step(experiment: Experiment, title: str = "") -> int:
    experiment.steps = [*(experiment.steps or []), empty_step(title)]
    experiment.save(update_fields=["steps", "updated_at"])
    return step_count(experiment)


@transaction.atomic
def remove_step(experiment: Experiment, n: int) -> None:
    if n < 2 or n > step_count(experiment):
        raise ElnError("Only steps 2 and later can be removed.")
    rows = experiment.components.filter(step=n)
    if (
        rows.filter(consumed=True).exists()
        or rows.filter(registered_container__isnull=False).exists()
    ):
        raise ElnError("This step has amounts booked out or products in the inventory.")
    rows.delete()
    for c in experiment.components.filter(step__gt=n):
        c.step -= 1
        c.save(update_fields=["step"])
    steps = list(experiment.steps)
    steps.pop(n - 2)
    experiment.steps = steps
    experiment.save(update_fields=["steps", "updated_at"])
    recalculate(experiment)


# --- inventory links -----------------------------------------------------------------------


@transaction.atomic
def deduct_inventory(experiment: Experiment, user) -> list[str]:
    """Bring every row's booking up to date (bookings are automatic; this only re-checks).
    Returns the barcodes of the bottles booked."""
    from apps.inventory import booking

    problems = booking.sync_experiment(experiment, user)
    if problems:
        raise ElnError("; ".join(problems))
    experiment.inventory_deducted = True
    experiment.save(update_fields=["inventory_deducted", "updated_at"])
    return [
        c.booked_container.barcode
        for c in experiment.components.select_related("booked_container")
        if c.booked_container_id and c.booked_amount
    ]


@transaction.atomic
def register_product(
    component: ReactionComponent, user, *, name: str = "", location=None, amount_mg=None
) -> Container:
    """Create (or find) the product compound and a new container with the isolated amount."""
    if component.role != ComponentRole.PRODUCT:
        raise ElnError("Only products can be registered.")
    if component.registered_container_id:
        raise ElnError("This product is already in the inventory.")
    amount = amount_mg or component.actual_mass_mg
    if not amount:
        raise ElnError("Enter the isolated mass first.")
    exp = component.experiment
    compound = component.compound
    if compound is None:
        if component.smiles:
            info = rdkit_utils.analyse(component.smiles)
            compound = Compound.objects.filter(inchikey=info.inchikey).first()
        if compound is None:
            compound = Compound(name=name or component.name or f"Product of {exp.code}")
            if component.smiles:
                compound.set_structure(component.smiles)
            compound.created_by = user
            compound.save()
    container = Container.objects.create(
        compound=compound,
        group=exp.group,
        owner=user,
        location=location,
        amount=Decimal(str(amount)),
        unit="mg",
        purity=component.product_purity,
        supplier=f"Synthesised ({exp.code})",
        lot_number=exp.code,
        notes=f"Product of {exp.code}: {exp.title}",
    )
    ContainerEvent.objects.create(
        container=container, user=user, kind=EventKind.CREATED, note=f"Product of {exp.code}"
    )
    component.compound = compound
    component.registered_container = container
    component.save(update_fields=["compound", "registered_container", "updated_at"])
    return container


# --- signing -------------------------------------------------------------------------------


def content_snapshot(experiment: Experiment) -> dict:
    # Status, tags, project and completion date stay editable after signing (LOCK_EXEMPT in
    # serializers), so they are not part of the signed content.
    fields = [
        "code",
        "title",
        "kind",
        "aim",
        "procedure",
        "observations",
        "conclusion",
        "reaction_smiles",
        "reaction_rxn",
        "temperature",
        "duration",
        "atmosphere",
        "solvent",
        "workup",
        "started_on",
    ]
    data = {f: str(getattr(experiment, f) or "") for f in fields}
    # only when set, so older hashes still match
    for f in (
        "reaction_type",
        "rating",
        "reference",
        "outcome",
        "scheme_above_text",
        "scheme_below_text",
    ):
        if getattr(experiment, f):
            data[f] = str(getattr(experiment, f))
    if experiment.literature:
        data["literature"] = json.dumps(experiment.literature, sort_keys=True, ensure_ascii=False)
    if experiment.steps:  # only present for multi-step records, so older hashes still match
        data["steps"] = json.dumps(experiment.steps, sort_keys=True, ensure_ascii=False)
    data["owner"] = experiment.owner.email
    data["components"] = [
        {
            k: (str(v) if v is not None else None)
            for k, v in {
                "role": c.role,
                **({"step": c.step} if c.step != 1 else {}),
                **{
                    f: str(getattr(c, f))
                    for f in ("used_mass_mg", "used_volume_ml", "addition")
                    if getattr(c, f) not in (None, "")
                },
                "name": c.name,
                "smiles": c.smiles,
                "mw": c.mw,
                "equivalents": c.equivalents,
                "mmol": c.mmol,
                "mass_mg": c.mass_mg,
                "volume_ml": c.volume_ml,
                "actual_mass_mg": c.actual_mass_mg,
                "yield_percent": c.yield_percent,
                "characterization": json.dumps(c.characterization, sort_keys=True)
                if c.characterization
                else None,
                **(
                    {"outcomes": json.dumps(c.outcomes, sort_keys=True, ensure_ascii=False)}
                    if c.outcomes
                    else {}
                ),
                "container": c.container.barcode if c.container else None,
            }.items()
        }
        for c in experiment.components.select_related("container").order_by("position", "id")
    ]
    # abspace row texts, solvents and conditions: only when set, so older hashes still match
    for i, c in enumerate(
        experiment.components.select_related("container").order_by("position", "id")
    ):
        extra = {
            f: getattr(c, f)
            for f in ("alternate_name", "purity_or_concentration", "source_lot_number")
            if getattr(c, f)
        }
        if extra:
            data["components"][i].update(extra)
    solvents = [
        {
            f: str(getattr(sv, f))
            for f in (
                "step",
                "name",
                "volume_text",
                "volume_value",
                "volume_unit",
                "ratio",
                "concentration",
                "concentration_value",
                "concentration_unit",
            )
            if getattr(sv, f) not in (None, "")
        }
        for sv in experiment.solvents.order_by("step", "created_at")
    ]
    if solvents:
        data["solvents"] = solvents
    conditions = [
        {
            f: str(getattr(cd, f))
            for f in ("step", "event", "temperature", "duration", "heat_cooling_source", "info")
            if getattr(cd, f) not in (None, "")
        }
        for cd in experiment.conditions.order_by("step", "created_at")
    ]
    if conditions:
        data["conditions"] = conditions
    # abspace analysis blocks: only when there are some, so older hashes still match
    analyses = [
        {
            f: str(getattr(an, f))
            for f in ("name", "document_type", "parameters", "result_type", "result_value")
            if getattr(an, f) not in (None, "")
        }
        for an in experiment.analyses.order_by("created_at")
    ]
    if analyses:
        data["analyses"] = analyses
    data["attachments"] = sorted(a.sha256 for a in experiment.attachments.all())
    return data


def content_hash(experiment: Experiment) -> str:
    blob = json.dumps(content_snapshot(experiment), sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(blob.encode()).hexdigest()


def _append_signature(experiment, kind, user, meaning) -> Signature:
    last = Signature.objects.select_for_update().order_by("-seq").first()
    prev = last.hash if last else ""
    seq = (last.seq + 1) if last else 1
    chash = content_hash(experiment)
    now = timezone.now()
    digest = hashlib.sha256(
        f"{prev}|{chash}|{experiment.id}|{kind}|{user.id}|{now.isoformat()}".encode()
    ).hexdigest()
    sig = Signature.objects.create(
        experiment=experiment,
        kind=kind,
        user=user,
        meaning=meaning,
        content_hash=chash,
        prev_hash=prev,
        hash=digest,
        seq=seq,
    )
    Signature.objects.filter(pk=sig.pk).update(created_at=now)
    return sig


@transaction.atomic
def sign(experiment: Experiment, user, meaning: str = "") -> Signature:
    """Write the signature (the rules are checked by labbook.apply_update_rules): the ledger
    record, signed_by / signed_at, a request to the group's PIs to countersign."""
    experiment = Experiment.objects.select_for_update().get(pk=experiment.pk)
    if experiment.is_locked:
        raise ElnError("Already signed.")
    sig = _append_signature(
        experiment, SignatureKind.SIGN, user, meaning or "I am responsible for this record."
    )
    experiment.signed_by, experiment.signed_at = user, sig.created_at or timezone.now()
    Experiment.objects.filter(pk=experiment.pk).update(
        signed_by=user, signed_at=experiment.signed_at, updated_at=timezone.now()
    )
    from apps.notifications.services import group_people, notify

    notify(
        [u for u in group_people(experiment.group, Role.PI) if u.id != user.id],
        "witness_needed",
        f"{experiment.code} signed: please countersign",
        experiment.title,
        f"/eln/{experiment.id}",
    )
    return sig


@transaction.atomic
def witness(experiment: Experiment, user, meaning: str = "") -> Signature:
    """Write the countersignature (rules in labbook): ledger record, witnessed_by / _at."""
    experiment = Experiment.objects.select_for_update().get(pk=experiment.pk)
    if not experiment.is_locked:
        raise ElnError("Only an already signed experiment can be countersigned")
    if experiment.witnessed_at:
        raise ElnError("Already countersigned.")
    sig = _append_signature(
        experiment,
        SignatureKind.WITNESS,
        user,
        meaning or "I have read and countersign this record.",
    )
    now = timezone.now()
    Experiment.objects.filter(pk=experiment.pk).update(
        witnessed_by=user, witnessed_at=now, updated_at=now
    )
    from apps.notifications.services import notify

    notify(
        experiment.owner,
        "witnessed",
        f"{experiment.code} countersigned by {user.display_name}",
        experiment.title,
        f"/eln/{experiment.id}",
    )
    return sig


def verify_experiment(experiment: Experiment) -> dict:
    """Recompute the content hash and check it against every signature."""
    current = content_hash(experiment)
    sigs = list(experiment.signatures.select_related("user"))
    return {
        "content_hash": current,
        "intact": all(s.content_hash == current for s in sigs) if sigs else None,
        "signatures": [
            {
                "kind": s.kind,
                "user": s.user.display_name,
                "at": s.created_at,
                "hash": s.hash,
                "matches": s.content_hash == current,
            }
            for s in sigs
        ],
    }


def verify_ledger() -> dict:
    """Walk the whole signature chain; a broken link means the ledger was altered."""
    prev = ""
    for s in Signature.objects.order_by("seq"):
        if s.prev_hash != prev:
            return {"intact": False, "broken_at": s.seq}
        prev = s.hash
    return {"intact": True, "length": Signature.objects.count()}


def apply_template(exp: Experiment) -> None:
    """Fill a new experiment from its (hand-made ChemELN) template: aim, procedure and rows."""
    tpl = exp.template
    if not tpl or tpl.content:
        return
    exp.aim = exp.aim or tpl.aim
    exp.procedure = exp.procedure or tpl.procedure
    exp.save()
    keep = {"role", "name", "smiles", "mw", "density", "equivalents", "molarity"}
    for i, row in enumerate(tpl.components or []):
        ReactionComponent.objects.create(
            experiment=exp, position=i + 1, **{k: v for k, v in row.items() if k in keep}
        )
