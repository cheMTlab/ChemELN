"""The metal-complex benchmark set: 70+ complexes, every coordination geometry, chelates,
η-ligands (sandwich, piano stool, alkene), clusters, charged and multinuclear complexes.

Structures are written the way a structure editor exports them: plain single bonds to the metal
and no hydrogens on the donors (CheMTlab has to read NH3, H2O, CO, Cp… from that), except where
the drawing itself must say it (charges on ions). `expected` is what the first metal should be:
(geometry, oxidation state) and the complex's total charge.

Run `python manage.py metal_benchmark` to rebuild the table in docs/metal-complexes.md.
"""

from __future__ import annotations

import re

from rdkit import Chem

_BRACKET = re.compile(r"\[(Cl|Br|[BCNOPSFI]|[bcnops])H?\d*\]")


def _editor_smiles(m: Chem.Mol) -> str:
    """SMILES as an editor exports it: organic atoms without fixed hydrogen counts."""
    return _BRACKET.sub(lambda x: x.group(1), Chem.MolToSmiles(m, canonical=False))


def _plain(atom: Chem.Atom) -> None:
    """A donor written as a structure editor would: no map number, hydrogens not fixed."""
    atom.SetAtomMapNum(0)
    if not atom.GetFormalCharge():
        atom.SetNoImplicit(False)
        atom.SetNumExplicitHs(0)


def _bond_metal(core: str, ligands: list[tuple[str, int]]) -> str:
    """SMILES of a metal (core SMILES with one metal atom, map number 99) bonded to ligands;
    each ligand SMILES marks its donor atoms with map numbers 1, 2, … (all bonded to the metal)
    and appears `count` times."""
    rw = Chem.RWMol(Chem.MolFromSmiles(core, sanitize=False))
    metal = next(a.GetIdx() for a in rw.GetAtoms() if a.GetAtomMapNum() == 99)
    rw.GetAtomWithIdx(metal).SetAtomMapNum(0)
    for smi, count in ligands:
        for _ in range(count):
            lig = Chem.MolFromSmiles(smi, sanitize=False)
            off = rw.GetNumAtoms()
            for a in lig.GetAtoms():
                rw.AddAtom(a)
            for b in lig.GetBonds():
                rw.AddBond(b.GetBeginAtomIdx() + off, b.GetEndAtomIdx() + off, b.GetBondType())
            for a in lig.GetAtoms():
                if a.GetAtomMapNum():
                    rw.AddBond(a.GetIdx() + off, metal, Chem.BondType.SINGLE)
                    _plain(rw.GetAtomWithIdx(a.GetIdx() + off))
    m = rw.GetMol()
    return _editor_smiles(m)


def _bridge(
    m1: str, m2: str, bridges: list[tuple[str, int]], terminal1=(), terminal2=(), mm=False
) -> str:
    """Two metals joined by bridging ligands (donor map 1 → metal 1, map 2 → metal 2)."""
    rw = Chem.RWMol()
    a1 = rw.AddAtom(Chem.MolFromSmiles(m1, sanitize=False).GetAtomWithIdx(0))
    a2 = rw.AddAtom(Chem.MolFromSmiles(m2, sanitize=False).GetAtomWithIdx(0))
    if mm:
        rw.AddBond(a1, a2, Chem.BondType.SINGLE)

    def add(smi, targets):
        lig = Chem.MolFromSmiles(smi, sanitize=False)
        off = rw.GetNumAtoms()
        for a in lig.GetAtoms():
            rw.AddAtom(a)
        for b in lig.GetBonds():
            rw.AddBond(b.GetBeginAtomIdx() + off, b.GetEndAtomIdx() + off, b.GetBondType())
        for a in lig.GetAtoms():
            if a.GetAtomMapNum():
                rw.AddBond(a.GetIdx() + off, targets[a.GetAtomMapNum()], Chem.BondType.SINGLE)
                _plain(rw.GetAtomWithIdx(a.GetIdx() + off))

    for smi, count in bridges:
        for _ in range(count):
            add(smi, {1: a1, 2: a2})
    for smi, count in terminal1:
        for _ in range(count):
            add(smi, {1: a1})
    for smi, count in terminal2:
        for _ in range(count):
            add(smi, {1: a2})
    return _editor_smiles(rw.GetMol())


