"""View outputs: read a computational chemistry file for display, keep nothing.

The Studio's "View outputs" tab sends files here one request at a time; the text is parsed in
memory and the result returned (see outview_views.py: no database rows, no files written).
Cube files and plain .xyz are read in the browser and never sent.

Supported:
- ORCA output (.out/.log), ORCA .hess and .engrad
- Gaussian output (.log/.out) and formatted checkpoint (.fchk)
- xtb output, and xtb trajectories (xtbopt.log, any multi-structure .xyz)
- Molden files (.molden)

What is read, where present: program and version, method and basis set, charge, multiplicity,
solvent, final energy, convergence, the final geometry and the optimisation steps (with their
energies), frequencies with normal modes and IR intensities, ZPE/H/G (the program's and
CheMTlab's quasi-harmonic G), dipole, frontier orbitals and gap, ⟨S²⟩, TD-DFT excitations with
their main transitions and rotatory strengths (ECD), NMR shieldings, and Mulliken, Löwdin,
Hirshfeld or CM5 charges.
"""

from __future__ import annotations

import re

from . import dftout
from .dftout import NUM, SYMBOLS, _f

BOHR = 0.529177210903
EV = 27.211386245988
FLOAT = re.compile(r"-?\d+\.\d+(?:[EeDd][-+]?\d+)?")
EXCITED = re.compile(
    r"\s*Excited State\s+(\d+):\s+(\S+)\s+(-?\d+\.\d+)\s+eV\s+"
    r"(-?\d+\.\d+)\s+nm\s+f=(\d+\.\d+)"
)


class ViewError(ValueError):
    pass


# --- helpers ----------------------------------------------------------------------------------


def _xyz(atoms: list[tuple], comment: str = "") -> str:
    return f"{len(atoms)}\n{comment}\n" + "\n".join(
        f"{s:<2} {x:14.8f} {y:14.8f} {z:14.8f}" for s, x, y, z in atoms
    )


def _sym(z: int) -> str:
    return SYMBOLS[z] if 0 < z < len(SYMBOLS) else "X"


def _symbols(xyz: str) -> list[str]:
    return [ln.split()[0] for ln in xyz.strip().splitlines()[2:] if ln.split()]


def _param(out: dict, key: str, label: str, value, unit: str = "") -> None:
    if value is None or value == "":
        return
    out["params"].append({"key": key, "label": label, "value": value, "unit": unit})


def _new(kind: str, program: str) -> dict:
    return {
        "kind": kind,
        "program": program,
        "version": "",
        "ok": None,
        "params": [],
        "xyz": "",
        "steps": [],
        "modes": [],
        "excitations": [],
        "ecd": False,
        "nmr": [],
        "charges": {},
        "orbitals": None,
        "warnings": [],
    }


def _frontier(occ: list[float], energies_eh: list[float]) -> dict | None:
    """HOMO, LUMO and gap (eV) from occupations and orbital energies (Eh), with a few levels
    either side."""
    if not energies_eh:
        return None
    homo = max((i for i, o in enumerate(occ) if o > 1e-3), default=None)
    if homo is None:
        return None
    lumo = homo + 1 if homo + 1 < len(energies_eh) else None
    lo, hi = max(0, homo - 4), min(len(energies_eh), homo + 6)
    levels = [
        {"index": i, "ev": round(energies_eh[i] * EV, 4), "occ": occ[i] if i < len(occ) else 0}
        for i in range(lo, hi)
    ]
    out = {
        "homo": homo,
        "lumo": lumo,
        "homo_ev": round(energies_eh[homo] * EV, 4),
        "levels": levels,
    }
    if lumo is not None:
        out["lumo_ev"] = round(energies_eh[lumo] * EV, 4)
        out["gap_ev"] = round((energies_eh[lumo] - energies_eh[homo]) * EV, 4)
    return out


def _orbital_params(out: dict) -> None:
    o = out.get("orbitals")
    if not o:
        return
    _param(out, "homo", "HOMO", o.get("homo_ev"), "eV")
    _param(out, "lumo", "LUMO", o.get("lumo_ev"), "eV")
    _param(out, "gap", "HOMO–LUMO gap", o.get("gap_ev"), "eV")


def _thermo_params(out: dict, base: dict) -> None:
    """The program's ZPE, H and G, and CheMTlab's quasi-harmonic G from the frequencies."""
    _param(out, "zpe", "ZPE (program)", base.get("zpe_program"), "Eh")
    _param(out, "h", "H (program)", base.get("h_program"), "Eh")
    _param(out, "g", "G (program)", base.get("g_program"), "Eh")
    freqs = [m["freq"] for m in out["modes"]] or base.get("freqs") or []
    e = base.get("e_elec")
    if freqs and e is not None and out.get("xyz"):
        from . import thermo

        try:
            th = thermo.thermo(out["xyz"], freqs, e, multiplicity=int(base.get("mult") or 1))
        except Exception:  # noqa: BLE001 - an odd geometry: the program's values still show
            return
        _param(
            out, "g_qh", "G (CheMTlab, quasi-harmonic, 298.15 K, 1 M)", round(th["g_qh"], 8), "Eh"
        )


