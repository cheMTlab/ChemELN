"""Metal complexes in 2D: reading a drawing with bonds to metals the way a chemist means it.

A structure editor draws every metal–ligand bond as a plain single bond, and RDKit then counts it
as a covalent bond of the ligand: NH3 on platinum becomes NH2 (an amide), CO becomes HC≡O, and
the formula, mass and charge are wrong. Here each bond to a metal is classified, following the
covalent bond classification (Green):

* **L** (a neutral two-electron donor: NH3, H2O, pyridine, PR3, CO, an alkene, an arene): the
  ligand keeps the hydrogens it has on its own and the bond becomes a *dative* bond
  (donor → metal), which RDKit leaves out of the donor's valence;
* **X** (an anionic ligand: Cl, CH3, CN, a carboxylate, an alkoxide, a hydride; oxo and imido
  are X2): the bond stays covalent and counts towards the metal's oxidation state;
* **η-groups** (several bonded carbons on one metal: a cyclopentadienyl, an arene, an alkene):
  all their bonds become dative; a cyclopentadienyl ring is written as the Cp⁻ anion with the
  charge moved from the metal, so ferrocene reads as Fe(II) with two Cp⁻.

What the drawing says explicitly always wins: a charge on the ligand atom, an explicit hydrogen
count, a dative (coordination) bond drawn as such. Terminal N, O, P and S donors drawn without
hydrogens are read as neutral (NH3, H2O, PR3); draw [OH-] or a charge to mean the anion.

oxidation state = formal charge of the metal + bond orders of its covalent bonds to non-metals.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from rdkit import Chem

# metals and metalloid-like elements that form coordination complexes; B, Si, Ge, As, Sb, Te are
# treated as non-metals (they bond covalently)
_NON_METALS = {
    1,
    2,
    5,
    6,
    7,
    8,
    9,
    10,
    14,
    15,
    16,
    17,
    18,
    32,
    33,
    34,
    35,
    36,
    51,
    52,
    53,
    54,
    85,
    86,
}
METALS = frozenset(z for z in range(3, 104) if z not in _NON_METALS)

_PT = Chem.GetPeriodicTable()

# group number (for the d-electron count): Sc 3 … Zn 12; lanthanides/actinides: f-block
_GROUP = {}
for _start, _first in ((21, 3), (39, 3), (72, 4), (104, 4)):
    for _k in range(10 if _start != 104 else 0):
        _GROUP[_start + _k] = _first + _k
_GROUP[57] = 3
_GROUP[89] = 3
for _z in (3, 11, 19, 37, 55, 87):
    _GROUP[_z] = 1
for _z in (4, 12, 20, 38, 56, 88):
    _GROUP[_z] = 2
for _z, _g in ((13, 13), (31, 13), (49, 13), (81, 13), (50, 14), (82, 14), (83, 15), (84, 16)):
    _GROUP[_z] = _g

ROMAN = {
    -2: "−II", -1: "−I", 0: "0", 1: "I", 2: "II", 3: "III", 4: "IV", 5: "V", 6: "VI",
    7: "VII", 8: "VIII", 9: "IX",
}  # fmt: skip

ELEMENT_NAMES = {
    "Sc": "scandium", "Ti": "titanium", "V": "vanadium", "Cr": "chromium", "Mn": "manganese",
    "Fe": "iron", "Co": "cobalt", "Ni": "nickel", "Cu": "copper", "Zn": "zinc", "Y": "yttrium",
    "Zr": "zirconium", "Nb": "niobium", "Mo": "molybdenum", "Tc": "technetium",
    "Ru": "ruthenium", "Rh": "rhodium", "Pd": "palladium", "Ag": "silver", "Cd": "cadmium",
    "Hf": "hafnium", "Ta": "tantalum", "W": "tungsten", "Re": "rhenium", "Os": "osmium",
    "Ir": "iridium", "Pt": "platinum", "Au": "gold", "Hg": "mercury", "Al": "aluminium",
    "Ga": "gallium", "In": "indium", "Sn": "tin", "Pb": "lead", "Bi": "bismuth", "Tl": "thallium",
    "La": "lanthanum", "Ce": "cerium", "Nd": "neodymium", "Sm": "samarium", "Eu": "europium",
    "Gd": "gadolinium", "Yb": "ytterbium", "Lu": "lutetium", "U": "uranium", "Th": "thorium",
    "Li": "lithium", "Na": "sodium", "K": "potassium", "Mg": "magnesium", "Ca": "calcium",
    "Sr": "strontium", "Ba": "barium", "Cs": "caesium", "Rb": "rubidium", "Be": "beryllium",
}  # fmt: skip


def is_metal(atom: Chem.Atom) -> bool:
    return atom.GetAtomicNum() in METALS


def has_metal_bonds(mol: Chem.Mol) -> bool:
    return any(
        is_metal(b.GetBeginAtom()) != is_metal(b.GetEndAtom())
        or (is_metal(b.GetBeginAtom()) and is_metal(b.GetEndAtom()))
        for b in mol.GetBonds()
    )


def has_metals(mol: Chem.Mol) -> bool:
    return any(is_metal(a) for a in mol.GetAtoms())


# --- reading a drawing ---------------------------------------------------------------------


def parse_unsanitised(text: str) -> Chem.Mol | None:
    """SMILES or molfile without RDKit's valence checks (they reject many complexes)."""
    t = text or ""
    if "M  END" in t or "V2000" in t or "V3000" in t:
        m = Chem.MolFromMolBlock(t, sanitize=False, removeHs=False)
        if m is None:
            m = Chem.MolFromMolBlock("\n" + t.lstrip("\r\n"), sanitize=False, removeHs=False)
    else:
        params = Chem.SmilesParserParams()
        params.sanitize = False
        params.removeHs = False
        m = Chem.MolFromSmiles(t.strip(), params)
    if m is not None:
        m = _fold_explicit_h(m)
    return m


