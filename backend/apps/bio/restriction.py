"""Restriction enzymes: where they cut a sequence, and the fragments that come out.

Each enzyme is (recognition site, cut on the top strand, cut on the bottom strand), both cuts
counted from the start of the site. EcoRI G^AATTC is (1, 5): a 4-nucleotide 5' overhang.
PstI CTGCA^G is (5, 1): a 3' overhang. SmaI CCC^GGG is (3, 3): blunt. Type IIS enzymes such as
BsaI cut outside their site, so their numbers are larger than the site itself.
"""

from __future__ import annotations

import re

from .sequence import reverse_complement

# name: (site, cut top, cut bottom). Sites use IUPAC letters.
ENZYMES: dict[str, tuple[str, int, int]] = {
    "AatII": ("GACGTC", 5, 1),
    "AflII": ("CTTAAG", 1, 5),
    "AgeI": ("ACCGGT", 1, 5),
    "AluI": ("AGCT", 2, 2),
    "ApaI": ("GGGCCC", 5, 1),
    "AscI": ("GGCGCGCC", 2, 6),
    "AvrII": ("CCTAGG", 1, 5),
    "BamHI": ("GGATCC", 1, 5),
    "BbsI": ("GAAGAC", 8, 12),
    "BclI": ("TGATCA", 1, 5),
    "BglII": ("AGATCT", 1, 5),
    "BsaI": ("GGTCTC", 7, 11),
    "BsmBI": ("CGTCTC", 7, 11),
    "BspEI": ("TCCGGA", 1, 5),
    "BsrGI": ("TGTACA", 1, 5),
    "BstBI": ("TTCGAA", 2, 4),
    "ClaI": ("ATCGAT", 2, 4),
    "DpnI": ("GATC", 2, 2),
    "DraI": ("TTTAAA", 3, 3),
    "EagI": ("CGGCCG", 1, 5),
    "EcoRI": ("GAATTC", 1, 5),
    "EcoRV": ("GATATC", 3, 3),
    "FseI": ("GGCCGGCC", 6, 2),
    "HaeIII": ("GGCC", 2, 2),
    "HincII": ("GTYRAC", 3, 3),
    "HindIII": ("AAGCTT", 1, 5),
    "HinfI": ("GANTC", 1, 4),
    "HpaI": ("GTTAAC", 3, 3),
    "HpaII": ("CCGG", 1, 3),
    "KasI": ("GGCGCC", 1, 5),
    "KpnI": ("GGTACC", 5, 1),
    "MfeI": ("CAATTG", 1, 5),
    "MluI": ("ACGCGT", 1, 5),
    "MscI": ("TGGCCA", 3, 3),
    "MspI": ("CCGG", 1, 3),
    "NarI": ("GGCGCC", 2, 4),
    "NcoI": ("CCATGG", 1, 5),
    "NdeI": ("CATATG", 2, 4),
    "NheI": ("GCTAGC", 1, 5),
    "NotI": ("GCGGCCGC", 2, 6),
    "NruI": ("TCGCGA", 3, 3),
    "NsiI": ("ATGCAT", 5, 1),
    "PacI": ("TTAATTAA", 5, 3),
    "PmeI": ("GTTTAAAC", 4, 4),
    "PmlI": ("CACGTG", 3, 3),
    "PstI": ("CTGCAG", 5, 1),
    "PvuI": ("CGATCG", 4, 2),
    "PvuII": ("CAGCTG", 3, 3),
    "RsaI": ("GTAC", 2, 2),
    "SacI": ("GAGCTC", 5, 1),
    "SacII": ("CCGCGG", 4, 2),
    "SalI": ("GTCGAC", 1, 5),
    "SapI": ("GCTCTTC", 8, 11),
    "Sau3AI": ("GATC", 0, 4),
    "SbfI": ("CCTGCAGG", 6, 2),
    "ScaI": ("AGTACT", 3, 3),
    "SfoI": ("GGCGCC", 3, 3),
    "SmaI": ("CCCGGG", 3, 3),
    "SnaBI": ("TACGTA", 3, 3),
    "SpeI": ("ACTAGT", 1, 5),
    "SphI": ("GCATGC", 5, 1),
    "StuI": ("AGGCCT", 3, 3),
    "SwaI": ("ATTTAAAT", 4, 4),
    "TaqI": ("TCGA", 1, 3),
    "XbaI": ("TCTAGA", 1, 5),
    "XhoI": ("CTCGAG", 1, 5),
    "XmaI": ("CCCGGG", 1, 5),
}

