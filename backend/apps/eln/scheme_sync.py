# ruff: noqa: E501, B905, S110 - ported from abspace (comments kept as written)
"""Scheme and tables kept together for solvents and conditions.

- A solvent drawn above the arrow (THF, DMF…) becomes a row of the solvents table, not a reactant.
- What is typed under (or over) the arrow in the editor and names a solvent, a temperature or a time goes into the
  solvents and conditions tables ("THF, 80 °C, 12 h"); the rest stays as text of the scheme.
- The other way round the page writes the solvents and conditions of the tables under the arrow by itself.

The solvents are those the lab writes most often (commonSolvents.js on the page), with their structure.
"""

import re
from dataclasses import dataclass, field
from functools import lru_cache

from .chem import canonical_smiles

# (how it is written in the table, other names, SMILES)
COMMON_SOLVENTS: list[tuple[str, tuple[str, ...], str]] = [
    ("DCM", ("Dichloromethane", "CH2Cl2", "Methylene chloride"), "ClCCl"),
    ("Chloroform", ("Trichloromethane", "CHCl3"), "ClC(Cl)Cl"),
    ("DCE", ("1,2-Dichloroethane",), "ClCCCl"),
    ("THF", ("Tetrahydrofuran",), "C1CCOC1"),
    ("2-MeTHF", ("2-Methyltetrahydrofuran", "MeTHF"), "CC1CCCO1"),
    ("Et2O", ("Diethyl ether", "Ether"), "CCOCC"),
    ("MTBE", ("Methyl tert-butyl ether", "TBME"), "COC(C)(C)C"),
    ("1,4-Dioxane", ("Dioxane",), "C1COCCO1"),
    ("Toluene", ("PhMe",), "Cc1ccccc1"),
    ("Benzene", ("PhH", "C6H6"), "c1ccccc1"),
    ("Chlorobenzene", ("PhCl",), "Clc1ccccc1"),
    ("Hexane", ("n-Hexane", "Hexanes"), "CCCCCC"),
    ("Heptane", ("n-Heptane",), "CCCCCCC"),
    ("Pentane", ("n-Pentane",), "CCCCC"),
    ("Cyclohexane", (), "C1CCCCC1"),
    ("EtOAc", ("Ethyl acetate", "AcOEt"), "CCOC(C)=O"),
    ("Acetone", (), "CC(C)=O"),
    ("MeCN", ("Acetonitrile", "CH3CN", "ACN"), "CC#N"),
    ("DMF", ("N,N-Dimethylformamide", "Dimethylformamide"), "CN(C)C=O"),
    ("DMAc", ("N,N-Dimethylacetamide", "DMA", "Dimethylacetamide"), "CC(=O)N(C)C"),
    ("DMSO", ("Dimethyl sulfoxide",), "CS(C)=O"),
    ("NMP", ("N-Methyl-2-pyrrolidone",), "CN1CCCC1=O"),
    ("MeOH", ("Methanol",), "CO"),
    ("EtOH", ("Ethanol",), "CCO"),
    ("iPrOH", ("Isopropanol", "IPA", "i-PrOH", "2-Propanol"), "CC(C)O"),
    ("n-BuOH", ("n-Butanol", "1-Butanol", "BuOH"), "CCCCO"),
    ("t-BuOH", ("tert-Butanol", "tBuOH"), "CC(C)(C)O"),
    ("Water", ("H2O",), "O"),
    ("Acetic acid", ("AcOH", "HOAc"), "CC(=O)O"),
    ("Pyridine", ("Py",), "c1ccncc1"),
    ("TFE", ("2,2,2-Trifluoroethanol", "Trifluoroethanol"), "OCC(F)(F)F"),
    (
        "HFIP",
        ("1,1,1,3,3,3-Hexafluoro-2-propanol", "Hexafluoroisopropanol"),
        "OC(C(F)(F)F)C(F)(F)F",
    ),
    ("Nitromethane", ("MeNO2", "CH3NO2"), "C[N+](=O)[O-]"),
]