def _fold_explicit_h(mol: Chem.Mol) -> Chem.Mol:
    """Explicit hydrogen atoms on non-metals become hydrogen counts (fixed, as drawn); a
    hydrogen on a metal (a hydride) stays an atom: it is a ligand."""
    rw = Chem.RWMol(mol)
    drop = []
    for a in rw.GetAtoms():
        if a.GetAtomicNum() != 1 or a.GetDegree() != 1 or a.GetIsotope():
            continue
        nb = a.GetNeighbors()[0]
        if is_metal(nb) or nb.GetAtomicNum() == 1:
            continue
        nb.SetNumExplicitHs(nb.GetNumExplicitHs() + 1)
        nb.SetNoImplicit(True)
        drop.append(a.GetIdx())
    for i in sorted(drop, reverse=True):
        rw.RemoveAtom(i)
    return rw.GetMol()


def _implicit_hs(mol: Chem.Mol) -> list[int]:
    """Hydrogens RDKit would put on each atom of this (unsanitised) graph."""
    m = Chem.Mol(mol)
    for a in m.GetAtoms():
        if is_metal(a):
            a.SetNoImplicit(True)
    m.UpdatePropertyCache(strict=False)
    return [a.GetTotalNumHs() for a in m.GetAtoms()]


def _fixed_h(atom: Chem.Atom) -> bool:
    return atom.GetNoImplicit() or atom.GetNumExplicitHs() > 0


@dataclass
class Donor:
    metal: int
    atom: int
    kind: str  # "L", "X", "X2", "eta"
    group: tuple[int, ...] = ()  # the η-group this atom belongs to


@dataclass
class Reading:
    mol: Chem.Mol  # sanitised, with dative bonds
    donors: list[Donor] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)


def _hapto_groups(mol: Chem.Mol, metal: int) -> list[tuple[int, ...]]:
    """Groups of two or more bonded non-metal atoms that are all bonded to this metal."""
    m = mol.GetAtomWithIdx(metal)
    nbrs = {n.GetIdx() for n in m.GetNeighbors() if not is_metal(n) and n.GetAtomicNum() != 1}
    groups, seen = [], set()
    for start in nbrs:
        if start in seen:
            continue
        comp, stack = set(), [start]
        while stack:
            i = stack.pop()
            if i in comp:
                continue
            comp.add(i)
            for n in mol.GetAtomWithIdx(i).GetNeighbors():
                if n.GetIdx() in nbrs and n.GetIdx() not in comp:
                    stack.append(n.GetIdx())
        seen |= comp
        # η needs carbon (or a B/N heterocycle) and bonded atoms; two O of a nitrate on one
        # metal are not bonded to each other, so they never form a group
        if len(comp) >= 2 and sum(mol.GetAtomWithIdx(i).GetAtomicNum() == 6 for i in comp) >= 1:
            groups.append(tuple(sorted(comp)))
    return groups