def _common(out: dict, base: dict) -> None:
    method, basis = dftout.level(base) if base.get("route") else ("", "")
    _param(out, "program", "Program", f"{out['program']} {out['version']}".strip())
    _param(out, "method", "Method", method)
    _param(out, "basis", "Basis set", basis)
    _param(out, "route", "Keywords", base.get("route", "")[:300])
    _param(out, "charge", "Charge", base.get("charge"))
    _param(out, "mult", "Multiplicity", base.get("mult"))
    _param(
        out, "solvent", "Solvent", base.get("solvent") or ("gas phase" if base.get("route") else "")
    )
    _param(out, "energy", "Final energy", base.get("e_elec"), "Eh")
    if base.get("excited"):
        _param(out, "state", "State", "excited state (TD-DFT root)")


def _modes_params(out: dict) -> None:
    if out["modes"]:
        _param(out, "nimag", "Imaginary frequencies", sum(1 for m in out["modes"] if m["freq"] < 0))
        low = min(out["modes"], key=lambda m: m["freq"])["freq"]
        _param(out, "lowest", "Lowest frequency", round(low, 2), "cm⁻¹")


def _steps_from_blocks(text: str, marker: str, read_block, energy_re: str) -> list[dict]:
    """Every geometry block in the file, each with the first energy printed after it."""
    starts = [m.start() for m in re.finditer(re.escape(marker), text)]
    steps = []
    for i, k in enumerate(starts):
        end = starts[i + 1] if i + 1 < len(starts) else len(text)
        atoms = read_block(text[k:end])
        if not atoms:
            continue
        m = re.search(energy_re, text[k:end])
        steps.append({"xyz": _xyz(atoms), "e": _f(m.group(1)) if m else None})
    # a geometry printed twice in a row (ORCA prints the converged one again): keep one
    out = []
    for s in steps:
        if out and s["xyz"] == out[-1]["xyz"]:
            if out[-1]["e"] is None:
                out[-1]["e"] = s["e"]
            continue
        out.append(s)
    return out


def _table_after(text: str, title: str, row: str, start: int | None = None) -> list[re.Match]:
    """Rows matching `row` in the last block titled `title` (stops at the first other line
    after rows started)."""
    k = text.rfind(title) if start is None else text.find(title, start)
    if k < 0:
        return []
    rows: list[re.Match] = []
    rx = re.compile(row)
    for line in text[k + len(title) :].splitlines()[1:]:
        m = rx.match(line)
        if m:
            rows.append(m)
        elif rows:
            break
    return rows


# --- ORCA -------------------------------------------------------------------------------------


def _orca_atoms(block: str) -> list[tuple]:
    atoms = []
    for line in block.splitlines()[2:]:
        p = line.split()
        if len(p) != 4:
            break
        try:
            atoms.append((p[0], float(p[1]), float(p[2]), float(p[3])))
        except ValueError:
            break
    return atoms


def _orca_matrix(lines: list[str], n: int) -> list[list[float]]:
    """ORCA's column-blocked matrix (NORMAL MODES, $normal_modes): n rows × n columns."""
    cols: dict[int, list[float]] = {}
    current: list[int] = []
    row = 0
    for line in lines:
        p = line.split()
        if not p:
            continue
        if all(x.isdigit() for x in p):  # a header of column indices
            current = [int(x) for x in p]
            row = 0
            continue
        if current and p[0].isdigit() and len(p) == len(current) + 1 and int(p[0]) < n:
            for c, v in zip(current, p[1:], strict=True):
                cols.setdefault(c, [0.0] * n)[int(p[0])] = _f(v)
            row += 1
    return [cols.get(c, [0.0] * n) for c in range(n)]


def _orca_modes(text: str, natoms: int) -> list[dict]:
    k = text.rfind("VIBRATIONAL FREQUENCIES")
    if k < 0 or not natoms:
        return []
    freqs: dict[int, float] = {}
    for line in text[k:].splitlines()[1:]:
        m = re.match(r"\s*(\d+):\s+(-?\d+\.\d+)\s+cm\*\*-1", line)
        if m:
            freqs[int(m.group(1))] = float(m.group(2))
        elif freqs and not line.strip():
            break
    n = 3 * natoms
    vec: list[list[float]] = []
    j = text.find("NORMAL MODES", k)
    if j > 0:
        ends = [text.find(t, j) for t in ("IR SPECTRUM", "THERMOCHEMISTRY", "RAMAN SPECTRUM")]
        stop = min((e for e in ends if e > 0), default=len(text))
        vec = _orca_matrix(text[j:stop].splitlines()[1:], n)
    ir: dict[int, float] = {}
    for m in _table_after(text, "IR SPECTRUM", r"\s*(\d+):\s+(-?\d+\.\d+)\s+(\S+)\s+(\S+)"):
        ir[int(m.group(1))] = float(m.group(4))
    modes = []
    for i, f in sorted(freqs.items()):
        if abs(f) < 1e-6:
            continue
        v = vec[i] if i < len(vec) else [0.0] * n
        modes.append(
            {"freq": f, "ir": ir.get(i), "vectors": [v[3 * a : 3 * a + 3] for a in range(natoms)]}
        )
    return modes


