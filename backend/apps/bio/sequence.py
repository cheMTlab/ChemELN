"""Small DNA helpers: cleaning, GC, Tm, reverse complement, GenBank parsing."""

import math
import re

_COMP = str.maketrans("ACGTRYKMSWBDHVNacgtrykmswbdhvn", "TGCAYRMKSWVHDBNtgcayrmkswvhdbn")


def clean(seq: str, allow_n: bool = True) -> str:
    seq = re.sub(r"[\s\d/]", "", seq or "").upper()
    allowed = "ACGTUNRYKMSWBDHV" if allow_n else "ACGTU"
    bad = sorted({c for c in seq if c not in allowed})
    if bad:
        raise ValueError(f"Invalid sequence characters: {''.join(bad)}")
    return seq.replace("U", "T")


def gc_content(seq: str) -> float:
    s = seq.upper()
    acgt = sum(s.count(b) for b in "ACGT")
    return round(100.0 * (s.count("G") + s.count("C")) / acgt, 2) if acgt else 0.0


def reverse_complement(seq: str) -> str:
    return seq.translate(_COMP)[::-1]


# SantaLucia 1998 unified nearest-neighbour parameters (ΔH kcal/mol, ΔS cal/mol·K)
_NN = {
    "AA": (-7.9, -22.2),
    "TT": (-7.9, -22.2),
    "AT": (-7.2, -20.4),
    "TA": (-7.2, -21.3),
    "CA": (-8.5, -22.7),
    "TG": (-8.5, -22.7),
    "GT": (-8.4, -22.4),
    "AC": (-8.4, -22.4),
    "CT": (-7.8, -21.0),
    "AG": (-7.8, -21.0),
    "GA": (-8.2, -22.2),
    "TC": (-8.2, -22.2),
    "CG": (-10.6, -27.2),
    "GC": (-9.8, -24.4),
    "GG": (-8.0, -19.9),
    "CC": (-8.0, -19.9),
}


def melting_temperature(seq: str, oligo_nm: float = 250.0, na_mm: float = 50.0) -> float | None:
    """Nearest-neighbour Tm with salt correction; Wallace rule for very short oligos."""
    s = re.sub(r"[^ACGT]", "", seq.upper())
    if len(s) < 8:
        return (
            float(2 * (s.count("A") + s.count("T")) + 4 * (s.count("G") + s.count("C")))
            if s
            else None
        )
    dh, ds = 0.0, 0.0
    for i in range(len(s) - 1):
        h, e = _NN[s[i : i + 2]]
        dh += h
        ds += e
    # initiation
    for end in (s[0], s[-1]):
        if end in "GC":
            dh += 0.1
            ds += -2.8
        else:
            dh += 2.3
            ds += 4.1
    ds += 0.368 * (len(s) - 1) * math.log(na_mm / 1000.0)
    tm = (dh * 1000) / (ds + 1.987 * math.log(oligo_nm * 1e-9 / 4)) - 273.15
    return round(tm, 1)


def parse_genbank(text: str) -> dict:
    """Minimal GenBank reader: name, topology, features (with labels) and sequence."""
    lines = (text or "").splitlines()
    if not lines or not lines[0].startswith("LOCUS"):
        raise ValueError("Not a GenBank file (missing LOCUS line).")
    head = lines[0].split()
    out = {
        "name": head[1] if len(head) > 1 else "",
        "circular": "circular" in lines[0].lower(),
        "definition": "",
        "features": [],
        "sequence": "",
    }
    section, feat = None, None
    seq_parts = []
    for line in lines[1:]:
        if line.startswith("DEFINITION"):
            out["definition"] = line[12:].strip()
        elif line.startswith("FEATURES"):
            section = "features"
        elif line.startswith("ORIGIN"):
            section = "origin"
        elif line.startswith("//"):
            break
        elif section == "features":
            if line[5:6] != " " and line[5:21].strip():
                key, loc = line[5:21].strip(), line[21:].strip()
                if key == "source":
                    feat = None
                    continue
                m = re.findall(r"(\d+)\.\.>?(\d+)", loc) or re.findall(r"(\d+)", loc)
                if not m:
                    feat = None
                    continue
                first, last = m[0], m[-1]
                start = int(first[0] if isinstance(first, tuple) else first)
                end = int(last[1] if isinstance(last, tuple) else last)
                feat = {
                    "type": key,
                    "name": key,
                    "start": start,
                    "end": end,
                    "strand": -1 if "complement" in loc else 1,
                }
                out["features"].append(feat)
            elif feat is not None:
                q = re.match(r'\s+/(label|gene|product|note)="?([^"]*)"?', line)
                if q and (feat["name"] == feat["type"] or q.group(1) == "label"):
                    feat["name"] = q.group(2)[:80]
        elif section == "origin":
            seq_parts.append(re.sub(r"[^A-Za-z]", "", line))
    out["sequence"] = "".join(seq_parts).upper()
    return out