def _ring_of(mol: Chem.Mol, group: tuple[int, ...]) -> tuple[int, ...] | None:
    """The ring that is exactly this η-group (a Cp, an arene), if any."""
    Chem.FastFindRings(mol)
    ri = mol.GetRingInfo()
    s = set(group)
    for ring in ri.AtomRings():
        if set(ring) == s:
            return ring
    return None


def _classify(mol: Chem.Mol, metal: int, donor: int, h_with: list[int], h_free: list[int]) -> str:
    """L, X or X2 for one σ-bond metal–donor (see the module docstring)."""
    a = mol.GetAtomWithIdx(donor)
    bond = mol.GetBondBetweenAtoms(metal, donor)
    if bond.GetBondType() == Chem.BondType.DATIVE:
        return "L"
    order = bond.GetBondTypeAsDouble()
    z = a.GetAtomicNum()
    heavy = [n for n in a.GetNeighbors() if n.GetIdx() != metal and n.GetAtomicNum() > 1]
    nonmetal_heavy = [n for n in heavy if not is_metal(n)]
    multiple = any(
        b.GetBondTypeAsDouble() > 1.0 or b.GetIsAromatic()
        for b in a.GetBonds()
        if b.GetOtherAtomIdx(donor) != metal and not is_metal(b.GetOtherAtom(a))
    )
    if order >= 2:
        return "X2"  # oxo, imido, carbene, nitrido written M=E
    if a.GetFormalCharge() != 0:
        # an ion drawn with its charge: [Cl-] with a bond to the metal has one bond too many
        # (dative), [O-] with one bond is a covalent oxide (permanganate's Lewis structure)
        iso = z - a.GetFormalCharge()
        default = _PT.GetDefaultValence(iso) if 0 < iso < 119 else -1
        valence = sum(b.GetBondTypeAsDouble() for b in a.GetBonds()) + h_with[donor]
        return "L" if default >= 0 and valence > default else "X"
    if _fixed_h(a):
        # hydrogens given: too many bonds for a covalent bond means a donor
        valence = sum(b.GetBondTypeAsDouble() for b in a.GetBonds()) + a.GetTotalNumHs()
        default = _PT.GetDefaultValence(z)
        return "L" if default >= 0 and valence > default else "X"
    if z == 1 or z in (9, 17, 35, 53):
        return "X"
    if z == 6:
        if _is_carbonyl_like(mol, donor, metal):
            return "L"
        return "X"
    if z in (7,):
        if multiple or len(nonmetal_heavy) >= 3 or len(nonmetal_heavy) <= 1:
            return "L"
        # an sp3 nitrogen with two substituents and no room for a hydrogen: an amide
        return "X" if h_with[donor] == 0 else "L"
    if z in (15, 33, 51):
        return "L"
    if z in (8, 16, 34, 52):
        if not nonmetal_heavy:
            return "L"  # water (H2S); hydroxide must be drawn as such
        if multiple:
            return "L"  # a carbonyl, sulfoxide or N-oxide oxygen
        if len(nonmetal_heavy) >= 2:
            return "L"  # an ether, a thioether
        return "X"  # an alkoxide, carboxylate, enolate, phenolate, thiolate
    if z in (5, 14, 32):
        return "X"
    default = _PT.GetDefaultValence(z)
    valence = sum(b.GetBondTypeAsDouble() for b in a.GetBonds()) + h_free[donor]
    return "L" if default >= 0 and valence > default else "X"


