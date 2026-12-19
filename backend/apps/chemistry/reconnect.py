"""Metal complexes that arrive as loose pieces: putting the coordination bonds back.

PubChem (and many other sources, SDF exports, ChemDraw "ionic" drawings) write a complex as a
bare metal ion next to its ligands, with no metal–ligand bonds: Ir(ppy)3 is three
phenylpyridine carbanions and an Ir³⁺, ferrocene two cyclopentadienides and an Fe²⁺,
Pd(PPh3)4 four phosphines and a Pd atom, [Ru(bpy)3]Cl2 three bipyridines, two chlorides and
a Ru²⁺. A 3D structure built from that has the metal floating away from its ligands.

`reconnect()` bonds each ligand to the metal again:

1. **counter-ions stay apart**: weakly coordinating anions (PF6⁻, BF4⁻, SbF6⁻, ClO4⁻, OTf⁻,
   NTf2⁻, BArF⁻, BPh4⁻) are never bonded; they stay as separate parts of one salt;
2. **donors are found** on each loose fragment: anionic C, N, O, S (a cyclometalated aryl, an
   alkoxide or carboxylate, an enolate: acac written with the charge on its central carbon is
   moved onto the oxygen), pyridine-type and amine nitrogens, phosphines, nitriles, CO and
   isocyanides, cyclopentadienide rings (η5), and, on ligands with no other donor, arenes (η6)
   and C=C bonds (η2: COD);
3. **each metal is filled** up to its usual number of coordination positions (from its d-electron
   count: d6 octahedral 6, d8 square planar 4, d10 Pd(0)/Ni(0)/Cu(I) 4 …; an η5/η6 ring takes 3),
   chelating ligands first, each donor group going to the metal that suits it best (Cp to Fe,
   Ru, Zr, Ti…; phosphines to Pd, Pt, Rh, Ni…), so dppf puts its rings on iron and its
   phosphorus atoms on palladium; halides and carboxylates fill what is left, the rest are
   counter-ions;
4. a neutral metal next to anions that PubChem left without its charge (Wilkinson's catalyst
   "[Cl-].[Rh]") gets the charge back, so the complex is neutral.

The result goes through metals.read (dative bonds, oxidation states) like any drawing.
"""

from __future__ import annotations

from dataclasses import dataclass

from rdkit import Chem

from .metals import ELEMENT_NAMES, d_electrons, is_metal

_WCA = [
    Chem.MolFromSmarts(s)
    for s in (
        "[P-](F)(F)(F)(F)(F)F",
        "[B-](F)(F)(F)F",
        "[Sb-](F)(F)(F)(F)(F)F",
        "[As-](F)(F)(F)(F)(F)F",
        "[Cl](=O)(=O)(=O)[O-]",
        "[O-][Cl](=O)(=O)=O",
        "[O-]S(=O)(=O)C(F)(F)F",
        "[N-](S(=O)(=O)C(F)(F)F)S(=O)(=O)C(F)(F)F",
        "[B-](c)(c)(c)c",  # BArF-, BPh4-, B(C6F5)4-
        "[Al-](O)(O)(O)O",
    )
]

# which metals a donor kind prefers (higher is better; 1 = acceptable)
_CP_METALS = {"Fe", "Ru", "Os", "Co", "Rh", "Ir", "Ni", "Ti", "Zr", "Hf", "V", "Cr", "Mn", "Mo", "W", "Re", "Sc", "Y", "La", "Ce", "Sm", "Lu", "U", "Th"}  # fmt: skip  # noqa: E501
_SOFT = {"Pd", "Pt", "Ni", "Rh", "Ir", "Au", "Ag", "Cu", "Ru", "Os", "Co", "Hg", "Cd"}

_POSITIONS = {  # usual coordination positions by d-electron count (η5/η6 ring = 3)
    0: 6, 1: 6, 2: 6, 3: 6, 4: 6, 5: 6, 6: 6, 7: 6, 8: 4, 9: 4, 10: 4,
}  # fmt: skip
_TWO = {("Au", 10), ("Ag", 10), ("Hg", 10)}  # linear d10 coinage metals
_SIX_D8 = {"Fe", "Ru", "Os"}  # Fe(0) Fe(CO)5 is 5, but d8 Fe/Ru/Os seldom square planar


@dataclass
class Group:
    """A set of donor atoms of one fragment that bind one metal together."""

    fragment: int
    atoms: tuple[int, ...]  # σ donors, or the atoms of an η-group
    kind: str  # "sigma", "eta5", "eta6", "eta2"
    anionic: int  # how many of its atoms carry the ligand's negative charges
    positions: int


