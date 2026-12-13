"""Steric descriptors from a 3D geometry (numpy and RDKit's FreeSASA only).

- Sterimol L, B1, B5 (Verloop 1976; Bondi radii, as in morfeus and Paton's wSterimol;
  L measured from an H as atom 1 gets +0.40 Å, the C–H vs C–C bond length):
  a substituent seen along the bond from the atom it is attached to (atom 1) to its first atom
  (atom 2). L: how far it reaches along that axis; B1: its narrowest width and B5: its widest,
  perpendicular to the axis. Values differ from the original CPK-radius tables by ~0.1–0.2 Å.
- Percent buried volume %Vbur (Hillier/Nolan; SambVca, Falivene et al. 2019): the share of a
  3.5 Å sphere around one atom (a metal, a catalyst's reactive atom) filled by the rest of the
  molecule, atoms with Bondi radii scaled by 1.17, hydrogens left out by default, as SambVca.
- Solvent-accessible surface area (Shrake–Rupley-type, FreeSASA with probe 1.4 Å) and the
  van der Waals volume.
"""

from __future__ import annotations

import numpy as np

# Bondi 1964 (H 1.10, Rowland & Taylor 1996); others 2.0 Å
BONDI = {
    "H": 1.10, "B": 1.92, "C": 1.70, "N": 1.55, "O": 1.52, "F": 1.47, "Si": 2.10, "P": 1.80,
    "S": 1.80, "Cl": 1.75, "Br": 1.85, "I": 1.98, "Se": 1.90, "Li": 1.82, "Na": 2.27, "K": 2.75,
    "Mg": 1.73, "Ni": 1.63, "Cu": 1.40, "Zn": 1.39, "Pd": 1.63, "Ag": 1.72, "Pt": 1.75,
    "Au": 1.66, "Sn": 2.17, "Ga": 1.87, "As": 1.85,
}  # fmt: skip
COVALENT = {
    "H": 0.31, "B": 0.84, "C": 0.76, "N": 0.71, "O": 0.66, "F": 0.57, "Si": 1.11, "P": 1.07,
    "S": 1.05, "Cl": 1.02, "Br": 1.20, "I": 1.39,
}  # fmt: skip


class StericError(ValueError):
    pass


def parse_xyz(xyz: str) -> tuple[list[str], np.ndarray]:
    lines = xyz.strip().splitlines()
    try:
        n = int(lines[0].split()[0])
        rows = [ln.split() for ln in lines[2 : n + 2]]
        els = [r[0].capitalize() for r in rows]
        pos = np.array([[float(x) for x in r[1:4]] for r in rows])
    except (ValueError, IndexError) as e:
        raise StericError("Could not read the geometry.") from e
    if len(els) != n:
        raise StericError("The geometry is incomplete.")
    return els, pos


def _radius(el: str) -> float:
    return BONDI.get(el, 2.0)


def bonds(els: list[str], pos: np.ndarray) -> list[set[int]]:
    """Neighbours from covalent radii (+0.45 Å)."""
    r = np.array([COVALENT.get(e, 1.5) for e in els])
    d = np.linalg.norm(pos[:, None] - pos[None], axis=-1)
    adj = (d < r[:, None] + r[None] + 0.45) & (d > 0.1)
    return [set(np.nonzero(row)[0].tolist()) for row in adj]


def substituent(els: list[str], pos: np.ndarray, a: int, b: int) -> list[int]:
    """Atoms on b's side of the a–b bond (b included)."""
    nb = bonds(els, pos)
    if b not in nb[a]:
        raise StericError(f"Atoms {a + 1} and {b + 1} are not bonded.")
    seen, stack = {b}, [b]
    while stack:
        i = stack.pop()
        for j in nb[i]:
            if j == a and i == b:
                continue
            if j not in seen:
                seen.add(j)
                stack.append(j)
    if a in seen:
        raise StericError("That bond is in a ring: Sterimol needs a substituent to cut off.")
    return sorted(seen)