def _is_carbonyl_like(mol: Chem.Mol, c: int, metal: int) -> bool:
    """A carbon monoxide or isocyanide carbon: C≡O / C≡N–R with nothing else on the carbon."""
    a = mol.GetAtomWithIdx(c)
    # bonds to metals do not count: a μ-CO bridges two of them
    others = [b for b in a.GetBonds() if not is_metal(b.GetOtherAtom(a))]
    if len(others) != 1 or a.GetNumExplicitHs() > 0:
        return False
    b = others[0]
    o = b.GetOtherAtom(a)
    if o.GetAtomicNum() == 8 and b.GetBondType() in (Chem.BondType.TRIPLE, Chem.BondType.DOUBLE):
        return len(o.GetNeighbors()) == 1 or all(
            is_metal(n) or n.GetIdx() == c for n in o.GetNeighbors()
        )
    if o.GetAtomicNum() == 7 and b.GetBondType() == Chem.BondType.TRIPLE:
        return len([n for n in o.GetNeighbors() if n.GetIdx() != c]) == 1  # isocyanide C≡N–R
    return False


def read(text_or_mol) -> Reading:
    """Parse and normalise a drawing that has bonds to metals (see the module docstring).
    Raises ValueError when it cannot be made into a valid molecule."""
    mol = parse_unsanitised(text_or_mol) if isinstance(text_or_mol, str) else Chem.Mol(text_or_mol)
    if mol is None or not mol.GetNumAtoms():
        raise ValueError("Could not read the structure")
    rw = Chem.RWMol(mol)
    notes: list[str] = []
    # hydrogens: as drawn with the metal bonds counted (RDKit's reading) and as the free ligand
    h_with = _implicit_hs(rw)
    free = Chem.RWMol(rw)
    for b in sorted(
        (
            b.GetIdx()
            for b in free.GetBonds()
            if is_metal(b.GetBeginAtom()) != is_metal(b.GetEndAtom())
        ),
        reverse=True,
    ):
        bd = free.GetBondWithIdx(b)
        free.RemoveBond(bd.GetBeginAtomIdx(), bd.GetEndAtomIdx())
    h_free = _implicit_hs(free)

    donors: list[Donor] = []
    plan: dict[int, tuple[int, str]] = {}  # atom → (hydrogens, how)
    charge_shift: dict[int, int] = {}
    in_group: set[tuple[int, int]] = set()
    for m in (a.GetIdx() for a in rw.GetAtoms() if is_metal(a)):
        for group in _hapto_groups(rw, m):
            ring = _ring_of(rw, group)
            for i in group:
                in_group.add((m, i))
                donors.append(Donor(m, i, "eta", group))
            carbons_only = all(rw.GetAtomWithIdx(i).GetAtomicNum() == 6 for i in group)
            if ring and carbons_only and len(ring) in (5, 6):
                charged = [i for i in ring if rw.GetAtomWithIdx(i).GetFormalCharge()]
                for i in ring:
                    at = rw.GetAtomWithIdx(i)
                    subst = [
                        n for n in at.GetNeighbors()
                        if n.GetIdx() not in ring and not is_metal(n) and n.GetAtomicNum() > 1
                    ]  # fmt: skip
                    plan[i] = (max(0, 1 - len(subst)), "ring")
                for k in range(len(ring)):
                    bd = rw.GetBondBetweenAtoms(ring[k], ring[(k + 1) % len(ring)])
                    bd.SetBondType(Chem.BondType.AROMATIC)
                    bd.SetIsAromatic(True)
                for i in ring:
                    rw.GetAtomWithIdx(i).SetIsAromatic(True)
                if len(ring) == 5 and not charged:
                    # cyclopentadienyl: the ring takes the electron (Cp⁻), the metal gives it
                    rw.GetAtomWithIdx(ring[0]).SetFormalCharge(-1)
                    charge_shift[m] = charge_shift.get(m, 0) + 1
            else:
                for i in group:
                    if not _fixed_h(rw.GetAtomWithIdx(i)):
                        plan[i] = (h_free[i], "free")
        for nb in list(rw.GetAtomWithIdx(m).GetNeighbors()):
            i = nb.GetIdx()
            if is_metal(nb) or (m, i) in in_group:
                continue
            kind = _classify(rw, m, i, h_with, h_free)
            donors.append(Donor(m, i, kind))
            if kind == "L":
                if nb.GetAtomicNum() == 6 and _is_carbonyl_like(rw, i, m):
                    plan[i] = (0, "co")
                elif not _fixed_h(nb):
                    plan[i] = (h_free[i], "free")
            elif not _fixed_h(nb):
                plan.setdefault(i, (h_with[i], "with"))

    for i, (h, how) in plan.items():
        at = rw.GetAtomWithIdx(i)
        at.SetNumExplicitHs(h)
        at.SetNoImplicit(True)
        if how == "co":
            at.SetFormalCharge(-1)
            partner = next(
                b.GetOtherAtom(at) for b in at.GetBonds() if not is_metal(b.GetOtherAtom(at))
            )
            pb = rw.GetBondBetweenAtoms(i, partner.GetIdx())
            pb.SetBondType(Chem.BondType.TRIPLE)
            partner.SetFormalCharge(+1)
            partner.SetNoImplicit(True)
            partner.SetNumExplicitHs(0)
    for m, shift in charge_shift.items():
        at = rw.GetAtomWithIdx(m)
        at.SetFormalCharge(at.GetFormalCharge() + shift)
    # L and η bonds become dative bonds from the donor to the metal
    for d in donors:
        if d.kind not in ("L", "eta"):
            continue
        b = rw.GetBondBetweenAtoms(d.metal, d.atom)
        if b is None or b.GetBondType() == Chem.BondType.DATIVE:
            continue
        rw.RemoveBond(d.metal, d.atom)
        rw.AddBond(d.atom, d.metal, Chem.BondType.DATIVE)
    for a in rw.GetAtoms():
        if is_metal(a):
            a.SetNoImplicit(True)
            a.SetNumExplicitHs(0)
    out = rw.GetMol()
    try:
        Chem.SanitizeMol(out)
    except Exception as exc:  # noqa: BLE001
        # last resort: a valence problem RDKit still sees; keep it readable for the user
        raise ValueError(f"Could not make sense of the bonds to the metal: {exc}") from exc
    return Reading(out, donors, notes)


