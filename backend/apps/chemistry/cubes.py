"""Orbitals and densities on a grid (Gaussian cube files) from xtb's molden output.

xtb writes its minimal valence basis as contracted Gaussians in molden format. Molecular
orbitals, the total density and the spin density are evaluated on a grid here with numpy, so
the browser can draw isosurfaces (3Dmol.js). Molden conventions: primitives are normalised,
the contraction is normalised afterwards; Cartesian d functions unless [5D] is given.
"""

from __future__ import annotations

import math
import re

import numpy as np

BOHR = 0.52917721067

# Cartesian exponents per shell, in molden order
CART = {
    0: [(0, 0, 0)],
    1: [(1, 0, 0), (0, 1, 0), (0, 0, 1)],
    2: [(2, 0, 0), (0, 2, 0), (0, 0, 2), (1, 1, 0), (1, 0, 1), (0, 1, 1)],
}
L_OF = {"s": 0, "p": 1, "d": 2, "sp": -1}


def _dfact(n: int) -> float:
    return float(np.prod(np.arange(n, 0, -2))) if n > 0 else 1.0


def _prim_norm(alpha: float, lx: int, ly: int, lz: int) -> float:
    lsum = lx + ly + lz
    return math.sqrt(
        (2 * alpha / math.pi) ** 1.5
        * (4 * alpha) ** lsum
        / (_dfact(2 * lx - 1) * _dfact(2 * ly - 1) * _dfact(2 * lz - 1))
    )


def parse_molden(text: str) -> dict:
    sections = re.split(r"^\[", text, flags=re.M)
    atoms, shells, mos = [], [], []
    spherical_d = "[5D]" in text or "[5D7F]" in text
    for sec in sections:
        head, _, body = sec.partition("\n")
        name = head.split("]")[0].strip().lower()
        if name == "atoms":
            unit = 1.0 if "au" in head.lower() else 1 / BOHR
            for line in body.splitlines():
                p = line.split()
                if len(p) >= 6:
                    atoms.append((p[0], int(p[2]), np.array([float(v) for v in p[3:6]]) * unit))
        elif name == "gto":
            lines = [x for x in body.splitlines()]
            i = 0
            atom = -1
            while i < len(lines):
                p = lines[i].split()
                if len(p) == 2 and p[0].isdigit() and p[1] == "0":
                    atom = int(p[0]) - 1
                    i += 1
                    continue
                if len(p) >= 2 and p[0].lower() in L_OF:
                    lab, n = p[0].lower(), int(p[1])
                    prims = [lines[i + 1 + k].replace("D", "E").split() for k in range(n)]
                    exps = np.array([float(x[0]) for x in prims])
                    if lab == "sp":
                        shells.append((atom, 0, exps, np.array([float(x[1]) for x in prims])))
                        shells.append((atom, 1, exps, np.array([float(x[2]) for x in prims])))
                    else:
                        shells.append(
                            (atom, L_OF[lab], exps, np.array([float(x[1]) for x in prims]))
                        )
                    i += 1 + n
                    continue
                i += 1
        elif name == "mo":
            cur = None
            for line in body.splitlines():
                s = line.strip()
                if not s:
                    continue
                if "=" in s:
                    k, v = (x.strip() for x in s.split("=", 1))
                    if k.lower() == "sym" or cur is None or cur.get("_coefs"):
                        if cur is not None:
                            mos.append(cur)
                        cur = {"energy": 0.0, "occ": 0.0, "spin": "alpha", "_coefs": {}}
                    if k.lower() == "ene":
                        cur["energy"] = float(v)
                    elif k.lower() == "occup":
                        cur["occ"] = float(v)
                    elif k.lower() == "spin":
                        cur["spin"] = v.lower()
                else:
                    p = s.split()
                    if len(p) == 2 and cur is not None:
                        cur["_coefs"][int(p[0]) - 1] = float(p[1].replace("D", "E"))
            if cur is not None:
                mos.append(cur)
    nbf = sum(len(CART[sh[1]]) if not (sh[1] == 2 and spherical_d) else 5 for sh in shells)
    for mo in mos:
        c = np.zeros(nbf)
        for k, v in mo.pop("_coefs").items():
            if k < nbf:
                c[k] = v
        mo["coefs"] = c
    return {"atoms": atoms, "shells": shells, "mos": mos, "spherical_d": spherical_d, "nbf": nbf}


