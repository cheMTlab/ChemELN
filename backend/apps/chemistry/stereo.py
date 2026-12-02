"""Stereochemistry and radicals, the way a chemist checks a structure before computing it.

* report(): every stereocentre and stereogenic double bond with its CIP label (R/S, E/Z, new
  RDKit CIP labeller), the undefined ones flagged, radical centres and charges;
* edit(): set R/S or E/Z, add or remove a radical or a charge on an atom (hydrogens adjusted);
* check_geometry(): perceive the stereochemistry of a computed 3D geometry and compare it with
  the intended one (an inverted centre or an isomerised alkene is reported).
"""

from __future__ import annotations

from rdkit import Chem
from rdkit.Chem import rdCIPLabeler, rdDepictor
from rdkit.Chem.Draw import rdMolDraw2D
from rdkit.Chem.EnumerateStereoisomers import EnumerateStereoisomers, StereoEnumerationOptions


def _labels(mol: Chem.Mol) -> tuple[dict[int, str], dict[int, str]]:
    m = Chem.Mol(mol)
    try:
        rdCIPLabeler.AssignCIPLabels(m)
    except Exception:  # noqa: BLE001 - very large or odd structures: fall back to legacy CIP
        Chem.AssignStereochemistry(m, cleanIt=True, force=True)
    atoms = {a.GetIdx(): a.GetProp("_CIPCode") for a in m.GetAtoms() if a.HasProp("_CIPCode")}
    bonds = {b.GetIdx(): b.GetProp("_CIPCode") for b in m.GetBonds() if b.HasProp("_CIPCode")}
    return atoms, bonds


def report(mol: Chem.Mol) -> dict:
    atoms_lab, bonds_lab = _labels(mol)
    centres, dbl = [], []
    for si in Chem.FindPotentialStereo(mol):
        if si.type == Chem.StereoType.Atom_Tetrahedral:
            i = si.centeredOn
            label = atoms_lab.get(i) if si.specified == Chem.StereoSpecified.Specified else None
            centres.append(
                {
                    "atom": i,
                    "symbol": mol.GetAtomWithIdx(i).GetSymbol(),
                    "label": label or "?",
                    "defined": label is not None,
                }
            )
        elif si.type == Chem.StereoType.Bond_Double:
            b = mol.GetBondWithIdx(si.centeredOn)
            label = (
                bonds_lab.get(b.GetIdx())
                if si.specified == Chem.StereoSpecified.Specified
                else None
            )
            dbl.append(
                {
                    "bond": b.GetIdx(),
                    "atoms": [b.GetBeginAtomIdx(), b.GetEndAtomIdx()],
                    "label": label or "?",
                    "defined": label is not None,
                }
            )
    radicals = [
        {"atom": a.GetIdx(), "symbol": a.GetSymbol(), "electrons": a.GetNumRadicalElectrons()}
        for a in mol.GetAtoms()
        if a.GetNumRadicalElectrons()
    ]
    charges = [
        {"atom": a.GetIdx(), "symbol": a.GetSymbol(), "charge": a.GetFormalCharge()}
        for a in mol.GetAtoms()
        if a.GetFormalCharge()
    ]
    return {
        "centres": centres,
        "double_bonds": dbl,
        "radicals": radicals,
        "charges": charges,
        "undefined": sum(1 for x in centres + dbl if not x["defined"]),
        "atoms": [
            {"atom": a.GetIdx(), "symbol": a.GetSymbol(), "h": a.GetTotalNumHs()}
            for a in mol.GetAtoms()
        ],
    }


def picture(mol: Chem.Mol, highlight: list[int] | None = None) -> str:
    """2D drawing with atom numbers and CIP labels."""
    m = Chem.Mol(mol)
    if not m.GetNumConformers():
        rdDepictor.Compute2DCoords(m)
    try:
        rdCIPLabeler.AssignCIPLabels(m)
    except Exception:  # noqa: BLE001, S110
        pass
    for a in m.GetAtoms():
        note = str(a.GetIdx() + 1)
        if a.HasProp("_CIPCode"):
            note += f" ({a.GetProp('_CIPCode')})"
        if a.GetNumRadicalElectrons():
            note += " •"
        a.SetProp("atomNote", note)
    for b in m.GetBonds():
        if b.HasProp("_CIPCode"):
            b.SetProp("bondNote", b.GetProp("_CIPCode"))
    d = rdMolDraw2D.MolDraw2DSVG(460, 320)
    o = d.drawOptions()
    o.annotationFontScale = 0.65
    o.clearBackground = False
    d.DrawMolecule(m, highlightAtoms=highlight or [])
    d.FinishDrawing()
    return d.GetDrawingText()