def _orca_charges(text: str) -> dict:
    out = {}
    for key, title in (
        ("mulliken", "MULLIKEN ATOMIC CHARGES"),
        ("loewdin", "LOEWDIN ATOMIC CHARGES"),
    ):
        rows = _table_after(text, title, r"\s*(\d+)\s+([A-Z][a-z]?)\s*:\s+(-?\d+\.\d+)")
        if rows:
            out[key] = [float(m.group(3)) for m in rows]
    rows = _table_after(
        text, "HIRSHFELD ANALYSIS", r"\s*(\d+)\s+([A-Z][a-z]?)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)"
    )
    if rows:
        out["hirshfeld"] = [float(m.group(3)) for m in rows]
    return out


def _orca_orbitals(text: str) -> dict | None:
    k = text.rfind("ORBITAL ENERGIES")
    if k < 0:
        return None
    block = text[k:]
    up = block.find("SPIN UP ORBITALS")
    if up >= 0:
        block = block[up:]
    occ, en = [], []
    for line in block.splitlines()[1:]:
        m = re.match(r"\s*\d+\s+(\d+\.\d+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)", line)
        if m:
            occ.append(float(m.group(1)))
            en.append(float(m.group(2)))
        elif en and (not line.strip() or "SPIN DOWN" in line or line.startswith("*")):
            break
    return _frontier(occ, en)


def _orca_excitations(text: str) -> tuple[list[dict], bool]:
    title = "ABSORPTION SPECTRUM VIA TRANSITION ELECTRIC DIPOLE MOMENTS"
    k = text.rfind(title)
    if k < 0:
        return [], False
    ex: list[dict] = []
    for line in text[k:].splitlines()[1:]:
        m6 = re.match(
            r"\s*\S+\s+->\s+(\d+)-(\S+)\s+(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)", line
        )
        m5 = re.match(r"\s*(\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)\s+\d+\.\d+", line)
        if m6:
            ev, nm, f = float(m6.group(3)), float(m6.group(5)), float(m6.group(6))
            ex.append({"n": int(m6.group(1)), "ev": ev, "nm": nm, "f": f, "label": m6.group(2)})
        elif m5:
            cm, nm, f = float(m5.group(2)), float(m5.group(3)), float(m5.group(4))
            ex.append({"n": int(m5.group(1)), "ev": round(cm / 8065.544, 4), "nm": nm, "f": f})
        elif ex and not line.strip():
            break
    # main transitions: "STATE  1:  E=   0.145268 au      3.953 eV ... <S**2> =   0.000000 Mult 1"
    trans: dict[int, list[dict]] = {}
    last = {}
    for m in re.finditer(r"STATE\s+(\d+):\s+E=\s+\S+\s+au\s+(\d+\.\d+)\s+eV", text):
        last[int(m.group(1))] = m.end()
    for n, pos in last.items():
        rows = []
        for line in text[pos:].splitlines()[1:]:
            m = re.match(r"\s*(\d+[ab]?)\s+->\s+(\d+[ab]?)\s+:\s+(\d+\.\d+)", line)
            if not m:
                break
            if float(m.group(3)) >= 0.05:
                rows.append({"from": m.group(1), "to": m.group(2), "weight": float(m.group(3))})
        trans[n] = rows
        mm = re.search(r"Mult\s+(\d+)", text[pos : pos + 200].splitlines()[0])
        if mm:
            for e in ex:
                if e["n"] == n:
                    e["mult"] = int(mm.group(1))
    for e in ex:
        e["transitions"] = trans.get(e["n"], [])
    ecd = False
    k = text.rfind("CD SPECTRUM")
    if k >= 0:
        for line in text[k:].splitlines()[1:]:
            m6 = re.match(
                r"\s*\S+\s+->\s+(\d+)-\S+\s+\d+\.\d+\s+\d+\.\d+\s+\d+\.\d+\s+(-?\d+\.\d+)", line
            )
            m5 = re.match(r"\s*(\d+)\s+\d+\.\d+\s+\d+\.\d+\s+(-?\d+\.\d+)", line)
            m = m6 or m5
            if m:
                for e in ex:
                    if e["n"] == int(m.group(1)):
                        e["r"] = float(m.group(2))
                        ecd = True
            elif ecd and not line.strip():
                break
    return ex, ecd


