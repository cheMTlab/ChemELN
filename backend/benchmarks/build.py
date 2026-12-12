"""Build TS-finder requests from atom-mapped SMILES, as the "Find the TS" page would.

A case names its reactants (SMILES with atom-map numbers on the atoms that react; mapped
hydrogens are kept as atoms), the bonds that form or break as pairs of map numbers, and
optionally a dihedral, charges and multiplicities. The reactants are embedded with RDKit,
placed facing each other along the bonds that join them, and the bonds' scan ranges are set as
the page sets them (forming: to 1.05 × the typical bond length; breaking: +1.6 Å).
"""

from __future__ import annotations

import math

import numpy as np
from rdkit import Chem
from rdkit.Chem import AllChem

RADII = {"H": 0.31, "C": 0.76, "N": 0.71, "O": 0.66, "F": 0.57, "P": 1.07, "S": 1.05,
         "Cl": 1.02, "Br": 1.2, "I": 1.39, "B": 0.84, "Si": 1.11}  # fmt: skip


def embed(smiles: str, seed: int = 7):
    p = Chem.SmilesParserParams()
    p.removeHs = False
    mol = Chem.MolFromSmiles(smiles, p)
    if mol is None:
        raise ValueError(f"bad SMILES {smiles}")
    mol = Chem.AddHs(mol)
    if AllChem.EmbedMolecule(mol, randomSeed=seed) != 0:
        AllChem.EmbedMolecule(mol, randomSeed=seed, useRandomCoords=True)
    try:
        if AllChem.MMFFHasAllMoleculeParams(mol):
            AllChem.MMFFOptimizeMolecule(mol, maxIters=500)
        else:
            AllChem.UFFOptimizeMolecule(mol, maxIters=500)
    except Exception:  # noqa: BLE001, S110 - embedded geometry is good enough to start
        pass
    pos = mol.GetConformer().GetPositions()
    maps = {a.GetAtomMapNum(): a.GetIdx() for a in mol.GetAtoms() if a.GetAtomMapNum()}
    charge = Chem.GetFormalCharge(mol)
    radicals = sum(a.GetNumRadicalElectrons() for a in mol.GetAtoms())
    sym = [a.GetSymbol() for a in mol.GetAtoms()]
    plain = Chem.MolFromSmiles(smiles, p)
    for a in plain.GetAtoms():
        a.SetAtomMapNum(0)
    return {
        "sym": sym,
        "pos": np.array(pos),
        "maps": maps,
        "charge": charge,
        "mult": radicals + 1,
        "smiles": Chem.MolToSmiles(Chem.RemoveHs(plain, sanitize=False)),
        "mol": mol,
    }


def xyz(sym, pos, title="") -> str:
    return f"{len(sym)}\n{title}\n" + "".join(
        f"{s} {p[0]:.6f} {p[1]:.6f} {p[2]:.6f}\n" for s, p in zip(sym, pos, strict=True)
    )


def _unit(v):
    n = np.linalg.norm(v)
    return v / n if n > 1e-9 else v


def _neighbours(mol, i):
    return [n.GetIdx() for n in mol.GetAtomWithIdx(i).GetNeighbors()]


def approach_dir(r, atoms: list[int], partners: dict[int, int]) -> np.ndarray:
    """Direction (from the molecule outwards) along which a partner comes to these atoms:
    - an atom whose bond to `partners[atom]` breaks: straight through, opposite that bond
      (SN2 backside, H or halogen abstraction);
    - an sp2/sp atom or a pair of atoms: across the face (π attack);
    - otherwise: away from the molecule's centre."""
    pos, mol = r["pos"], r["mol"]
    a = atoms[0]
    if a in partners:
        return _unit(pos[a] - pos[partners[a]])
    pts = []
    for i in atoms:
        pts.append(pos[i])
        pts += [pos[n] for n in _neighbours(mol, i)]
    pts = np.array(pts)
    centre = pos.mean(axis=0)
    if len(pts) >= 3:
        c = pts.mean(axis=0)
        _u, s, vt = np.linalg.svd(pts - c)
        normal = vt[2]
        planar = s[2] < 0.25 * max(s[1], 1e-6)
        if planar or len(atoms) > 1:
            here = pos[atoms].mean(axis=0)
            return normal if np.dot(normal, here - centre) >= 0 else -normal
    if len(atoms) == 1:
        # a pyramidal radical or lone pair (CF3., NH3): opposite the bonds of the atom
        nb = _neighbours(mol, a)
        if nb:
            back = -sum(_unit(pos[k] - pos[a]) for k in nb)
            if np.linalg.norm(back) > 0.3:
                return _unit(back)
    out = pos[atoms].mean(axis=0) - centre
    if np.linalg.norm(out) < 0.2:
        out = np.array([0.0, 0.0, 1.0])
    return _unit(out)


