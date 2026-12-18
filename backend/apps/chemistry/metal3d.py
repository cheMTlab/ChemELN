"""Metal complexes in 3D: the metal stays inside its ligands.

RDKit's ETKDG has no idea of coordination geometry, and MMFF/UFF have few or no metal
parameters, so a complex usually comes out with the metal pushed out of its ligand cage. Here:

1. every metal's **coordination sites** are found: σ-donor atoms, η-groups (a Cp, an arene, an
   alkene: one site at their centre) and metal–metal bonds;
2. a **geometry** is chosen from the coordination number and the d-electron count (linear,
   trigonal planar, tetrahedral or square planar, trigonal bipyramidal or square pyramidal,
   octahedral, pentagonal bipyramidal, square antiprism, tricapped trigonal prism);
3. the sites are **assigned to the template's vertices** (the donors of a chelate side by side,
   trans pairs as drawn in 2D) and the metal–donor, donor–donor and η-ring distances are written
   into the **distance-geometry bounds**, so ETKDG builds the ligands around a correct core;
4. the structure is **optimised with GFN-FF** (xtb), which knows metals, with GFN2-xTB as the
   second try; without xtb, UFF with the metal–donor distances held;
5. the result is **checked**: every metal–donor distance in range, nothing else bonded to the
   metal, and the coordination geometry recognised again from the coordinates.
"""

from __future__ import annotations

import itertools
import math
import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
from rdkit import Chem
from rdkit import DistanceGeometry as DG
from rdkit.Chem import AllChem, rdDistGeom

from .metals import d_electrons, is_metal, oxidation_state, sites

_PT = Chem.GetPeriodicTable()


# --- templates -----------------------------------------------------------------------------


def _unit(v) -> np.ndarray:
    v = np.asarray(v, dtype=float)
    return v / np.linalg.norm(v)


def _ring(n: int, z: float = 0.0, phase: float = 0.0) -> list[np.ndarray]:
    r = math.sqrt(max(0.0, 1 - z * z))
    return [
        np.array(
            [
                r * math.cos(phase + 2 * math.pi * k / n),
                r * math.sin(phase + 2 * math.pi * k / n),
                z,
            ]
        )
        for k in range(n)
    ]


def _fibonacci(n: int) -> list[np.ndarray]:
    pts = []
    for k in range(n):
        z = 1 - 2 * (k + 0.5) / n
        r = math.sqrt(1 - z * z)
        phi = k * math.pi * (3 - math.sqrt(5))
        pts.append(np.array([r * math.cos(phi), r * math.sin(phi), z]))
    return pts


_SAPR_Z = math.cos(math.radians(57.3))
_TTP_Z = math.cos(math.radians(48.2))

TEMPLATES: dict[str, list[np.ndarray]] = {
    "single": [np.array([0.0, 0.0, 1.0])],
    "linear": [np.array([0.0, 0.0, 1.0]), np.array([0.0, 0.0, -1.0])],
    "trigonal planar": _ring(3),
    "tetrahedral": [_unit(v) for v in ((1, 1, 1), (1, -1, -1), (-1, 1, -1), (-1, -1, 1))],
    "square planar": _ring(4),
    "trigonal bipyramidal": [np.array([0.0, 0.0, 1.0]), np.array([0.0, 0.0, -1.0]), *_ring(3)],
    "square pyramidal": [np.array([0.0, 0.0, 1.0]), *_ring(4, z=-0.17)],
    "octahedral": [_unit(v) for v in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1))],  # noqa: E501
    "pentagonal bipyramidal": [np.array([0.0, 0.0, 1.0]), np.array([0.0, 0.0, -1.0]), *_ring(5)],
    "square antiprismatic": [*_ring(4, z=_SAPR_Z), *_ring(4, z=-_SAPR_Z, phase=math.pi / 4)],
    "tricapped trigonal prismatic": [
        *_ring(3, z=_TTP_Z),
        *_ring(3, z=-_TTP_Z),
        *_ring(3, phase=math.pi / 3),
    ],
}  # fmt: skip

BY_CN = {
    1: ["single"],
    2: ["linear"],
    3: ["trigonal planar"],
    4: ["tetrahedral", "square planar"],
    5: ["trigonal bipyramidal", "square pyramidal"],
    6: ["octahedral"],
    7: ["pentagonal bipyramidal"],
    8: ["square antiprismatic"],
    9: ["tricapped trigonal prismatic"],
}

_SQUARE_PLANAR_D8 = {"Pd", "Pt", "Au", "Rh", "Ir", "Ni"}


def template(name: str, cn: int) -> list[np.ndarray]:
    return TEMPLATES.get(name) or _fibonacci(cn)