# the ones a cloning lab reaches for first (the default list in the UI)
COMMON = [
    "EcoRI",
    "BamHI",
    "HindIII",
    "XhoI",
    "SalI",
    "NotI",
    "XbaI",
    "SpeI",
    "NdeI",
    "NcoI",
    "KpnI",
    "SacI",
    "PstI",
    "SphI",
    "SmaI",
    "BglII",
    "EcoRV",
    "NheI",
    "PvuII",
    "AgeI",
    "MluI",
    "ApaI",
    "ClaI",
    "BsaI",
    "BbsI",
    "BsmBI",
]

_IUPAC = {
    "A": "A",
    "C": "C",
    "G": "G",
    "T": "T",
    "R": "[AG]",
    "Y": "[CT]",
    "S": "[GC]",
    "W": "[AT]",
    "K": "[GT]",
    "M": "[AC]",
    "B": "[CGT]",
    "D": "[AGT]",
    "H": "[ACT]",
    "V": "[ACG]",
    "N": ".",
}


def _pattern(site: str) -> str:
    return "".join(_IUPAC[c] for c in site)


def is_palindromic(site: str) -> bool:
    return reverse_complement(site) == site


def overhang(name: str) -> str:
    """blunt, or the length and kind of the sticky end."""
    _, top, bottom = ENZYMES[name]
    n = bottom - top
    if n == 0:
        return "blunt"
    return f"{abs(n)} nt {'5′' if n > 0 else '3′'} overhang"


def sites(seq: str, names: list[str], circular: bool = False) -> list[dict]:
    """Every cut of these enzymes in the sequence, in order along it (1-based positions).

    On a circular sequence, sites that run across the join are found too.
    """
    seq = seq.upper()
    n = len(seq)
    if not n:
        return []
    found: list[dict] = []
    for name in names:
        site, top, bottom = ENZYMES.get(name, (None, 0, 0))
        if site is None:
            continue
        search = seq + seq[: len(site) - 1] if circular and n > len(site) else seq
        strands = [1] if is_palindromic(site) else [1, -1]
        for strand in strands:
            pat = _pattern(site if strand == 1 else reverse_complement(site))
            for m in re.finditer(f"(?={pat})", search):
                start = m.start()
                if start >= n:
                    continue
                # the cut on the top strand: `top` bases into the site, mirrored for a site
                # read on the bottom strand (where the enzyme's own "bottom" cut is the top one)
                cut = start + top if strand == 1 else start + len(site) - bottom
                if not circular and not 0 <= cut <= n:
                    continue
                found.append(
                    {
                        "enzyme": name,
                        "start": start + 1,
                        "strand": strand,
                        "cut": cut % n if circular else cut,
                        "overhang": overhang(name),
                    }
                )
    found.sort(key=lambda d: (d["cut"], d["enzyme"]))
    return found


def summary(seq: str, names: list[str], circular: bool = False) -> list[dict]:
    """Per enzyme: how many times it cuts and where. Single cutters first: they open a plasmid."""
    all_sites = sites(seq, names, circular)
    per: dict[str, list[int]] = {}
    for s in all_sites:
        per.setdefault(s["enzyme"], []).append(s["cut"])
    out = [
        {
            "enzyme": name,
            "site": ENZYMES[name][0],
            "cuts": len(per.get(name, [])),
            "positions": sorted(per.get(name, [])),
            "overhang": overhang(name),
            "type_iis": ENZYMES[name][1] > len(ENZYMES[name][0]),
        }
        for name in names
        if name in ENZYMES
    ]
    out.sort(key=lambda d: (d["cuts"] == 0, d["cuts"], d["enzyme"]))
    return out


def digest(seq: str, names: list[str], circular: bool = False) -> list[dict]:
    """The fragments these enzymes cut the sequence into, largest first (as on a gel)."""
    cuts = sorted({s["cut"] for s in sites(seq, names, circular)})
    n = len(seq)
    if not cuts:
        return [{"length": n, "start": 1, "end": n, "ends": "uncut"}]
    pieces = []
    if circular:
        for i, c in enumerate(cuts):
            nxt = cuts[(i + 1) % len(cuts)]
            length = (nxt - c) % n or n
            pieces.append({"length": length, "start": c + 1, "end": (c + length - 1) % n + 1})
    else:
        bounds = [0, *cuts, n]
        for a, b in zip(bounds, bounds[1:], strict=False):
            if b > a:
                pieces.append({"length": b - a, "start": a + 1, "end": b})
    pieces.sort(key=lambda p: -p["length"])
    return pieces