def _frag_of(mol: Chem.Mol) -> list[int]:
    frag = [0] * mol.GetNumAtoms()
    for k, atoms in enumerate(Chem.GetMolFrags(mol, sanitizeFrags=False)):
        for i in atoms:
            frag[i] = k
    return frag


def _perceived(mol: Chem.Mol) -> Chem.Mol:
    """Hydrogen counts and aromaticity for an unsanitised record (loose PubChem fragments are
    ordinary molecules, so a full sanitisation usually works)."""
    m = Chem.Mol(mol)
    try:
        Chem.SanitizeMol(m)
    except Exception:  # noqa: BLE001
        m = Chem.Mol(mol)
        m.UpdatePropertyCache(strict=False)
        try:
            Chem.SetAromaticity(m)
        except Exception:  # noqa: BLE001, S110
            pass
    return m


def coordinating(atom: Chem.Atom) -> bool:
    """Metals whose loose ligands are bonded back: transition metals, lanthanides, actinides
    (sodium beside an amine, or magnesium beside water, stay a salt)."""
    z = atom.GetAtomicNum()
    return is_metal(atom) and (21 <= z <= 30 or 39 <= z <= 48 or 57 <= z <= 80 or z >= 89)


def needs_reconnect(mol: Chem.Mol) -> bool:
    """A transition metal next to a loose organic or N/P ligand that could bind it."""
    if not any(coordinating(a) for a in mol.GetAtoms()):
        return False
    mol = _perceived(mol)
    frags = Chem.GetMolFrags(mol, sanitizeFrags=False)
    metal_frags = {
        k for k, atoms in enumerate(frags) if any(is_metal(mol.GetAtomWithIdx(i)) for i in atoms)
    }
    for k, atoms in enumerate(frags):
        if k in metal_frags or _is_wca(mol, atoms):
            continue
        # only a real ligand (with C, N or P: NH3, CO, PPh3, bpy…) starts it: an inorganic salt or
        # hydrate (CuSO4·5H2O, NiCl2·6H2O, FeCl3) stays as written; water and halides then only
        # fill positions that are left
        if not any(mol.GetAtomWithIdx(i).GetAtomicNum() in (6, 7, 15) for i in atoms):
            continue
        if _groups(mol, k, atoms):
            return True
    return False


def _is_wca(mol: Chem.Mol, atoms: tuple[int, ...]) -> bool:
    sub = Chem.RWMol(mol)
    keep = set(atoms)
    for i in sorted(range(mol.GetNumAtoms()), reverse=True):
        if i not in keep:
            sub.RemoveAtom(i)
    m = sub.GetMol()
    m.UpdatePropertyCache(strict=False)
    return any(m.HasSubstructMatch(p) for p in _WCA)


def _donor_kind(mol: Chem.Mol, i: int) -> str | None:
    """'X' (anionic σ donor), 'L' (neutral σ donor) or None, for one atom of a loose fragment."""
    a = mol.GetAtomWithIdx(i)
    z, q = a.GetAtomicNum(), a.GetFormalCharge()
    heavy = [n for n in a.GetNeighbors() if n.GetAtomicNum() > 1]
    if q < 0 and z in (6, 7, 8, 15, 16, 34) and not (z == 6 and _is_co(mol, i)):
        return "X"
    if z == 6 and q == -1 and _is_co(mol, i):
        return "L"
    if q != 0:
        return None
    hs = a.GetTotalNumHs()
    if z == 7:
        if a.GetIsAromatic() and len(heavy) == 2 and hs == 0:
            return "L"  # pyridine, imidazole N3, bipyridine
        if any(b.GetBondType() == Chem.BondType.TRIPLE for b in a.GetBonds()):
            return "L"  # nitrile
        if not a.GetIsAromatic() and len(heavy) + hs == 3 and not _n_conjugated(a):
            return "L"  # amine, NH3
        if (
            not a.GetIsAromatic()
            and any(b.GetBondType() == Chem.BondType.DOUBLE for b in a.GetBonds())
            and len(heavy) <= 2
        ):
            return "L"  # imine, oxime N
        return None
    if z == 15 and len(heavy) + hs == 3:
        return "L"  # phosphine, phosphite
    if z == 8 and not heavy and hs == 2:
        return "L"  # water
    if (
        z == 16
        and len(heavy) == 2
        and not a.GetIsAromatic()
        and all(b.GetBondType() == Chem.BondType.SINGLE for b in a.GetBonds())
    ):
        return "L"  # thioether, DMSO-S is left out
    return None