CO = ("[C:1]#O", 1)
CP = "[C:1]1=[C:2][C:3]=[C:4][C:5]1"  # drawn as cyclopentadiene, every carbon on the metal
BZ = "[c:1]1[c:2][c:3][c:4][c:5][c:6]1"
EN = "[N:1]CC[N:2]"
BPY = "c1cc[n:1]c(c1)-c1cccc[n:2]1"
ACAC = "CC(=[O:1])C=C(C)[O:2]"
OX = "[O:1]C(=O)C(=O)[O:2]"
GLY = "[N:1]CC(=O)[O:2]"
OAC_BRIDGE = "CC(=[O:1])[O:2]"
OAC_BRIDGE_R = "CC(=[O:2])[O:1]"  # the other way round: drawings alternate them


def _eta(core: str, rings: list[str], extra: list[tuple[str, int]] = ()) -> str:
    return _bond_metal(core, [*[(r, 1) for r in rings], *extra])


# name, SMILES, (geometry, oxidation state), total charge, group
SET: list[tuple[str, str, tuple[str, int], int, str]] = [
    # linear
    ("diamminesilver(I)", "N[Ag+]N", ("linear", 1), 1, "linear"),
    ("dicyanoaurate(I)", "N#C[Au-]C#N", ("linear", 1), -1, "linear"),
    ("dichlorocuprate(I)", "Cl[Cu-]Cl", ("linear", 1), -1, "linear"),
    ("dimethylmercury", "C[Hg]C", ("linear", 2), 0, "linear"),
    ("bis(pyridine)silver(I)", "c1ccn(cc1)[Ag+]n1ccccc1", ("linear", 1), 1, "linear"),
    # trigonal planar
    ("triiodomercurate(II)", "I[Hg-](I)I", ("trigonal planar", 2), -1, "trigonal planar"),
    ("Fe[N(SiMe3)2]3", "C[Si](C)(C)N([Si](C)(C)C)[Fe](N([Si](C)(C)C)[Si](C)(C)C)N([Si](C)(C)C)[Si](C)(C)C",  # noqa: E501
     ("trigonal planar", 3), 0, "trigonal planar"),
    ("tris(trimethylphosphine)gold(I)", "CP(C)(C)[Au+](P(C)(C)C)P(C)(C)C", ("trigonal planar", 1), 1, "trigonal planar"),  # noqa: E501
    ("tricyanocuprate(I)", "N#C[Cu-2](C#N)C#N", ("trigonal planar", 1), -2, "trigonal planar"),
    # tetrahedral
    ("tetrachlorocobaltate(II)", "Cl[Co-2](Cl)(Cl)Cl", ("tetrahedral", 2), -2, "tetrahedral"),
    ("tetrachlorozincate", "Cl[Zn-2](Cl)(Cl)Cl", ("tetrahedral", 2), -2, "tetrahedral"),
    ("nickel tetracarbonyl", "O#C[Ni](C#O)(C#O)C#O", ("tetrahedral", 0), 0, "tetrahedral"),
    ("tetrachloroferrate(III)", "Cl[Fe-](Cl)(Cl)Cl", ("tetrahedral", 3), -1, "tetrahedral"),
    ("tetrakis(acetonitrile)copper(I)", "CC#N[Cu+](N#CC)(N#CC)N#CC", ("tetrahedral", 1), 1, "tetrahedral"),  # noqa: E501
    ("tetraamminezinc", "N[Zn+2](N)(N)N", ("tetrahedral", 2), 2, "tetrahedral"),
    ("titanium tetrachloride", "Cl[Ti](Cl)(Cl)Cl", ("tetrahedral", 4), 0, "tetrahedral"),
    ("permanganate", "O=[Mn](=O)(=O)[O-]", ("tetrahedral", 7), -1, "tetrahedral"),
    ("chromate", "O=[Cr](=O)([O-])[O-]", ("tetrahedral", 6), -2, "tetrahedral"),
    ("osmium tetroxide", "O=[Os](=O)(=O)=O", ("tetrahedral", 8), 0, "tetrahedral"),
    # square planar
    ("cisplatin", "N[Pt](N)(Cl)Cl", ("square planar", 2), 0, "square planar"),
    ("transplatin", "N[Pt](Cl)(N)Cl", ("square planar", 2), 0, "square planar"),
    ("tetrachloroplatinate(II)", "Cl[Pt-2](Cl)(Cl)Cl", ("square planar", 2), -2, "square planar"),
    ("tetracyanonickelate(II)", "N#C[Ni-2](C#N)(C#N)C#N", ("square planar", 2), -2, "square planar"),  # noqa: E501
    ("tetrachloropalladate(II)", "Cl[Pd-2](Cl)(Cl)Cl", ("square planar", 2), -2, "square planar"),
    ("tetrachloroaurate(III)", "Cl[Au-](Cl)(Cl)Cl", ("square planar", 3), -1, "square planar"),
    ("Vaska-type IrCl(CO)(PMe3)2", "CP(C)(C)[Ir](Cl)(C#O)P(C)(C)C", ("square planar", 1), 0, "square planar"),  # noqa: E501
    ("tetraamminecopper(II)", "N[Cu+2](N)(N)N", ("square planar", 2), 2, "square planar"),
    ("bis(glycinato)copper(II)", _bond_metal("[Cu:99]", [(GLY, 2)]), ("square planar", 2), 0, "square planar, chelate"),  # noqa: E501
    ("dichloro(ethylenediamine)platinum(II)", _bond_metal("[Pt:99](Cl)Cl", [(EN, 1)]), ("square planar", 2), 0, "square planar, chelate"),  # noqa: E501
    # trigonal bipyramidal
    ("iron pentacarbonyl", "O#C[Fe](C#O)(C#O)(C#O)C#O", ("trigonal bipyramidal", 0), 0, "trigonal bipyramidal"),  # noqa: E501
    ("pentachlorocuprate(II)", "Cl[Cu-3](Cl)(Cl)(Cl)Cl", ("trigonal bipyramidal", 2), -3, "trigonal bipyramidal"),  # noqa: E501
    ("pentacarbonylmanganate(−I)", "O#C[Mn-](C#O)(C#O)(C#O)C#O", ("trigonal bipyramidal", -1), -1, "trigonal bipyramidal"),  # noqa: E501
    ("cobalt tetracarbonyl hydride", "[H][Co](C#O)(C#O)(C#O)C#O", ("trigonal bipyramidal", 1), 0, "trigonal bipyramidal"),  # noqa: E501
    # square pyramidal
    ("vanadyl acetylacetonate", _bond_metal("[V:99]=O", [(ACAC, 2)]), ("square pyramidal", 4), 0, "square pyramidal, chelate"),  # noqa: E501
    ("tetrachlorooxovanadate(IV)", "O=[V-2](Cl)(Cl)(Cl)Cl", ("square pyramidal", 4), -2, "square pyramidal"),  # noqa: E501
    ("RuCl2(PMe3)3", "CP(C)(C)[Ru](Cl)(Cl)(P(C)(C)C)P(C)(C)C", ("square pyramidal", 2), 0, "square pyramidal"),  # noqa: E501
    ("pentacyanonickelate(II)", "N#C[Ni-3](C#N)(C#N)(C#N)C#N", ("square pyramidal", 2), -3, "square pyramidal"),  # noqa: E501
    # octahedral
    ("hexaamminecobalt(III)", "N[Co+3](N)(N)(N)(N)N", ("octahedral", 3), 3, "octahedral"),
    ("hexacyanoferrate(III)", "N#C[Fe-3](C#N)(C#N)(C#N)(C#N)C#N", ("octahedral", 3), -3, "octahedral"),  # noqa: E501
    ("hexacyanoferrate(II)", "N#C[Fe-4](C#N)(C#N)(C#N)(C#N)C#N", ("octahedral", 2), -4, "octahedral"),  # noqa: E501
    ("chromium hexacarbonyl", "O#C[Cr](C#O)(C#O)(C#O)(C#O)C#O", ("octahedral", 0), 0, "octahedral"),
    ("molybdenum hexacarbonyl", "O#C[Mo](C#O)(C#O)(C#O)(C#O)C#O", ("octahedral", 0), 0, "octahedral"),  # noqa: E501
    ("tungsten hexacarbonyl", "O#C[W](C#O)(C#O)(C#O)(C#O)C#O", ("octahedral", 0), 0, "octahedral"),
    ("hexaaquairon(II)", "O[Fe+2](O)(O)(O)(O)O", ("octahedral", 2), 2, "octahedral"),
    ("hexachloroplatinate(IV)", "Cl[Pt-2](Cl)(Cl)(Cl)(Cl)Cl", ("octahedral", 4), -2, "octahedral"),
    ("tris(ethylenediamine)nickel(II)", _bond_metal("[Ni+2:99]", [(EN, 3)]), ("octahedral", 2), 2, "octahedral, chelate"),  # noqa: E501
    ("tris(ethylenediamine)cobalt(III)", _bond_metal("[Co+3:99]", [(EN, 3)]), ("octahedral", 3), 3, "octahedral, chelate"),  # noqa: E501
    ("tris(bipyridine)ruthenium(II)", _bond_metal("[Ru+2:99]", [(BPY, 3)]), ("octahedral", 2), 2, "octahedral, chelate"),  # noqa: E501
    ("iron(III) acetylacetonate", _bond_metal("[Fe:99]", [(ACAC, 3)]), ("octahedral", 3), 0, "octahedral, chelate"),  # noqa: E501
    ("tris(oxalato)chromate(III)", _bond_metal("[Cr-3:99]", [(OX, 3)]), ("octahedral", 3), -3, "octahedral, chelate"),  # noqa: E501
    ("dichlorobis(ethylenediamine)cobalt(III)", _bond_metal("[Co+:99](Cl)Cl", [(EN, 2)]), ("octahedral", 3), 1, "octahedral, chelate"),  # noqa: E501
    # pentagonal bipyramidal
    ("heptafluorozirconate(IV)", "F[Zr-3](F)(F)(F)(F)(F)F", ("pentagonal bipyramidal", 4), -3, "pentagonal bipyramidal"),  # noqa: E501
    ("pentaaquauranyl(VI)", "O=[U+2](=O)(O)(O)(O)(O)O", ("pentagonal bipyramidal", 6), 2, "pentagonal bipyramidal"),  # noqa: E501
    ("heptacyanovanadate(III)", "N#C[V-4](C#N)(C#N)(C#N)(C#N)(C#N)C#N", ("pentagonal bipyramidal", 3), -4, "pentagonal bipyramidal"),  # noqa: E501
    # 8 and 9 coordinate
    ("octacyanomolybdate(IV)", "N#C[Mo-4](C#N)(C#N)(C#N)(C#N)(C#N)(C#N)C#N", ("square antiprismatic", 4), -4, "8-coordinate"),  # noqa: E501
    ("octafluorozirconate(IV)", "F[Zr-4](F)(F)(F)(F)(F)(F)F", ("square antiprismatic", 4), -4, "8-coordinate"),  # noqa: E501
    ("nonahydridorhenate(VII)", "[H][Re-2]([H])([H])([H])([H])([H])([H])([H])[H]", ("tricapped trigonal prismatic", 7), -2, "9-coordinate"),  # noqa: E501
    ("nonaaquaneodymium(III)", "O[Nd+3](O)(O)(O)(O)(O)(O)(O)O", ("tricapped trigonal prismatic", 3), 3, "9-coordinate"),  # noqa: E501
    # η-ligands: sandwich, bent metallocene, piano stool, alkene
    ("ferrocene", _eta("[Fe:99]", [CP, CP]), ("linear", 2), 0, "sandwich"),
    ("ruthenocene", _eta("[Ru:99]", [CP, CP]), ("linear", 2), 0, "sandwich"),
    ("cobaltocenium", _eta("[Co+:99]", [CP, CP]), ("linear", 3), 1, "sandwich"),
    ("bis(benzene)chromium", _eta("[Cr:99]", [BZ, BZ]), ("linear", 0), 0, "sandwich"),
    ("titanocene dichloride", _eta("[Ti:99](Cl)Cl", [CP, CP]), ("tetrahedral", 4), 0, "bent metallocene"),  # noqa: E501
    ("cymantrene CpMn(CO)3", _eta("[Mn:99]", [CP], [CO, CO, CO]), ("tetrahedral", 1), 0, "piano stool"),  # noqa: E501
    ("(benzene)chromium tricarbonyl", _eta("[Cr:99]", [BZ], [CO, CO, CO]), ("tetrahedral", 0), 0, "piano stool"),  # noqa: E501
    ("CpCo(CO)2", _eta("[Co:99]", [CP], [CO, CO]), ("trigonal planar", 1), 0, "piano stool"),
    ("Zeise's anion", _eta("[Pt-:99](Cl)(Cl)Cl", ["[CH2:1]=[CH2:2]"]), ("square planar", 2), -1, "η2-alkene"),  # noqa: E501
    # clusters and multinuclear
    ("dimanganese decacarbonyl", _bridge("[Mn]", "[Mn]", [], [CO] * 5, [CO] * 5, mm=True), ("octahedral", 0), 0, "multinuclear"),  # noqa: E501
    ("octachlorodirhenate(III)", _bridge("[Re-]", "[Re-]", [], [("[Cl:1]", 4)], [("[Cl:1]", 4)], mm=True), ("square pyramidal", 3), -2, "multinuclear"),  # noqa: E501
    ("rhodium(II) acetate", _bridge("[Rh]", "[Rh]", [(OAC_BRIDGE, 2), (OAC_BRIDGE_R, 2)], mm=True), ("square pyramidal", 2), 0, "multinuclear, paddlewheel"),  # noqa: E501
    ("copper(II) acetate hydrate", _bridge("[Cu]", "[Cu]", [(OAC_BRIDGE, 2), (OAC_BRIDGE_R, 2)], [("[O:1]", 1)], [("[O:1]", 1)], mm=True), ("octahedral", 2), 0, "multinuclear, paddlewheel"),  # noqa: E501
    ("dicobalt octacarbonyl (bridged)", _bridge("[Co]", "[Co]", [("[C:1](=O)[*:2]".replace("[*:2]", ""), 0)], [CO] * 3, [CO] * 3, mm=True), ("trigonal bipyramidal", 0), 0, "multinuclear"),  # noqa: E501
]  # fmt: skip