def to_fasta(name: str, seq: str) -> str:
    return f">{name}\n" + "\n".join(seq[i : i + 70] for i in range(0, len(seq), 70)) + "\n"


# --- translation ---------------------------------------------------------------------------

CODONS = {
    "TTT": "F",
    "TTC": "F",
    "TTA": "L",
    "TTG": "L",
    "CTT": "L",
    "CTC": "L",
    "CTA": "L",
    "CTG": "L",
    "ATT": "I",
    "ATC": "I",
    "ATA": "I",
    "ATG": "M",
    "GTT": "V",
    "GTC": "V",
    "GTA": "V",
    "GTG": "V",
    "TCT": "S",
    "TCC": "S",
    "TCA": "S",
    "TCG": "S",
    "CCT": "P",
    "CCC": "P",
    "CCA": "P",
    "CCG": "P",
    "ACT": "T",
    "ACC": "T",
    "ACA": "T",
    "ACG": "T",
    "GCT": "A",
    "GCC": "A",
    "GCA": "A",
    "GCG": "A",
    "TAT": "Y",
    "TAC": "Y",
    "TAA": "*",
    "TAG": "*",
    "CAT": "H",
    "CAC": "H",
    "CAA": "Q",
    "CAG": "Q",
    "AAT": "N",
    "AAC": "N",
    "AAA": "K",
    "AAG": "K",
    "GAT": "D",
    "GAC": "D",
    "GAA": "E",
    "GAG": "E",
    "TGT": "C",
    "TGC": "C",
    "TGA": "*",
    "TGG": "W",
    "CGT": "R",
    "CGC": "R",
    "CGA": "R",
    "CGG": "R",
    "AGT": "S",
    "AGC": "S",
    "AGA": "R",
    "AGG": "R",
    "GGT": "G",
    "GGC": "G",
    "GGA": "G",
    "GGG": "G",
}


def translate(seq: str, frame: int = 0, stop_at_first: bool = False) -> str:
    """Amino acids for a reading frame (0, 1 or 2). Unknown codons become X, stops *."""
    s = re.sub(r"[^ACGT]", "N", clean(seq))[frame:]
    out = []
    for i in range(0, len(s) - 2, 3):
        aa = CODONS.get(s[i : i + 3], "X")
        if aa == "*" and stop_at_first:
            break
        out.append(aa)
    return "".join(out)


def six_frames(seq: str) -> list[dict]:
    """All six reading frames, the three reverse ones read on the complementary strand."""
    s = clean(seq)
    rc = reverse_complement(s)
    return [
        {
            "frame": f"{'+' if strand == 1 else '−'}{frame + 1}",
            "strand": strand,
            "protein": translate(s if strand == 1 else rc, frame),
        }
        for strand in (1, -1)
        for frame in (0, 1, 2)
    ]


