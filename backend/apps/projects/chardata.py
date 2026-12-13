"""From the lab book to the characterisation register (docs/project-organizer.md §5).

When a data file is attached to an experiment of a project, CheMTlab works out which
technique it is (from the file itself for NMR: JCAMP-DX headers or a Bruker folder; otherwise
from its name and kind) and links it to the product it belongs to, with the spectrometer
frequency and solvent of an NMR spectrum. When a product's characterisation is filled in,
the open characterisation requests for those techniques close. Nothing already written is
overwritten, and signed experiments are never touched.
"""

from __future__ import annotations

import io
import logging
import re
import zipfile

from apps.eln.models import ComponentRole, ReactionComponent

from .compounds import FILE_KEY, FILLED_BY, TECH_LABEL
from .models import CharacterisationRequest, CharRequestStatus, ProjectCompound

log = logging.getLogger(__name__)

HEAD_BYTES = 64 * 1024  # a JCAMP-DX header is at the top of the file
MAX_ZIP = 200 * 1024 * 1024
OPEN = [CharRequestStatus.OPEN, CharRequestStatus.IN_PROGRESS, CharRequestStatus.FILE_RECEIVED]
SOLVENTS = {
    "cdcl3": "CDCl3",
    "chloroform-d": "CDCl3",
    "dmso": "DMSO-d6",
    "dmso-d6": "DMSO-d6",
    "cd3od": "CD3OD",
    "meod": "CD3OD",
    "methanol-d4": "CD3OD",
    "cd2cl2": "CD2Cl2",
    "c6d6": "C6D6",
    "benzene-d6": "C6D6",
    "acetone": "acetone-d6",
    "acetone-d6": "acetone-d6",
    "cd3cn": "CD3CN",
    "acetonitrile-d3": "CD3CN",
    "d2o": "D2O",
    "thf": "THF-d8",
    "thf-d8": "THF-d8",
    "tol": "toluene-d8",
    "toluene-d8": "toluene-d8",
    "tfa": "TFA-d",
}
NUCLEUS = re.compile(r"\^?\s*(\d{1,2})\s*([A-Za-z]{1,2})")


# --- what a file is ----------------------------------------------------------------------------
def _nucleus_key(text: str) -> str:
    """'^1H', '<13C>', '1H' → 'nmr_1h' (only nuclei the lab book has)."""
    m = NUCLEUS.search(text or "")
    if not m:
        return ""
    key = f"nmr_{m.group(1)}{m.group(2).lower()}"
    return key if key in FILE_KEY else ""


def _solvent(text: str) -> str:
    t = (text or "").strip().strip("<>").strip().lower()
    return SOLVENTS.get(t, (text or "").strip().strip("<>").strip())


def _params(text: str) -> dict:
    out = {}
    for m in re.finditer(r"^##\$?\.?([A-Za-z0-9 _]+?)\s*=\s*(.*)$", text, re.M):
        out[re.sub(r"[ _-]", "", m.group(1)).upper()] = m.group(2).strip()
    return out


def _from_jcamp(head: str) -> dict:
    p = _params(head)
    kind = (p.get("DATATYPE") or "").upper()
    nucleus = _nucleus_key(p.get("OBSERVENUCLEUS", ""))
    if not nucleus and "NMR" not in kind:
        return {}
    freq = p.get("OBSERVEFREQUENCY") or p.get("SFO1") or p.get("BF1") or ""
    return {
        "technique": nucleus,
        "frequency": freq,
        "solvent": _solvent(p.get("SOLVENTNAME") or p.get("SOLVENT") or ""),
    }


def _from_bruker(data: bytes) -> dict:
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        return {}
    acqus = sorted((n for n in z.namelist() if re.search(r"(^|/)acqus$", n)), key=len)
    if not acqus:
        return {}
    p = _params(z.read(acqus[0]).decode("latin-1"))
    return {
        "technique": _nucleus_key(p.get("NUC1", "")),
        "frequency": p.get("SFO1") or p.get("BF1") or "",
        "solvent": _solvent(p.get("SOLVENT", "")),
    }


def _read(att, limit: int | None) -> bytes:
    if not att.file:
        return b""
    att.file.open("rb")
    try:
        return att.file.read(limit) if limit else att.file.read()
    finally:
        att.file.close()


def _technique_from_name(name: str, kind: str) -> str:
    from .integration import match_file

    for tech in FILE_KEY:
        if match_file(TECH_LABEL[tech], name, kind) == "yes":
            return tech
    return ""