def _co2_bridged() -> str:
    """Co2(CO)8 with two μ-CO: each bridging carbon bonded to both cobalts."""
    rw = Chem.RWMol(Chem.MolFromSmiles(SET[-1][1], sanitize=False))
    cos = [a.GetIdx() for a in rw.GetAtoms() if a.GetSymbol() == "Co"]
    for _ in range(2):
        c = rw.AddAtom(Chem.Atom(6))
        o = rw.AddAtom(Chem.Atom(8))
        rw.AddBond(c, o, Chem.BondType.DOUBLE)
        rw.AddBond(c, cos[0], Chem.BondType.SINGLE)
        rw.AddBond(c, cos[1], Chem.BondType.SINGLE)
    return _editor_smiles(rw.GetMol())


SET[-1] = (
    "dicobalt octacarbonyl (bridged)",
    _co2_bridged(),
    ("octahedral", 0),
    0,
    "multinuclear, μ-CO",
)


# --- PubChem records (complexes as loose fragments) ----------------------------------------

DATA = (
    __import__("pathlib").Path(__file__).parent / "tests" / "data" / "pubchem_metal_complexes.json"
)


def pubchem_set() -> list[dict]:
    """Recorded PubChem answers (CAS → SMILES as PubChem gives it), so tests stay offline."""
    import json

    return json.loads(DATA.read_text(encoding="utf-8"))


