"""What a protein sequence tells you: mass, ε280, pI, charge, composition.

ε280 follows Pace et al. (1995): 5500 per Trp, 1490 per Tyr, 125 per cystine (a disulfide, so
two cysteines). pI is found by walking the titration curve. GRAVY is the Kyte–Doolittle mean.
"""

from __future__ import annotations

import re

# average residue masses (Da), i.e. the amino acid minus one water
RESIDUE_MASS = {
    "A": 71.0788,
    "R": 156.1875,
    "N": 114.1038,
    "D": 115.0886,
    "C": 103.1388,
    "E": 129.1155,
    "Q": 128.1307,
    "G": 57.0519,
    "H": 137.1411,
    "I": 113.1594,
    "L": 113.1594,
    "K": 128.1741,
    "M": 131.1926,
    "F": 147.1766,
    "P": 97.1167,
    "S": 87.0782,
    "T": 101.1051,
    "W": 186.2132,
    "Y": 163.1760,
    "V": 99.1326,
    "U": 150.0379,  # selenocysteine
}
WATER = 18.0153

HYDROPATHY = {
    "A": 1.8,
    "R": -4.5,
    "N": -3.5,
    "D": -3.5,
    "C": 2.5,
    "E": -3.5,
    "Q": -3.5,
    "G": -0.4,
    "H": -3.2,
    "I": 4.5,
    "L": 3.8,
    "K": -3.9,
    "M": 1.9,
    "F": 2.8,
    "P": -1.6,
    "S": -0.8,
    "T": -0.7,
    "W": -0.9,
    "Y": -1.3,
    "V": 4.2,
}

NAMES = {
    "A": "Ala",
    "R": "Arg",
    "N": "Asn",
    "D": "Asp",
    "C": "Cys",
    "E": "Glu",
    "Q": "Gln",
    "G": "Gly",
    "H": "His",
    "I": "Ile",
    "L": "Leu",
    "K": "Lys",
    "M": "Met",
    "F": "Phe",
    "P": "Pro",
    "S": "Ser",
    "T": "Thr",
    "W": "Trp",
    "Y": "Tyr",
    "V": "Val",
}

# EMBOSS pKa values
_PK_N, _PK_C = 8.6, 3.6
_PK_SIDE = {"D": 3.9, "E": 4.1, "C": 8.5, "Y": 10.1, "H": 6.5, "K": 10.8, "R": 12.5}
_POSITIVE = set("HKR")

AMINO_ACIDS = set(RESIDUE_MASS)


def clean_protein(seq: str) -> str:
    """Letters only, upper case. Stops (*) and gaps (-) are dropped. Raises on other letters."""
    s = re.sub(r"[\s\d*\-.]", "", seq or "").upper()
    bad = sorted({c for c in s if c not in AMINO_ACIDS | {"X", "B", "Z"}})
    if bad:
        raise ValueError(f"Not an amino-acid sequence: {''.join(bad)}")
    return s


def looks_like_protein(seq: str) -> bool:
    """A sequence that is not mostly A, C, G, T and N is a protein."""
    s = re.sub(r"[^A-Za-z]", "", seq or "").upper()
    if not s:
        return False
    return sum(s.count(b) for b in "ACGTUN") / len(s) < 0.85


def charge_at(seq: str, ph: float) -> float:
    """Net charge of the chain at this pH (one N-terminus and one C-terminus)."""
    counts = {a: seq.count(a) for a in _PK_SIDE}
    charge = 1.0 / (1.0 + 10 ** (ph - _PK_N))  # N-terminus
    charge -= 1.0 / (1.0 + 10 ** (_PK_C - ph))  # C-terminus
    for aa, pk in _PK_SIDE.items():
        n = counts[aa]
        if not n:
            continue
        if aa in _POSITIVE:
            charge += n / (1.0 + 10 ** (ph - pk))
        else:
            charge -= n / (1.0 + 10 ** (pk - ph))
    return charge


def isoelectric_point(seq: str) -> float | None:
    """The pH where the chain carries no net charge (bisection, 0.01 pH)."""
    if not seq:
        return None
    lo, hi = 0.0, 14.0
    for _ in range(60):
        mid = (lo + hi) / 2
        if charge_at(seq, mid) > 0:
            lo = mid
        else:
            hi = mid
    return round((lo + hi) / 2, 2)


def properties(seq: str) -> dict:
    """Mass, ε280, A280 of a 1 mg/mL solution, pI, charge at pH 7 and composition."""
    s = clean_protein(seq)
    if not s:
        return {"length": 0}
    unknown = sum(s.count(c) for c in "XBZ")
    mass = sum(RESIDUE_MASS.get(c, 0.0) for c in s) + WATER
    w, y, c = s.count("W"), s.count("Y"), s.count("C")
    eps_reduced = 5500 * w + 1490 * y
    eps_cystine = eps_reduced + 125 * (c // 2)
    known = [c for c in s if c in HYDROPATHY]
    composition = [
        {
            "aa": aa,
            "name": NAMES[aa],
            "count": s.count(aa),
            "percent": round(100 * s.count(aa) / len(s), 1),
        }
        for aa in sorted(NAMES)
        if s.count(aa)
    ]
    return {
        "length": len(s),
        "unknown_residues": unknown,
        "mass_da": round(mass, 1),
        "mass_kda": round(mass / 1000, 2),
        "extinction_reduced": eps_reduced,
        "extinction_cystine": eps_cystine,
        "a280_1mg_ml": round(eps_cystine / mass, 3) if mass else None,
        "cysteines": c,
        "tryptophans": w,
        "tyrosines": y,
        "pi": isoelectric_point(s),
        "charge_ph7": round(charge_at(s, 7.0), 1),
        "gravy": round(sum(HYDROPATHY[a] for a in known) / len(known), 3) if known else None,
        "acidic": sum(s.count(a) for a in "DE"),
        "basic": sum(s.count(a) for a in "KR"),
        "composition": composition,
        "no_aromatics": eps_cystine == 0,
    }