def choose_geometry(mol: Chem.Mol, metal: int, st=None) -> str:
    """The coordination geometry to build, from the number of sites and the d-electron count."""
    st = st if st is not None else sites(mol, metal)
    cn = len(st)
    a = mol.GetAtomWithIdx(metal)
    ox = oxidation_state(mol, metal)
    d = d_electrons(a.GetAtomicNum(), ox)
    sym = a.GetSymbol()
    donors = [mol.GetAtomWithIdx(g[0]) for kind, g in st if kind == "sigma"]
    all_halide = (
        bool(donors)
        and len(donors) == cn
        and all(x.GetAtomicNum() in (9, 17, 35, 53) for x in donors)
    )
    if cn == 4:
        if (d == 8 and sym in _SQUARE_PLANAR_D8 and not (sym == "Ni" and all_halide)) or (
            d == 9 and sym == "Cu" and not all_halide
        ):
            return "square planar"
        return "tetrahedral"
    if cn == 5:
        oxo = any(
            mol.GetBondBetweenAtoms(metal, g[0]).GetBondTypeAsDouble() >= 2
            for kind, g in st
            if kind == "sigma"
        )
        metal_bond = any(kind == "metal" for kind, _g in st)
        if oxo or metal_bond or d == 6 or (d == 8 and sym == "Ni"):
            return "square pyramidal"
        return "trigonal bipyramidal"
    names = BY_CN.get(cn)
    return names[0] if names else f"{cn}-coordinate"


# --- distances -----------------------------------------------------------------------------


def _rcov(z: int) -> float:
    return float(_PT.GetRcovalent(z))


def bond_length(mol: Chem.Mol, metal: int, donor: int) -> float:
    """Expected metal–donor distance (Å): covalent radii (Cordero), shortened for the π-acceptor
    carbons of CO, CN and isocyanides and for multiple bonds."""
    m, a = mol.GetAtomWithIdx(metal), mol.GetAtomWithIdx(donor)
    r = _rcov(m.GetAtomicNum()) + _rcov(a.GetAtomicNum())
    b = mol.GetBondBetweenAtoms(metal, donor)
    bridging = sum(is_metal(n) for n in a.GetNeighbors()) > 1
    if (
        a.GetAtomicNum() == 6
        and not bridging
        and any(bb.GetBondType() == Chem.BondType.TRIPLE for bb in a.GetBonds())
    ):
        r -= 0.22
    if b is not None and b.GetBondTypeAsDouble() >= 2:
        r -= 0.25
    if a.GetAtomicNum() == 1:
        r -= 0.12
    return r


def _eta_geometry(mol: Chem.Mol, metal: int, group: tuple[int, ...]) -> tuple[float, float]:
    """(metal–centre distance, radius of the ring or half the C=C) for an η-group."""
    n = len(group)
    r_mc = _rcov(mol.GetAtomWithIdx(metal).GetAtomicNum()) + 0.76 - 0.08
    if n == 2:
        rad = 0.70
    elif n == 3:
        rad = 1.25
    else:
        rad = 1.42 / (2 * math.sin(math.pi / n))
    centre = math.sqrt(max(1.2**2, r_mc**2 - rad**2))
    return centre, rad


def _site_points(mol, metal, site, vertex: np.ndarray, phase: float = 0.0) -> list[np.ndarray]:
    """Positions (metal at the origin) of the atoms of one site, its vertex given."""
    kind, atoms = site
    if kind == "sigma":
        return [vertex * bond_length(mol, metal, atoms[0])]
    if kind == "metal":
        d = _rcov(mol.GetAtomWithIdx(metal).GetAtomicNum()) + _rcov(
            mol.GetAtomWithIdx(atoms[0]).GetAtomicNum()
        )
        return [vertex * d]
    centre_d, rad = _eta_geometry(mol, metal, atoms)
    c = vertex * centre_d
    helper = np.array([1.0, 0, 0]) if abs(vertex[0]) < 0.9 else np.array([0, 1.0, 0])
    u = _unit(np.cross(vertex, helper))
    w = np.cross(vertex, u)
    order = _ring_order(mol, atoms)
    n = len(order)
    pts = {}
    for k, i in enumerate(order):
        ang = phase + 2 * math.pi * k / n if n > 2 else phase + math.pi * k
        pts[i] = c + rad * (math.cos(ang) * u + math.sin(ang) * w)
    return [pts[i] for i in atoms]


def _ring_order(mol: Chem.Mol, atoms: tuple[int, ...]) -> list[int]:
    """The atoms of an η-group in bond order around the ring (or along the chain)."""
    s = set(atoms)
    adj = {
        i: [n.GetIdx() for n in mol.GetAtomWithIdx(i).GetNeighbors() if n.GetIdx() in s]
        for i in atoms
    }
    start = next((i for i in atoms if len(adj[i]) == 1), atoms[0])
    order, prev = [start], None
    while len(order) < len(atoms):
        nxt = [j for j in adj[order[-1]] if j != prev and j not in order]
        if not nxt:
            order += [i for i in atoms if i not in order]
            break
        prev = order[-1]
        order.append(nxt[0])
    return order


# --- assigning sites to vertices -----------------------------------------------------------