def find_orfs(seq: str, min_aa: int = 50, circular: bool = False) -> list[dict]:
    """Open reading frames: ATG to stop, on both strands, longest first.

    Positions are 1-based on the given sequence and include the stop codon. On a circular
    sequence an ORF may run across the join.
    """
    s = clean(seq)
    n = len(s)
    if n < 6:
        return []
    out = []
    for strand in (1, -1):
        strand_seq = s if strand == 1 else reverse_complement(s)
        # on a circle an ORF may run past the join, so search a second lap
        search = strand_seq * 2 if circular else strand_seq
        i = 0
        taken: set[int] = set()  # one ORF per stop: the first ATG wins
        while True:
            start = search.find("ATG", i)
            if start < 0 or start >= n:
                break
            i = start + 1
            for j in range(start, len(search) - 2, 3):
                if CODONS.get(search[j : j + 3]) == "*":
                    if j in taken:
                        break
                    taken.add(j)
                    aa = (j - start) // 3
                    if aa >= min_aa and j + 3 - start <= n:  # never longer than the molecule
                        out.append(
                            {
                                "strand": strand,
                                "aa": aa,
                                "nt": j + 3 - start,
                                "start": (start % n) + 1 if strand == 1 else n - (start % n),
                                "protein": translate(search[start : j + 3], 0, stop_at_first=True),
                                "wraps": j + 3 > n,
                            }
                        )
                    break
    out.sort(key=lambda d: -d["aa"])
    return out[:40]


# --- files and primers ---------------------------------------------------------------------


def parse_fasta(text: str) -> list[dict]:
    """Every record of a FASTA file as {name, sequence}."""
    records: list[dict] = []
    for block in re.split(r"^>", text or "", flags=re.MULTILINE):
        if not block.strip():
            continue
        head, _, body = block.partition("\n")
        seq = re.sub(r"[\s\d]", "", body).upper()
        if seq:
            records.append({"name": head.strip()[:200] or "sequence", "sequence": seq})
    if not records:
        raise ValueError("No FASTA records found (a record starts with '>').")
    return records


def primer_sites(
    template: str, primer: str, circular: bool = False, min_match: int = 15
) -> list[dict]:
    """Where a primer binds: its 3' end must match the template exactly over min_match bases.

    The 5' end may be a tail (a restriction site or an overhang), so only the 3' part is
    searched. Positions are 1-based; `end3` is where the polymerase starts extending.
    """
    t = clean(template)
    p = clean(primer)
    n = len(t)
    if n == 0 or len(p) < min_match:
        return []
    anneal = p[-min_match:] if len(p) > min_match else p
    search = t + t[: len(anneal) - 1] if circular and n > len(anneal) else t
    out = []
    for strand in (1, -1):
        needle = anneal if strand == 1 else reverse_complement(anneal)
        for m in re.finditer(f"(?={re.escape(needle)})", search):
            start = m.start()
            if start >= n:
                continue
            # extend the match as far as the primer still agrees with the template
            matched = len(anneal)
            while matched < len(p):
                if strand == 1:
                    k = start - (matched - len(anneal)) - 1
                    base = p[len(p) - matched - 1]
                    if k < 0 and not circular:
                        break
                    if t[k % n] != base:
                        break
                else:
                    k = start + matched
                    base = reverse_complement(p[len(p) - matched - 1])
                    if k >= n and not circular:
                        break
                    if t[k % n] != base:
                        break
                matched += 1
            out.append(
                {
                    "strand": strand,
                    "matched": matched,
                    "tail": len(p) - matched,
                    "end3": (start + len(anneal)) % n if strand == 1 else (start % n) + 1,
                    "start": (start % n) + 1,
                    "tm": melting_temperature(p[len(p) - matched :]),
                }
            )
    return out


def amplicon(template: str, forward: str, reverse: str, circular: bool = False) -> dict | None:
    """What a primer pair makes on this template: size, position and GC."""
    fwd = [s for s in primer_sites(template, forward, circular) if s["strand"] == 1]
    rev = [s for s in primer_sites(template, reverse, circular) if s["strand"] == -1]
    if not fwd or not rev:
        return None
    n = len(clean(template))
    best = None
    for f in fwd:
        for r in rev:
            start = f["end3"] - f["matched"] + 1
            length = (
                (r["end3"] + (len(clean(reverse)) - 1) - start + 1)
                if not circular
                else ((r["end3"] + len(clean(reverse)) - 1 - start) % n + 1)
            )
            if length <= 0 or (not circular and length > n):
                continue
            if best is None or length < best["length"]:
                best = {
                    "length": length,
                    "start": max(1, start),
                    "end": (start + length - 2) % n + 1,
                    "forward_sites": len(fwd),
                    "reverse_sites": len(rev),
                }
    return best