# --- running it ----------------------------------------------------------------------------


def _entries():
    for name, smi, (geom, ox), charge, group in SET:
        yield {
            "name": name,
            "smiles": smi,
            "geometry": geom,
            "ox": ox,
            "charge": charge,
            "group": group,
            "source": "drawn",
        }
    for rec in pubchem_set():
        yield {"name": rec["title"], "smiles": rec["smiles"], "geometry": None, "ox": None, "charge": 0,  # noqa: E501
               "group": f"PubChem CAS {rec['cas']}", "source": "pubchem"}  # fmt: skip


def _distances(pos, cs) -> dict[tuple[int, int], float]:
    import numpy as np

    out = {}
    for core in cs:
        for kind, atoms in core.sites:
            if kind == "sigma":
                out[(core.metal, atoms[0])] = float(np.linalg.norm(pos[atoms[0]] - pos[core.metal]))
            elif kind == "eta":
                c = pos[list(atoms)].mean(axis=0)
                out[(core.metal, atoms[0])] = float(np.linalg.norm(c - pos[core.metal]))
    return out


def _before(entry: dict, after_mol: Chem.Mol, cs) -> dict:
    """What CheMTlab did before: plain RDKit reading, ETKDG + MMFF/UFF."""
    import numpy as np

    from . import compchem, metal3d, metals

    m = Chem.MolFromSmiles(entry["smiles"])
    if m is None:
        return {"read": False, "formula_ok": False, "built": False}
    from rdkit.Chem import rdMolDescriptors

    formula_ok = rdMolDescriptors.CalcMolFormula(m) == rdMolDescriptors.CalcMolFormula(after_mol)
    try:
        geo = compchem.embed_3d(m, n_conf=5, metal_aware=False)
    except Exception:  # noqa: BLE001
        return {"read": True, "formula_ok": formula_ok, "built": False}
    heavy_after = [a.GetIdx() for a in after_mol.GetAtoms() if a.GetAtomicNum() > 1]
    heavy_before = [a.GetIdx() for a in geo.mol.GetAtoms() if a.GetAtomicNum() > 1]
    if len(heavy_after) != len(heavy_before):
        return {"read": True, "formula_ok": formula_ok, "built": True, "comparable": False}
    pos = geo.mol.GetConformer().GetPositions()
    ok, geoms = True, []
    for core in cs:
        if core.metal >= len(pos):
            ok = False
            continue
        for kind, atoms in core.sites:
            for i in atoms:
                d = float(np.linalg.norm(pos[i] - pos[core.metal]))
                target = metal3d.bond_length(after_mol, core.metal, i) if kind == "sigma" else 2.1
                if not target - 0.45 <= d <= target + 0.45:
                    ok = False
        found, _ = metal3d.classify(
            [pos[list(s[1])].mean(axis=0) - pos[core.metal] for s in core.sites]
        )
        geoms.append(found)
        if found != core.geometry:
            ok = False
    del metals
    return {"read": True, "formula_ok": formula_ok, "built": True, "comparable": True, "ok": ok,
            "geometry": geoms[0] if geoms else "", "distances": _distances(pos, cs), "method": geo.method}  # fmt: skip  # noqa: E501