def _path_len(mol: Chem.Mol, a: int, b: int, avoid: int, limit: int = 4) -> int | None:
    """Bonds between two donor atoms not going through `avoid` (the metal), up to `limit`."""
    frontier, seen = {a}, {a, avoid}
    for k in range(1, limit + 1):
        nxt = set()
        for i in frontier:
            for n in mol.GetAtomWithIdx(i).GetNeighbors():
                j = n.GetIdx()
                if j == b:
                    return k
                if j not in seen and not is_metal(n):
                    seen.add(j)
                    nxt.add(j)
        frontier = nxt
    return None


def _drawn_angle(mol: Chem.Mol, metal: int, i: int, j: int) -> float | None:
    if not mol.GetNumConformers():
        return None
    conf = mol.GetConformer()
    p = np.array(conf.GetAtomPosition(metal))
    a, b = np.array(conf.GetAtomPosition(i)) - p, np.array(conf.GetAtomPosition(j)) - p
    if np.linalg.norm(a) < 1e-3 or np.linalg.norm(b) < 1e-3 or conf.Is3D():
        return None
    return math.degrees(math.acos(np.clip(np.dot(_unit(a), _unit(b)), -1, 1)))


def assign(mol: Chem.Mol, metal: int, st, geometry: str) -> list[np.ndarray]:
    """Template vertex for each site: chelating donors cis, 2D trans pairs trans."""
    verts = template(geometry, len(st))
    n = len(st)
    rep = [s[1][0] for s in st]
    want: dict[tuple[int, int], tuple[float, float]] = {}
    for x, y in itertools.combinations(range(n), 2):
        if st[x][0] == "sigma" and st[y][0] == "sigma":
            k = _path_len(mol, rep[x], rep[y], metal)
            if k is not None and k <= 4:  # chelate rings up to six-membered (acac, bpy)
                want[(x, y)] = (90.0 if k >= 2 else 60.0, 3.0)  # a chelate ring: cis
                continue
        if geometry in ("square planar", "octahedral", "linear", "trigonal bipyramidal"):
            ang = _drawn_angle(mol, metal, rep[x], rep[y])
            if ang is not None:
                want[(x, y)] = (180.0 if ang > 135 else 90.0, 0.5)
        if (
            st[x][0] == st[y][0] == "sigma"
            and mol.GetAtomWithIdx(metal).GetAtomicNum() >= 89
            and mol.GetBondBetweenAtoms(metal, rep[x]).GetBondTypeAsDouble() >= 2
            and mol.GetBondBetweenAtoms(metal, rep[y]).GetBondTypeAsDouble() >= 2
        ):
            want[(x, y)] = (180.0, 3.0)  # actinyl (UO2 2+): the two oxo groups trans
        if st[x][0] == "eta" and st[y][0] == "eta":
            want[(x, y)] = (180.0, 1.0)  # two rings as far apart as possible

    # square pyramid: an oxo (M=O) or a metal–metal bond takes the apex (vanadyl, Re2Cl8 2-)
    apex = set()
    if geometry == "square pyramidal":
        for k, (kind, atoms) in enumerate(st):
            b = mol.GetBondBetweenAtoms(metal, atoms[0])
            if kind == "metal" or (
                kind == "sigma" and b is not None and b.GetBondTypeAsDouble() >= 2
            ):
                apex.add(k)

    def cost(perm) -> float:
        c = sum(3.0 for k in apex if perm[k] != 0)
        for (x, y), (target, w) in want.items():
            ang = math.degrees(math.acos(np.clip(np.dot(verts[perm[x]], verts[perm[y]]), -1, 1)))
            c += w * ((ang - target) / 90.0) ** 2
        return c

    if n <= 7:
        best = min(itertools.permutations(range(n)), key=cost)
    else:  # greedy swaps from the identity
        best = list(range(n))
        improved = True
        while improved:
            improved = False
            for x, y in itertools.combinations(range(n), 2):
                trial = best[:]
                trial[x], trial[y] = trial[y], trial[x]
                if cost(trial) < cost(best) - 1e-9:
                    best, improved = trial, True
    return [verts[best[k]] for k in range(n)]


# --- building ------------------------------------------------------------------------------


@dataclass
class Core:
    """Target coordinates of each metal's coordination sphere, in that metal's own frame."""

    metal: int
    geometry: str
    points: dict[int, np.ndarray] = field(default_factory=dict)  # atom → position (metal at 0)
    sites: list = field(default_factory=list)
    vertices: list = field(default_factory=list)


def cores(mol: Chem.Mol) -> list[Core]:
    out = []
    for a in mol.GetAtoms():
        if not is_metal(a) or not a.GetDegree():
            continue
        m = a.GetIdx()
        st = sites(mol, m)
        if not st:
            continue
        geom = choose_geometry(mol, m, st)
        verts = assign(mol, m, st, geom)
        core = Core(m, geom, sites=st, vertices=verts)
        core.points[m] = np.zeros(3)
        for s, v in zip(st, verts, strict=True):
            for i, p in zip(s[1], _site_points(mol, m, s, v), strict=True):
                core.points[i] = p
        out.append(core)
    return out


