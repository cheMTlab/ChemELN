"""Compound register, journal checklist and the data of the Supporting Information
(docs/project-organizer.md §5)."""

from __future__ import annotations

import re
from collections import Counter

from django.db import transaction

from apps.chemistry.models import Compound
from apps.eln.models import ComponentRole, Experiment, Project, ReactionComponent

from .models import GeneralProcedure, JournalProfile, ProjectCompound, ProjectProfile

ELECTRON = 0.000548579909
ADDUCTS = {
    "M+H": ({"H": 1}, 1),
    "M+Na": ({"Na": 1}, 1),
    "M+K": ({"K": 1}, 1),
    "M+NH4": ({"N": 1, "H": 4}, 1),
    "M": ({}, 1),
    "M-H": ({"H": -1}, -1),
    "M+2H": ({"H": 2}, 2),
}
# Lab Organizer's core set, used when the project has no journal profile
DEFAULT_RULES = {
    "new": {"required": ["nmr_1h", "nmr_13c", "hrms"], "hrms_ppm": 5},
    "known": {"required": ["nmr_1h"]},
}
TECH_LABEL = {
    "nmr_1h": "¹H NMR",
    "nmr_13c": "¹³C NMR",
    "nmr_19f": "¹⁹F NMR",
    "nmr_31p": "³¹P NMR",
    "hrms": "HRMS",
    "ea": "Elemental analysis",
    "ir": "IR",
    "mp": "Melting point",
    "alpha": "Optical rotation",
    "hplc": "Chiral HPLC (ee)",
    "xray": "X-ray (CCDC)",
    "rf": "Rf",
}
# characterisation keys that show a technique was measured
FILLED_BY = {
    "nmr_1h": ["nmr_1h"],
    "nmr_13c": ["nmr_13c"],
    "nmr_19f": ["nmr_19f"],
    "nmr_31p": ["nmr_31p"],
    "hrms": ["hrms_found", "hrms"],
    "ea": ["ea_c", "ea_h", "ea_n"],
    "ir": ["ir"],
    "mp": ["mp"],
    "alpha": ["alpha"],
    "hplc": ["hplc_ee", "hplc_tr"],
    "xray": ["xray_ccdc"],
    "rf": ["rf"],
}
# characterisation key of the linked data file ("file_<technique id>" in the ELN)
FILE_KEY = {
    "nmr_1h": "file_nmr_1h",
    "nmr_13c": "file_nmr_13c",
    "nmr_19f": "file_nmr_19f",
    "nmr_31p": "file_nmr_31p",
    "hrms": "file_hrms",
    "ir": "file_ir",
    "hplc": "file_hplc",
    "xray": "file_xray",
}


# --- formula arithmetic (same numbers as the ELN's frontend) ---------------------------------
def parse_formula(formula: str) -> dict:
    comp: Counter = Counter()
    for el, n in re.findall(r"([A-Z][a-z]?)(\d*)", formula or ""):
        comp[el] += int(n) if n else 1
    return dict(comp)


def _mass(el: str, most_common: bool) -> float:
    from rdkit import Chem

    pt = Chem.GetPeriodicTable()
    return pt.GetMostCommonIsotopeMass(el) if most_common else pt.GetAtomicWeight(el)


def hrms_calc(formula: str, adduct: str = "M+H") -> float | None:
    add, charge = ADDUCTS.get(adduct, ADDUCTS["M+H"])
    comp = Counter(parse_formula(formula))
    if not comp:
        return None
    comp.update(add)
    mass = sum(_mass(el, True) * n for el, n in comp.items() if n)
    return (mass - charge * ELECTRON) / abs(charge)


def ppm(found: float, calcd: float) -> float:
    return (found - calcd) / calcd * 1e6


def mass_percent(formula: str) -> dict:
    comp = parse_formula(formula)
    total = sum(_mass(el, False) * n for el, n in comp.items())
    return {el: _mass(el, False) * n / total * 100 for el, n in comp.items()} if total else {}


def _num(text) -> float | None:
    m = re.search(r"-?\d+(?:\.\d+)?", str(text or ""))
    return float(m.group(0)) if m else None