def _basis_on_points(mol: dict, pts: np.ndarray) -> np.ndarray:
    """Values of every (contracted, normalised) basis function at the points: (npts, nbf)."""
    cols = []
    for atom, ang, exps, coefs in mol["shells"]:
        r = pts - mol["atoms"][atom][2]
        r2 = (r * r).sum(1)
        cart = []
        for lx, ly, lz in CART[ang]:
            norms = (
                np.array([_prim_norm(a, lx, ly, lz) for a in exps])
                if mol.get("normalise_primitives", False)
                else np.ones(len(exps))
            )
            # normalise the contraction
            s = 0.0
            for i, ai in enumerate(exps):
                for j, aj in enumerate(exps):
                    p = ai + aj
                    s += (
                        coefs[i]
                        * coefs[j]
                        * norms[i]
                        * norms[j]
                        * (math.pi / p) ** 1.5
                        * _dfact(2 * lx - 1)
                        * _dfact(2 * ly - 1)
                        * _dfact(2 * lz - 1)
                        / (2 * p) ** (lx + ly + lz)
                    )
            radial = (coefs * norms)[None, :] * np.exp(-np.outer(r2, exps))
            val = radial.sum(1) / math.sqrt(s) * r[:, 0] ** lx * r[:, 1] ** ly * r[:, 2] ** lz
            cart.append(val)
        if ang == 2 and mol["spherical_d"]:
            xx, yy, zz, xy, xz, yz = cart
            cart = [zz - 0.5 * (xx + yy), xz, yz, math.sqrt(3) / 2 * (xx - yy), xy]
        cols.extend(cart)
    return np.stack(cols, axis=1)


def grid_for(mol: dict, step: float = 0.3, margin: float = 4.0, max_points: int = 70):
    xyz = np.array([a[2] for a in mol["atoms"]])
    lo, hi = xyz.min(0) - margin, xyz.max(0) + margin
    n = np.minimum(np.ceil((hi - lo) / step).astype(int) + 1, max_points)
    steps = (hi - lo) / (n - 1)
    return lo, steps, n


def field(mol: dict, what: str) -> tuple[np.ndarray, tuple]:
    """Values of an orbital ("mo:<index>"), the spin density or the density on the grid."""
    lo, steps, n = grid_for(mol)
    gx = [lo[k] + steps[k] * np.arange(n[k]) for k in range(3)]
    pts = np.stack(np.meshgrid(*gx, indexing="ij"), -1).reshape(-1, 3)
    out = np.zeros(len(pts))
    chunk = 20000
    mos = mol["mos"]
    for s in range(0, len(pts), chunk):
        phi = _basis_on_points(mol, pts[s : s + chunk])
        if what.startswith("mo:"):
            out[s : s + chunk] = phi @ mos[int(what[3:])]["coefs"]
        else:
            acc = np.zeros(len(phi))
            for mo in mos:
                occ = mo["occ"]
                if occ <= 1e-6:
                    continue
                v = (phi @ mo["coefs"]) ** 2
                if what == "density":
                    acc += occ * v
                else:  # spin density: alpha minus beta, or singly occupied orbitals
                    if mo["spin"].startswith("beta"):
                        acc -= occ * v
                    elif any(m["spin"].startswith("beta") for m in mos):
                        acc += occ * v
                    else:
                        acc += min(occ, 2 - occ) * v
            out[s : s + chunk] = acc
    return out.reshape(n), (lo, steps, n)


def to_cube(mol: dict, values: np.ndarray, grid: tuple, title: str) -> str:
    lo, steps, n = grid
    lines = [
        f" CheMTlab {title}",
        " generated from xtb molden output",
        f"{len(mol['atoms']):5d} {lo[0]:12.6f} {lo[1]:12.6f} {lo[2]:12.6f}",
    ]
    for k in range(3):
        v = [0.0, 0.0, 0.0]
        v[k] = steps[k]
        lines.append(f"{n[k]:5d} {v[0]:12.6f} {v[1]:12.6f} {v[2]:12.6f}")
    for _sym, z, pos in mol["atoms"]:
        lines.append(f"{z:5d} {float(z):12.6f} {pos[0]:12.6f} {pos[1]:12.6f} {pos[2]:12.6f}")
    flat = values.reshape(n[0], n[1], n[2])
    body = []
    for i in range(n[0]):
        for j in range(n[1]):
            row = flat[i, j]
            for k in range(0, n[2], 6):
                body.append(" ".join(f"{x:12.5E}" for x in row[k : k + 6]))
    return "\n".join(lines + body) + "\n"


def frontier(mol: dict) -> dict:
    """Index of HOMO/LUMO (alpha set) and the energies around them in eV."""
    ha = 27.211386245988
    alpha = [(i, m) for i, m in enumerate(mol["mos"]) if not m["spin"].startswith("beta")]
    occ = [i for i, m in alpha if m["occ"] > 0.5]
    vir = [i for i, m in alpha if m["occ"] <= 0.5]
    homo = max(occ, key=lambda i: mol["mos"][i]["energy"]) if occ else None
    lumo = min(vir, key=lambda i: mol["mos"][i]["energy"]) if vir else None
    out = {"homo": homo, "lumo": lumo, "levels": []}
    ordered = sorted(alpha, key=lambda t: t[1]["energy"])
    idx = [i for i, _ in ordered]
    if homo is not None:
        pos = idx.index(homo)
        for i in idx[max(0, pos - 3) : pos + 5]:
            m = mol["mos"][i]
            out["levels"].append({"index": i, "ev": round(m["energy"] * ha, 3), "occ": m["occ"]})
    if homo is not None and lumo is not None:
        out["gap_ev"] = round((mol["mos"][lumo]["energy"] - mol["mos"][homo]["energy"]) * ha, 3)
    return out
