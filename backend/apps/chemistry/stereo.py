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


def editor_molblock(mol: Chem.Mol) -> str:
    """Molfile for the structure editor.

    * Wedges are recomputed from the atoms' configuration (not copied from the molfile the
      structure came from, which would show the old configuration after R↔S).
    * Radical atoms get no explicit valence: with "valence 3" Ketcher draws a Roman-numeral
      label next to the atom; M  RAD alone shows the dot and the right number of H.
    """
    m = Chem.Mol(mol)
    for b in m.GetBonds():
        for p in ("_MolFileBondStereo", "_MolFileBondCfg"):
            if b.HasProp(p):
                b.ClearProp(p)
    block = Chem.MolToMolBlock(m)
    rad = {a.GetIdx() for a in m.GetAtoms() if a.GetNumRadicalElectrons()}
    if not rad or "V2000" not in block:
        return block
    lines = block.split("\n")
    first = 4  # header (3 lines) + counts line
    for i in rad:
        ln = lines[first + i]
        if len(ln) >= 51:  # atom line: valence is columns 49-51
            lines[first + i] = ln[:48] + "  0" + ln[51:]
    return "\n".join(lines)


# --- conformations that matter and are lost in a SMILES: s-cis/s-trans, amide/ester Z/E ------

_CONJ = Chem.MolFromSmarts("[*]=[*]-!@[*]=[*]")
_AMIDE = Chem.MolFromSmarts("[OX1]=[CX3]-!@[NX3,OX2]-[#6,#1]")


def _side(p, q, r) -> float:
    return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])


def conformations(mol: Chem.Mol) -> list[dict]:
    """Single bonds whose conformation a chemist draws on purpose, read from the 2D drawing:
    conjugated (diene, enone, acrolein…) as s-cis / s-trans, amides and esters as Z / E
    (Z: carbonyl O and the N/O substituent on the same side, the usual 'trans' peptide)."""
    if not mol.GetNumConformers():
        return []
    conf = mol.GetConformer()
    pos = [(conf.GetAtomPosition(i).x, conf.GetAtomPosition(i).y) for i in range(mol.GetNumAtoms())]
    out, seen = [], set()
    for a, b, c, d in mol.GetSubstructMatches(_AMIDE):
        bond = mol.GetBondBetweenAtoms(b, c)
        if bond.GetIdx() in seen:
            continue
        # the highest-priority substituent on N/O (heavier atom first)
        subs = [x for x in mol.GetAtomWithIdx(c).GetNeighbors() if x.GetIdx() != b]
        if not subs:
            continue
        d = max(subs, key=lambda x: (x.GetAtomicNum(), x.GetDegree())).GetIdx()
        if (
            mol.GetAtomWithIdx(c).GetAtomicNum() == 7
            and mol.GetAtomWithIdx(c).GetTotalNumHs()
            and len(subs) == 1
            and subs[0].GetAtomicNum() == 1
        ):
            continue
        seen.add(bond.GetIdx())
        same = _side(pos[b], pos[c], pos[a]) * _side(pos[b], pos[c], pos[d]) > 0
        kind = "amide" if mol.GetAtomWithIdx(c).GetAtomicNum() == 7 else "ester"
        out.append(
            {
                "bond": bond.GetIdx(),
                "atoms": [a, b, c, d],
                "kind": kind,
                "label": "Z" if same else "E",
                "options": ["Z", "E"],
            }
        )
    for a, b, c, d in mol.GetSubstructMatches(_CONJ):
        bond = mol.GetBondBetweenAtoms(b, c)
        if bond.GetIdx() in seen or bond.GetBondType() != Chem.BondType.SINGLE:
            continue
        seen.add(bond.GetIdx())
        same = _side(pos[b], pos[c], pos[a]) * _side(pos[b], pos[c], pos[d]) > 0
        syms = {mol.GetAtomWithIdx(a).GetSymbol(), mol.GetAtomWithIdx(d).GetSymbol()}
        kind = "diene" if syms == {"C"} else "enone" if "O" in syms else "conjugated"
        out.append(
            {
                "bond": bond.GetIdx(),
                "atoms": [a, b, c, d],
                "kind": kind,
                "label": "s-cis" if same else "s-trans",
                "options": ["s-cis", "s-trans"],
            }
        )
    return out


