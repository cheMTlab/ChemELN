"""One species made of several parts: a salt, a protonated product with its counter-anion, a
solvate, a metal complex with its counter-ions.

`describe_species` gives the whole species one name-like display, one formula, one molar mass
and the charge balance, and lists its parts (identical parts counted once, with how many):

    [C6H8N]+ Cl−                        anilinium chloride
    [C30H24N6Ru]2+ 2 Cl−                [Ru(bpy)3]Cl2
    [C8H12CuN4]+ [PF6]−                 [Cu(MeCN)4]PF6
    CuSO4 · 5 H2O                       a hydrate

Cations come first, then anions, then neutral parts (solvent of crystallisation) after "·".
When the charges do not add up to zero the species is still described, with a warning.
"""

from __future__ import annotations

from collections import OrderedDict

from rdkit import Chem
from rdkit.Chem import Descriptors, rdMolDescriptors

from . import metals
from .rdkit_utils import InvalidStructure, unwrap

MINUS = "−"


def _sign(q: int) -> str:
    if q == 0:
        return ""
    n = "" if abs(q) == 1 else str(abs(q))
    return f"{n}+" if q > 0 else f"{n}{MINUS}"


def _formula(m: Chem.Mol) -> str:
    """Hill formula without the charge suffix RDKit adds."""
    f = rdMolDescriptors.CalcMolFormula(m)
    return f.rstrip("+-0123456789") if Chem.GetFormalCharge(m) else f


def _mol(text: str) -> Chem.Mol:
    t = unwrap(text or "").strip()
    if not t:
        raise InvalidStructure("Empty structure")
    probe = metals.parse_unsanitised(t)
    if probe is not None and metals.has_metals(probe):
        try:
            return metals.prepare(probe).mol
        except ValueError:
            pass
    m = Chem.MolFromMolBlock(t) if "M  END" in t else Chem.MolFromSmiles(t)
    if m is None:
        raise InvalidStructure("Could not read the structure")
    return m


def describe_species(text: str) -> dict:
    """Display, formula, molar mass, charge balance and parts of a (possibly multi-part) species."""
    mol = _mol(text)
    parts: OrderedDict[str, dict] = OrderedDict()
    for frag in Chem.GetMolFrags(mol, asMols=True, sanitizeFrags=False):
        try:
            frag.UpdatePropertyCache(strict=False)
        except Exception:  # noqa: BLE001, S110
            pass
        smi = Chem.MolToSmiles(frag)
        if smi in parts:
            parts[smi]["count"] += 1
            continue
        q = Chem.GetFormalCharge(frag)
        parts[smi] = {
            "smiles": smi,
            "formula": _formula(frag),
            "charge": q,
            "count": 1,
            "mw": round(Descriptors.MolWt(frag), 4),
        }
    items = list(parts.values())
    cations = [p for p in items if p["charge"] > 0]
    anions = [p for p in items if p["charge"] < 0]
    neutral = [p for p in items if p["charge"] == 0]

    def label(p: dict) -> str:
        f = p["formula"]
        body = f if (p["charge"] and len(f) <= 2 and not any(c.isdigit() for c in f)) else f"[{f}]"
        if not p["charge"]:
            body = f
        text = f"{body}{_sign(p['charge'])}"
        return f"{p['count']} {text}" if p["count"] > 1 else text

    ionic = [label(p) for p in cations + anions]
    if ionic:
        display = " ".join(ionic)
        if neutral:
            display += " · " + " · ".join(label(p) for p in neutral)
    else:
        display = " · ".join(label(p) for p in neutral)
    positive = sum(p["charge"] * p["count"] for p in cations)
    negative = sum(p["charge"] * p["count"] for p in anions)
    total = positive + negative
    warning = ""
    if total and len(items) > 1:
        warning = (
            f"The charges do not balance: {_sign(positive) or '0'} and "
            f"{_sign(negative) or '0'} (net {_sign(total)}). Add the counter-ion, or check the charges."  # noqa: E501
        )
    elif total:
        warning = (
            f"This species has a net charge of {_sign(total)}: add its counter-ion if it is a salt."
        )
    return {
        "smiles": Chem.MolToSmiles(mol),
        "display": display,
        "formula": rdMolDescriptors.CalcMolFormula(mol),
        "mw": round(Descriptors.MolWt(mol), 4),
        "charge": total,
        "balanced": total == 0,
        "warning": warning,
        "parts": items,
        "is_salt": bool(cations and anions),
    }