def _n_conjugated(a: Chem.Atom) -> bool:
    """An amide/aniline-like N (its lone pair is not available)."""
    for n in a.GetNeighbors():
        for b in n.GetBonds():
            if (
                b.GetOtherAtomIdx(n.GetIdx()) != a.GetIdx()
                and b.GetBondType() == Chem.BondType.DOUBLE
            ):
                if b.GetOtherAtom(n).GetAtomicNum() in (8, 16):
                    return True
    return False


def _is_co(mol: Chem.Mol, i: int) -> bool:
    a = mol.GetAtomWithIdx(i)
    if a.GetAtomicNum() != 6 or a.GetDegree() != 1:
        return False
    b = a.GetBonds()[0]
    return b.GetBondType() == Chem.BondType.TRIPLE and b.GetOtherAtom(a).GetAtomicNum() in (7, 8)


def _enolate_fix(rw: Chem.RWMol) -> None:
    """A β-diketonate written as a carbanion (CC(=O)[CH-]C(=O)C) becomes the enolate that binds
    through its oxygens (CC(=O)C=C(C)[O-])."""
    for a in rw.GetAtoms():
        if a.GetAtomicNum() != 6 or a.GetFormalCharge() != -1 or a.GetIsAromatic():
            continue
        for n in a.GetNeighbors():
            co = next(
                (
                    b
                    for b in n.GetBonds()
                    if b.GetBondType() == Chem.BondType.DOUBLE
                    and b.GetOtherAtom(n).GetAtomicNum() == 8
                ),
                None,
            )
            if co is None or n.GetIsAromatic():
                continue
            o = co.GetOtherAtom(n)
            rw.GetBondBetweenAtoms(a.GetIdx(), n.GetIdx()).SetBondType(Chem.BondType.DOUBLE)
            co.SetBondType(Chem.BondType.SINGLE)
            a.SetFormalCharge(0)
            o.SetFormalCharge(-1)
            a.SetNoImplicit(False)
            break


def _ring_groups(mol: Chem.Mol, atoms: set[int]) -> list[tuple[tuple[int, ...], str]]:
    """Cyclopentadienide (η5) and arene (η6) rings of a fragment."""
    out = []
    Chem.FastFindRings(mol)
    for ring in mol.GetRingInfo().AtomRings():
        if not set(ring) <= atoms or not all(
            mol.GetAtomWithIdx(i).GetAtomicNum() == 6 for i in ring
        ):
            continue
        charge = sum(mol.GetAtomWithIdx(i).GetFormalCharge() for i in ring)
        conj = all(
            mol.GetAtomWithIdx(i).GetIsAromatic()
            or any(
                b.GetBondType() == Chem.BondType.DOUBLE for b in mol.GetAtomWithIdx(i).GetBonds()
            )
            or mol.GetAtomWithIdx(i).GetFormalCharge() < 0
            for i in ring
        )
        if len(ring) == 5 and charge == -1 and conj:
            out.append((tuple(ring), "eta5"))
        elif len(ring) == 6 and all(mol.GetAtomWithIdx(i).GetIsAromatic() for i in ring):
            out.append((tuple(ring), "eta6"))
    return out


def _olefins(mol: Chem.Mol, atoms: set[int]) -> list[tuple[int, int]]:
    out = []
    for b in mol.GetBonds():
        i, j = b.GetBeginAtomIdx(), b.GetEndAtomIdx()
        if (
            i in atoms
            and b.GetBondType() == Chem.BondType.DOUBLE
            and not b.GetIsAromatic()
            and mol.GetAtomWithIdx(i).GetAtomicNum() == 6
            and mol.GetAtomWithIdx(j).GetAtomicNum() == 6
        ):
            out.append((i, j))
    return out


def _path(mol: Chem.Mol, a: int, b: int, limit: int = 4) -> int | None:
    frontier, seen = {a}, {a}
    for k in range(1, limit + 1):
        nxt = set()
        for i in frontier:
            for n in mol.GetAtomWithIdx(i).GetNeighbors():
                j = n.GetIdx()
                if j == b:
                    return k
                if j not in seen:
                    seen.add(j)
                    nxt.add(j)
        frontier = nxt
    return None


def _chelate_ok(mol: Chem.Mol, a: int, b: int) -> bool:
    """Two donors that can share a metal: 3–4 bonds apart, or the two O of a carboxylate."""
    p = _path(mol, a, b)
    if p is None:
        return False
    if p == 2:
        return (
            mol.GetAtomWithIdx(a).GetAtomicNum() == 8 and mol.GetAtomWithIdx(b).GetAtomicNum() == 8
        )
    return p in (3, 4)