def sterimol(xyz: str, a: int, b: int) -> dict:
    els, pos = parse_xyz(xyz)
    sub = substituent(els, pos, a, b)
    axis = pos[b] - pos[a]
    axis /= np.linalg.norm(axis)
    rel = pos[sub] - pos[a]
    rad = np.array([_radius(els[i]) for i in sub])
    along = rel @ axis
    perp = rel - np.outer(along, axis)
    length = float(np.max(along + rad))
    if els[a] == "H":  # an H in place of the rest of the molecule: C–H is 0.40 Å shorter than
        length += 0.40  # the C–C bond of Verloop's definition (the correction morfeus applies)
    # widths in every direction perpendicular to the axis, 0.5° apart
    u = np.cross(axis, [1.0, 0, 0] if abs(axis[0]) < 0.9 else [0, 1.0, 0])
    u /= np.linalg.norm(u)
    v = np.cross(axis, u)
    ang = np.radians(np.arange(0, 360, 0.5))
    dirs = np.outer(np.cos(ang), u) + np.outer(np.sin(ang), v)
    extent = np.max(perp @ dirs.T + rad[:, None], axis=0)
    b5 = float(np.max(np.linalg.norm(perp, axis=1) + rad))
    return {
        "L": round(length, 2),
        "B1": round(float(np.min(extent)), 2),
        "B5": round(b5, 2),
        "atoms": len(sub),
        "bond": f"{els[a]}{a + 1}–{els[b]}{b + 1}",
    }


def buried_volume(
    xyz: str, center: int, radius: float = 3.5, include_h: bool = False, spacing: float = 0.1
) -> dict:
    els, pos = parse_xyz(xyz)
    if not 0 <= center < len(els):
        raise StericError("No such atom.")
    keep = [i for i in range(len(els)) if i != center and (include_h or els[i] != "H")]
    c = pos[center]
    g = np.arange(-radius, radius + spacing / 2, spacing)
    gx, gy, gz = np.meshgrid(g, g, g, indexing="ij")
    pts = np.stack([gx.ravel(), gy.ravel(), gz.ravel()], axis=1)
    pts = pts[np.einsum("ij,ij->i", pts, pts) <= radius * radius] + c
    filled = np.zeros(len(pts), bool)
    for i in keep:
        r = _radius(els[i]) * 1.17
        if np.linalg.norm(pos[i] - c) > radius + r:
            continue
        d2 = np.einsum("ij,ij->i", pts - pos[i], pts - pos[i])
        filled |= d2 <= r * r
    return {
        "percent_buried": round(100.0 * float(filled.mean()), 1),
        "radius": radius,
        "include_h": include_h,
        "center": f"{els[center]}{center + 1}",
    }


def surface(xyz: str) -> dict:
    """Solvent-accessible surface area (Å², probe 1.4 Å) and van der Waals volume (Å³)."""
    from rdkit import Chem
    from rdkit.Chem import rdFreeSASA

    els, pos = parse_xyz(xyz)
    mol = Chem.RWMol()
    conf = Chem.Conformer(len(els))
    for i, e in enumerate(els):
        mol.AddAtom(Chem.Atom(e))
        conf.SetAtomPosition(i, pos[i].tolist())
    m = mol.GetMol()
    m.AddConformer(conf, assignId=True)
    radii = [_radius(e) for e in els]
    sasa = rdFreeSASA.CalcSASA(m, radii)
    # van der Waals volume by Monte-Carlo-free grid (0.2 Å)
    lo, hi = pos.min(0) - 2.2, pos.max(0) + 2.2
    step = 0.2
    axes = [np.arange(lo[k], hi[k], step) for k in range(3)]
    gx, gy, gz = np.meshgrid(*axes, indexing="ij")
    pts = np.stack([gx.ravel(), gy.ravel(), gz.ravel()], axis=1)
    inside = np.zeros(len(pts), bool)
    for i, e in enumerate(els):
        r = _radius(e)
        inside |= np.einsum("ij,ij->i", pts - pos[i], pts - pos[i]) <= r * r
    vol = float(inside.sum() * step**3)
    return {"sasa": round(float(sasa), 1), "vdw_volume": round(vol, 1)}