def _kabsch(P, Q):
    """Rotation R and translation t with R @ P_i + t ≈ Q_i."""
    pc, qc = P.mean(axis=0), Q.mean(axis=0)
    H = (P - pc).T @ (Q - qc)
    U, _s, Vt = np.linalg.svd(H)
    d = np.sign(np.linalg.det(Vt.T @ U.T))
    D = np.diag([1, 1, d])
    R = Vt.T @ D @ U.T
    return R, qc - R @ pc


def _rot(axis, ang):
    axis = _unit(axis)
    K = np.array([[0, -axis[2], axis[1]], [axis[2], 0, -axis[0]], [-axis[1], axis[0], 0]])
    return np.eye(3) + math.sin(ang) * K + (1 - math.cos(ang)) * K @ K


def place(A, B, joins: list[tuple[int, int]], d: float, partners_a, partners_b) -> np.ndarray:
    """Positions of B facing A: each joining pair (atom of A, atom of B) about d Å apart, B's
    reacting atoms pointing at A, turned about the approach axis to stay clear of A."""
    a_atoms = list(dict.fromkeys(a for a, _ in joins))
    b_atoms = list(dict.fromkeys(b for _, b in joins))
    n = approach_dir(A, a_atoms, partners_a)
    m = approach_dir(B, b_atoms, partners_b)
    # targets for B's reacting atoms: over A's atoms (apex over the middle when one B atom
    # joins two A atoms, e.g. a carbene over an alkene)
    targets, sources = [], []
    for b in b_atoms:
        mates = [a for a, bb in joins if bb == b]
        targets.append(A["pos"][mates].mean(axis=0) + n * d)
        sources.append(B["pos"][b])
    # a direction point: B's reacting centre's outward direction must point back at A
    sc = np.array(sources).mean(axis=0)
    tc = np.array(targets).mean(axis=0)
    sources.append(sc + m)
    targets.append(tc - n)
    if len(b_atoms) == 1 and len(a_atoms) >= 1:
        # third point: B's centre further away from A (fixes the tilt)
        sources.append(B["pos"].mean(axis=0))
        targets.append(tc + n * np.linalg.norm(B["pos"].mean(axis=0) - sc))
    P, Q = np.array(sources), np.array(targets)
    if len(P) < 3:
        P = np.vstack([P, P[0] + np.array([0.0, 0.0, 0.01])])
        Q = np.vstack([Q, Q[0] + np.array([0.0, 0.0, 0.01])])
    R, t = _kabsch(P, Q)
    placed = (R @ B["pos"].T).T + t
    if len(b_atoms) == 1 and len(a_atoms) == 1:
        # free to turn about the axis: keep B as clear of A as possible
        pivot = A["pos"][a_atoms[0]]
        best, best_d = placed, -1.0
        for k in range(24):
            Rk = _rot(n, 2 * math.pi * k / 24)
            cand = (Rk @ (placed - pivot).T).T + pivot
            dmin = min(
                np.linalg.norm(A["pos"][i] - cand[j])
                for i in range(len(A["sym"]))
                for j in range(len(B["sym"]))
                if not (i in a_atoms and j in b_atoms)
            )
            if dmin > best_d:
                best, best_d = cand, dmin
        placed = best
    return placed


def shift_ends(sym, pos, pairs: list[dict]) -> None:
    """As the page does (rxngeom.pairChanges): a 1,2-shift's breaking bond ends near the
    geminal distance (the migrating atom stays next to its old partner), not 1.6 Å further."""
    for p in pairs:
        if not p["breaking"]:
            continue
        x, y = p["atoms"]
        for m, a in ((x, y), (y, x)):
            f = next(
                (
                    q
                    for q in pairs
                    if q is not p and not q["breaking"] and m in q["atoms"] and a not in q["atoms"]
                ),
                None,
            )
            if f is None:
                continue
            b = f["atoms"][1] if f["atoms"][0] == m else f["atoms"][0]
            dab = float(np.linalg.norm(np.asarray(pos[a]) - np.asarray(pos[b])))
            if dab > 1.3 * (RADII.get(sym[a], 0.8) + RADII.get(sym[b], 0.8)):
                continue
            r = f["end"]
            gem = math.sqrt(r * r + dab * dab - 2 * r * dab * math.cos(math.radians(115)))
            p["end"] = round(max(p["start"] + 0.4, gem), 3)
            break