def _groups(mol: Chem.Mol, frag: int, atoms: tuple[int, ...]) -> list[Group]:
    """Binding modes of one loose fragment, best (most donors) first."""
    s = set(atoms)
    rings = _ring_groups(mol, s)
    in_cp = {i for r, kind in rings if kind == "eta5" for i in r}
    donors = [(i, k) for i in atoms if i not in in_cp and (k := _donor_kind(mol, i))]
    groups: list[Group] = []
    for r, kind in rings:
        if kind == "eta5":
            groups.append(Group(frag, r, "eta5", 1, 3))
    # a carboxylate binds through both oxygens (κ2), an acac through its C=O as well
    for i, k in list(donors):
        a = mol.GetAtomWithIdx(i)
        if k != "X" or a.GetAtomicNum() != 8:
            continue
        for j in atoms:
            b = mol.GetAtomWithIdx(j)
            if (
                j != i
                and b.GetAtomicNum() == 8
                and b.GetFormalCharge() == 0
                and any(bd.GetBondType() == Chem.BondType.DOUBLE for bd in b.GetBonds())
                and _path(mol, i, j) in (2, 4)
                and all(j != d for d, _ in donors)
            ):
                donors.append((j, "L"))
    # chelates: donors 2–4 bonds apart (four- to six-membered rings), greedily grown
    used = set()
    ordered = sorted(donors, key=lambda d: (d[1] != "X", d[0]))
    for i, ki in ordered:
        if i in used:
            continue
        members = [(i, ki)]
        for j, kj in ordered:
            if j == i or j in used or any(j == m for m, _ in members):
                continue
            if all(_chelate_ok(mol, m, j) for m, _ in members):
                members.append((j, kj))
            if len(members) == 3:
                break
        for m, _ in members:
            used.add(m)
        groups.append(
            Group(
                frag,
                tuple(m for m, _ in members),
                "sigma",
                sum(k == "X" for _, k in members),
                len(members),
            )
        )
    if not donors and not in_cp:
        # C=C bonds before arene rings (dba and styrene bind through their olefins); a ligand
        # with no C=C binds through a ring (benzene, p-cymene)
        if not _olefins(mol, s):
            for r, kind in rings:
                if kind == "eta6":
                    groups.append(Group(frag, r, "eta6", 0, 3))
        else:
            # C=C bonds close together bind one metal together (COD: two η2); far apart, apart
            pending = _olefins(mol, s)
            while pending:
                first = pending.pop(0)
                together = [first]
                for o in list(pending):
                    if (
                        any((_path(mol, x, y) or 9) <= 3 for x in together[0] for y in o)
                        and len(together) < 2
                    ):
                        together.append(o)
                        pending.remove(o)
                atoms_ = tuple(i for o in together for i in o)
                groups.append(Group(frag, atoms_, "eta2", 0, len(together)))
    return groups


def _positions(z: int, sym: str, ox: int) -> int:
    d = d_electrons(z, ox)
    if d is None:
        return 6 if z > 56 else 4
    if (sym, d) in _TWO:
        return 2
    if d <= 2 and z in (21, 22, 23, 39, 40, 41, 57, 72, 73) or z >= 58 and z <= 71 or z >= 89:
        return 8  # early metals, lanthanides, actinides: Cp2ZrCl2, Cp2TiCl2, UO2 2+
    if d == 8 and sym in _SIX_D8:
        return 5
    return _POSITIONS.get(d, 6)


def _affinity(sym: str, g: Group, mol: Chem.Mol) -> float:
    if g.kind == "eta5":
        return 3.0 if sym in _CP_METALS else 0.5
    if g.kind in ("eta6", "eta2"):
        return 1.5
    score = 1.0
    zs = [mol.GetAtomWithIdx(i).GetAtomicNum() for i in g.atoms]
    if 15 in zs:
        score += 1.5 if sym in _SOFT else -0.3
    if 8 in zs and sym not in _SOFT:
        score += 0.5
    return score + 0.5 * (len(g.atoms) - 1)


@dataclass
class Reconnected:
    mol: Chem.Mol
    bonded: int
    counter_ions: list[str]
    notes: list[str]