def _ligands_only(mh: Chem.Mol) -> Chem.Mol:
    """The molecule with every bond to a metal removed: RDKit's distance bounds then assume
    nothing about angles at the metal (it would treat it like an sp3 carbon)."""
    rw = Chem.RWMol(mh)
    for b in sorted(
        (b for b in mh.GetBonds() if is_metal(b.GetBeginAtom()) or is_metal(b.GetEndAtom())),
        key=lambda b: -b.GetIdx(),
    ):
        rw.RemoveBond(b.GetBeginAtomIdx(), b.GetEndAtomIdx())
    m = rw.GetMol()
    m.UpdatePropertyCache(strict=False)
    return m


def _angle_range(a: int, b: float, angles: tuple[float, float]) -> tuple[float, float]:
    """Distance range between the ends of a–(vertex)–b for an angle range at the vertex."""
    lo_a, hi_a = (math.radians(x) for x in angles)
    d = [math.sqrt(a * a + b * b - 2 * a * b * math.cos(t)) for t in (lo_a, hi_a)]
    return min(d), max(d)


def _bond_guess(mh: Chem.Mol, i: int, j: int) -> float:
    """Length of a ligand bond from covalent radii and the bond order."""
    b = mh.GetBondBetweenAtoms(i, j)
    r = _rcov(mh.GetAtomWithIdx(i).GetAtomicNum()) + _rcov(mh.GetAtomWithIdx(j).GetAtomicNum())
    order = b.GetBondTypeAsDouble() if b is not None else 1.0
    return r - {1.0: 0.0, 1.5: 0.07, 2.0: 0.12, 3.0: 0.2}.get(order, 0.0)


def _bounds(mh: Chem.Mol, cs: list[Core], slack: float = 0.06) -> np.ndarray:
    bm = rdDistGeom.GetMoleculeBoundsMatrix(_ligands_only(mh))
    n = mh.GetNumAtoms()

    def setb(i, j, lo, hi):
        if i == j:
            return
        a, b = (i, j) if i < j else (j, i)
        bm[a][b] = hi  # upper triangle: upper bound
        bm[b][a] = lo  # lower triangle: lower bound

    for core in cs:
        m = core.metal
        for s, _v in zip(core.sites, core.vertices, strict=True):
            kind, atoms = s
            for i in atoms:
                d_mi = float(np.linalg.norm(core.points[i]))
                for nb in mh.GetAtomWithIdx(i).GetNeighbors():
                    x = nb.GetIdx()
                    if x == m or is_metal(nb) or x in core.points:
                        continue
                    b = mh.GetBondBetweenAtoms(i, x)
                    d_ix = _bond_guess(mh, i, x)
                    if kind == "eta":
                        # substituents and hydrogens of a ring point away from the metal, close to
                        # the ring plane (bent a little away from the metal)
                        lo, hi = _angle_range(d_mi, d_ix, (115.0, 140.0))
                    elif sum(is_metal(q) for q in mh.GetAtomWithIdx(i).GetNeighbors()) > 1:
                        lo, hi = _angle_range(d_mi, d_ix, (110.0, 180.0))  # a bridging donor
                    elif b.GetBondType() == Chem.BondType.TRIPLE:
                        lo, hi = _angle_range(d_mi, d_ix, (165.0, 180.0))  # M–C≡O, M–C≡N, M–N≡C
                    elif mh.GetAtomWithIdx(i).GetIsAromatic() or b.GetBondTypeAsDouble() >= 1.5:
                        lo, hi = _angle_range(d_mi, d_ix, (112.0, 135.0))
                    else:
                        lo, hi = _angle_range(d_mi, d_ix, (100.0, 135.0))
                    setb(m, x, lo, hi)
    for core in cs:
        idx = list(core.points)
        # a donor bridging two metals (μ-CO, μ-Cl) cannot sit on a vertex of both: only its
        # distances to the metals are held
        bridging = {
            i for i in idx
            if i != core.metal and sum(is_metal(nb) for nb in mh.GetAtomWithIdx(i).GetNeighbors()) > 1  # noqa: E501
        }  # fmt: skip
        for i, j in itertools.combinations(idx, 2):
            if (i in bridging or j in bridging) and core.metal not in (i, j):
                if is_metal(mh.GetAtomWithIdx(i)) or is_metal(mh.GetAtomWithIdx(j)):
                    continue  # that metal's own pass holds its bond to the bridging donor
                # free on its own, but two donors of one metal are never as far apart as two
                # unrelated atoms (RDKit's van der Waals bound would make μ-CO impossible)
                di, dj = (float(np.linalg.norm(core.points[k])) for k in (i, j))
                setb(i, j, 2.0, di + dj)
                continue
            d = float(np.linalg.norm(core.points[i] - core.points[j]))
            # η-ring atoms of two different sites can turn: only the metal and σ donors are fixed
            if _rotatable_pair(core, i, j):
                lo, hi = _ring_pair_range(core, i, j)
                setb(i, j, lo, hi)
            else:
                setb(i, j, max(0.5, d - slack), d + slack)
    for i in range(n):
        for j in range(i + 1, n):
            if bm[j][i] > bm[i][j]:
                bm[j][i] = bm[i][j]
    return bm