def edit(
    mol: Chem.Mol,
    *,
    radicals: dict[int, int] | None = None,
    charges: dict[int, int] | None = None,
    set_atoms: dict[int, str] | None = None,
    set_bonds: dict[int, str] | None = None,
) -> Chem.Mol:
    """A new molecule with the requested changes (indices as in `mol`)."""
    rw = Chem.RWMol(mol)
    for i, n in (radicals or {}).items():
        a = rw.GetAtomWithIdx(i)
        h = a.GetTotalNumHs()
        old = a.GetNumRadicalElectrons()
        a.SetNumRadicalElectrons(max(0, n))
        if n > old:  # each unpaired electron replaces a hydrogen
            if h < n - old:
                raise ValueError(f"{a.GetSymbol()}{i + 1} has no hydrogen to remove for a radical.")
            a.SetNoImplicit(True)
            a.SetNumExplicitHs(h - (n - old))
        elif n < old:
            a.SetNoImplicit(True)
            a.SetNumExplicitHs(h + (old - n))
    for i, q in (charges or {}).items():
        a = rw.GetAtomWithIdx(i)
        a.SetFormalCharge(int(q))
        if not a.GetNumRadicalElectrons():
            a.SetNoImplicit(False)
            a.SetNumExplicitHs(0)
    new = rw.GetMol()
    Chem.SanitizeMol(new)
    if set_atoms or set_bonds:
        new = _choose_isomer(new, set_atoms or {}, set_bonds or {})
    out = Chem.Mol(new)
    out.RemoveAllConformers()
    rdDepictor.Compute2DCoords(out)  # a fresh drawing that matches the new configuration
    Chem.AssignStereochemistry(out, cleanIt=True, force=True)
    return out


def _choose_isomer(
    mol: Chem.Mol, want_atoms: dict[int, str], want_bonds: dict[int, str]
) -> Chem.Mol:
    cur_a, cur_b = _labels(mol)
    target_a = {**cur_a, **{int(k): v for k, v in want_atoms.items()}}
    target_b = {**cur_b, **{int(k): v for k, v in want_bonds.items()}}
    opts = StereoEnumerationOptions(onlyUnassigned=False, unique=True, maxIsomers=512)
    best, best_score = None, -1
    for iso in EnumerateStereoisomers(Chem.Mol(mol), options=opts):
        la, lb = _labels(iso)
        if any(la.get(i) != v for i, v in want_atoms.items()) or any(
            lb.get(i) != v for i, v in want_bonds.items()
        ):
            continue
        score = sum(la.get(i) == v for i, v in target_a.items()) + sum(
            lb.get(i) == v for i, v in target_b.items()
        )
        if score > best_score:
            best, best_score = iso, score
    if best is None:
        raise ValueError("That configuration is not possible for this structure.")
    return best


def check_geometry(xyz: str, smiles: str, charge: int = 0) -> dict | None:
    """Stereochemistry of a computed geometry compared with the intended structure."""
    from rdkit.Chem import rdDetermineBonds

    ref = Chem.MolFromSmiles(smiles) if smiles else None
    if ref is None:
        return None
    ref_a, ref_b = _labels(ref)
    if not ref_a and not ref_b:
        return None
    try:
        m = Chem.MolFromXYZBlock(xyz)
        rdDetermineBonds.DetermineBonds(m, charge=charge)
        Chem.AssignStereochemistryFrom3D(m)
        found = Chem.RemoveHs(m)
    except Exception:  # noqa: BLE001 - unusual bonding (TS, metals): no verdict
        return None
    # map the computed structure onto the reference by graph (ignoring stereo)
    match = found.GetSubstructMatch(Chem.Mol(ref), useChirality=False)
    if not match:
        return {
            "ok": False,
            "note": "The computed structure is not the same molecule (bonds changed).",
        }
    f_a, f_b = _labels(found)
    changes = []
    for i, lab in ref_a.items():
        got = f_a.get(match[i])
        if got != lab:
            changes.append(f"{ref.GetAtomWithIdx(i).GetSymbol()}{i + 1}: {lab} → {got or '?'}")
    for bi, lab in ref_b.items():
        b = ref.GetBondWithIdx(bi)
        fb = found.GetBondBetweenAtoms(match[b.GetBeginAtomIdx()], match[b.GetEndAtomIdx()])
        got = f_b.get(fb.GetIdx()) if fb is not None else None
        if got != lab:
            changes.append(
                f"C{b.GetBeginAtomIdx() + 1}=C{b.GetEndAtomIdx() + 1}: {lab} → {got or '?'}"
            )
    return {
        "ok": not changes,
        "changes": changes,
        "note": "Configuration kept."
        if not changes
        else "Configuration changed: " + "; ".join(changes),
    }
