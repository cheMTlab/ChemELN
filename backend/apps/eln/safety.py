"""Reaction safety assist: rule-based warnings from GHS data, structures and conditions.

This is a checklist aid, not a risk assessment. Every warning names the components involved.
"""

import re
from datetime import date

from rdkit import Chem

from apps.chemistry.models import Compound

from .models import ComponentRole, Experiment

DANGER, WARNING, INFO = "danger", "warning", "info"

# SMARTS of energetic / hazardous functional groups
GROUPS = [
    (
        "azide",
        "[N-]=[N+]=N",
        DANGER,
        "Organic or inorganic azide: shock- and heat-sensitive; "
        "avoid metal spatulas, halogenated solvents (CH2Cl2 gives diazidomethane) "
        "and concentration to dryness.",
    ),
    (
        "diazo",
        "[C]=[N+]=[N-]",
        DANGER,
        "Diazo compound: potentially explosive and toxic; use a blast shield.",
    ),
    (
        "peroxide",
        "[OX2][OX2]",
        DANGER,
        "Peroxide: may decompose violently; test and quench before work-up.",
    ),
    ("acetylide", "[C-]#C", WARNING, "Metal acetylide: may be shock-sensitive when dry."),
    ("nitro (polynitro)", "[N+](=O)[O-]", WARNING, "Several nitro groups: high-energy material."),
    (
        "acyl halide",
        "C(=O)[Cl,Br]",
        INFO,
        "Acyl halide: releases HX with moisture; dry glassware, scrubber.",
    ),
    ("isocyanate", "N=C=O", WARNING, "Isocyanate: respiratory sensitiser; fume hood mandatory."),
]
_PATTERNS = [(n, Chem.MolFromSmarts(s), lvl, txt) for n, s, lvl, txt in GROUPS]

CMR = re.compile(r"^H3(40|41|50|51|60|61)")
WATER_NAMES = re.compile(r"\b(water|h2o|aq\.?|aqueous|brine)\b", re.I)


def _compound_for(c) -> Compound | None:
    if c.compound_id:
        return c.compound
    if c.container_id:
        return c.container.compound
    if c.smiles:
        from apps.chemistry import rdkit_utils

        try:
            key = rdkit_utils.analyse(c.smiles).inchikey
        except rdkit_utils.InvalidStructure:
            return None
        return Compound.objects.filter(inchikey=key).first()
    return None