def _orca(text: str) -> dict:
    base = dftout._orca(text)
    base["program"] = "orca"
    out = _new("output", "ORCA")
    v = re.search(r"Program Version\s+(\S+)", text)
    out["version"] = v.group(1) if v else ""
    out["ok"] = base["ok"]
    out["steps"] = _steps_from_blocks(
        text,
        "CARTESIAN COORDINATES (ANGSTROEM)",
        _orca_atoms,
        r"FINAL SINGLE POINT ENERGY\s+" + NUM,
    )
    out["xyz"] = base.get("xyz", "")
    out["modes"] = _orca_modes(text, base.get("natoms", 0))
    out["orbitals"] = _orca_orbitals(text)
    out["charges"] = _orca_charges(text)
    out["excitations"], out["ecd"] = _orca_excitations(text)
    out["nmr"] = [
        {
            "atom": int(m.group(1)) + 1,
            "element": m.group(2),
            "iso": float(m.group(3)),
            "aniso": float(m.group(4)),
        }
        for m in _table_after(
            text,
            "CHEMICAL SHIELDING SUMMARY",
            r"\s*(\d+)\s+([A-Z][a-z]?)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)",
        )
    ]
    _common(out, base)
    route = base.get("route", "").lower()
    if "opt" in route:
        conv = "HAS CONVERGED" in text
        _param(out, "converged", "Optimisation", "converged" if conv else "not converged")
        if not conv:
            out["warnings"].append("The optimisation did not converge.")
    scf = re.findall(r"SCF CONVERGED AFTER\s+(\d+)\s+CYCLES", text)
    if scf:
        _param(out, "scf", "SCF", f"converged ({scf[-1]} cycles)")
    if "SCF NOT CONVERGED" in text:
        out["warnings"].append("An SCF did not converge.")
    _modes_params(out)
    _thermo_params(out, base)
    d = re.findall(r"Magnitude \(Debye\)\s*:\s+" + NUM, text)
    _param(out, "dipole", "Dipole moment", round(_f(d[-1]), 4) if d else None, "D")
    _orbital_params(out)
    s2 = re.findall(r"Expectation value of <S\*\*2>\s*:\s+" + NUM, text)
    _param(out, "s2", "⟨S²⟩", round(_f(s2[-1]), 4) if s2 else None)
    if not out["ok"]:
        out["warnings"].append("ORCA did not finish normally (no 'ORCA TERMINATED NORMALLY').")
    return out


def _orca_hess(text: str) -> dict:
    out = _new("hess", "ORCA")
    sec = {m.group(1): m.end() for m in re.finditer(r"^\$(\w+)", text, re.M)}
    atoms = []
    if "atoms" in sec:
        lines = text[sec["atoms"] :].splitlines()[1:]
        n = int(lines[0].split()[0])
        for ln in lines[1 : 1 + n]:
            p = ln.split()
            atoms.append((p[0], *(float(x) * BOHR for x in p[2:5])))
    out["xyz"] = _xyz(atoms, "ORCA .hess geometry") if atoms else ""
    natoms = len(atoms)
    freqs: list[float] = []
    if "vibrational_frequencies" in sec:
        lines = text[sec["vibrational_frequencies"] :].splitlines()[1:]
        nf = int(lines[0].split()[0])
        freqs = [float(ln.split()[1]) for ln in lines[1 : 1 + nf]]
    vec: list[list[float]] = []
    if "normal_modes" in sec and natoms:
        lines = text[sec["normal_modes"] :].splitlines()[1:]
        stop = next((i for i, ln in enumerate(lines[1:], 1) if ln.startswith("$")), len(lines))
        vec = _orca_matrix(lines[1:stop], 3 * natoms)
    for i, f in enumerate(freqs):
        if abs(f) < 1e-6:
            continue
        v = vec[i] if i < len(vec) else [0.0] * 3 * natoms
        out["modes"].append(
            {"freq": f, "ir": None, "vectors": [v[3 * a : 3 * a + 3] for a in range(natoms)]}
        )
    out["ok"] = bool(atoms)
    _param(out, "program", "Program", "ORCA (.hess)")
    _modes_params(out)
    return out


def _orca_engrad(text: str) -> dict:
    out = _new("engrad", "ORCA")
    nums = [ln.strip() for ln in text.splitlines() if ln.strip() and not ln.startswith("#")]
    n = int(nums[0])
    e = _f(nums[1])
    grad = [_f(x) for x in nums[2 : 2 + 3 * n]]
    atoms = []
    for ln in nums[2 + 3 * n : 2 + 4 * n]:
        p = ln.split()
        atoms.append((_sym(int(p[0])), *(float(x) * BOHR for x in p[1:4])))
    out["xyz"] = _xyz(atoms, "ORCA .engrad geometry")
    out["ok"] = True
    _param(out, "program", "Program", "ORCA (.engrad)")
    _param(out, "energy", "Energy", e, "Eh")
    g = [(grad[3 * i] ** 2 + grad[3 * i + 1] ** 2 + grad[3 * i + 2] ** 2) ** 0.5 for i in range(n)]
    _param(out, "gmax", "Largest atomic gradient", round(max(g), 6) if g else None, "Eh/bohr")
    _param(
        out,
        "grms",
        "RMS gradient",
        round((sum(x * x for x in grad) / len(grad)) ** 0.5, 6) if grad else None,
        "Eh/bohr",
    )
    return out


# --- Gaussian ---------------------------------------------------------------------------------


def _g_atoms(block: str) -> list[tuple]:
    atoms = []
    for line in block.splitlines()[5:]:
        p = line.split()
        if len(p) != 6 or not p[0].isdigit():
            break
        atoms.append((_sym(int(p[1])), *map(float, p[3:6])))
    return atoms