def build(case: dict) -> dict:
    """POST body for /api/chem/ts-finder/ (plus what the runner needs to judge the result)."""
    rs = [embed(s, case.get("seed", 7)) for s in case["reactants"]]
    for r, m in zip(rs, case.get("mult") or [None] * len(rs), strict=True):
        if m:
            r["mult"] = m
    for r, c in zip(rs, case.get("charges") or [None] * len(rs), strict=True):
        if c is not None:
            r["charge"] = c
    # global index of each map number (atoms of reactant 0, then 1, ...)
    offset, where = 0, {}
    for k, r in enumerate(rs):
        for mp, i in r["maps"].items():
            where[mp] = (k, i, offset + i)
        offset += len(r["sym"])
    pairs = [(where[a][2], where[b][2]) for a, b in case.get("bonds", [])]
    sym = [s for r in rs for s in r["sym"]]
    if len(rs) == 1:
        pos = rs[0]["pos"]
    else:
        A, B = rs[0], rs[1]
        joins, pa, pb = [], {}, {}
        for a, b in case["bonds"]:
            ka, ia, _ = where[a]
            kb, ib, _ = where[b]
            if ka != kb:
                joins.append((ia, ib) if ka == 0 else (ib, ia))
            else:
                (pa if ka == 0 else pb)[ia] = ib
                (pa if ka == 0 else pb)[ib] = ia
        # a breaking partner only counts for atoms that also join the other molecule
        pa = {i: j for i, j in pa.items() if i in {x for x, _ in joins}}
        pb = {i: j for i, j in pb.items() if i in {y for _, y in joins}}
        posB = place(A, B, joins, case.get("distance", 3.0), pa, pb)
        pos = np.vstack([A["pos"], posB])
    payload_pairs = []
    for (ma, mb), (i, j) in zip(case.get("bonds", []), pairs, strict=True):
        now = float(np.linalg.norm(pos[i] - pos[j]))
        bond = RADII.get(sym[i], 0.8) + RADII.get(sym[j], 0.8)
        (ka, ia, _), (kb, ib, _) = where[ma], where[mb]
        breaking = ka == kb and rs[ka]["mol"].GetBondBetweenAtoms(ia, ib) is not None
        end = now + 1.6 if breaking else 1.05 * bond
        payload_pairs.append(
            {"atoms": [i, j], "start": round(now, 3), "end": round(end, 3), "breaking": breaking}
        )
    shift_ends(sym, pos, payload_pairs)
    charge = sum(r["charge"] for r in rs)
    mult = sum(r["mult"] - 1 for r in rs) + 1
    if case.get("total_mult"):
        mult = case["total_mult"]
    body = {
        "title": case["name"],
        "complex_xyz": xyz(sym, pos, case["name"]),
        "charge": charge,
        "multiplicity": mult,
        "solvent": case.get("solvent", ""),
        "steps": case.get("steps", 20),
        "reactants": [
            {"xyz": xyz(r["sym"], r["pos"]), "charge": r["charge"], "multiplicity": r["mult"],
             "label": r["smiles"], "smiles": r["smiles"]}
            for r in rs
        ] if len(rs) > 1 else [],
    }  # fmt: skip
    if case.get("inversion"):
        # a pyramid turned inside out: the three base atoms, then the top
        body.update(approach="inversion", atoms=[where[mp][2] for mp in case["inversion"]])
    elif case.get("dihedral"):
        atoms = [where[mp][2] for mp in case["dihedral"]]
        body.update(approach="dihedral", atoms=atoms, scan_start=-180)
    elif len(payload_pairs) == 1:
        p = payload_pairs[0]
        body.update(approach="bond", atoms=p["atoms"], scan_start=p["start"], scan_end=p["end"])
    else:
        ps = [{k: p[k] for k in ("atoms", "start", "end")} for p in payload_pairs]
        body.update(
            approach="concerted", atoms=ps[0]["atoms"], atoms2=ps[1]["atoms"], pairs=ps,
            scan_start=ps[0]["start"], scan_end=ps[0]["end"],
        )  # fmt: skip
    if case.get("grid"):
        body["grid"] = case["grid"]
    if case.get("state"):
        # excited-state searches start from one structure (the complex), not two reactants
        body.update(state=case["state"], reactants=[])
    if case.get("method"):
        body["method"] = case["method"]
    return {"body": body, "pairs": payload_pairs}