def assess(experiment: Experiment) -> dict:
    comps = list(experiment.components.select_related("compound", "container__compound").all())
    warnings: list[dict] = []
    pictograms: set[str] = set()
    h_codes: dict[str, set[str]] = {}

    def add(level, title, detail, names=()):
        warnings.append(
            {"level": level, "title": title, "detail": detail, "components": list(names)}
        )

    flammable, oxidizers, water_reactive, pyrophoric, toxic, cmr, corrosive, peroxide_old = (
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
    )
    has_water = bool(
        WATER_NAMES.search(experiment.solvent or "") or WATER_NAMES.search(experiment.workup or "")
    )
    for c in comps:
        comp = _compound_for(c)
        name = c.name or (comp.name if comp else "?")
        if c.smiles == "O" or WATER_NAMES.search(name):
            has_water = True
        if comp:
            pics = set(comp.ghs_pictograms or [])
            pictograms |= pics
            hs = set(comp.h_statements or [])
            for h in hs:
                h_codes.setdefault(h, set()).add(name)
            if "GHS02" in pics:
                flammable.append(name)
            if "GHS03" in pics or hs & {"H270", "H271", "H272"}:
                oxidizers.append(name)
            if hs & {"H260", "H261", "EUH014"}:
                water_reactive.append(name)
            if hs & {"H250"}:
                pyrophoric.append(name)
            if "GHS06" in pics:
                toxic.append(name)
            if any(CMR.match(h) for h in hs):
                cmr.append(name)
            if "GHS05" in pics:
                corrosive.append(name)
            if hs & {"H200", "H201", "H202", "H203", "H204", "H205", "H240", "H241"}:
                add(
                    DANGER,
                    "Explosive substance",
                    "Self-reactive or explosive: work behind a blast shield, smallest scale.",
                    [name],
                )
            if comp.is_peroxide_former and c.container_id and c.container.opened_date:
                age = (date.today() - c.container.opened_date).days
                if age > 180:
                    peroxide_old.append(f"{name} ({c.container.barcode}, opened {age} days ago)")
        if c.smiles:
            mol = Chem.MolFromSmiles(c.smiles)
            if mol is not None:
                for gname, patt, lvl, txt in _PATTERNS:
                    hits = len(mol.GetSubstructMatches(patt)) if patt is not None else 0
                    if gname.startswith("nitro") and hits < 2:
                        continue
                    if hits:
                        add(lvl, f"{gname.capitalize()} group", txt, [name])

    if pyrophoric:
        add(
            DANGER,
            "Pyrophoric reagent",
            "Ignites in air: inert atmosphere, syringe/cannula techniques, "
            "a second person present, dry sand at hand.",
            pyrophoric,
        )
    if water_reactive and has_water:
        add(
            DANGER,
            "Water-reactive reagent together with water",
            "Releases flammable gas with water; "
            "quench slowly at low temperature before aqueous work-up.",
            water_reactive,
        )
    elif water_reactive:
        add(
            WARNING,
            "Water-reactive reagent",
            "Dry glassware and solvents; plan a controlled quench.",
            water_reactive,
        )
    if oxidizers and flammable:
        add(
            DANGER,
            "Oxidiser combined with flammable materials",
            "Fire/explosion risk: add the oxidiser "
            "slowly with cooling, never to a hot flammable mixture.",
            oxidizers + flammable,
        )
    if peroxide_old:
        add(
            WARNING,
            "Old peroxide-former bottle",
            "Test for peroxides before use and never distil to dryness.",
            peroxide_old,
        )
    if cmr:
        add(
            WARNING,
            "Carcinogenic, mutagenic or reprotoxic (CMR)",
            "Consider substitution; closed handling in "
            "a fume hood; record exposure as required locally.",
            cmr,
        )
    if toxic:
        add(
            WARNING,
            "Acutely toxic",
            "Fume hood, gloves suitable for the substance, antidote/first aid information at hand.",
            toxic,
        )
    if h_codes.get("H224"):
        add(
            WARNING,
            "Extremely flammable solvent",
            "Flash point below 23 °C: no open flames or hot plates "
            "above the autoignition temperature; ground large containers.",
            sorted(h_codes["H224"]),
        )
    if corrosive:
        add(
            INFO,
            "Corrosive",
            "Face shield and resistant gloves; add acid to water, not the reverse.",
            corrosive,
        )

    temp = (experiment.temperature or "").lower()
    numbers = [float(x) for x in re.findall(r"-?\d+(?:\.\d+)?", temp)]
    if numbers and max(numbers) >= 150:
        add(
            WARNING,
            "High temperature",
            f"{max(numbers):g} °C: check solvent boiling points, pressure "
            "rating of sealed vessels and thermal stability of reagents.",
        )
    if numbers and min(numbers) <= -70:
        add(
            INFO,
            "Cryogenic conditions",
            "Dry ice/acetone or liquid N₂: cryogloves, no closed systems.",
        )
    if "sealed" in temp or "microwave" in temp or "autoclave" in temp:
        add(
            WARNING,
            "Pressurised vessel",
            "Use rated vessels and a blast shield; never exceed the fill volume.",
        )

    if numbers:
        t_max = max(numbers)
        sealed = any(w in temp for w in ("sealed", "microwave", "autoclave", "reflux"))
        volatile, ignitable = [], []
        for c in comps:
            comp = _compound_for(c)
            if comp is None:
                continue
            name = c.name or comp.name
            at_1atm = comp.bp is not None and not comp.bp_pressure_mbar
            if at_1atm and comp.bp < t_max and not sealed:
                volatile.append(f"{name} (bp {comp.bp:g} °C)")
            if comp.flash_point is not None and comp.flash_point < t_max:
                ignitable.append(f"{name} (fp {comp.flash_point:g} °C)")
        if volatile:
            add(
                WARNING,
                "Above the boiling point",
                f"At {t_max:g} °C these boil off: use a reflux condenser or a pressure-rated "
                "sealed vessel, and keep the headspace in mind.",
                volatile,
            )
        if ignitable:
            add(
                INFO,
                "Above the flash point",
                f"At {t_max:g} °C these give flammable vapour: no open flames or hot plates "
                "without a closed system; work in the fume hood.",
                ignitable,
            )

    limiting = next((c for c in comps if c.is_limiting), None)
    scale = (
        (limiting.mmol or 0)
        if limiting
        else max([(c.mmol or 0) for c in comps if c.role == ComponentRole.REACTANT] or [0])
    )
    mass = sum(
        (c.mass_mg or 0) for c in comps if c.role in (ComponentRole.REACTANT, ComponentRole.REAGENT)
    )
    if scale >= 100 or mass >= 100_000:
        add(
            INFO,
            "Scale-up",
            f"Large scale ({scale:.0f} mmol, {mass / 1000:.0f} g of reagents): "
            "review exotherms and addition rates; consider a calorimetry check.",
        )

    order = {DANGER: 0, WARNING: 1, INFO: 2}
    warnings.sort(key=lambda w: order[w["level"]])
    return {
        "warnings": warnings,
        "pictograms": sorted(pictograms),
        "h_statements": sorted(h_codes),
        "ppe": _ppe(pictograms),
        "summary": _summary(warnings),
    }


def _summary(warnings: list[dict]) -> str:
    n_danger = sum(w["level"] == DANGER for w in warnings)
    n_warn = sum(w["level"] == WARNING for w in warnings)
    if n_danger or n_warn:
        parts = []
        if n_danger:
            parts.append(f"{n_danger} serious")
        if n_warn:
            parts.append(f"{n_warn} other")
        return " and ".join(parts) + " warning(s). Read the SDS of every reagent."
    if warnings:
        return "No serious hazards detected; see the notes below and the SDS of every reagent."
    return (
        "No specific hazards detected from the data available: still read the SDS of every reagent."
    )


def _ppe(pics: set[str]) -> list[str]:
    ppe = ["Lab coat", "Safety glasses", "Nitrile gloves"]
    if pics & {"GHS05"}:
        ppe.append("Face shield")
    if pics & {"GHS06", "GHS08"}:
        ppe.append("Fume hood")
    if pics & {"GHS01"}:
        ppe.append("Blast shield")
    if pics & {"GHS02"}:
        ppe.append("No ignition sources")
    return ppe