def _g_modes(text: str, natoms: int) -> list[dict]:
    k = text.rfind("Harmonic frequencies (cm**-1)")
    if k < 0 or not natoms:
        return []
    stop = text.find("- Thermochemistry -", k)
    body = text[k : stop if stop > 0 else None].splitlines()
    modes: list[dict] = []
    i = 0
    while i < len(body):
        line = body[i]
        if line.startswith(" Frequencies --"):
            fr = [_f(x) for x in line.split("--")[1].split()]
            ir: list[float | None] = [None] * len(fr)
            j = i + 1
            while j < len(body) and "Atom  AN" not in body[j]:
                if body[j].startswith(" IR Inten"):
                    ir = [_f(x) for x in body[j].split("--")[1].split()]
                j += 1
            vecs: list[list[list[float]]] = [[] for _ in fr]
            for row in body[j + 1 : j + 1 + natoms]:
                p = row.split()
                vals = [float(x) for x in p[2:]]
                for c in range(len(fr)):
                    vecs[c].append(vals[3 * c : 3 * c + 3])
            for c, f in enumerate(fr):
                modes.append({"freq": f, "ir": ir[c], "vectors": vecs[c]})
            i = j + 1 + natoms
            continue
        i += 1
    return modes


def _g_orbitals(text: str) -> dict | None:
    """The last set of alpha orbital energies (consecutive occ./virt. lines)."""
    runs: list[list[re.Match]] = []
    for m in re.finditer(r"^ Alpha (?P<k> occ\.|virt\.) eigenvalues --(?P<v>.*)$", text, re.M):
        if (
            runs
            and text.count("\n", runs[-1][-1].end(), m.start()) <= 1
            and not (m.group("k") == " occ." and runs[-1][-1].group("k") == "virt.")
        ):
            runs[-1].append(m)
        else:
            runs.append([m])
    if not runs:
        return None
    occ, en = [], []
    for m in runs[-1]:
        v = [_f(x) for x in FLOAT.findall(m.group("v"))]
        en += v
        occ += [1.0 if m.group("k") == " occ." else 0.0] * len(v)
    return _frontier(occ, en)


def _g_charges(text: str) -> dict:
    out = {}
    k = max(text.rfind(" Mulliken charges:"), text.rfind(" Mulliken charges and spin densities:"))
    if k >= 0:
        rows = []
        for line in text[k:].splitlines()[2:]:
            m = re.match(r"\s*(\d+)\s+([A-Z][a-z]?)\s+(-?\d+\.\d+)", line)
            if not m:
                break
            rows.append(float(m.group(3)))
        if rows:
            out["mulliken"] = rows
    k = text.rfind(" Hirshfeld charges, spin densities")
    if k >= 0:
        h, cm5 = [], []
        for line in text[k:].splitlines()[2:]:
            p = line.split()
            if len(p) < 8 or not p[0].isdigit():
                break
            h.append(float(p[2]))
            cm5.append(float(p[7]))
        if h:
            out["hirshfeld"] = h
            out["cm5"] = cm5
    return out


def _g_excitations(text: str) -> tuple[list[dict], bool]:
    k = text.rfind("Excitation energies and oscillator strengths:")
    if k < 0:
        return [], False
    ex = []
    lines = text[k:].splitlines()
    for i, line in enumerate(lines):
        m = EXCITED.match(line)
        if not m:
            if ex and (line.startswith(" SavETr") or "Leave Link" in line):
                break
            continue
        label = m.group(2)
        mult = {"Singlet": 1, "Doublet": 2, "Triplet": 3}.get(label.split("-")[0])
        tr = []
        for row in lines[i + 1 :]:
            t = re.match(r"\s*(\d+[AB]?)\s*(->|<-)\s*(\d+[AB]?)\s+(-?\d+\.\d+)", row)
            if not t:
                break
            if t.group(2) == "->":
                c = float(t.group(4))
                w = 2 * c * c  # restricted: both spins
                if w >= 0.05:
                    tr.append({"from": t.group(1), "to": t.group(3), "weight": round(w, 4)})
        ex.append(
            {
                "n": int(m.group(1)),
                "ev": float(m.group(3)),
                "nm": float(m.group(4)),
                "f": float(m.group(5)),
                "label": label,
                "mult": mult,
                "transitions": tr,
            }
        )
    ecd = False
    k = text.rfind("Rotatory Strengths (R) in cgs (10**-40 erg-esu-cm/Gauss)")
    if k >= 0:
        for line in text[k:].splitlines()[2:]:
            p = line.split()
            if len(p) < 5 or not p[0].isdigit():
                break
            for e in ex:
                if e["n"] == int(p[0]):
                    e["r"] = float(p[4])
                    ecd = True
    return ex, ecd