# --- register --------------------------------------------------------------------------------
def _compound_for(row: ReactionComponent) -> Compound | None:
    if row.compound_id:
        return row.compound
    if not row.smiles:
        return None
    from apps.chemistry.rdkit_utils import analyse

    try:
        key = analyse(row.smiles).inchikey
    except Exception:  # noqa: BLE001 - a structure RDKit cannot read
        return None
    found = Compound.objects.filter(inchikey=key).first()
    if found:
        return found
    c = Compound(name=(row.name or row.smiles)[:255])
    c.set_structure(row.smiles)
    c.save()
    return c


def compound_from_structure(text: str, name: str = "") -> Compound:
    """The compound for a SMILES or molfile: the one already known (same InChIKey), or a new
    one. Raises ValueError when the structure cannot be read."""
    from apps.chemistry.rdkit_utils import analyse

    try:
        info = analyse(text)
    except Exception as e:  # noqa: BLE001 - a structure RDKit cannot read
        raise ValueError("Cannot read this structure.") from e
    found = Compound.objects.filter(inchikey=info.inchikey).first() if info.inchikey else None
    if found:
        return found
    c = Compound(name=(name or info.formula or info.smiles)[:255])
    c.set_structure(text)
    c.save()
    return c


def next_sort_key(project: Project) -> int:
    from django.db.models import Max

    return (project.compounds.aggregate(m=Max("sort_key"))["m"] or 0) + 10


def _next_number(project: Project) -> int:
    numbers = [_num(n) for n in project.compounds.values_list("number", flat=True)]
    return int(max([n for n in numbers if n is not None], default=0)) + 1


def _register_row(project: Project, row: ReactionComponent, nxt: int) -> tuple[bool, bool]:
    """Put one product in the register. Returns (a new compound was added, the row was
    linked)."""
    compound = _compound_for(row)
    if compound is None:
        return False, False
    pc, created = ProjectCompound.objects.get_or_create(
        project=project,
        compound=compound,
        defaults={"number": str(nxt), "sort_key": nxt * 10, "name": row.name or ""},
    )
    if created and "@" in (compound.smiles or ""):
        pc.enantioenriched = True
        pc.save(update_fields=["enantioenriched"])
    if pc.components.filter(pk=row.pk).exists():
        return created, False
    pc.components.add(row)
    pc.experiments.add(row.experiment)
    return created, True


@transaction.atomic
def sync(project: Project) -> dict:
    """Put every product of the project's experiments in the register (once per structure),
    numbering the new ones after the existing numbers."""
    added = linked = 0
    rows = ReactionComponent.objects.filter(
        experiment__project=project, role=ComponentRole.PRODUCT
    ).select_related("compound", "experiment")
    nxt = _next_number(project)
    for row in rows:
        new, link = _register_row(project, row, nxt)
        if new:
            added += 1
            nxt += 1
        linked += link
    return {"added": added, "linked": linked}


def register_product(row: ReactionComponent) -> None:
    """A product of a project's experiment was saved: it joins the register at once (the
    characterisation data are read from it, so the checklist follows the lab book)."""
    if row.role != ComponentRole.PRODUCT or not (row.smiles or row.compound_id):
        return
    project = row.experiment.project
    if project is None:
        return
    with transaction.atomic():
        _register_row(project, row, _next_number(project))


def reorder(project: Project, ids: list[str], renumber: bool = False) -> None:
    """Set the order of the register; with `renumber`, number them 1, 2, 3… in that order."""
    pcs = {str(pc.pk): pc for pc in project.compounds.all()}
    for i, pid in enumerate(ids):
        pc = pcs.get(str(pid))
        if pc is None:
            continue
        pc.sort_key = (i + 1) * 10
        if renumber:
            pc.number = str(i + 1)
        pc.save(update_fields=["sort_key", "number", "updated_at"])


# --- journal checklist -----------------------------------------------------------------------
def rules_for(project: Project) -> tuple[dict, JournalProfile | None]:
    jp = ProjectProfile.for_project(project).journal_profile
    return (jp.rules if jp else DEFAULT_RULES), jp


def _has(c: dict, tech: str) -> bool:
    return any(str(c.get(k) or "").strip() for k in FILLED_BY.get(tech, [tech]))


