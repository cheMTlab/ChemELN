"""Which orbitals make an excited state, and what kind they are: (n,π*), (π,π*), (σ,σ*)…

* sTDA amplitudes per state: "-0.98(  14->  15)" → HOMO→LUMO (HOMO = electrons/2, closed shell).
* Orbital type from the MO coefficients (Molden): for every atom, the p coefficients are split
  into the part along the local π axis (perpendicular to the plane of the atom and its
  neighbours) and the in-plane part; π orbitals live out of plane, lone pairs (n) in plane on
  N, O, S. Coefficient squares are used as weights (a Mulliken-like approximation).
"""

from __future__ import annotations

import re

import numpy as np

HETERO = {"N", "O", "S", "Se", "P"}
COVALENT = {
    "H": 0.32,
    "C": 0.76,
    "N": 0.71,
    "O": 0.66,
    "F": 0.57,
    "P": 1.07,
    "S": 1.05,
    "Cl": 1.02,
    "Br": 1.20,
    "I": 1.39,
    "B": 0.84,
    "Si": 1.11,
    "Se": 1.20,
}


def parse_amplitudes(text: str) -> dict[int, list[tuple[float, int, int]]]:
    """{state: [(amplitude, occupied, virtual), …]} from the stda output (1-based orbitals)."""
    out: dict[int, list] = {}
    on = False
    for line in text.splitlines():
        if re.search(r"state\s+eV\s+nm\s+fL", line):
            on = True
            continue
        if not on:
            continue
        m = re.match(r"\s*(\d+)\s+-?\d+\.\d+\s+\d+\.\d+\s+\d+\.\d+", line)
        if not m:
            if out:
                break
            continue
        amps = [
            (float(a), int(i), int(j))
            for a, i, j in re.findall(r"(-?\d+\.\d+)\(\s*(\d+)\s*->\s*(\d+)\)", line)
        ]
        out[int(m.group(1))] = amps
    return out


def parse_electrons(text: str) -> int | None:
    m = re.search(r"number of electrons\s*:\s*(\d+)", text)
    return int(m.group(1)) if m else None


def parse_active_occupied(text: str) -> int | None:
    """sTDA numbers orbitals inside its active space (low-lying core orbitals are dropped):
    the HOMO is the number of active occupied orbitals ("oMOs in TDA")."""
    m = re.search(r"oMOs in TDA:\s*(\d+)", text)
    return int(m.group(1)) if m else None


def label(index: int, homo: int) -> str:
    """1-based orbital number → HOMO, HOMO-1, LUMO, LUMO+2…"""
    if index <= homo:
        d = homo - index
        return "HOMO" if d == 0 else f"HOMO−{d}"
    d = index - homo - 1
    return "LUMO" if d == 0 else f"LUMO+{d}"


def _normals(atoms) -> tuple[list[np.ndarray], list[bool]]:
    """Local π axis per atom (normal of the plane through the atom and its bonded neighbours;
    an atom with one neighbour borrows the neighbour's plane: the O of C=O), and whether the
    atom can be part of a π system (sp/sp2 carbon, or a heteroatom bonded to one): the
    out-of-plane lone pair of water or an ether is n, not π."""
    pos = [a[2] * 0.529177 for a in atoms]  # parse_molden keeps bohr
    sym = [a[0].capitalize() for a in atoms]
    n = len(atoms)
    nb = [[] for _ in range(n)]
    for i in range(n):
        for j in range(i + 1, n):
            cut = (COVALENT.get(sym[i], 0.8) + COVALENT.get(sym[j], 0.8)) * 1.25
            if np.linalg.norm(pos[i] - pos[j]) < cut:
                nb[i].append(j)
                nb[j].append(i)
    centre = np.mean(pos, axis=0)
    _u, _s, vt = np.linalg.svd(np.array(pos) - centre)
    global_normal = vt[-1]
    normals: list[np.ndarray | None] = [None] * n
    for i in range(n):
        pts = [pos[i]] + [pos[j] for j in nb[i]]
        if len(pts) >= 3:
            c = np.mean(pts, axis=0)
            _u, _s, vt = np.linalg.svd(np.array(pts) - c)
            normals[i] = vt[-1]
    for i in range(n):
        if normals[i] is None:
            borrowed = next((normals[j] for j in nb[i] if normals[j] is not None), None)
            normals[i] = borrowed if borrowed is not None else global_normal
    unsat = [
        (sym[i] in ("C", "B") and len(nb[i]) <= 3)
        or (sym[i] == "N" and len(nb[i]) <= 2)
        or (sym[i] in ("O", "S") and len(nb[i]) == 1 and sym[nb[i][0]] != "H")
        for i in range(n)
    ]
    pi_capable = [unsat[i] or (sym[i] in HETERO and any(unsat[j] for j in nb[i])) for i in range(n)]
    return normals, pi_capable  # type: ignore[return-value]