def _gaussian(text: str) -> dict:
    base = dftout._gaussian(text)
    base["program"] = "gaussian"
    out = _new("output", "Gaussian")
    v = re.search(r"Gaussian (\d+):\s+(\S+)", text)
    out["version"] = f"{v.group(1)} {v.group(2)}" if v else ""
    out["ok"] = base["ok"]
    title = "Standard orientation:" if "Standard orientation:" in text else "Input orientation:"
    out["steps"] = _steps_from_blocks(text, title, _g_atoms, r"SCF Done:\s+E\([^)]*\)\s+=\s+" + NUM)
    out["xyz"] = base.get("xyz", "")
    out["modes"] = _g_modes(text, base.get("natoms", 0))
    out["orbitals"] = _g_orbitals(text)
    out["charges"] = _g_charges(text)
    out["excitations"], out["ecd"] = _g_excitations(text)
    out["nmr"] = [
        {
            "atom": int(m.group(1)),
            "element": m.group(2),
            "iso": float(m.group(3)),
            "aniso": float(m.group(4)),
        }
        for m in re.finditer(
            r"^\s*(\d+)\s+([A-Z][a-z]?)\s+Isotropic =\s+(-?\d+\.\d+)\s+Anisotropy =\s+(-?\d+\.\d+)",
            text,
            re.M,
        )
    ]
    _common(out, base)
    if "opt" in base.get("route", "").lower():
        conv = "Optimization completed." in text or "Stationary point found." in text
        _param(out, "converged", "Optimisation", "converged" if conv else "not converged")
        if not conv:
            out["warnings"].append("The optimisation did not converge.")
    _modes_params(out)
    _thermo_params(out, base)
    d = re.findall(r"Dipole moment \(field-independent basis, Debye\):\s*\n.*?Tot=\s+" + NUM, text)
    _param(out, "dipole", "Dipole moment", round(_f(d[-1]), 4) if d else None, "D")
    _orbital_params(out)
    # the ground state's (not an excited state's "<S**2>=" from a TD-DFT run)
    s2 = re.findall(r"S\*\*2 before annihilation\s+" + NUM, text)
    _param(out, "s2", "⟨S²⟩", round(_f(s2[-1]), 4) if s2 else None)
    if not out["ok"]:
        out["warnings"].append("Gaussian did not finish normally (no 'Normal termination').")
    return out


def _fchk(text: str) -> dict:
    out = _new("fchk", "Gaussian")

    def field(name: str):
        m = re.search(rf"^{re.escape(name)}\s+([IR])\s+(N=\s+(\d+)|(\S+))\s*$", text, re.M)
        if not m:
            return None
        if m.group(3) is None:
            return int(m.group(4)) if m.group(1) == "I" else _f(m.group(4))
        n = int(m.group(3))
        vals = []
        for line in text[m.end() :].splitlines()[1:]:
            vals += line.split()
            if len(vals) >= n:
                break
        return [int(x) for x in vals[:n]] if m.group(1) == "I" else [_f(x) for x in vals[:n]]

    z = field("Atomic numbers") or []
    c = field("Current cartesian coordinates") or []
    atoms = [(_sym(zz), *(c[3 * i + k] * BOHR for k in range(3))) for i, zz in enumerate(z)]
    out["xyz"] = _xyz(atoms, "Gaussian .fchk geometry") if atoms else ""
    out["ok"] = bool(atoms)
    head = text.splitlines()[:2]
    _param(out, "program", "Program", "Gaussian (.fchk)")
    if len(head) > 1:
        p = head[1].split()
        if len(p) >= 3:
            _param(out, "method", "Method", p[1])
            _param(out, "basis", "Basis set", p[2])
    _param(out, "charge", "Charge", field("Charge"))
    _param(out, "mult", "Multiplicity", field("Multiplicity"))
    _param(out, "energy", "Total energy", field("Total Energy"), "Eh")
    d = field("Dipole Moment")
    if isinstance(d, list) and len(d) == 3:
        _param(
            out, "dipole", "Dipole moment", round((sum(x * x for x in d) ** 0.5) * 2.541746, 4), "D"
        )
    en = field("Alpha Orbital Energies")
    na = field("Number of alpha electrons")
    if isinstance(en, list) and isinstance(na, int):
        out["orbitals"] = _frontier([1.0] * na + [0.0] * (len(en) - na), en)
        _orbital_params(out)
    q = field("Mulliken Charges")
    if isinstance(q, list):
        out["charges"]["mulliken"] = q
    return out


# --- xtb --------------------------------------------------------------------------------------