def _site_of(core: Core, atom: int) -> int | None:
    for k, s in enumerate(core.sites):
        if atom in s[1]:
            return k
    return None


def _rotatable_pair(core: Core, i: int, j: int) -> bool:
    si, sj = _site_of(core, i), _site_of(core, j)
    if si is None or sj is None or si == sj:
        return False
    return core.sites[si][0] == "eta" or core.sites[sj][0] == "eta"


def _ring_pair_range(core: Core, i: int, j: int) -> tuple[float, float]:
    """Smallest and largest distance between two atoms when the η-rings they sit on turn."""
    pi, pj = core.points[i], core.points[j]
    si, sj = _site_of(core, i), _site_of(core, j)
    vi, vj = core.vertices[si], core.vertices[sj]

    def turn(p, axis, ang):
        axis = _unit(axis)
        return (
            p * math.cos(ang)
            + np.cross(axis, p) * math.sin(ang)
            + axis * np.dot(axis, p) * (1 - math.cos(ang))
        )

    ds = []
    for a in np.linspace(0, 2 * math.pi, 24, endpoint=False):
        qi = turn(pi, vi, a) if core.sites[si][0] == "eta" else pi
        for b in np.linspace(0, 2 * math.pi, 12, endpoint=False):
            qj = turn(pj, vj, b) if core.sites[sj][0] == "eta" else pj
            ds.append(float(np.linalg.norm(qi - qj)))
    return max(1.6, min(ds) - 0.1), max(ds) + 0.1


@dataclass
class Result:
    mol: Chem.Mol
    method: str
    check: dict
    geometries: list[str]


def build(
    mol: Chem.Mol, seed: int = 42, optimise: bool = True, attempts: int = 6, gfn2: bool = True
) -> Result:
    """3D structure of a metal complex (mol: as read by metals.read, any hydrogens). Counter-ions
    and other separate parts are built on their own and set beside the complex; the atom order
    is kept (the molecule's atoms first, then all hydrogens)."""
    mapping: list[tuple[int, ...]] = []
    parts = Chem.GetMolFrags(mol, asMols=True, sanitizeFrags=False, fragsMolAtomMapping=mapping)
    if len(parts) == 1:
        return _build_one(mol, seed, optimise, attempts, gfn2)
    built, results = [], []
    for part in parts:
        if any(is_metal(a) and a.GetDegree() for a in part.GetAtoms()):
            r = _build_one(part, seed, optimise, attempts, gfn2)
            built.append(r.mol)
            results.append(r)
        else:
            built.append(_plain_part(part, seed))
    # side by side along x, 3 Å between the closest atoms (as compchem does for salts)
    combined, edge = None, None
    for m in built:
        pos = m.GetConformer().GetPositions()
        shift = -pos.mean(axis=0)
        if edge is not None:
            shift[0] += edge + 3.0 - (pos[:, 0].min() + shift[0])
        _set(m, pos + shift)
        edge = float((pos[:, 0] + shift[0]).max())
        combined = m if combined is None else Chem.CombineMols(combined, m)
    # back to the input order: each part's own atoms first, hydrogens last
    heavy_at: dict[int, int] = {}
    hs, offset = [], 0
    for m, idx in zip(built, mapping, strict=True):
        for k in range(m.GetNumAtoms()):
            if k < len(idx):
                heavy_at[idx[k]] = offset + k
            else:
                hs.append(offset + k)
        offset += m.GetNumAtoms()
    order = [heavy_at[i] for i in range(mol.GetNumAtoms())] + hs
    out = Chem.RenumberAtoms(combined, order)
    first = results[0] if results else None
    checks = {"ok": all(r.check["ok"] for r in results), "problems": [p for r in results for p in r.check["problems"]],  # noqa: E501
              "metals": [m_ for r in results for m_ in r.check["metals"]]}  # fmt: skip
    return Result(
        out,
        first.method if first else "separate parts",
        checks,
        [g for r in results for g in r.geometries],
    )


def _plain_part(part: Chem.Mol, seed: int) -> Chem.Mol:
    """A counter-ion or solvent molecule: ETKDG (+MMFF/UFF where possible)."""
    m = Chem.Mol(part)
    try:
        Chem.SanitizeMol(m)
    except Exception:  # noqa: BLE001
        m.UpdatePropertyCache(strict=False)
    mh = Chem.AddHs(m, addCoords=False)
    params = rdDistGeom.ETKDGv3()
    params.randomSeed = seed
    params.useRandomCoords = True
    if rdDistGeom.EmbedMolecule(mh, params) < 0:
        _set(mh, np.zeros((mh.GetNumAtoms(), 3)) + np.arange(mh.GetNumAtoms())[:, None] * 1.5)
        return mh
    try:
        if AllChem.MMFFHasAllMoleculeParams(mh):
            AllChem.MMFFOptimizeMolecule(mh)
        elif AllChem.UFFHasAllMoleculeParams(mh):
            AllChem.UFFOptimizeMolecule(mh)
    except Exception:  # noqa: BLE001, S110
        pass
    return mh


