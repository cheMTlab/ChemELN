"""Quick molecular properties from chains of xtb jobs: bond dissociation energies and
excited-state estimates (triplet energy, phosphorescence; UV-Vis/fluorescence with sTDA-xTB).

BDE (homolytic): A–B → A• + B•, ΔH298 = H(A•) + H(B•) − H(A–B), every species optimised with
frequencies (spin-polarised doublet radicals). Single atoms (H•, Cl•) are a single point plus
the translational enthalpy (5/2 RT).

Excited states with xtb only (ΔSCF): optimise S0 and T1; the adiabatic triplet energy is
G(T1) − G(S0); the vertical S0→T1 gap uses the S0 geometry and the phosphorescence estimate
is the vertical T1→S0 gap at the T1 geometry. With sTDA-xTB (if installed) the singlet
spectrum is computed at the S0 geometry (absorption) and at the T1 geometry as a quick proxy
for the relaxed S1 geometry (fluorescence estimate).
"""

from __future__ import annotations

from rdkit import Chem

from .compchem import embed_3d, read_any, xyz_block


def fragments_for_bond(structure: str, bond: tuple[int, int]) -> dict:
    """Cut one bond homolytically. Atom indices refer to the molecule with explicit hydrogens
    in the order the studio's 3D geometry uses (heavy atoms first, then hydrogens)."""
    mol = read_any(structure)[0]
    geo = embed_3d(mol)
    mh = geo.mol
    a, b = bond
    if mh.GetBondBetweenAtoms(a, b) is None:
        raise ValueError(f"Atoms {a + 1} and {b + 1} are not bonded.")
    if mh.GetBondBetweenAtoms(a, b).GetBondType() != Chem.BondType.SINGLE:
        raise ValueError("Only single bonds can be cut homolytically here.")
    rw = Chem.RWMol(mh)
    rw.RemoveBond(a, b)
    for i in (a, b):
        at = rw.GetAtomWithIdx(i)
        at.SetNumRadicalElectrons(at.GetNumRadicalElectrons() + 1)
        at.SetNoImplicit(True)
    cut = rw.GetMol()
    Chem.SanitizeMol(cut)
    pieces = Chem.GetMolFrags(cut, asMols=False, sanitizeFrags=False)
    if len(pieces) != 2:
        raise ValueError("Cutting this bond does not give two fragments (is it in a ring?).")
    conf = mh.GetConformer()
    frags = []
    for idx in pieces:
        sub = Chem.RWMol(Chem.Mol())
        mapping = {}
        for i in idx:
            mapping[i] = sub.AddAtom(Chem.Atom(cut.GetAtomWithIdx(i).GetAtomicNum()))
        for bd in cut.GetBonds():
            i, j = bd.GetBeginAtomIdx(), bd.GetEndAtomIdx()
            if i in mapping and j in mapping:
                sub.AddBond(mapping[i], mapping[j], bd.GetBondType())
        lines = [str(len(idx)), "fragment"]
        for i in idx:
            p = conf.GetAtomPosition(i)
            lines.append(f"{cut.GetAtomWithIdx(i).GetSymbol():<2} {p.x:.6f} {p.y:.6f} {p.z:.6f}")
        radicals = sum(cut.GetAtomWithIdx(i).GetNumRadicalElectrons() for i in idx)
        frag_mol = Chem.RWMol(cut)
        keep = set(idx)
        for i in sorted(range(cut.GetNumAtoms()), reverse=True):
            if i not in keep:
                frag_mol.RemoveAtom(i)
        smiles = Chem.MolToSmiles(Chem.RemoveHs(frag_mol.GetMol(), sanitize=False))
        frags.append(
            {
                "xyz": "\n".join(lines) + "\n",
                "atoms": len(idx),
                "multiplicity": radicals + 1,
                "charge": sum(cut.GetAtomWithIdx(i).GetFormalCharge() for i in idx),
                "smiles": smiles,
                "key": Chem.MolToInchiKey(frag_mol.GetMol()) or smiles,
            }
        )
    label = f"{mh.GetAtomWithIdx(a).GetSymbol()}{a + 1}–{mh.GetAtomWithIdx(b).GetSymbol()}{b + 1}"
    # the parent as drawn: an ion or a radical keeps its charge and unpaired electrons
    return {
        "parent_xyz": xyz_block(mh, "parent"),
        "parent_charge": Chem.GetFormalCharge(mh),
        "parent_multiplicity": sum(at.GetNumRadicalElectrons() for at in mh.GetAtoms()) + 1,
        "fragments": frags,
        "label": label,
    }


def parse_stda(text: str) -> list[dict]:
    """Excitations from the stda output: [{state, ev, nm, f}]."""
    import re

    out = []
    on = False
    for line in text.splitlines():
        if re.search(r"state\s+eV\s+nm\s+fL", line):
            on = True
            continue
        if on:
            m = re.match(r"\s*(\d+)\s+(-?\d+\.\d+)\s+(\d+\.\d+)\s+(\d+\.\d+)", line)
            if not m:
                if out:
                    break
                continue
            out.append(
                {
                    "state": int(m.group(1)),
                    "ev": float(m.group(2)),
                    "nm": float(m.group(3)),
                    "f": float(m.group(4)),
                }
            )
    return out