def describe(att) -> dict:
    """{technique, frequency, solvent} of an attached data file ('' when unknown)."""
    name = att.name or ""
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    found: dict = {}
    try:
        if ext in ("jdx", "dx", "jcamp", "jcm"):
            found = _from_jcamp(_read(att, HEAD_BYTES).decode("latin-1"))
        elif ext == "zip" and (att.size or 0) <= MAX_ZIP:
            found = _from_bruker(_read(att, None))
        elif ext == "mzml":
            found = {"technique": "hrms"}
    except Exception:  # noqa: BLE001 - an unreadable file is just not described
        log.info("could not read %s", name, exc_info=True)
    if not found.get("technique"):
        found["technique"] = _technique_from_name(name, att.kind)
    return {"technique": "", "frequency": "", "solvent": "", **found}


# --- which product it belongs to ---------------------------------------------------------------
def _tokens(text: str) -> set[str]:
    return {t for t in re.split(r"[^a-z0-9]+", (text or "").lower()) if t}


def product_for(att, technique: str) -> ReactionComponent | None:
    """The product the file is about: the only product; or the one an open request for this
    technique points at; or the one whose compound number or name is in the file name."""
    products = list(
        ReactionComponent.objects.filter(
            experiment_id=att.experiment_id, role=ComponentRole.PRODUCT
        ).order_by("position", "created_at")
    )
    if len(products) == 1:
        return products[0]
    if not products:
        return None
    ids = {p.pk for p in products}
    from .integration import technique_key

    for req in CharacterisationRequest.objects.filter(
        experiment_id=att.experiment_id, status__in=OPEN, project_compound__isnull=False
    ):
        if technique_key(req.technique) != technique:
            continue
        row = req.project_compound.components.filter(pk__in=ids).first()
        if row is not None:
            return row
    tokens = _tokens(att.name)
    for pc in ProjectCompound.objects.filter(components__in=ids).distinct():
        if pc.number and pc.number.lower() in tokens:
            return pc.components.filter(pk__in=ids).first()
    named = [p for p in products if p.name and _tokens(p.name) and _tokens(p.name) <= tokens]
    return named[0] if len(named) == 1 else None


# --- filling in --------------------------------------------------------------------------------
def _mhz(text: str) -> str:
    m = re.search(r"\d+(?:\.\d+)?", str(text or ""))
    return str(round(float(m.group(0)))) if m else ""


def fill_from_file(att) -> str:
    """Link an attached data file to its product's characterisation. Returns the technique
    filled in ('' when nothing was done)."""
    from apps.eln.models import Experiment

    exp = Experiment.objects.filter(pk=att.experiment_id).first()  # as it is now, not as cached
    if exp is None or exp.is_locked:
        return ""
    info = describe(att)
    tech = info["technique"]
    key = FILE_KEY.get(tech)
    if not key:
        return ""
    row = product_for(att, tech)
    if row is None:
        return ""
    c = dict(row.characterization or {})
    if c.get(key):
        return ""  # someone already chose a file: keep it
    c[key] = str(att.pk)
    if tech.startswith("nmr_"):
        if (mhz := _mhz(info["frequency"])) and not c.get(f"{tech}_freq"):
            c[f"{tech}_freq"] = mhz
        if info["solvent"] and not c.get(f"{tech}_solvent"):
            c[f"{tech}_solvent"] = info["solvent"]
    row.characterization = c
    row.save(update_fields=["characterization", "updated_at"])
    return tech


def _filled(c: dict, tech: str) -> bool:
    keys = FILLED_BY.get(tech, [tech]) + ([FILE_KEY[tech]] if tech in FILE_KEY else [])
    return any(str(c.get(k) or "").strip() for k in keys)


def _same_structure(a: str, b: str) -> bool:
    """True also when either is missing or unreadable: then the experiment decides."""
    if not (a and b):
        return True
    from apps.chemistry.rdkit_utils import analyse

    try:
        return analyse(a).inchikey == analyse(b).inchikey
    except Exception:  # noqa: BLE001 - unreadable structure
        return True


def requests_answered(row: ReactionComponent) -> int:
    """Close the open characterisation requests that the product's data now answer."""
    from .integration import close_request, technique_key

    c = row.characterization or {}
    if not c:
        return 0
    pcs = ProjectCompound.objects.filter(components=row).values_list("pk", flat=True)
    reqs = CharacterisationRequest.objects.filter(status__in=OPEN).filter(
        project_compound__in=list(pcs)
    ) | CharacterisationRequest.objects.filter(
        status__in=OPEN, experiment_id=row.experiment_id, project_compound__isnull=True
    )
    closed = 0
    for req in reqs.distinct():
        if req.project_compound_id is None and not _same_structure(req.smiles, row.smiles):
            continue
        tech = technique_key(req.technique)
        if tech in FILLED_BY and _filled(c, tech):
            att = None
            if (aid := c.get(FILE_KEY.get(tech, ""))) and req.attachment_id is None:
                from apps.eln.models import Attachment

                att = Attachment.objects.filter(pk=aid).first()
            close_request(req, att)
            closed += 1
    return closed