def _build_one(mol: Chem.Mol, seed: int, optimise: bool, attempts: int, gfn2: bool) -> Result:
    mh = Chem.AddHs(mol, addCoords=False)
    cs = cores(mh)
    if not cs:
        raise ValueError("No metal with ligands in this structure.")
    coords = None
    for slack in (0.06, 0.15, 0.3):
        bm = _bounds(mh, cs, slack)
        if not DG.DoTriangleSmoothing(bm):
            continue
        # KDG, not ETKDG: ETKDG's torsion terms ignore the bounds in chelate rings (they put a
        # glycinate's C=O oxygen onto the copper); GFN-FF refines the ligands afterwards
        params = rdDistGeom.KDG()
        if any(
            sum(is_metal(n) for n in a.GetNeighbors()) > 1 and not is_metal(a)
            for a in mh.GetAtoms()
        ):
            # a bridging donor (μ-CO) cannot be linear towards both metals: KDG's "basic
            # knowledge" would insist, so plain distance geometry (GFN-FF refines afterwards)
            params = rdDistGeom.EmbedParameters()
            params.useBasicKnowledge = False
            params.useExpTorsionAnglePrefs = False
        params.randomSeed = seed
        params.useRandomCoords = True
        params.SetBoundsMat(bm)
        params.maxIterations = 2000
        ids = list(rdDistGeom.EmbedMultipleConfs(mh, numConfs=attempts, params=params))
        if not ids:
            continue
        best, best_dev = None, None
        for cid in ids:
            dev = _core_deviation(mh, cs, cid)
            if best_dev is None or dev < best_dev:
                best, best_dev = cid, dev
        coords = mh.GetConformer(best).GetPositions()
        break
    if coords is None:
        coords = _assemble(mh, cs, seed)
    _set(mh, coords)
    method = "coordination template"
    if optimise:
        method = optimise_geometry(mh, cs, gfn2=gfn2)
    check = validate(mh, cs)
    return Result(mh, method, check, [c.geometry for c in cs])


def _set(mh: Chem.Mol, coords) -> None:
    mh.RemoveAllConformers()
    conf = Chem.Conformer(mh.GetNumAtoms())
    for i, (x, y, z) in enumerate(coords):
        conf.SetAtomPosition(i, (float(x), float(y), float(z)))
    conf.Set3D(True)
    mh.AddConformer(conf, assignId=True)


def _core_deviation(mh, cs, cid=-1) -> float:
    pos = mh.GetConformer(cid).GetPositions()
    dev = 0.0
    for core in cs:
        m = core.metal
        for s, _v in zip(core.sites, core.vertices, strict=True):
            p = pos[list(s[1])].mean(axis=0) - pos[m]
            target = np.mean([core.points[i] for i in s[1]], axis=0)
            dev += (np.linalg.norm(p) - np.linalg.norm(target)) ** 2
        dev += _shape_rmsd([_site_vector(pos, core, s) for s in core.sites], core.geometry) ** 2
    return dev


def _assemble(mh, cs, seed) -> np.ndarray:
    """Fallback: plain embedding of the ligands, then the first core's atoms put in place."""
    params = rdDistGeom.ETKDGv3()
    params.randomSeed = seed
    params.useRandomCoords = True
    if rdDistGeom.EmbedMolecule(mh, params) < 0:
        raise ValueError("Could not build 3D coordinates for this complex.")
    pos = mh.GetConformer().GetPositions()
    core = cs[0]
    for i, p in core.points.items():
        pos[i] = p
    return pos


# --- optimisation --------------------------------------------------------------------------


def xtb_binary() -> str | None:
    env = os.environ.get("CHEMTLAB_XTB")
    if env and Path(env).exists():
        return env
    return shutil.which("xtb")


def _xyz(mh: Chem.Mol) -> str:
    pos = mh.GetConformer().GetPositions()
    lines = [str(mh.GetNumAtoms()), "complex"]
    for a, (x, y, z) in zip(mh.GetAtoms(), pos, strict=True):
        lines.append(f"{a.GetSymbol():2s} {x:14.8f} {y:14.8f} {z:14.8f}")
    return "\n".join(lines) + "\n"


def _read_xyz(text: str) -> np.ndarray:
    rows = text.strip().splitlines()[2:]
    return np.array([[float(v) for v in r.split()[1:4]] for r in rows])


def unpaired(mh: Chem.Mol) -> int:
    electrons = sum(a.GetAtomicNum() for a in mh.GetAtoms()) - Chem.GetFormalCharge(mh)
    return electrons % 2


