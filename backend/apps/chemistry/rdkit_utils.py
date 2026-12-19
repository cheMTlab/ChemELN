"""Thin wrapper around RDKit: parsing, canonicalisation, properties, fingerprints, depiction."""

from dataclasses import dataclass

from rdkit import Chem, DataStructs, RDLogger
from rdkit.Chem import Descriptors, rdFingerprintGenerator, rdMolDescriptors
from rdkit.Chem.Draw import rdMolDraw2D

RDLogger.DisableLog("rdApp.*")

_morgan = rdFingerprintGenerator.GetMorganGenerator(radius=2, fpSize=2048)


class InvalidStructure(ValueError):
    pass


def unwrap(text: str) -> str:
    """Undo transport quirks of editors and clipboards before parsing.

    * Ketcher's Indigo service can hand back a JSON-encoded string (quotes and escaped
      newlines instead of real ones).
    * Windows clipboards bring CRLF line endings.
    """
    import json

    t = text or ""
    s = t.strip()
    if len(s) > 1 and s[0] == '"' and s[-1] == '"':
        try:
            decoded = json.loads(s)
            if isinstance(decoded, str):
                t = decoded
        except ValueError:
            pass
    elif "\\n" in s and "\n" not in s and ("M  END" in s or "$RXN" in s):
        t = s.replace("\\n", "\n")
    return t.replace("\r\n", "\n").replace("\r", "\n")


def _is_molblock(text: str) -> bool:
    return "M  END" in text or "V2000" in text or "V3000" in text


def _metal_complex(text: str) -> Chem.Mol | None:
    """A structure with a transition metal, read as a complex: bonds to the metal classified
    (dative/covalent), loose ligands of a PubChem record bonded back (see metals, reconnect)."""
    from . import metals

    probe = metals.parse_unsanitised(text or "")
    if probe is None or not probe.GetNumAtoms() or not metals.has_metals(probe):
        return None
    if not metals.has_metal_bonds(probe):
        from .reconnect import needs_reconnect

        if not needs_reconnect(probe):
            return None
    try:
        return metals.prepare(probe).mol
    except ValueError:
        return None  # RDKit's own reading (and its error message) then


def mol_from_input(text: str) -> Chem.Mol:
    """Parse SMILES or an MDL molfile. Raises InvalidStructure.

    Molfiles are never stripped: their 3 header lines are positional and the first one is often
    empty. If a client trimmed that empty line away, we retry with it restored.
    """
    text = unwrap(text)
    metal = _metal_complex(text)
    if metal is not None:
        return metal
    if _is_molblock(text or ""):
        mol = Chem.MolFromMolBlock(text) or Chem.MolFromMolBlock("\n" + text.lstrip("\r\n"))
    else:
        text = (text or "").strip()
        if not text:
            raise InvalidStructure("Empty structure")
        mol = Chem.MolFromSmiles(text)
    if mol is None or mol.GetNumAtoms() == 0:
        raise InvalidStructure("Could not read the structure")
    return mol


def query_mol(text: str) -> Chem.Mol:
    """A substructure query: molfile, SMILES, or SMARTS."""
    if _is_molblock(text or ""):
        return mol_from_input(text)
    text = (text or "").strip()
    mol = Chem.MolFromSmiles(text) or Chem.MolFromSmarts(text)
    if mol is None or mol.GetNumAtoms() == 0:
        raise InvalidStructure("Could not read the query structure")
    return mol


@dataclass(frozen=True)
class StructureInfo:
    smiles: str
    inchi: str
    inchikey: str
    formula: str
    mw: float
    exact_mass: float
    molfile: str


def analyse(text: str) -> StructureInfo:
    mol = mol_from_input(text)
    from . import metals

    inchi = metals.inchi(mol)
    return StructureInfo(
        smiles=Chem.MolToSmiles(mol),
        inchi=inchi,
        inchikey=Chem.InchiToInchiKey(inchi) if inchi else "",
        formula=rdMolDescriptors.CalcMolFormula(mol),
        mw=round(Descriptors.MolWt(mol), 4),
        exact_mass=round(Descriptors.ExactMolWt(mol), 6),
        molfile=(text if _is_molblock(text) and not _has_dative(mol) else Chem.MolToMolBlock(mol)),
    )


def _has_dative(mol: Chem.Mol) -> bool:
    return any(b.GetBondType() == Chem.BondType.DATIVE for b in mol.GetBonds())


def has_substructure(smiles: str, query: Chem.Mol) -> bool:
    mol = Chem.MolFromSmiles(smiles) if smiles else None
    return bool(mol and mol.HasSubstructMatch(query))


def fingerprint(mol: Chem.Mol):
    return _morgan.GetFingerprint(mol)


def tanimoto(smiles: str, query_fp) -> float:
    mol = Chem.MolFromSmiles(smiles) if smiles else None
    if mol is None:
        return 0.0
    return DataStructs.TanimotoSimilarity(fingerprint(mol), query_fp)


# a compound that only contains the query never scores as "same compound" (100 %)
COVERAGE_CAP = 0.95


def similarity(smiles: str, query: Chem.Mol, query_fp=None) -> float:
    """Tanimoto (Morgan, radius 2), raised to the share of the compound's heavy atoms the
    query covers when the compound contains the query (see search.similarity_scores)."""
    mol = Chem.MolFromSmiles(smiles) if smiles else None
    if mol is None:
        return 0.0
    score = DataStructs.TanimotoSimilarity(fingerprint(mol), query_fp or fingerprint(query))
    n = mol.GetNumHeavyAtoms()
    if n and query.GetNumHeavyAtoms() <= n and mol.HasSubstructMatch(query):
        score = max(score, min(COVERAGE_CAP, query.GetNumHeavyAtoms() / n))
    return score


def to_svg_fixed(smiles: str, bond_length: float = 26) -> tuple[str, int, int]:
    """SVG with a fixed bond length, sized to the molecule, so a scheme looks uniform."""
    import re

    mol = mol_from_input(smiles)
    drawer = rdMolDraw2D.MolDraw2DSVG(-1, -1)
    opts = drawer.drawOptions()
    opts.fixedBondLength = bond_length
    opts.padding = 0.06
    opts.clearBackground = False
    opts.addStereoAnnotation = True
    opts.bondLineWidth = 1.6
    opts.minFontSize = 11
    rdMolDraw2D.PrepareAndDrawMolecule(drawer, mol)
    drawer.FinishDrawing()
    svg = drawer.GetDrawingText()
    m = re.search(r"width='(\d+)px' height='(\d+)px'", svg)
    w, h = (int(m.group(1)), int(m.group(2))) if m else (200, 120)
    return svg, w, h


def to_svg(text: str, width: int = 300, height: int = 200) -> str:
    mol = mol_from_input(text)
    drawer = rdMolDraw2D.MolDraw2DSVG(width, height)
    opts = drawer.drawOptions()
    opts.clearBackground = False
    opts.addStereoAnnotation = True
    rdMolDraw2D.PrepareAndDrawMolecule(drawer, mol)
    drawer.FinishDrawing()
    return drawer.GetDrawingText()