# --- what the metals are -------------------------------------------------------------------


def _neutral_carbene(metal: Chem.Atom, c: Chem.Atom) -> bool:
    """A carbene counted as a neutral donor: an NHC or other heteroatom-stabilised carbene on
    any metal, and an alkylidene on a late metal (Grubbs' Ru=CHPh is Ru(II))."""
    hetero = sum(
        n.GetAtomicNum() in (7, 8, 16) for n in c.GetNeighbors() if n.GetIdx() != metal.GetIdx()
    )
    return hetero >= 1 or _GROUP.get(metal.GetAtomicNum(), 0) >= 8


def oxidation_state(mol: Chem.Mol, metal: int) -> int:
    a = mol.GetAtomWithIdx(metal)
    total = a.GetFormalCharge()
    for b in a.GetBonds():
        o = b.GetOtherAtom(a)
        if is_metal(o) or b.GetBondType() == Chem.BondType.DATIVE:
            continue
        if (
            b.GetBondType() == Chem.BondType.DOUBLE
            and o.GetAtomicNum() == 6
            and _neutral_carbene(a, o)
        ):
            continue
        total += int(round(b.GetBondTypeAsDouble()))
    return total


def d_electrons(z: int, ox: int) -> int | None:
    g = _GROUP.get(z)
    if g is None or not 3 <= g <= 12:
        return None
    return max(0, g - ox)


def set_oxidation_state(mol: Chem.Mol, metal: int, target: int) -> Chem.Mol:
    """The same complex with this metal in `target` oxidation state: its formal charge (and so
    the complex's charge) changes, the ligands stay as drawn."""
    rw = Chem.RWMol(mol)
    a = rw.GetAtomWithIdx(metal)
    if not is_metal(a):
        raise ValueError("That atom is not a metal.")
    a.SetFormalCharge(a.GetFormalCharge() + target - oxidation_state(mol, metal))
    out = rw.GetMol()
    Chem.SanitizeMol(out)
    return out