def run_xtb(
    mh: Chem.Mol,
    method: str = "gfnff",
    level: str = "normal",
    timeout: int = 300,
    constrain: str = "",
) -> np.ndarray | None:
    """Optimise with xtb (GFN-FF or GFN2); the coordinates, or None when xtb is missing/fails.
    constrain: an xcontrol $constrain block (atoms held where they start)."""
    exe = xtb_binary()
    if not exe:
        return None
    flag = ["--gfnff"] if method == "gfnff" else ["--gfn", "2"]
    with tempfile.TemporaryDirectory(prefix="ctl-metal-") as tmp:
        Path(tmp, "in.xyz").write_text(_xyz(mh))
        args = [
            exe, "in.xyz", *flag, "--opt", level,
            "--chrg", str(Chem.GetFormalCharge(mh)), "--uhf", str(unpaired(mh)),
        ]  # fmt: skip
        if constrain:
            Path(tmp, "xcontrol").write_text(constrain)
            args += ["--input", "xcontrol"]
        kw: dict = {
            "cwd": tmp, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL, "timeout": timeout,  # noqa: E501
        }  # fmt: skip
        if os.name == "nt":
            kw["creationflags"] = 0x00004000  # below normal priority
        env = {**os.environ, "OMP_NUM_THREADS": os.environ.get("OMP_NUM_THREADS", "2")}
        try:
            subprocess.run(args, env=env, **kw)  # noqa: S603 - fixed argument list
        except (OSError, subprocess.TimeoutExpired):
            return None
        out = Path(tmp, "xtbopt.xyz")
        if not out.exists():
            return None
        return _read_xyz(out.read_text())


def _uff(mh: Chem.Mol, cs: list[Core]) -> bool:
    """UFF with every metal–site distance and the core angles held (no xtb on this server)."""
    try:
        if not AllChem.UFFHasAllMoleculeParams(mh):
            return False
        ff = AllChem.UFFGetMoleculeForceField(mh)
    except Exception:  # noqa: BLE001
        return False
    for core in cs:
        idx = list(core.points)
        for i, j in itertools.combinations(idx, 2):
            if _rotatable_pair(core, i, j):
                continue
            d = float(np.linalg.norm(core.points[i] - core.points[j]))
            ff.UFFAddDistanceConstraint(i, j, False, d - 0.05, d + 0.05, 500.0)
    ff.Minimize(maxIts=2000)
    return True


def core_constraints(cs: list[Core]) -> str:
    """xtb $constrain block: every metal–donor distance and donor–metal–donor angle of the
    coordination sphere kept at its starting value (the template); the ligands relax freely.
    GFN-FF alone tends to fold square-planar d8 complexes into tetrahedra."""
    lines = ["$constrain", "  force constant=0.5"]
    for core in cs:
        m = core.metal + 1
        donors = [i + 1 for s in core.sites if s[0] in ("sigma", "metal") for i in s[1]]
        for d in donors:
            lines.append(f"  distance: {m}, {d}, auto")
        for a, b in itertools.combinations(donors, 2):
            lines.append(f"  angle: {a}, {m}, {b}, auto")
    lines.append("$end")
    return "\n".join(lines) + "\n"


GFN2_MAX_ATOMS = 60  # GFN2-xTB as a second try only for small complexes (it takes minutes)


def optimise_geometry(mh: Chem.Mol, cs: list[Core], gfn2: bool = True) -> str:
    """GFN-FF, then GFN2-xTB if GFN-FF broke the coordination; UFF (core held) without xtb.
    Why a step was rejected is kept in the molecule's "_opt_notes" property."""
    start = mh.GetConformer().GetPositions()
    tried, notes = [], []
    held = core_constraints(cs)
    steps = [
        ("gfnff", "GFN-FF (xtb)", "normal", 120, ""),
        ("gfnff", "GFN-FF, metal core held", "normal", 120, held),
    ]
    if gfn2 and mh.GetNumAtoms() <= GFN2_MAX_ATOMS:
        steps.append(("gfn2", "GFN2-xTB", "crude", 180, ""))
    for method, label, level, limit, constrain in steps:
        _set(mh, start)
        got = run_xtb(mh, method, level, timeout=limit, constrain=constrain)
        if got is None:
            if method == "gfnff" and not xtb_binary():
                break
            tried.append(label)
            notes.append(f"{label}: no result")
            continue
        _set(mh, got)
        check = validate(mh, cs)
        if check["ok"]:
            mh.SetProp("_opt_notes", " | ".join(notes))
            return f"coordination template + {label}"
        tried.append(label)
        notes.append(f"{label}: " + "; ".join(check["problems"][:4]))
    mh.SetProp("_opt_notes", " | ".join(notes))
    _set(mh, start)
    if _uff(mh, cs):
        held = "coordination template + UFF (metal core held)"
        return held + (f"; {', '.join(tried)} lost the coordination" if tried else "")
    return "coordination template (no force field for this metal)"


# --- checking ------------------------------------------------------------------------------


def _site_vector(pos: np.ndarray, core: Core, site) -> np.ndarray:
    return pos[list(site[1])].mean(axis=0) - pos[core.metal]


def _kabsch(p: np.ndarray, q: np.ndarray) -> float:
    """RMSD of point set p onto q after the best rotation (both centred on the metal)."""
    h = p.T @ q
    u, _s, vt = np.linalg.svd(h)
    d = np.sign(np.linalg.det(vt.T @ u.T))
    r = vt.T @ np.diag([1, 1, d]) @ u.T
    return float(np.sqrt(((p @ r.T - q) ** 2).sum(axis=1).mean()))


