"""Rotational barriers: relaxed dihedral scans.

A quick estimate runs in-process with MMFF94 (seconds): the dihedral is held at each angle with
a stiff torsion restraint, everything else relaxes, and the scan runs forwards and backwards from
the previous geometry so the curve does not get stuck in one branch. The same scan can be sent
to xtb (GFN2) as a background job for a better number.

Barriers are electronic/force-field energies (no entropy, no solvent), so ΔE‡ stands in for ΔG‡
in the Eyring estimate; good for ranking and for spotting atropisomers, not for publication.
"""

from __future__ import annotations

import math

from rdkit import Chem
from rdkit.Chem import AllChem, rdMolTransforms
from rdkit.Chem.Draw import rdMolDraw2D

from .compchem import embed_3d, read_any, xyz_block
from .rdkit_utils import InvalidStructure

KB, H, R = 1.380649e-23, 6.62607015e-34, 1.987204e-3  # J/K, J s, kcal/(mol K)


def _neighbour(mol: Chem.Mol, atom: int, other: int) -> int | None:
    """The heaviest substituent on `atom` other than `other` (defines the dihedral)."""
    nbrs = [n for n in mol.GetAtomWithIdx(atom).GetNeighbors() if n.GetIdx() != other]
    if not nbrs:
        return None
    nbrs.sort(key=lambda n: (n.GetAtomicNum(), n.GetDegree(), -n.GetIdx()), reverse=True)
    return nbrs[0].GetIdx()


def _label(mol, i):
    a = mol.GetAtomWithIdx(i)
    return f"{a.GetSymbol()}{i + 1}"


def _kind(mol, b, c) -> str:
    A, B = mol.GetAtomWithIdx(b), mol.GetAtomWithIdx(c)
    if A.GetIsAromatic() and B.GetIsAromatic():
        return "biaryl axis"
    pair = {A.GetSymbol(), B.GetSymbol()}
    for x, y in ((A, B), (B, A)):
        if (
            x.GetSymbol() == "C"
            and y.GetSymbol() == "N"
            and any(
                bd.GetBondType() == Chem.BondType.DOUBLE and bd.GetOtherAtom(x).GetSymbol() == "O"
                for bd in x.GetBonds()
            )
        ):
            return "amide C–N"
    if A.GetIsAromatic() or B.GetIsAromatic():
        return "aryl–substituent"
    if pair == {"C", "O"}:
        return "C–O"
    if pair == {"C", "N"}:
        return "C–N"
    return "single bond"


def dihedrals(structure: str) -> dict:
    """Rotatable bonds worth scanning, each with a defining dihedral (0-based atom indices)."""
    mol = read_any(structure)[0]
    out = []
    for bond in mol.GetBonds():
        if bond.GetBondType() != Chem.BondType.SINGLE or bond.IsInRing():
            continue
        b, c = bond.GetBeginAtomIdx(), bond.GetEndAtomIdx()
        if mol.GetAtomWithIdx(b).GetDegree() < 2 or mol.GetAtomWithIdx(c).GetDegree() < 2:
            continue
        # skip linear (sp) centres, where a dihedral is undefined
        if any(
            mol.GetAtomWithIdx(x).GetHybridization() == Chem.HybridizationType.SP for x in (b, c)
        ):
            continue
        a, d = _neighbour(mol, b, c), _neighbour(mol, c, b)
        if a is None or d is None:
            continue
        out.append(
            {
                "atoms": [a, b, c, d],
                "bond": [b, c],
                "label": f"{_label(mol, b)}–{_label(mol, c)}",
                "kind": _kind(mol, b, c),
            }
        )
    # the chemically interesting ones first
    order = {"biaryl axis": 0, "amide C–N": 1, "aryl–substituent": 2}
    out.sort(key=lambda x: order.get(x["kind"], 3))
    return {"dihedrals": out, "svg": depict_indices(mol)}


def depict_indices(mol: Chem.Mol, highlight: list[int] | None = None) -> str:
    m = Chem.Mol(mol)
    AllChem.Compute2DCoords(m)
    d = rdMolDraw2D.MolDraw2DSVG(420, 300)
    opts = d.drawOptions()
    opts.addAtomIndices = False
    for a in m.GetAtoms():
        a.SetProp("atomNote", str(a.GetIdx() + 1))
    opts.annotationFontScale = 0.6
    opts.clearBackground = False
    bonds = []
    if highlight and len(highlight) == 4:
        bd = m.GetBondBetweenAtoms(highlight[1], highlight[2])
        bonds = [bd.GetIdx()] if bd else []
    d.DrawMolecule(m, highlightAtoms=highlight or [], highlightBonds=bonds)
    d.FinishDrawing()
    return d.GetDrawingText()


def _ff(mh, conf_id=-1):
    if AllChem.MMFFHasAllMoleculeParams(mh):
        props = AllChem.MMFFGetMoleculeProperties(mh)
        return lambda: AllChem.MMFFGetMoleculeForceField(mh, props, confId=conf_id), "MMFF94"
    return lambda: AllChem.UFFGetMoleculeForceField(mh, confId=conf_id), "UFF"