def check(pc: ProjectCompound, rules: dict) -> dict:
    """What the journal asks for and is missing or wrong, for one compound."""
    row = pc.best_component()
    c = (row.characterization if row else None) or {}
    formula = c.get("hrms_formula") or pc.compound.formula
    part = rules.get("new" if pc.is_new else "known", {}) or {}
    required = list(part.get("required") or [])
    missing, problems, warnings, info = [], [], [], {}
    for t in required:
        if not _has(c, t):
            missing.append(t)
    one_of = part.get("identity_one_of") or []
    if one_of and not any(all(_has(c, t) for t in group) for group in one_of):
        missing.append(" or ".join("+".join(g) for g in one_of))
    appearance = str(c.get("appearance") or "").lower()
    solid = any(w in appearance for w in ("solid", "crystal", "powder", "needles", "prisms"))
    if pc.is_new and part.get("solid_needs_mp") and solid and not _has(c, "mp"):
        missing.append("mp")
    if pc.is_new and pc.enantioenriched:
        if part.get("chiral_needs_alpha") and not _has(c, "alpha"):
            missing.append("alpha")
        if part.get("chiral_needs_ee") and not _has(c, "hplc"):
            missing.append("hplc")
    if not pc.is_new and (rules.get("known") or {}).get("needs_reference") and not pc.reference:
        missing.append("reference")
    for t in part.get("spectra_copies") or []:
        if _has(c, t) and not c.get(FILE_KEY.get(t, "")):
            problems.append(f"{TECH_LABEL.get(t, t)}: no spectrum file linked")
    # HRMS within tolerance
    found = _num(c.get("hrms_found"))
    if found is not None and formula:
        calcd = hrms_calc(formula, c.get("hrms_adduct") or "M+H")
        if calcd:
            err = ppm(found, calcd)
            info["hrms_ppm"] = round(err, 1)
            info["hrms_delta_mz"] = round(found - calcd, 4)
            # a journal states either ppm (Org. Lett., Angew.) or m/z units (JOC, OBC: 0.003)
            mz_limit = part.get("hrms_mz")
            if mz_limit:
                if abs(found - calcd) > mz_limit:
                    problems.append(f"HRMS off by {found - calcd:+.4f} m/z (limit {mz_limit} m/z)")
            else:
                limit = part.get("hrms_ppm") or 5
                if abs(err) > limit:
                    problems.append(f"HRMS error {err:+.1f} ppm (limit {limit} ppm)")
    # elemental analysis within tolerance
    if formula and _has(c, "ea"):
        pct = mass_percent(formula)
        limit = part.get("ea_percent") or 0.4
        devs = {}
        for el in ("C", "H", "N", "S"):
            v = _num(c.get(f"ea_{el.lower()}"))
            if v is not None and el in pct:
                devs[el] = round(v - pct[el], 2)
                if abs(v - pct[el]) > limit:
                    problems.append(f"EA {el}: {v:.2f} vs {pct[el]:.2f} (limit ±{limit}%)")
        info["ea_dev"] = devs
    # ¹H integrations and ¹³C signals against the formula
    comp = parse_formula(formula) if formula else {}
    if c.get("nmr_1h") and comp.get("H"):
        n = sum(float(x) for x in re.findall(r"(\d+(?:\.\d+)?)\s*H\b", c["nmr_1h"]))
        if n and abs(n - comp["H"]) > 0.5:
            warnings.append(f"¹H integrations add up to {n:g}, the formula has {comp['H']} H")
    if c.get("nmr_13c") and comp.get("C"):
        body = re.sub(r"^[^δ]*δ", "", c["nmr_13c"])
        n = 0
        for piece in re.split(r"[,;]", body):
            if re.search(r"\d+\.\d", piece):
                m = re.search(r"\((\d+)\s*C\)", piece)
                n += int(m.group(1)) if m else 1
        if n and n < comp["C"]:
            warnings.append(f"{n} ¹³C signals for {comp['C']} C: symmetry or overlap? Mark (2C).")
    total = len(required) + (1 if one_of else 0)
    done = total - len([m for m in missing if m in required or " or " in m])
    return {
        "missing": missing,
        "missing_labels": [TECH_LABEL.get(m, m) for m in missing],
        "problems": problems,
        "warnings": warnings,
        "ok": not missing and not problems,
        "ready_percent": round(100 * done / total) if total else 100,
        **info,
    }