def _is_syn(label: str) -> bool:
    return label in ("s-cis", "Z")


def set_conformations_2d(mol: Chem.Mol, want: dict[int, str]) -> Chem.Mol:
    """Flip the 2D drawing about single bonds until each one shows the wanted conformation
    (the part on one side is mirrored across the bond; configurations are kept)."""
    m = Chem.Mol(mol)
    if not m.GetNumConformers():
        rdDepictor.Compute2DCoords(m)
    Chem.AssignStereochemistry(m, cleanIt=True, force=True)
    for bi, label in want.items():
        cur = {c["bond"]: c for c in conformations(m)}
        if bi not in cur or cur[bi]["label"] == label:
            continue
        a, b, c, d = cur[bi]["atoms"]
        # atoms on c's side of the b–c bond
        side, stack = {c}, [c]
        while stack:
            x = stack.pop()
            for n in m.GetAtomWithIdx(x).GetNeighbors():
                j = n.GetIdx()
                if j not in side and not (x == c and j == b):
                    side.add(j)
                    stack.append(j)
        if b in side:  # ring: cannot flip
            continue
        conf = m.GetConformer()
        p, q = conf.GetAtomPosition(b), conf.GetAtomPosition(c)
        dx, dy = q.x - p.x, q.y - p.y
        n2 = dx * dx + dy * dy or 1.0
        for j in side:
            r = conf.GetAtomPosition(j)
            t = ((r.x - p.x) * dx + (r.y - p.y) * dy) / n2
            fx, fy = p.x + t * dx, p.y + t * dy
            conf.SetAtomPosition(j, (2 * fx - r.x, 2 * fy - r.y, 0.0))
    # a mirrored half inverts its wedges' meaning: re-derive wedges from the chiral tags on write
    return m


def torsion_targets(mol: Chem.Mol) -> list[tuple[int, int, int, int, float, float]]:
    """(a, b, c, d, min°, max°) for the 3D embedding, from the drawn conformations."""
    out = []
    for c in conformations(mol):
        a, b, cc, d = c["atoms"]
        out.append(
            (a, b, cc, d, -45.0, 45.0) if _is_syn(c["label"]) else (a, b, cc, d, 135.0, 225.0)
        )
    return out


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
        "conformations": conformations(mol),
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
        a.SetProp("atomNote", note)
    for b in m.GetBonds():
        if b.HasProp("_CIPCode"):
            b.SetProp("bondNote", b.GetProp("_CIPCode"))
    d = rdMolDraw2D.MolDraw2DSVG(460, 320)
    o = d.drawOptions()
    o.annotationFontScale = 0.65
    o.clearBackground = False
    # RDKit's radical dots are tiny: draw our own, large and purple, next to the atom label
    o.includeRadicals = False
    d.DrawMolecule(m, highlightAtoms=highlight or [])
    dots = []
    for a in m.GetAtoms():
        n = a.GetNumRadicalElectrons()
        if not n:
            continue
        p = d.GetDrawCoords(a.GetIdx())
        for k in range(n):  # above the atom (clear of H labels), side by side for a carbene
            dots.append(
                f'<circle cx="{p.x + 11 * (k - (n - 1) / 2):.1f}" cy="{p.y - 17:.1f}" r="5" '
                'fill="#8e44ad"><title>unpaired electron</title></circle>'
            )
    d.FinishDrawing()
    svg = d.GetDrawingText()
    return svg.replace("</svg>", "".join(dots) + "</svg>") if dots else svg


