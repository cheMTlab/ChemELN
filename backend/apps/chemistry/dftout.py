"""Read ORCA and Gaussian output files: energies, frequencies, charge, multiplicity, geometry.

Only what "Refine with DFT" needs (refine.py): the last electronic energy (for a TD-DFT
optimisation, the excited state's), the last frequency block, the last geometry, the
program's own thermochemistry (shown for reference; CheMTlab recomputes G and H from the
frequencies with its own quasi-harmonic treatment, so DFT and xtb are treated alike).
"""

from __future__ import annotations

import re

import numpy as np

SYMBOLS = (
    "X H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As "
    "Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd "
    "Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn"
).split()
NUM = r"(-?\d+\.\d+(?:[EeDd][-+]?\d+)?)"


class OutputError(ValueError):
    pass


def _f(x: str) -> float:
    return float(x.replace("D", "E").replace("d", "e"))


def _last(pattern: str, text: str) -> float | None:
    m = re.findall(pattern, text)
    return _f(m[-1]) if m else None


def program_of(text: str) -> str | None:
    head = text[:20000]
    if "O   R   C   A" in head or "* O   R   C   A *" in head or "ORCA TERMINATED" in text:
        return "orca"
    if "Gaussian, Inc." in head or "Entering Gaussian System" in head or "Gaussian(R)" in head:
        return "gaussian"
    return None


def parse(text: str) -> dict:
    """Everything refine.py uses from one output file."""
    prog = program_of(text)
    if prog == "orca":
        out = _orca(text)
    elif prog == "gaussian":
        out = _gaussian(text)
    else:
        raise OutputError("Not an ORCA or Gaussian output file.")
    out["program"] = prog
    if out.get("e_elec") is None:
        raise OutputError(f"No energy found in this {prog.upper()} output.")
    real = [f for f in out.get("freqs", []) if f > 0]
    out["imaginary"] = sum(1 for f in out.get("freqs", []) if f < 0)
    out["has_freq"] = bool(real) or (out.get("natoms") == 1 and out.get("freq_job", False))
    return out


# --- ORCA -------------------------------------------------------------------------------------


def _orca(text: str) -> dict:
    out: dict = {"ok": "ORCA TERMINATED NORMALLY" in text}
    out["e_elec"] = _last(r"FINAL SINGLE POINT ENERGY\s+" + NUM, text)
    # the input, echoed: "|  1> ! r2SCAN-3c Opt Freq"
    keys = re.findall(r"^\|\s*\d+>\s*!(.*)$", text, re.M)
    out["route"] = " ".join(k.strip() for k in keys)
    route = out["route"].lower()
    out["freq_job"] = "freq" in route
    m = re.findall(r"^\|\s*\d+>\s*\*\s*xyz(?:file)?\s+(-?\d+)\s+(\d+)", text, re.M | re.I)
    if m:
        out["charge"], out["mult"] = int(m[-1][0]), int(m[-1][1])
    else:
        c = re.findall(r"Total Charge\s+Charge\s+\.+\s+(-?\d+)", text)
        mu = re.findall(r"Multiplicity\s+Mult\s+\.+\s+(\d+)", text)
        if c and mu:
            out["charge"], out["mult"] = int(c[-1]), int(mu[-1])
    k = text.rfind("CARTESIAN COORDINATES (ANGSTROEM)")
    if k >= 0:
        atoms = []
        for line in text[k:].splitlines()[2:]:
            p = line.split()
            if len(p) != 4:
                break
            atoms.append((p[0], float(p[1]), float(p[2]), float(p[3])))
        _set_geometry(out, atoms)
    k = text.rfind("VIBRATIONAL FREQUENCIES")
    if k >= 0:
        freqs = []
        for line in text[k:].splitlines()[1:]:
            fm = re.match(r"\s*\d+:\s+(-?\d+\.\d+)\s+cm\*\*-1", line)
            if fm:
                freqs.append(float(fm.group(1)))
            elif freqs and not line.strip():
                break
        out["freqs"] = [f for f in freqs if abs(f) > 1e-6]
    out["g_program"] = _last(r"Final Gibbs free energy\s+\.+\s+" + NUM, text)
    out["h_program"] = _last(r"Total Enthalpy\s+\.+\s+" + NUM, text)
    out["zpe_program"] = _last(r"Zero point energy\s+\.+\s+" + NUM, text)
    sol = re.search(r"CPCM\(([^)]+)\)|SMD\(([^)]+)\)", out["route"], re.I)
    out["solvent"] = (sol.group(1) or sol.group(2)).strip().lower() if sol else ""
    out["excited"] = bool(re.search(r"iroot\s+\d+", text, re.I)) and "opt" in route
    return out


# --- Gaussian ---------------------------------------------------------------------------------


