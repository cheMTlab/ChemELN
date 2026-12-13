"""Conformer search without CREST: RDKit ETKDGv3 sampling (configuration kept), MMFF94
pre-screen, xtb optimisation of the best candidates, duplicates removed, Boltzmann weights.

Not as exhaustive as CREST's metadynamics (no ring flips beyond what ETKDG samples, no
conformer-rotamer cross-moves), but a good and fast global-minimum search for flexible
organic molecules, and it runs everywhere xtb runs (CREST has no Windows build)."""

from __future__ import annotations

import math

from rdkit import Chem
from rdkit.Chem import AllChem, rdDetermineBonds, rdMolAlign
from rdkit.Chem.rdDistGeom import ETKDGv3

KT_KCAL = 0.0019872041 * 298.15
EH_TO_KCAL = 627.5095


def molecule_for(xyz: str, smiles: str, charge: int) -> Chem.Mol:
    """A molecule with bond orders, stereo and radicals, with its atoms in the XYZ order."""
    m_x = Chem.MolFromXYZBlock(xyz)
    if m_x is None:
        raise ValueError("Not an XYZ geometry.")
    ref = Chem.MolFromSmiles(smiles) if smiles else None
    if ref is not None:
        ref = Chem.AddHs(ref)
        if ref.GetNumAtoms() == m_x.GetNumAtoms():
            q = Chem.RWMol(ref)
            for b in q.GetBonds():
                b.SetBondType(Chem.BondType.SINGLE)
                b.SetIsAromatic(False)
            for a in q.GetAtoms():
                a.SetIsAromatic(False)
                a.SetFormalCharge(0)
                a.SetNumRadicalElectrons(0)
                a.SetNoImplicit(True)
            q.UpdatePropertyCache(strict=False)
            conn = Chem.Mol(m_x)
            rdDetermineBonds.DetermineConnectivity(conn)
            match = conn.GetSubstructMatch(q.GetMol())
            if match:
                order = [0] * len(match)
                for i, j in enumerate(match):
                    order[j] = i
                out = Chem.RenumberAtoms(ref, order)
                conf = Chem.Conformer(out.GetNumAtoms())
                for j in range(out.GetNumAtoms()):
                    conf.SetAtomPosition(j, m_x.GetConformer().GetAtomPosition(j))
                out.AddConformer(conf, assignId=True)
                return out
    # no SMILES (a geometry from elsewhere): bond orders and stereo from the 3D structure
    m = Chem.Mol(m_x)
    try:
        rdDetermineBonds.DetermineBonds(m, charge=charge)
    except ValueError:
        # no closed-shell bond pattern fits (a radical cation, an odd electron count): the
        # connections are enough to sample conformers, and xtb treats the electrons itself
        m = connectivity_only(m_x)
    Chem.AssignStereochemistryFrom3D(m)
    return m


def connectivity_only(m_x: Chem.Mol) -> Chem.Mol:
    """Single bonds from the 3D connections, no implicit hydrogens, leftover valence as
    radicals: a molecule RDKit can embed and force-field when bond orders cannot be assigned."""
    m = Chem.Mol(m_x)
    rdDetermineBonds.DetermineConnectivity(m)
    rw = Chem.RWMol(m)
    pt = Chem.GetPeriodicTable()
    for a in rw.GetAtoms():
        a.SetNoImplicit(True)
        valences = list(pt.GetValenceList(a.GetAtomicNum()))
        deg = a.GetDegree()
        normal = min((v for v in valences if v >= deg), default=deg)
        a.SetNumRadicalElectrons(max(0, normal - deg) if normal > 0 else 0)
    out = rw.GetMol()
    out.UpdatePropertyCache(strict=False)
    Chem.SanitizeMol(
        out,
        Chem.SanitizeFlags.SANITIZE_ALL ^ Chem.SanitizeFlags.SANITIZE_PROPERTIES,
        catchErrors=True,
    )
    return out