def run(reference: bool = True, only: str = "", log=print) -> list[dict]:
    """Before/after for every complex; with `reference`, GFN2-xTB optimised distances to compare."""
    import time

    import numpy as np

    from . import metal3d, metals

    rows = []
    for e in _entries():
        if only and only.lower() not in e["name"].lower():
            continue
        row = {**e}
        t = time.time()
        try:
            r = metals.prepare(e["smiles"])
            d = metals.describe(r.mol)
            main = d[0] if d else {}
            row["ox_found"] = main.get("oxidation_state")
            row["charge_found"] = Chem.GetFormalCharge(r.mol)
            row["geometry_2d"] = main.get("geometry")
            row["read_ok"] = (e["ox"] is None or row["ox_found"] == e["ox"]) and row[
                "charge_found"
            ] == e["charge"]
            built = metal3d.build(r.mol)
            mh = built.mol
            row["after_ok"] = built.check["ok"]
            row["method"] = built.method
            row["geometry_3d"] = (
                built.check["metals"][0]["geometry_found"] if built.check["metals"] else ""
            )
            row["shape_rmsd"] = (
                built.check["metals"][0]["shape_rmsd"] if built.check["metals"] else None
            )
            row["seconds"] = round(time.time() - t, 1)
            complex_part = max(
                Chem.GetMolFrags(mh, asMols=True, sanitizeFrags=False),
                key=lambda f: f.GetNumAtoms(),
            )
            cs = metal3d.cores(mh)
            row["before"] = _before(e, r.mol, metal3d.cores(Chem.AddHs(r.mol)))
            after_d = _distances(mh.GetConformer().GetPositions(), cs)
            if reference and mh.GetNumAtoms() <= 160:
                ref_pos = metal3d.run_xtb(mh, "gfn2", "normal", timeout=900)
                if ref_pos is not None:
                    ref_d = _distances(ref_pos, cs)
                    keys = [k for k in after_d if k in ref_d]
                    row["mad_after"] = (
                        round(float(np.mean([abs(after_d[k] - ref_d[k]) for k in keys])), 3)
                        if keys
                        else None
                    )
                    bd = row["before"].get("distances") or {}
                    kb = [k for k in keys if k in bd]
                    row["mad_before"] = (
                        round(float(np.mean([abs(bd[k] - ref_d[k]) for k in kb])), 3)
                        if kb
                        else None
                    )
            del complex_part
        except Exception as exc:  # noqa: BLE001
            row["error"] = str(exc)[:200]
            row.setdefault("after_ok", False)
        row.get("before", {}).pop("distances", None)
        rows.append(row)
        log(f"{e['name'][:40]:40s} read {row.get('read_ok')} 3D {row.get('after_ok')} before {row.get('before', {}).get('ok')} "  # noqa: E501
            f"MAD {row.get('mad_before')}→{row.get('mad_after')} {row.get('seconds')}s {row.get('error', '')}")  # fmt: skip  # noqa: E501
    return rows