def sites(mol: Chem.Mol, metal: int) -> list[tuple[str, tuple[int, ...]]]:
    """Coordination sites of a metal: ("sigma", (atom,)), ("eta", group) or ("metal", (atom,))."""
    out: list[tuple[str, tuple[int, ...]]] = []
    groups = _hapto_groups(mol, metal)
    grouped = {i for g in groups for i in g}
    for n in mol.GetAtomWithIdx(metal).GetNeighbors():
        i = n.GetIdx()
        if is_metal(n):
            out.append(("metal", (i,)))
        elif i not in grouped:
            out.append(("sigma", (i,)))
    out.extend(("eta", g) for g in groups)
    return out


def describe(mol: Chem.Mol) -> list[dict]:
    """One entry per metal: symbol, oxidation state, d-electron count, coordination."""
    from . import metal3d

    out = []
    for a in mol.GetAtoms():
        if not is_metal(a):
            continue
        ox = oxidation_state(mol, a.GetIdx())
        st = sites(mol, a.GetIdx())
        sym = a.GetSymbol()
        name = ELEMENT_NAMES.get(sym, sym)
        out.append(
            {
                "index": a.GetIdx(),
                "symbol": sym,
                "oxidation_state": ox,
                "stock": f"{name}({ROMAN.get(ox, str(ox))})",
                "d_electrons": d_electrons(a.GetAtomicNum(), ox),
                "coordination_number": len(st),
                "hapto": [len(g) for kind, g in st if kind == "eta"],
                "geometry": metal3d.choose_geometry(mol, a.GetIdx(), st) if st else None,
            }
        )
    return out


def prepare(text_or_mol) -> Reading:
    """Any metal-containing input as a proper complex: loose ligands (a PubChem record, an
    "ionic" drawing) are bonded back to the metal first, then read as above."""
    from . import reconnect as rc

    mol = parse_unsanitised(text_or_mol) if isinstance(text_or_mol, str) else Chem.Mol(text_or_mol)
    if mol is None or not mol.GetNumAtoms():
        raise ValueError("Could not read the structure")
    notes: list[str] = []
    if rc.needs_reconnect(mol):
        r = rc.reconnect(mol)
        mol = r.mol
        if r.bonded:
            notes.append(f"{r.bonded} ligand(s) bonded to the metal")
        if r.counter_ions:
            notes.append("counter-ions: " + ", ".join(r.counter_ions))
        notes.extend(r.notes)
    reading = read(mol)
    reading.notes = notes + reading.notes
    return reading


def disconnected(mol: Chem.Mol) -> Chem.Mol:
    """The ionic form standard InChI uses for complexes: every bond to a metal removed; a
    covalent (X) bond leaves its electron pair on the ligand (ligand −1, metal +1). This is
    also how PubChem stores complexes, so the InChIKey matches PubChem's."""
    rw = Chem.RWMol(mol)
    for b in sorted(
        (b for b in mol.GetBonds() if is_metal(b.GetBeginAtom()) != is_metal(b.GetEndAtom())),
        key=lambda b: -b.GetIdx(),
    ):
        i, j = b.GetBeginAtomIdx(), b.GetEndAtomIdx()
        metal, lig = (i, j) if is_metal(rw.GetAtomWithIdx(i)) else (j, i)
        if b.GetBondType() != Chem.BondType.DATIVE:
            if b.GetBondType() == Chem.BondType.DOUBLE and _neutral_carbene(
                rw.GetAtomWithIdx(metal), rw.GetAtomWithIdx(lig)
            ):
                order = 0
            else:
                order = int(round(b.GetBondTypeAsDouble()))
            la, ma = rw.GetAtomWithIdx(lig), rw.GetAtomWithIdx(metal)
            la.SetFormalCharge(la.GetFormalCharge() - order)
            ma.SetFormalCharge(ma.GetFormalCharge() + order)
        rw.RemoveBond(i, j)
    out = rw.GetMol()
    out.UpdatePropertyCache(strict=False)
    return out


def inchi(mol: Chem.Mol) -> str:
    """Standard InChI, also for a complex with dative bonds (RDKit gives up on those)."""
    text = Chem.MolToInchi(mol) or ""
    if text or not has_metal_bonds(mol):
        return text
    try:
        return Chem.MolToInchi(disconnected(mol)) or ""
    except Exception:  # noqa: BLE001
        return ""