def edit(
    mol: Chem.Mol,
    *,
    radicals: dict[int, int] | None = None,
    charges: dict[int, int] | None = None,
    set_atoms: dict[int, str] | None = None,
    set_bonds: dict[int, str] | None = None,
    set_conformations: dict[int, str] | None = None,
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
    drawn = {c["bond"]: c["label"] for c in conformations(mol)}  # keep what was drawn
    if set_atoms or set_bonds:
        new = _choose_isomer(new, set_atoms or {}, set_bonds or {})
    out = Chem.Mol(new)
    if set_bonds or not out.GetNumConformers():
        # an alkene's E/Z is its 2D geometry: redraw, then restore the drawn conformations
        out.RemoveAllConformers()
        rdDepictor.Compute2DCoords(out)
    Chem.AssignStereochemistry(out, cleanIt=True, force=True)
    want = {**drawn, **{int(k): v for k, v in (set_conformations or {}).items()}}
    return set_conformations_2d(out, want) if want else out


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


def check_geometry(xyz: str, smiles: str, charge: int = 0, keep: list | None = None) -> dict | None:
    """Stereochemistry of a computed geometry compared with the intended structure."""
    from rdkit.Chem import rdDetermineBonds

    ref = Chem.MolFromSmiles(smiles) if smiles else None
    conf_changes = _conformation_changes(xyz, keep or [])
    if ref is None:
        return _verdict(conf_changes) if keep else None
    ref_a, ref_b = _labels(ref)
    if not ref_a and not ref_b:
        return _verdict(conf_changes) if keep else None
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
    # numbers as in the geometry (= the drawing: hydrogens come after the heavy atoms)
    for i, lab in ref_a.items():
        got = f_a.get(match[i])
        if got != lab:
            changes.append(
                f"{ref.GetAtomWithIdx(i).GetSymbol()}{match[i] + 1}: {lab} → {got or '?'}"
            )
    for bi, lab in ref_b.items():
        b = ref.GetBondWithIdx(bi)
        i, j = match[b.GetBeginAtomIdx()], match[b.GetEndAtomIdx()]
        fb = found.GetBondBetweenAtoms(i, j)
        got = f_b.get(fb.GetIdx()) if fb is not None else None
        if got != lab:
            changes.append(f"{i + 1}={j + 1}: {lab} → {got or '?'}")
    return _verdict(changes + conf_changes)


def changes_3d(xyz_a: str, xyz_b: str, charge: int = 0, skip: set[int] | None = None) -> list[str]:
    """E/Z and R/S that changed between two geometries of the same molecule (same atoms, same
    order; bonds read from the first), e.g. a double bond that turned while a structure was
    optimised. Elements touching `skip` (atoms of the bonds a search changes) are left out."""
    from rdkit import Geometry
    from rdkit.Chem import rdDetermineBonds

    skip = skip or set()
    try:
        m = Chem.MolFromXYZBlock(xyz_a)
        rdDetermineBonds.DetermineBonds(m, charge=charge)
        mb = Chem.Mol(m)
        lines = xyz_b.strip().splitlines()[2:]
        conf = mb.GetConformer()
        for i, ln in enumerate(lines[: mb.GetNumAtoms()]):
            x, y, z = (float(v) for v in ln.split()[1:4])
            conf.SetAtomPosition(i, Geometry.Point3D(x, y, z))
        for x in (m, mb):
            Chem.AssignStereochemistryFrom3D(x)
        a_at, a_bd = _labels(m)
        b_at, b_bd = _labels(mb)
    except Exception:  # noqa: BLE001 - unusual bonding: no verdict
        return []
    sym = lambda i: f"{m.GetAtomWithIdx(i).GetSymbol()}{i + 1}"  # noqa: E731
    out = []
    for i, lab in a_at.items():
        if i not in skip and b_at.get(i) != lab:
            out.append(f"{sym(i)}: {lab} → {b_at.get(i) or '?'}")
    for bi, lab in a_bd.items():
        b = m.GetBondWithIdx(bi)
        i, j = sorted((b.GetBeginAtomIdx(), b.GetEndAtomIdx()))
        if i in skip or j in skip:
            continue
        if b_bd.get(bi) != lab:
            out.append(f"{sym(i)}={sym(j)}: {lab} → {b_bd.get(bi) or '?'}")
    return out


def geometry_report(mol: Chem.Mol, mol3d: Chem.Mol) -> list[dict]:
    """Every stereo element of the drawing, measured again on its 3D geometry (same atom order,
    hydrogens appended): what was drawn, what the 3D structure has, and whether they agree."""
    want_a, want_b = _labels(mol)
    m3 = Chem.Mol(mol3d)
    Chem.AssignStereochemistryFrom3D(m3)
    got_a, got_b = _labels(Chem.RemoveHs(m3))
    sym = lambda i: f"{mol.GetAtomWithIdx(i).GetSymbol()}{i + 1}"  # noqa: E731
    out = []
    rep = report(mol)
    for c in rep["centres"]:
        want = want_a.get(c["atom"])
        got = got_a.get(c["atom"])
        out.append(
            {
                "kind": "centre",
                "what": sym(c["atom"]),
                "want": want or "?",
                "got": got or "?",
                "ok": want is not None and want == got,
            }
        )
    for b in rep["double_bonds"]:
        want = want_b.get(b["bond"])
        got = got_b.get(b["bond"])
        out.append(
            {
                "kind": "double_bond",
                "what": f"{sym(b['atoms'][0])}={sym(b['atoms'][1])}",
                "want": want or "?",
                "got": got or "?",
                "ok": want is not None and want == got,
            }
        )
    conf = m3.GetConformer()
    pos = [tuple(conf.GetAtomPosition(i)) for i in range(m3.GetNumAtoms())]
    for c in rep["conformations"]:
        a, b, cc, d = c["atoms"]
        phi = abs(_dihedral(pos[a], pos[b], pos[cc], pos[d]))
        syn = phi < 90
        got = (
            ("s-cis" if syn else "s-trans")
            if c["label"].startswith("s-")
            else ("Z" if syn else "E")
        )
        out.append(
            {
                "kind": c["kind"],
                "what": f"{sym(b)}–{sym(cc)}",
                "want": c["label"],
                "got": got,
                "dihedral": round(phi),
                "ok": got == c["label"],
            }
        )
    return out


def _verdict(changes: list[str]) -> dict:
    return {
        "ok": not changes,
        "changes": changes,
        "note": "Configuration and drawn conformations kept."
        if not changes
        else "Changed: " + "; ".join(changes),
    }


def _conformation_changes(xyz: str, keep: list) -> list[str]:
    """s-cis/s-trans, amide Z/E: |dihedral| below 90° is syn (s-cis, Z), above is anti."""
    lines = xyz.strip().splitlines()[2:]
    try:
        pos = [tuple(map(float, ln.split()[1:4])) for ln in lines]
    except (ValueError, IndexError):
        return []
    out = []
    for a, b, c, d, label in keep:
        if max(a, b, c, d) >= len(pos):
            continue
        phi = abs(_dihedral(pos[a], pos[b], pos[c], pos[d]))
        syn = phi < 90
        got = ("s-cis" if syn else "s-trans") if label.startswith("s-") else ("Z" if syn else "E")
        if got != label:
            out.append(f"{b + 1}–{c + 1}: {label} → {got} ({phi:.0f}°)")
    return out


def _dihedral(p0, p1, p2, p3) -> float:
    import math

    b0 = [p0[i] - p1[i] for i in range(3)]
    b1 = [p2[i] - p1[i] for i in range(3)]
    b2 = [p3[i] - p2[i] for i in range(3)]
    n1 = math.sqrt(sum(x * x for x in b1)) or 1.0
    b1 = [x / n1 for x in b1]
    v = [b0[i] - sum(b0[j] * b1[j] for j in range(3)) * b1[i] for i in range(3)]
    w = [b2[i] - sum(b2[j] * b1[j] for j in range(3)) * b1[i] for i in range(3)]
    x = sum(v[i] * w[i] for i in range(3))
    cr = [b1[1] * v[2] - b1[2] * v[1], b1[2] * v[0] - b1[0] * v[2], b1[0] * v[1] - b1[1] * v[0]]
    y = sum(cr[i] * w[i] for i in range(3))
    return math.degrees(math.atan2(y, x))