def _shape_rmsd(vectors: list[np.ndarray], geometry: str) -> float:
    """How far the site directions are from a template (unit vectors, best assignment)."""
    n = len(vectors)
    if n < 2:
        return 0.0
    p = np.array([_unit(v) for v in vectors])
    q_all = template(geometry, n)
    if len(q_all) != n:
        return 9.9
    q_all = np.array(q_all)
    if n <= 7:
        return min(_kabsch(p, q_all[list(perm)]) for perm in itertools.permutations(range(n)))
    best = 9.9
    rng = np.random.default_rng(0)
    for _ in range(40):  # random starts + reassignment for 8 and 9 sites
        perm = list(rng.permutation(n))
        for _it in range(6):
            h = p.T @ q_all[perm]
            u, _s, vt = np.linalg.svd(h)
            d = np.sign(np.linalg.det(vt.T @ u.T))
            r = vt.T @ np.diag([1, 1, d]) @ u.T
            rot = p @ r.T
            free, perm = list(range(n)), []
            for k in range(n):
                j = max(free, key=lambda j, k=k: float(np.dot(rot[k], q_all[j])))
                perm.append(j)
                free.remove(j)
        best = min(best, _kabsch(p, q_all[perm]))
    return best


def classify(vectors: list[np.ndarray]) -> tuple[str, float]:
    """The template that fits the site directions best, and its RMSD (0 = ideal)."""
    names = BY_CN.get(len(vectors))
    if not names:
        return f"{len(vectors)}-coordinate", 0.0
    scored = [(n, _shape_rmsd(vectors, n)) for n in names]
    return min(scored, key=lambda t: t[1])


def validate(mh: Chem.Mol, cs: list[Core]) -> dict:
    """Every metal–donor distance in range, no other atom bonded to the metal, geometry found."""
    pos = mh.GetConformer().GetPositions()
    problems: list[str] = []
    metals_out = []
    for core in cs:
        m = core.metal
        msym = mh.GetAtomWithIdx(m).GetSymbol()
        dists = []
        for s in core.sites:
            kind, atoms = s
            for i in atoms:
                d = float(np.linalg.norm(pos[i] - pos[m]))
                target = (
                    bond_length(mh, m, i)
                    if kind == "sigma"
                    else _rcov(mh.GetAtomWithIdx(m).GetAtomicNum())
                    + _rcov(mh.GetAtomWithIdx(i).GetAtomicNum())
                    if kind == "metal"
                    else _rcov(mh.GetAtomWithIdx(m).GetAtomicNum()) + 0.76 - 0.08
                )
                dists.append(
                    {"atom": i, "symbol": mh.GetAtomWithIdx(i).GetSymbol(), "distance": round(d, 3),
                     "expected": round(target, 3), "kind": kind}
                )  # fmt: skip
                if not (target - 0.45 <= d <= target + 0.45):
                    problems.append(
                        f"{msym}–{mh.GetAtomWithIdx(i).GetSymbol()}{i + 1} {d:.2f} Å (expected ≈{target:.2f})"  # noqa: E501
                    )
        bonded = {i for s in core.sites for i in s[1]}
        for a in mh.GetAtoms():
            i = a.GetIdx()
            if i == m or i in bonded:
                continue
            d = float(np.linalg.norm(pos[i] - pos[m]))
            limit = 0.75 * (
                _rcov(a.GetAtomicNum()) + _rcov(mh.GetAtomWithIdx(m).GetAtomicNum())
            ) + (0.0 if a.GetAtomicNum() == 1 else 0.25)
            if d < limit:
                problems.append(f"{a.GetSymbol()}{i + 1} too close to {msym} ({d:.2f} Å)")
        found, rmsd = classify([_site_vector(pos, core, s) for s in core.sites])
        if found != core.geometry:
            problems.append(f"{msym}: {found} instead of {core.geometry}")
        metals_out.append(
            {
                "metal": m,
                "symbol": msym,
                "coordination_number": len(core.sites),
                "geometry_built": core.geometry,
                "geometry_found": found,
                "shape_rmsd": round(rmsd, 3),
                "distances": dists,
            }
        )
    return {"ok": not problems, "problems": problems, "metals": metals_out}


def check_mol(mh: Chem.Mol) -> dict:
    """validate() for any 3D structure (e.g. one built another way)."""
    return validate(mh, cores(mh))


def viewer_molblock(mh: Chem.Mol) -> str:
    """Molfile for 3D viewers: dative bonds written as single bonds (3Dmol and most viewers do
    not know bond type 9 and would leave the metal unbonded)."""
    rw = Chem.RWMol(mh)
    for b in rw.GetBonds():
        if b.GetBondType() == Chem.BondType.DATIVE:
            b.SetBondType(Chem.BondType.SINGLE)
    m = rw.GetMol()
    m.UpdatePropertyCache(strict=False)
    return Chem.MolToMolBlock(m, kekulize=False)