def _xtb(text: str) -> dict:
    out = _new("output", "xtb")
    v = re.search(r"xtb version\s+(\S+)", text)
    out["version"] = v.group(1) if v else ""
    out["ok"] = "normal termination of xtb" in text or "finished run" in text
    method = re.search(r"\b(GFN[0-2]-xTB|GFN-FF|GFN2|GFN1|GFN0)\b", text)
    e = re.findall(r"TOTAL ENERGY\s+" + NUM + r"\s+Eh", text)
    q = re.findall(r":\s+charge\s+(-?\d+)\s", text)
    spin = re.findall(r":\s+spin\s+(\d+(?:\.\d+)?)\s", text)
    # geometry: the "final structure" (xyz layout in xtb 6.x)
    k = text.rfind("final structure:")
    if k >= 0:
        lines = [ln for ln in text[k:].splitlines()[1:] if not ln.startswith("=")]
        try:
            n = int(lines[0].split()[0])
            atoms = [
                (p[0].capitalize(), float(p[1]), float(p[2]), float(p[3]))
                for p in (ln.split() for ln in lines[2 : 2 + n])
            ]
            out["xyz"] = _xyz(atoms, "xtb final structure")
        except (ValueError, IndexError):
            pass
    _param(out, "program", "Program", f"xtb {out['version']}".strip())
    _param(out, "method", "Method", method.group(1) if method else "")
    _param(out, "charge", "Charge", int(q[-1]) if q else None)
    _param(out, "mult", "Multiplicity", int(round(2 * float(spin[-1]) + 1)) if spin else None)
    sol = re.search(r"Solvent\s+(\S+)", text)
    _param(out, "solvent", "Solvent", sol.group(1) if sol else "")
    _param(out, "energy", "Total energy", _f(e[-1]) if e else None, "Eh")
    if "GEOMETRY OPTIMIZATION CONVERGED" in text:
        _param(out, "converged", "Optimisation", "converged")
    elif "FAILED TO CONVERGE GEOMETRY OPTIMIZATION" in text:
        _param(out, "converged", "Optimisation", "not converged")
        out["warnings"].append("The optimisation did not converge.")
    # orbitals: "  5  2.0000  -0.4402130  -11.9788 (HOMO)"
    h = re.findall(r"^\s*\d+\s+\d\.\d+\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+\(HOMO\)", text, re.M)
    lu = re.findall(r"^\s*\d+\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+\(LUMO\)", text, re.M)
    if h:
        o = {"homo_ev": float(h[-1][1]), "levels": []}
        if lu:
            o["lumo_ev"] = float(lu[-1][1])
            o["gap_ev"] = round(o["lumo_ev"] - o["homo_ev"], 4)
        out["orbitals"] = o
    gap = re.findall(r"HOMO-LUMO GAP\s+" + NUM + r"\s+eV", text)
    if gap and out["orbitals"]:
        out["orbitals"]["gap_ev"] = round(_f(gap[-1]), 4)
    _orbital_params(out)
    d = re.findall(r"^\s*full:\s+\S+\s+\S+\s+\S+\s+" + NUM, text, re.M)
    _param(out, "dipole", "Dipole moment", round(_f(d[-1]), 4) if d else None, "D")
    # charges: "#   Z          covCN         q      C6AA      α(0)"
    rows = _table_after(
        text, "covCN         q", r"\s*(\d+)\s+(\d+)\s+([A-Za-z]{1,2})\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)"
    )
    if rows:
        out["charges"]["xtb"] = [float(m.group(5)) for m in rows]
    # frequencies (eigval lines after "projected vibrational frequencies")
    k = text.rfind("vibrational frequencies")
    if k >= 0:
        fr = []
        for m in re.finditer(r"^\s*eigval\s*:(.*)$", text[k:], re.M):
            fr += [float(x) for x in m.group(1).split()]
        fr = [f for f in fr if abs(f) > 1e-6]
        out["modes"] = [{"freq": f, "ir": None, "vectors": []} for f in fr]
        _modes_params(out)
    _param(out, "zpe", "ZPE", _last_num(r"zero point energy\s+" + NUM, text), "Eh")
    _param(out, "h", "H", _last_num(r"TOTAL ENTHALPY\s+" + NUM, text), "Eh")
    _param(out, "g", "G", _last_num(r"TOTAL FREE ENERGY\s+" + NUM, text), "Eh")
    return out


def _last_num(pattern: str, text: str) -> float | None:
    m = re.findall(pattern, text)
    return _f(m[-1]) if m else None


# --- xyz trajectories and Molden --------------------------------------------------------------


def _xyz_frames(text: str) -> list[dict]:
    lines = text.splitlines()
    frames, i = [], 0
    while i < len(lines):
        s = lines[i].strip()
        if not s:
            i += 1
            continue
        try:
            n = int(s.split()[0])
        except ValueError:
            break
        comment = lines[i + 1] if i + 1 < len(lines) else ""
        atoms = []
        for ln in lines[i + 2 : i + 2 + n]:
            p = ln.split()
            atoms.append((p[0].capitalize(), float(p[1]), float(p[2]), float(p[3])))
        m = re.search(r"energy:?\s*(-?\d+\.\d+)", comment, re.I) or re.fullmatch(
            r"\s*(-?\d+\.\d+)\s*", comment
        )
        frames.append({"xyz": _xyz(atoms, comment.strip()), "e": float(m.group(1)) if m else None})
        i += 2 + n
    return frames


def _trajectory(text: str, name: str) -> dict:
    frames = _xyz_frames(text)
    if not frames:
        raise ViewError("No structures in this file.")
    out = _new("xyz", "xtb" if "xtb" in text[:2000] else "")
    out["xyz"] = frames[-1]["xyz"]
    out["steps"] = frames if len(frames) > 1 else []
    out["ok"] = True
    _param(out, "frames", "Structures", len(frames))
    if frames[-1]["e"] is not None:
        _param(out, "energy", "Last energy", frames[-1]["e"], "Eh")
    return out