def mo_character(mol: dict, index: int, occupied: bool) -> dict:
    """Type of molecular orbital `index` (0-based in mol['mos']): π / n / σ, or π* / σ*."""
    atoms, shells = mol["atoms"], mol["shells"]
    normals, pi_capable = _normals(atoms)
    c = mol["mos"][index]["coefs"]
    k = 0
    tot = out_plane = hetero_in = 0.0
    per_atom = np.zeros(len(atoms))
    for atom, ang, _e, _c in shells:
        nf = (
            1
            if ang == 0
            else 3
            if ang == 1
            else (5 if mol.get("spherical_d") else 6)
            if ang == 2
            else 10
        )
        block = c[k : k + nf]
        k += nf
        w = float(np.sum(block**2))
        tot += w
        per_atom[atom] += w
        sym = atoms[atom][0].capitalize()
        if ang == 1:
            proj = float(np.dot(block, normals[atom])) ** 2
            if pi_capable[atom]:
                out_plane += proj
                if sym in HETERO:
                    hetero_in += w - proj
            elif sym in HETERO:
                hetero_in += w  # a lone pair on a saturated heteroatom, whatever its direction
        elif ang == 0 and sym in HETERO:
            hetero_in += w
    if tot <= 0:
        return {"type": "?", "pi": 0.0, "lone_pair": 0.0, "atoms": []}
    pi, lp = out_plane / tot, hetero_in / tot
    if occupied:
        kind = "π" if pi >= 0.6 else "n" if lp >= 0.35 else "σ"
    else:
        kind = "π*" if pi >= 0.55 else "σ*"
    top = np.argsort(per_atom)[::-1][:4]
    return {
        "type": kind,
        "pi": round(pi, 2),
        "lone_pair": round(lp, 2),
        "atoms": [f"{atoms[i][0].capitalize()}{i + 1}" for i in top if per_atom[i] / tot > 0.08],
    }


def state_character(
    amps: list[tuple[float, int, int]], homo: int, mol: dict | None, offset: int = 0
) -> dict:
    """The orbitals of one excited state, their weights and, with orbitals, its character.
    `homo`: HOMO in the amplitudes' numbering; `offset`: orbitals dropped below the active
    space (added back to find the orbital in the full set)."""
    total = sum(a * a for a, _i, _j in amps) or 1.0
    rows = []
    for a, i, j in sorted(amps, key=lambda x: -abs(x[0])):
        row = {"from": label(i, homo), "to": label(j, homo), "weight": round(100 * a * a / total)}
        if mol is not None:
            alpha = sorted(
                (n for n, m in enumerate(mol["mos"]) if not m["spin"].startswith("beta")),
                key=lambda n: mol["mos"][n]["energy"],
            )
            fi, fj = i + offset, j + offset
            if 0 < fi <= len(alpha) and 0 < fj <= len(alpha):
                row["from_type"] = mo_character(mol, alpha[fi - 1], True)["type"]
                row["to_type"] = mo_character(mol, alpha[fj - 1], False)["type"]
        rows.append(row)
    out: dict = {"transitions": rows}
    if rows and "from_type" in rows[0]:
        out["character"] = f"({rows[0]['from_type']},{rows[0]['to_type']})"
    return out


def triplet_character(mol: dict) -> dict:
    """T1 from the open-shell orbitals of the optimised triplet: the two singly occupied ones."""
    alpha = [(n, m) for n, m in enumerate(mol["mos"]) if not m["spin"].startswith("beta")]
    beta = [(n, m) for n, m in enumerate(mol["mos"]) if m["spin"].startswith("beta")]
    if beta:
        n_a = sum(1 for _n, m in alpha if m["occ"] > 0.5)
        n_b = sum(1 for _n, m in beta if m["occ"] > 0.5)
        occ_alpha = sorted((x for x in alpha if x[1]["occ"] > 0.5), key=lambda x: x[1]["energy"])
        somos = [n for n, _m in occ_alpha[n_b:n_a]] if n_a > n_b else []
    else:  # restricted open shell: occupation 1
        somos = [n for n, m in alpha if 0.5 < m["occ"] < 1.5]
    somos = sorted(somos, key=lambda n: mol["mos"][n]["energy"])[-2:]
    if len(somos) < 2:
        return {}
    low = mo_character(mol, somos[0], True)
    high = mo_character(mol, somos[1], True)
    upper = {"π": "π*", "σ": "σ*"}.get(high["type"], high["type"])
    return {"character": f"({low['type']},{upper})", "somo_low": low, "somo_high": high}