def checklist(project: Project) -> dict:
    rules, jp = rules_for(project)
    rows = []
    for pc in project.compounds.select_related("compound", "primary").prefetch_related(
        "components"
    ):
        rows.append({"compound": pc, "check": check(pc, rules)})
    ready = sum(r["check"]["ready_percent"] for r in rows) / len(rows) if rows else 0
    return {"profile": jp, "rows": rows, "ready_percent": round(ready)}


# --- Supporting Information ------------------------------------------------------------------
def _scale(exp: Experiment) -> float | None:
    lim = exp.components.filter(is_limiting=True).first()
    return lim.mmol if lim else None


def _spectra(pc: ProjectCompound, c: dict) -> list[dict]:
    from apps.eln.models import Attachment

    out = []
    for tech, key in FILE_KEY.items():
        aid = c.get(key)
        if not aid:
            continue
        att = Attachment.objects.filter(pk=aid).first()
        if att is None:
            continue
        out.append(
            {
                "technique": tech,
                "label": TECH_LABEL[tech],
                "attachment": att.pk,
                "name": att.name,
                "url": att.file.url if att.file else "",
            }
        )
    return out


def si_data(project: Project) -> dict:
    """Everything the SI compiler needs, in compound-number order."""
    rules, jp = rules_for(project)
    profile = ProjectProfile.for_project(project)
    compounds = []
    nmr: Counter = Counter()
    solvents: Counter = Counter()
    for pc in project.compounds.select_related(
        "compound", "primary__experiment", "procedure"
    ).prefetch_related("components__experiment"):
        row = pc.best_component()
        c = (row.characterization if row else None) or {}
        for k, v in c.items():
            m = re.match(r"nmr_(\w+?)_freq$", k)
            if m and v:
                nmr[(m.group(1), str(v))] += 1
            if k.endswith("_solvent") and k.startswith("nmr_") and v:
                solvents[str(v)] += 1
        exp = row.experiment if row else None
        compounds.append(
            {
                "id": pc.pk,
                "number": pc.number,
                "name": pc.display_name,
                "smiles": pc.compound.smiles,
                "formula": pc.compound.formula,
                "role": pc.role,
                "is_new": pc.is_new,
                "reference": pc.reference,
                "procedure": pc.procedure.label if pc.procedure else "",
                "experiment_code": exp.code if exp else "",
                "scale_mmol": _scale(exp) if exp else None,
                "product": {
                    "name": pc.display_name,
                    "actual_mass_mg": row.actual_mass_mg if row else None,
                    "mw": (row.mw if row else None) or pc.compound.mw,
                    "product_purity": row.product_purity if row else None,
                    "yield_percent": row.yield_percent if row else None,
                },
                "characterization": c,
                "spectra": _spectra(pc, c),
                "check": check(pc, rules),
            }
        )
    procedures = [
        {
            "label": gp.label,
            "title": gp.title,
            "experiment_code": gp.experiment.code,
            "text": gp.text or gp.experiment.procedure,
            "compounds": [x.number for x in gp.compounds.all()],
        }
        for gp in GeneralProcedure.objects.filter(project=project).select_related("experiment")
    ]
    nuclei = {}
    for (nucleus, freq), _n in nmr.most_common():
        nuclei.setdefault(nucleus, []).append(freq)
    return {
        "project": project.name,
        "manuscript_title": profile.manuscript_title,
        "journal": jp.name if jp else "",
        "general": {
            "text": profile.si_general,
            "nmr": [{"nucleus": k, "frequencies": v} for k, v in nuclei.items()],
            "solvents": [s for s, _ in solvents.most_common()],
        },
        "procedures": procedures,
        "compounds": compounds,
        "missing": [
            {
                "number": x["number"],
                "name": x["name"],
                "missing": x["check"]["missing_labels"],
                "problems": x["check"]["problems"],
            }
            for x in compounds
            if not x["check"]["ok"]
        ],
    }