def _molden(text: str) -> dict:
    out = _new("molden", "")
    sec = {
        m.group(1).upper(): (m.end(), m.group(2))
        for m in re.finditer(r"^\[([^\]]+)\]([^\n]*)", text, re.M)
    }

    def body(name: str) -> list[str]:
        if name not in sec:
            return []
        start = sec[name][0]
        nxt = text.find("\n[", start)
        return text[start : nxt if nxt > 0 else None].splitlines()[1:]

    atoms = []
    if "ATOMS" in sec:
        scale = BOHR if "AU" in sec["ATOMS"][1].upper() else 1.0
        for ln in body("ATOMS"):
            p = ln.split()
            if len(p) >= 6:
                atoms.append((p[0].capitalize(), *(float(x) * scale for x in p[3:6])))
    elif "FR-COORD" in sec:
        for ln in body("FR-COORD"):
            p = ln.split()
            if len(p) >= 4:
                atoms.append((p[0].capitalize(), *(float(x) * BOHR for x in p[1:4])))
    out["xyz"] = _xyz(atoms, "Molden geometry") if atoms else ""
    freqs = [float(ln.split()[0]) for ln in body("FREQ") if ln.strip()]
    ints = [float(ln.split()[0]) for ln in body("INT") if ln.strip()]
    vecs: list[list[list[float]]] = []
    cur: list[list[float]] | None = None
    for ln in body("FR-NORM-COORD"):
        if ln.strip().lower().startswith("vibration"):
            cur = []
            vecs.append(cur)
        elif cur is not None and ln.split():
            cur.append([float(x) for x in ln.split()[:3]])
    out["modes"] = [
        {
            "freq": f,
            "ir": ints[i] if i < len(ints) else None,
            "vectors": vecs[i] if i < len(vecs) else [],
        }
        for i, f in enumerate(freqs)
        if abs(f) > 1e-6
    ]
    en, occ, spin = [], [], []
    for m in re.finditer(
        r"Ene=\s*(-?\d+\.\d+(?:[EeDd][-+]?\d+)?)(.*?)Occup=\s*(-?\d+\.\d+)", text, re.S
    ):
        sp = "Beta" if "Beta" in m.group(2) else "Alpha"
        spin.append(sp)
        en.append(_f(m.group(1)))
        occ.append(float(m.group(3)))
    alpha = [(e, o) for e, o, s in zip(en, occ, spin, strict=True) if s == "Alpha"]
    if alpha:
        alpha.sort()
        out["orbitals"] = _frontier([o for _e, o in alpha], [e for e, _o in alpha])
    out["ok"] = bool(atoms)
    _param(out, "program", "Program", "Molden file")
    _modes_params(out)
    _orbital_params(out)
    return out


# --- dispatch ---------------------------------------------------------------------------------


def kind_of(name: str, text: str) -> str:
    low = name.lower()
    head = text[:4000]
    if low.endswith(".hess") or head.lstrip().startswith("$orca_hessian_file"):
        return "hess"
    if low.endswith(".engrad") or "# The current gradient in Eh/bohr" in head:
        return "engrad"
    if low.endswith((".fchk", ".fch")) or re.search(r"^Number of atoms\s+I\s+\d+", head, re.M):
        return "fchk"
    if low.endswith((".molden", ".mold", ".molf")) or "[Molden Format]" in head:
        return "molden"
    if low.endswith((".cube", ".cub")):
        return "cube"
    prog = dftout.program_of(text)
    if prog:
        return prog
    if "x T B" in head or "xtb version" in head or "normal termination of xtb" in text[-3000:]:
        return "xtb"
    if re.match(r"\s*\d+\s*\n", text):
        return "xyz"
    return ""


def read(name: str, text: str) -> dict:
    """One file → what the viewer shows. ViewError when it cannot be read."""
    kind = kind_of(name, text)
    try:
        if kind == "orca":
            out = _orca(text)
        elif kind == "gaussian":
            out = _gaussian(text)
        elif kind == "xtb":
            out = _xtb(text)
        elif kind == "hess":
            out = _orca_hess(text)
        elif kind == "engrad":
            out = _orca_engrad(text)
        elif kind == "fchk":
            out = _fchk(text)
        elif kind == "molden":
            out = _molden(text)
        elif kind == "xyz":
            out = _trajectory(text, name)
        elif kind == "cube":
            raise ViewError("Cube files are shown in the browser; they need not be sent.")
        else:
            raise ViewError(
                "Not a file this viewer reads (ORCA, Gaussian, xtb, .fchk, .molden, .hess, "
                ".engrad, .xyz or .cube)."
            )
    except ViewError:
        raise
    except (ValueError, IndexError, KeyError) as e:
        raise ViewError(f"Could not read this {kind or 'file'}: {e}") from e
    out["name"] = name
    out["symbols"] = _symbols(out["xyz"]) if out.get("xyz") else []
    if not out["xyz"] and out["steps"]:
        out["xyz"] = out["steps"][-1]["xyz"]
        out["symbols"] = _symbols(out["xyz"])
    # modes without vectors can't be animated; keep the frequencies for the table
    return out