def scan(structure: str, atoms: list[int], step: int = 10) -> dict:
    """Relaxed scan over 360° (MMFF94). Energies in kcal/mol relative to the minimum."""
    mol = read_any(structure)[0]
    if len(atoms) != 4 or len(set(atoms)) != 4:
        raise InvalidStructure("Pick four different atoms for the dihedral.")
    n = mol.GetNumAtoms()
    if any(not 0 <= i < n for i in atoms):
        raise InvalidStructure("Dihedral atoms are outside the molecule.")
    a, b, c, d = atoms
    bond = mol.GetBondBetweenAtoms(b, c)
    if bond is None:
        raise InvalidStructure("The two middle atoms must be bonded.")
    if bond.IsInRing():
        raise InvalidStructure("Ring bonds cannot rotate freely.")
    step = max(5, min(int(step), 30))
    geo = embed_3d(mol, n_conf=10)
    mh = geo.mol
    mmff = AllChem.MMFFHasAllMoleculeParams(mh)
    method = "MMFF94" if mmff else "UFF"
    props = AllChem.MMFFGetMoleculeProperties(mh) if mmff else None

    def field(m):
        if mmff:
            return AllChem.MMFFGetMoleculeForceField(m, props)
        return AllChem.UFFGetMoleculeForceField(m)

    def relax(start: Chem.Mol, target: float) -> tuple[float, Chem.Mol]:
        m = Chem.Mol(start)
        rdMolTransforms.SetDihedralDeg(m.GetConformer(), a, b, c, d, target)
        ff = field(m)
        # a soft restraint lets the minimiser converge; a stiff one stalls it
        add = ff.MMFFAddTorsionConstraint if mmff else ff.UFFAddTorsionConstraint
        add(a, b, c, d, False, target, target, 100.0)
        ff.Initialize()
        for _ in range(20):  # until converged
            if ff.Minimize(maxIts=5000) == 0:
                break
        return field(m).CalcEnergy(), m  # energy without the restraint

    angles = list(range(-180, 180, step))
    best: dict[int, tuple[float, Chem.Mol]] = {}
    for sweep in (angles, angles[::-1]):  # forwards and backwards
        prev = mh
        for ang in sweep:
            # start from the previous angle and from the relaxed minimum; keep the lower
            e, m = min((relax(s, float(ang)) for s in (prev, mh)), key=lambda x: x[0])
            prev = m
            if ang not in best or e < best[ang][0]:
                best[ang] = (e, m)
    e_min = min(e for e, _ in best.values())
    points = [{"angle": ang, "energy": round(best[ang][0] - e_min, 3)} for ang in angles]
    points.append({"angle": 180, "energy": points[0]["energy"]})  # close the circle
    frames = {ang: xyz_block(best[ang][1], f"dihedral {ang} deg") for ang in angles}
    return summarise(points, method=method, frames=frames, mol=mol, atoms=atoms)


def eyring_half_life(barrier_kcal: float, t_kelvin: float = 298.15) -> float:
    """Half-life (s) of rotation over a barrier, ΔE‡ used as ΔG‡."""
    k = KB * t_kelvin / H * math.exp(-barrier_kcal / (R * t_kelvin))
    return math.log(2) / k


def laplante_class(barrier_kcal: float) -> str:
    """Atropisomer classes (LaPlante): 1 < 20, 2 = 20–30, 3 > 30 kcal/mol."""
    if barrier_kcal < 20:
        return "Class 1: rotates freely (interconverts within a minute at 25 °C)"
    if barrier_kcal < 30:
        return "Class 2: atropisomers interconvert over minutes to years: check by chiral HPLC"
    return "Class 3: stable atropisomers (years at 25 °C), separable"


def summarise(points, *, method, frames=None, mol=None, atoms=None) -> dict:
    es = [p["energy"] for p in points[:-1]]
    i_min = min(range(len(es)), key=es.__getitem__)
    i_max = max(range(len(es)), key=es.__getitem__)
    # local maxima on the circle: the barriers seen from each minimum
    n = len(es)
    maxima = [
        points[i]["angle"]
        for i in range(n)
        if es[i] >= es[i - 1] and es[i] >= es[(i + 1) % n] and es[i] > 0.5
    ]
    raw = [i for i in range(n) if es[i] <= es[i - 1] and es[i] <= es[(i + 1) % n]]
    # a flat well gives several tiny "minima": keep the lowest within 45°
    minima = []
    for i in sorted(raw, key=es.__getitem__):
        a = points[i]["angle"]
        if all(min(abs(a - b), 360 - abs(a - b)) > 45 for b in minima):
            minima.append(a)
    minima.sort()
    # To swap sides (e.g. racemise a biaryl) the molecule goes from the minimum half-way round,
    # clockwise or anticlockwise, and takes the easier way: the lower of the two maxima.
    half = n // 2
    cw = max(es[(i_min + k) % n] for k in range(half + 1))
    ccw = max(es[(i_min - k) % n] for k in range(half + 1))
    barrier = min(cw, ccw)
    via = (
        (i_min + max(range(half + 1), key=lambda k: es[(i_min + k) % n])) % n
        if cw <= ccw
        else ((i_min - max(range(half + 1), key=lambda k: es[(i_min - k) % n])) % n)
    )
    out = {
        "method": method,
        "points": points,
        "barrier_kcal": round(barrier, 2),
        "barrier_kj": round(barrier * 4.184, 1),
        "ts_angle": points[via]["angle"],
        "full_rotation_kcal": round(es[i_max], 2),
        "min_angle": points[i_min]["angle"],
        "max_angle": points[i_max]["angle"],
        "minima": minima,
        "maxima": maxima,
        "half_life_s_25C": eyring_half_life(barrier),
        "class": laplante_class(barrier),
    }
    if frames:
        out["xyz_min"] = frames[points[i_min]["angle"]]
        out["xyz_max"] = frames[points[via]["angle"]]
    if mol is not None and atoms:
        out["svg"] = depict_indices(mol, atoms)
    return out