def _gaussian(text: str) -> dict:
    out: dict = {"ok": "Normal termination of Gaussian" in text[-3000:]}
    # the route section, wrapped at a fixed width (a word may be cut): rejoin the lines as is
    route = re.search(r"^ (#.*?)\n -{5,}", text, re.M | re.S)
    lines = route.group(1).split("\n") if route else []
    out["route"] = " ".join("".join([lines[0], *(ln[1:] for ln in lines[1:])]).split())
    r = out["route"].lower()
    out["freq_job"] = "freq" in r
    e = _last(r"SCF Done:\s+E\([^)]*\)\s+=\s+" + NUM, text)
    mp2 = _last(r"EUMP2\s*=\s*" + NUM, text)  # double hybrids: the final energy
    td = _last(r"Total Energy, E\(TD-HF/TD-DFT\)\s*=\s*" + NUM, text)
    out["excited"] = td is not None and "opt" in r
    out["e_elec"] = td if out["excited"] else (mp2 if mp2 is not None else e)
    m = re.findall(r"Charge\s*=\s*(-?\d+)\s+Multiplicity\s*=\s*(\d+)", text)
    if m:
        out["charge"], out["mult"] = int(m[0][0]), int(m[0][1])
    for title in ("Standard orientation:", "Input orientation:"):
        k = text.rfind(title)
        if k >= 0:
            atoms = []
            for line in text[k:].splitlines()[5:]:
                p = line.split()
                if len(p) != 6 or not p[0].isdigit():
                    break
                z = int(p[1])
                atoms.append((SYMBOLS[z] if z < len(SYMBOLS) else "X", *map(float, p[3:6])))
            _set_geometry(out, atoms)
            break
    k = text.rfind("Harmonic frequencies (cm**-1)")
    if k >= 0:
        freqs = []
        stop = text.find("- Thermochemistry -", k)
        for fm in re.finditer(r"Frequencies --(.*)", text[k : stop if stop > 0 else None]):
            freqs += [_f(x) for x in fm.group(1).split()]
        out["freqs"] = freqs
    out["g_program"] = _last(r"Sum of electronic and thermal Free Energies=\s+" + NUM, text)
    out["h_program"] = _last(r"Sum of electronic and thermal Enthalpies=\s+" + NUM, text)
    out["zpe_program"] = _last(r"Zero-point correction=\s+" + NUM, text)
    sol = re.search(r"solvent\s*=\s*([\w-]+)", r)
    out["solvent"] = sol.group(1) if sol else ""
    return out


# --- geometry ---------------------------------------------------------------------------------


def _set_geometry(out: dict, atoms: list[tuple]) -> None:
    if not atoms:
        return
    out["natoms"] = len(atoms)
    out["xyz"] = f"{len(atoms)}\n{out.get('program', '')} final geometry\n" + "\n".join(
        f"{s:<2} {x:14.8f} {y:14.8f} {z:14.8f}" for s, x, y, z in atoms
    )


def read_xyz(xyz: str) -> tuple[list[str], np.ndarray]:
    lines = xyz.strip().splitlines()
    n = int(lines[0].split()[0])
    sym, pos = [], []
    for ln in lines[2 : 2 + n]:
        p = ln.split()
        sym.append(p[0].capitalize())
        pos.append([float(v) for v in p[1:4]])
    return sym, np.array(pos)


def rmsd(a: str, b: str) -> float | None:
    """Best-fit RMSD (Å) of two geometries with the same atoms in the same order; None when
    the atoms differ."""
    sa, pa = read_xyz(a)
    sb, pb = read_xyz(b)
    if sa != sb:
        return None
    if len(sa) == 1:
        return 0.0
    pa, pb = pa - pa.mean(0), pb - pb.mean(0)
    u, _s, vt = np.linalg.svd(pa.T @ pb)
    d = np.sign(np.linalg.det(u @ vt))
    rot = u @ np.diag([1.0, 1.0, d]) @ vt
    return float(np.sqrt(((pa @ rot - pb) ** 2).sum() / len(sa)))


def formula(xyz: str) -> str:
    sym, _ = read_xyz(xyz)
    return " ".join(f"{s}{sym.count(s)}" for s in sorted(set(sym)))


# ORCA keywords that are not the method or the basis set
_ORCA_WORDS = {
    "opt",
    "freq",
    "numfreq",
    "optts",
    "sp",
    "tightscf",
    "verytightscf",
    "tightopt",
    "looseopt",
    "uks",
    "rks",
    "roks",
    "uhf",
    "rhf",
    "d3bj",
    "d3zero",
    "d4",
    "rijcosx",
    "rij",
    "nori",
    "defgrid1",
    "defgrid2",
    "defgrid3",
    "grid4",
    "grid5",
    "finalgrid6",
    "largeprint",
    "miniprint",
    "normalprint",
    "slowconv",
    "veryslowconv",
    "irc",
    "scanTS".lower(),
    "printbasis",
    "keepdens",
}
_BASIS = re.compile(
    r"^(def2-|ma-def2|cc-p|aug-cc|jun-cc|6-31|6-311|sto-|pcseg|x2c|sv\(p\)|svp|tzvp)", re.I
)


def level(p: dict) -> tuple[str, str]:
    """(method, basis set) from a parsed output's route, '' where it can't be told."""
    route = p.get("route", "")
    if p.get("program") == "gaussian":
        m = re.search(
            r"(?:^|\s)#\w?\s*(?:\S+\s+)*?([A-Za-z0-9\-+()]+)/([A-Za-z0-9\-+*(),]+)", route
        )
        return (m.group(1), m.group(2)) if m else ("", "")
    method = basis = ""
    for w in route.replace("!", " ").split():
        lw = w.lower()
        if lw in _ORCA_WORDS or "(" in lw or lw.startswith(("aux", "def2/j", "def2-tzvp/c")):
            continue
        if "/" in lw:
            continue  # auxiliary basis sets
        if _BASIS.match(w):
            basis = basis or w
        elif not method:
            method = w
    if method.lower().endswith("-3c"):
        basis = basis or "(built in)"
    return method, basis