def sample(mol: Chem.Mol, n: int = 60, keep: int = 20, window: float = 15.0, seed: int = 7):
    """ETKDG conformers (stereo enforced) + MMFF: the `keep` lowest within `window` kcal/mol,
    plus the starting geometry."""
    m = Chem.Mol(mol)
    start = Chem.Conformer(m.GetConformer())
    m.RemoveAllConformers()
    p = ETKDGv3()
    p.randomSeed = seed
    p.pruneRmsThresh = 0.3
    p.enforceChirality = True
    ids = list(AllChem.EmbedMultipleConfs(m, numConfs=n, params=p))
    # ETKDG's experimental torsion preferences keep amides, esters and enones in their usual
    # conformation; a second round without them (random start) samples the others too
    p2 = ETKDGv3()
    p2.randomSeed = seed + 101
    p2.pruneRmsThresh = 0.3
    p2.enforceChirality = True
    p2.useExpTorsionAnglePrefs = False
    p2.useRandomCoords = True
    p2.clearConfs = False
    AllChem.EmbedMultipleConfs(m, numConfs=n, params=p2)
    ids = [c.GetId() for c in m.GetConformers()]
    if AllChem.MMFFHasAllMoleculeParams(m):
        res = AllChem.MMFFOptimizeMoleculeConfs(m, maxIters=2000)
    else:
        res = AllChem.UFFOptimizeMoleculeConfs(m, maxIters=2000)
    energies = [e for _c, e in res]
    ranked = sorted(zip(ids, energies, strict=True), key=lambda x: x[1])
    emin = ranked[0][1] if ranked else 0.0
    chosen = [cid for cid, e in ranked if e - emin <= window][: max(1, keep - 1)]
    out = [_xyz(m, start)]
    out += [_xyz(m, m.GetConformer(cid)) for cid in chosen]
    return out, len(ids)


def _xyz(m: Chem.Mol, conf) -> str:
    lines = [str(m.GetNumAtoms()), ""]
    for a in m.GetAtoms():
        q = conf.GetAtomPosition(a.GetIdx())
        lines.append(f"{a.GetSymbol():<2} {q.x:>12.6f} {q.y:>12.6f} {q.z:>12.6f}")
    return "\n".join(lines) + "\n"


def _with_coords(mol: Chem.Mol, xyz: str) -> Chem.Mol:
    m = Chem.Mol(mol)
    m.RemoveAllConformers()
    conf = Chem.Conformer(m.GetNumAtoms())
    for i, ln in enumerate(xyz.strip().splitlines()[2 : 2 + m.GetNumAtoms()]):
        x, y, z = map(float, ln.split()[1:4])
        conf.SetAtomPosition(i, (x, y, z))
    m.AddConformer(conf, assignId=True)
    return m


def unique(mol: Chem.Mol, found: list[dict], e_tol: float = 0.1, rmsd_tol: float = 0.25):
    """Sort by energy and drop duplicates (same energy within e_tol kcal/mol and heavy-atom
    RMSD below rmsd_tol Å, symmetry-aware)."""
    found = sorted((f for f in found if f["energy_eh"] is not None), key=lambda f: f["energy_eh"])
    kept: list[dict] = []
    for f in found:
        probe = Chem.RemoveHs(_with_coords(mol, f["xyz"]), sanitize=False)
        dup = False
        for k in kept:
            if abs(f["energy_eh"] - k["energy_eh"]) * EH_TO_KCAL > e_tol:
                continue
            try:
                r = rdMolAlign.GetBestRMS(probe, k["_heavy"], maxMatches=2000)
            except RuntimeError:
                r = 0.0
            if r < rmsd_tol:
                dup = True
                break
        if not dup:
            kept.append({**f, "_heavy": probe})
    return [{k: v for k, v in f.items() if k != "_heavy"} for f in kept]


def boltzmann(confs: list[dict], ewin: float) -> list[dict]:
    if not confs:
        return []
    e0 = confs[0]["energy_eh"]
    out = []
    for c in confs:
        rel = (c["energy_eh"] - e0) * EH_TO_KCAL
        if rel <= ewin:
            out.append({**c, "rel_kcal": round(rel, 2)})
    z = sum(math.exp(-c["rel_kcal"] / KT_KCAL) for c in out)
    for c in out:
        c["population"] = round(100 * math.exp(-c["rel_kcal"] / KT_KCAL) / z, 1)
    return out