def markdown(rows: list[dict]) -> str:
    def yn(v):
        return "✓" if v else ("–" if v is None else "✗")

    n = len(rows)
    read_ok = sum(bool(r.get("read_ok")) for r in rows)
    after = sum(bool(r.get("after_ok")) for r in rows)
    before_built = sum(bool(r.get("before", {}).get("ok")) for r in rows)
    formula_before = sum(bool(r.get("before", {}).get("formula_ok")) for r in rows)
    mads_a = [r["mad_after"] for r in rows if r.get("mad_after") is not None]
    mads_b = [r["mad_before"] for r in rows if r.get("mad_before") is not None]
    avg = lambda xs: f"{sum(xs) / len(xs):.3f} Å (n={len(xs)})" if xs else "–"  # noqa: E731
    lines = [
        "| | Before | After |",
        "|---|---|---|",
        f"| Formula and charge right (of {n}) | {formula_before} | {read_ok} |",
        f"| 3D: metal inside its ligands, right coordination number and geometry | {before_built} | {after} |",  # noqa: E501
        f"| Mean metal–donor distance error vs GFN2-xTB | {avg(mads_b)} | {avg(mads_a)} |",
        "",
        "| Complex | Source | Geometry (found in 3D) | Oxidation state | Before: formula / 3D | After: 3D | MAD before → after (Å) | Method |",  # noqa: E501
        "|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        b = r.get("before", {})
        lines.append(
            f"| {r['name']} | {r['group']} | {r.get('geometry_3d', '')} | {r.get('ox_found', '')} | "  # noqa: E501
            f"{yn(b.get('formula_ok'))} / {yn(b.get('ok'))} | {yn(r.get('after_ok'))} | "
            f"{r.get('mad_before', '–')} → {r.get('mad_after', '–')} | {r.get('method', r.get('error', ''))} |"  # noqa: E501
        )
    return "\n".join(lines) + "\n"