def _key(text: str) -> str:
    return re.sub(r"[\s\-_,.]", "", text).casefold()


_BY_NAME = {_key(alias): name for name, aliases, _ in COMMON_SOLVENTS for alias in (name, *aliases)}


def solvent_name(text: str | None) -> str | None:
    """The table name of a common solvent written in any of its names ("Tetrahydrofuran" -> "THF"), or None."""
    return _BY_NAME.get(_key(text)) if text else None


@lru_cache(maxsize=1)
def _by_structure() -> dict[str, str]:
    out = {}
    for name, _, smiles in COMMON_SOLVENTS:
        if canonical := canonical_smiles(smiles):
            out[canonical] = name
    return out


def solvent_of_structure(smiles: str | None) -> str | None:
    """The table name of a common solvent drawn as a structure (canonical SMILES compared), or None."""
    if not smiles:
        return None
    canonical = canonical_smiles(smiles)
    return _by_structure().get(canonical) if canonical else None


def solvent_smiles(name: str | None) -> str | None:
    """The canonical structure of a common solvent from its name, for the scheme (None for another name)."""
    table_name = solvent_name(name)
    if table_name is None:
        return None
    for canonical, other in _by_structure().items():
        if other == table_name:
            return canonical
    return None


_NUM = r"-?\d+(?:[.,]\d+)?"
_TEMP = rf"(?:{_NUM}\s*°?\s*[CK]|{_NUM}\s*°|rt|r\.\s?t\.|room\s+temperature|reflux)"
_TEMPERATURE = re.compile(rf"^{_TEMP}(?:\s*(?:to|→|->|–|-)\s*{_TEMP})?$", re.IGNORECASE)
_DURATION = re.compile(
    rf"^(?:{_NUM}\s*(?:h|hr|hrs|hours?|min|mins|minutes?|d|days?|s|sec|seconds?|w|weeks?)|overnight|o/?n)$",
    re.IGNORECASE,
)
_RATIO = re.compile(r"^(.*?)\s*\(?\s*(\d+(?:[.,]\d+)?(?:\s*:\s*\d+(?:[.,]\d+)?)+)\s*\)?$")


@dataclass
class ArrowText:
    """What an arrow text says: solvents (name, ratio part), a temperature, a time and the rest as written."""

    solvents: list[tuple[str, str | None]] = field(default_factory=list)
    temperature: str | None = None
    duration: str | None = None
    rest: list[str] = field(default_factory=list)


def _solvents_of(token: str) -> list[tuple[str, str | None]] | None:
    """ "THF", "THF/H2O", "THF/H2O (4:1)" -> the solvents with their part of the ratio; None if not only solvents."""
    ratio = None
    match = _RATIO.match(token)
    if match and "/" in match.group(1):
        token, ratio = match.group(1), match.group(2)
    parts = [p.strip() for p in token.split("/")]
    names = [solvent_name(p) for p in parts]
    if not parts or any(n is None for n in names):
        return None
    shares = [r.strip() for r in ratio.split(":")] if ratio else []
    if len(shares) != len(names):
        shares = [None] * len(names)
    return list(zip(names, shares))


def parse_arrow_text(text: str | None) -> ArrowText:
    """Splits the text on semicolons, new lines and commas (not those inside a name: 1,4-Dioxane, N,N-DMF) and
    sorts every piece."""
    out = ArrowText()
    for token in re.split(r"[;\n]+|,(?=\s)|(?<=\W),|,(?=\W)|,$", text or ""):
        token = token.strip()
        if not token:
            continue
        if out.temperature is None and _TEMPERATURE.match(token):
            out.temperature = token
        elif out.duration is None and _DURATION.match(token):
            out.duration = token
        elif (solvents := _solvents_of(token)) is not None:
            out.solvents.extend(solvents)
        else:
            out.rest.append(token)
    return out