def reconnect(mol: Chem.Mol) -> Reconnected:
    """Bond the loose ligands of a complex to its metal(s) (see the module docstring)."""
    rw = Chem.RWMol(_perceived(mol))
    _enolate_fix(rw)
    m0 = _perceived(rw.GetMol())
    rw = Chem.RWMol(m0)
    frags = Chem.GetMolFrags(m0, sanitizeFrags=False)
    metals = [a.GetIdx() for a in m0.GetAtoms() if coordinating(a)]
    metal_frags = {k for k, atoms in enumerate(frags) if any(i in metals for i in atoms)}
    notes: list[str] = []

    # PubChem sometimes drops the metal's charge: a neutral metal beside anions only
    total = Chem.GetFormalCharge(m0)
    if (
        total < 0
        and len(metals) == 1
        and m0.GetAtomWithIdx(metals[0]).GetFormalCharge() == 0
        and total >= -2
    ):
        has_wca = any(k not in metal_frags and _is_wca(m0, atoms) for k, atoms in enumerate(frags))
        if not has_wca:
            rw.GetAtomWithIdx(metals[0]).SetFormalCharge(-total)
            notes.append(f"{m0.GetAtomWithIdx(metals[0]).GetSymbol()} charge restored (+{-total})")

    # free positions on each metal
    free: dict[int, int] = {}
    for mi in metals:
        a = rw.GetAtomWithIdx(mi)
        existing = sum(1 for n in a.GetNeighbors())
        ox = a.GetFormalCharge() + sum(
            int(b.GetBondTypeAsDouble()) for b in a.GetBonds() if not is_metal(b.GetOtherAtom(a))
        )
        # anions about to bind raise the oxidation state they imply; estimate from the charge
        free[mi] = max(0, _positions(a.GetAtomicNum(), a.GetSymbol(), max(ox, 0)) - existing)

    loose = [(k, atoms) for k, atoms in enumerate(frags) if k not in metal_frags]
    counter: list[str] = []
    halides, candidates = [], []
    for k, atoms in loose:
        if _is_wca(m0, atoms):
            counter.append(_smiles_of(m0, atoms))
            continue
        if len(atoms) == 1 and m0.GetAtomWithIdx(atoms[0]).GetAtomicNum() in (9, 17, 35, 53):
            halides.append(atoms[0])
            continue
        candidates.extend(_groups(m0, k, atoms))

    def bond(metal: int, g: Group) -> None:
        for i in g.atoms:
            a = rw.GetAtomWithIdx(i)
            if g.kind == "sigma" and a.GetFormalCharge() < 0 and not _is_co(m0, i):
                # an anionic donor: a covalent bond, the charge goes from ligand to metal
                rw.AddBond(i, metal, Chem.BondType.SINGLE)
                a.SetFormalCharge(a.GetFormalCharge() + 1)
                a.SetNoImplicit(True)
                ma = rw.GetAtomWithIdx(metal)
                ma.SetFormalCharge(ma.GetFormalCharge() - 1)
            else:
                rw.AddBond(i, metal, Chem.BondType.DATIVE)

    bound_frags: dict[int, set[int]] = {}
    # chelates and rings first, then monodentate neutral donors
    candidates.sort(key=lambda g: (-(g.positions + (g.kind != "sigma")), -g.anionic))
    for g in candidates:
        options = [
            mi for mi in metals
            if free[mi] >= g.positions and mi not in bound_frags.get(g.fragment, set())
        ]  # fmt: skip
        if not options:
            continue
        sym = {mi: rw.GetAtomWithIdx(mi).GetSymbol() for mi in options}
        best = max(options, key=lambda mi: (_affinity(sym[mi], g, m0), free[mi]))
        if _affinity(sym[best], g, m0) < 0.7:
            continue
        bond(best, g)
        free[best] -= g.positions
        bound_frags.setdefault(g.fragment, set()).add(best)
    # halides fill what is left; the others stay as counter-ions
    for h in halides:
        mi = max(metals, key=lambda m: free[m])
        if free[mi] > 0:
            a = rw.GetAtomWithIdx(h)
            rw.AddBond(h, mi, Chem.BondType.SINGLE)
            a.SetFormalCharge(a.GetFormalCharge() + 1)
            ma = rw.GetAtomWithIdx(mi)
            ma.SetFormalCharge(ma.GetFormalCharge() - 1)
            free[mi] -= 1
        else:
            counter.append(rw.GetAtomWithIdx(h).GetSymbol() + "-")
    out = rw.GetMol()
    out.UpdatePropertyCache(strict=False)
    bonded = sum(len(v) for v in bound_frags.values())
    return Reconnected(out, bonded, counter, notes)


def _smiles_of(mol: Chem.Mol, atoms) -> str:
    try:
        return Chem.MolFragmentToSmiles(mol, atomsToUse=list(atoms))
    except Exception:  # noqa: BLE001
        return "?"


__all__ = ["ELEMENT_NAMES", "Reconnected", "needs_reconnect", "reconnect"]
