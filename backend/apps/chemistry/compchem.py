"""Structure studio: read any structure format, write identifiers, 3D geometries and inputs for
quantum-chemistry programs (ORCA, Gaussian, xtb, CREST)."""

from __future__ import annotations

import re
from dataclasses import dataclass

from rdkit import Chem
from rdkit.Chem import AllChem, Descriptors, rdDepictor, rdMolDescriptors
from rdkit.Chem.rdDistGeom import ETKDGv3

from .rdkit_utils import InvalidStructure, _metal_complex, unwrap

NL = chr(10)
_XYZ_LINE = re.compile(r"\s*[A-Za-z]{1,3}(\s+[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?){3}\s*$")


def is_xyz(text: str) -> bool:
    """An XYZ file: the atom count, a comment line, then one "El x y z" line per atom."""
    lines = (text or "").strip(NL).splitlines()
    try:
        n = int(lines[0].strip())
    except (ValueError, IndexError):
        return False
    return n > 0 and len(lines) >= n + 2 and all(_XYZ_LINE.match(ln) for ln in lines[2 : n + 2])


def xyz_charge(text: str) -> int | None:
    """A charge written in the comment line ("charge=1", "q = -1", "chrg 2"), if any."""
    lines = (text or "").strip(NL).splitlines()
    comment = lines[1] if len(lines) > 1 else ""
    m = re.search(r"\b(?:charge|chrg|q)\s*[=:]?\s*([-+]?\d+)", comment, re.I)
    return int(m.group(1)) if m else None


def read_xyz(text: str, charge: int | None = None) -> Chem.Mol:
    """Atoms and coordinates as given; bonds and bond orders worked out from the distances
    (RDKit DetermineBonds, with the total charge). Atoms are put in the studio's order, heavy
    atoms first and then the hydrogens of each heavy atom in turn (as RDKit's AddHs does), so
    atom numbers mean the same in the drawing, the 3D geometry and every calculation."""
    from rdkit.Chem import rdDetermineBonds

    lines = text.strip(NL).splitlines()
    n = int(lines[0].strip())
    block = NL.join([str(n), "", *(ln.strip() for ln in lines[2 : n + 2])])
    raw = Chem.MolFromXYZBlock(block)
    if raw is None:
        raise InvalidStructure("Could not read the XYZ file.")
    q = charge if charge is not None else (xyz_charge(text) or 0)
    mol = Chem.Mol(raw)
    try:
        rdDetermineBonds.DetermineBonds(mol, charge=q)
    except Exception as e:  # noqa: BLE001 - RDKit raises plain exceptions here
        raise InvalidStructure(
            f"Could not work out the bonds of this XYZ structure with charge {q}: set the "
            "charge (box below, or write charge=… in the XYZ comment line) and convert again."
        ) from e
    heavy = [a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() != 1]
    rank = {h: k for k, h in enumerate(heavy)}
    hs = sorted(
        (a.GetIdx() for a in mol.GetAtoms() if a.GetAtomicNum() == 1),
        key=lambda i: (
            min((rank[nb.GetIdx()] for nb in mol.GetAtomWithIdx(i).GetNeighbors()
                 if nb.GetIdx() in rank), default=len(heavy)),
            i,
        ),
    )  # fmt: skip
    mol = Chem.RenumberAtoms(mol, heavy + hs)
    Chem.AssignStereochemistryFrom3D(mol)
    mol.SetProp("_from_xyz", "1")
    return mol


def read_any(text: str, fmt: str = "auto", charge: int | None = None) -> list[Chem.Mol]:
    """SMILES, molfile/SDF, CDXML (ChemDraw), InChI, XYZ. Returns one Mol per molecule (an
    XYZ file: one Mol with its hydrogens and coordinates)."""
    text = unwrap(text)
    t = (text or "").strip()
    if not t:
        raise InvalidStructure("Empty input.")
    if fmt == "xyz" or (fmt == "auto" and is_xyz(t)):
        return [read_xyz(t, charge)]
    if fmt == "cdxml" or (fmt == "auto" and t.startswith("<") and "CDXML" in t[:400].upper()):
        mols = [m for m in Chem.MolsFromCDXML(t) if m is not None]
        if not mols:
            raise InvalidStructure("No molecules found in the ChemDraw (CDXML) data.")
        return mols
    if fmt in ("auto", "smiles", "mol", "sdf") and (metal := _metal_complex(text)) is not None:
        return [metal]
    if fmt == "inchi" or (fmt == "auto" and t.startswith("InChI=")):
        m = Chem.MolFromInchi(t)
        if m is None:
            raise InvalidStructure("Invalid InChI.")
        return [m]
    if fmt in ("mol", "sdf") or (fmt == "auto" and ("M  END" in t or "V2000" in t or "V3000" in t)):
        supplier = Chem.SDMolSupplier()
        supplier.SetData(text if text.startswith("\n") or "\n" in text[:80] else "\n" + text)
        mols = [m for m in supplier if m is not None]
        if not mols:
            # the first header line is often empty and gets lost when text is trimmed
            for candidate in (text, "\n" + text.lstrip("\n"), text.lstrip("\n")):
                m = Chem.MolFromMolBlock(candidate)
                if m is not None:
                    mols = [m]
                    break
        if not mols:
            raise InvalidStructure("Could not read the molfile.")
        return mols
    m = Chem.MolFromSmiles(t)
    if m is None:
        raise InvalidStructure("Could not read the structure (SMILES, molfile, CDXML or InChI).")
    return [m]


def formal_charge(mol: Chem.Mol) -> int:
    return Chem.GetFormalCharge(mol)


def multiplicity(mol: Chem.Mol) -> int:
    radicals = sum(a.GetNumRadicalElectrons() for a in mol.GetAtoms())
    return radicals + 1


@dataclass
class Geometry:
    mol: Chem.Mol
    energy: float | None
    method: str
    conformers: int


def embed_3d(
    mol: Chem.Mol, n_conf: int = 10, seed: int = 42, torsions=None, metal_aware: bool = True
) -> Geometry:
    """Lowest-energy conformer from ETKDGv3 + MMFF94 (UFF fallback). A metal complex is built on
    its coordination geometry and optimised with GFN-FF instead (see metal3d).

    torsions: [(a, b, c, d, min°, max°)] kept during the force-field optimisation (s-cis /
    s-trans of a diene or enone, Z/E of an amide, as drawn)."""
    from . import metals as _metals

    if metal_aware and _metals.has_metal_bonds(mol):
        from . import metal3d

        built = metal3d.build(mol, seed=seed)
        out = built.mol
        out.SetProp(
            "_metal_check", "ok" if built.check["ok"] else "; ".join(built.check["problems"][:3])
        )
        return Geometry(out, None, built.method, 1)
    mh = Chem.AddHs(mol, addCoords=False)
    params = ETKDGv3()
    params.randomSeed = seed
    params.pruneRmsThresh = 0.3
    ids = list(AllChem.EmbedMultipleConfs(mh, numConfs=n_conf, params=params))
    if not ids:
        params.useRandomCoords = True
        ids = list(AllChem.EmbedMultipleConfs(mh, numConfs=n_conf, params=params))
    if not ids:
        raise InvalidStructure("Could not generate 3D coordinates for this structure.")
    _spread_fragments(mh, ids)
    method = "MMFF94"
    if torsions:
        energies = _constrained(mh, ids, torsions)
        method = "MMFF94" if AllChem.MMFFHasAllMoleculeParams(mh) else "UFF"
        method += ", drawn conformations kept"
        # forcing a crowded conformation (an all-s-cis polyene) can twist a double bond or a
        # centre instead: such conformers are not the drawn molecule and are dropped
        good = [k for k, cid in enumerate(ids) if same_stereo(mh, mol, cid)]
        if not good:
            return embed_3d(mol, n_conf, seed, metal_aware=metal_aware)  # cannot be kept
        ids = [ids[k] for k in good]
        energies = [energies[k] for k in good]
        res = [(0, e) for e in energies]
    elif AllChem.MMFFHasAllMoleculeParams(mh):
        res = AllChem.MMFFOptimizeMoleculeConfs(mh, maxIters=2000)
    else:
        method = "UFF"
        res = AllChem.UFFOptimizeMoleculeConfs(mh, maxIters=2000)
    energies = [e for (_conv, e) in res]
    best = min(range(len(energies)), key=energies.__getitem__) if energies else 0
    conf = mh.GetConformer(ids[best])
    out = Chem.Mol(mh)
    out.RemoveAllConformers()
    out.AddConformer(Chem.Conformer(conf), assignId=True)
    return Geometry(out, energies[best] if energies else None, method, len(ids))


FRAGMENT_GAP = 3.0  # Å between the closest atoms of two separate molecules, side by side


def _spread_fragments(mh: Chem.Mol, ids: list[int]) -> None:
    """Separate molecules (a salt, a complex written as A.B) are embedded each on its own,
    centred on the origin, so they land on top of each other. Line them up along x instead,
    FRAGMENT_GAP apart, before the force field (which would otherwise start from overlapping
    atoms), so each can be seen and moved on its own."""
    frags = Chem.GetMolFrags(mh)
    if len(frags) < 2:
        return
    for cid in ids:
        conf = mh.GetConformer(cid)
        pos = conf.GetPositions()
        edge = None
        for atoms in frags:
            xyz = pos[list(atoms)]
            centre = xyz.mean(axis=0)
            shift = -centre
            if edge is not None:
                shift[0] += edge + FRAGMENT_GAP - (xyz[:, 0].min() - centre[0])
            for i in atoms:
                x, y, z = pos[i] + shift
                conf.SetAtomPosition(i, (float(x), float(y), float(z)))
            edge = float((xyz[:, 0] + shift[0]).max())


def same_stereo(mh: Chem.Mol, mol: Chem.Mol, cid: int = -1) -> bool:
    """Has this 3D conformer the E/Z and R/S of the drawn molecule?"""
    want = Chem.MolToSmiles(Chem.RemoveHs(mol, sanitize=False))
    m = Chem.Mol(mh, confId=cid) if cid >= 0 else Chem.Mol(mh)
    if cid >= 0:
        conf = Chem.Conformer(mh.GetConformer(cid))
        m.RemoveAllConformers()
        m.AddConformer(conf, assignId=True)
    Chem.AssignStereochemistryFrom3D(m)
    try:
        got = Chem.MolToSmiles(Chem.RemoveHs(m))
        return Chem.CanonSmiles(got) == Chem.CanonSmiles(want)
    except Exception:  # noqa: BLE001 - cannot tell: keep it
        return True


def _double_bond_holds(mh: Chem.Mol, conf) -> list[tuple]:
    """Each stereogenic double bond held at its embedded dihedral (±10°): ETKDG puts E and Z
    right, and the force field must not turn them while other torsions are forced."""
    from rdkit.Chem import rdMolTransforms as T

    out = []
    for b in mh.GetBonds():
        if b.GetBondType() != Chem.BondType.DOUBLE or b.IsInRing():
            continue
        i, j = b.GetBeginAtom(), b.GetEndAtom()
        ni = [n.GetIdx() for n in i.GetNeighbors() if n.GetIdx() != j.GetIdx()]
        nj = [n.GetIdx() for n in j.GetNeighbors() if n.GetIdx() != i.GetIdx()]
        if not ni or not nj:
            continue
        phi = T.GetDihedralDeg(conf, ni[0], i.GetIdx(), j.GetIdx(), nj[0])
        out.append((ni[0], i.GetIdx(), j.GetIdx(), nj[0], phi - 10, phi + 10))
    return out


def _constrained(mh: Chem.Mol, ids: list[int], torsions) -> list[float]:
    """Set each torsion into its window, then optimise with the torsion held there (and every
    double bond held as embedded)."""
    from rdkit.Chem import rdMolTransforms as T

    mmff = AllChem.MMFFHasAllMoleculeParams(mh)
    props = AllChem.MMFFGetMoleculeProperties(mh) if mmff else None
    energies = []
    for cid in ids:
        conf = mh.GetConformer(cid)
        flat = _double_bond_holds(mh, conf)
        for a, b, c, d, lo, hi in torsions:
            phi = T.GetDihedralDeg(conf, a, b, c, d) % 360
            if not (lo % 360 <= phi <= hi % 360 if lo >= 0 else (phi >= lo % 360 or phi <= hi)):
                try:
                    T.SetDihedralDeg(conf, a, b, c, d, (lo + hi) / 2)
                except ValueError:  # in a ring: leave it
                    pass
        ff = (
            AllChem.MMFFGetMoleculeForceField(mh, props, confId=cid)
            if mmff
            else AllChem.UFFGetMoleculeForceField(mh, confId=cid)
        )
        for a, b, c, d, lo, hi in [*torsions, *flat]:
            if mmff:
                ff.MMFFAddTorsionConstraint(a, b, c, d, False, lo, hi, 200.0)
            else:
                ff.UFFAddTorsionConstraint(a, b, c, d, False, lo, hi, 200.0)
        ff.Minimize(maxIts=2000)
        energies.append(ff.CalcEnergy())
    return energies


def xyz_block(mol3d: Chem.Mol, comment: str = "") -> str:
    conf = mol3d.GetConformer()
    lines = [str(mol3d.GetNumAtoms()), comment]
    for a in mol3d.GetAtoms():
        p = conf.GetAtomPosition(a.GetIdx())
        lines.append(f"{a.GetSymbol():<2} {p.x:>12.6f} {p.y:>12.6f} {p.z:>12.6f}")
    return "\n".join(lines) + "\n"


def _coords(mol3d: Chem.Mol) -> str:
    return "\n".join(xyz_block(mol3d).splitlines()[2:])


ORCA_DEFAULTS = {
    "method": "r2SCAN-3c",
    "basis": "",
    "task": "Opt Freq",
    "solvent": "",
    "nprocs": 4,
    "maxcore": 2000,
}
GAUSSIAN_DEFAULTS = {
    "method": "B3LYP",
    "basis": "def2SVP",
    "task": "Opt Freq",
    "dispersion": "EmpiricalDispersion=GD3BJ",
    "solvent": "",
    "nprocs": 4,
    "mem": "8GB",
}


def orca_input(mol3d: Chem.Mol, *, title: str, charge: int, mult: int, opts: dict) -> str:
    o = {**ORCA_DEFAULTS, **{k: v for k, v in opts.items() if v not in (None, "")}}
    kw = " ".join(x for x in [o["method"], o["basis"], o["task"]] if x)
    solv = f" CPCM({o['solvent']})" if o.get("solvent") else ""
    title = " ".join(title.split())  # one line: a break would end the comment
    return (
        f"# {title}\n"
        "# Generated by CheMTlab (geometry: RDKit ETKDG/MMFF; check before production runs)\n"
        f"! {kw}{solv}\n"
        f"%pal nprocs {int(o['nprocs'])} end\n%maxcore {int(o['maxcore'])}\n\n"
        f"* xyz {charge} {mult}\n{_coords(mol3d)}\n*\n"
    )


def gaussian_input(mol3d: Chem.Mol, *, title: str, charge: int, mult: int, opts: dict) -> str:
    o = {**GAUSSIAN_DEFAULTS, **{k: v for k, v in opts.items() if v not in (None, "")}}
    route = f"#P {o['method']}/{o['basis']} {o['task']}"
    if o.get("dispersion"):
        route += f" {o['dispersion']}"
    if o.get("solvent"):
        route += f" SCRF=(SMD,Solvent={o['solvent']})"
    safe = title.replace("\n", " ")[:70] or "CheMTlab structure"
    name = "".join(ch for ch in safe if ch.isalnum() or ch in "-_")[:40] or "chemtlab"
    return (
        f"%nprocshared={int(o['nprocs'])}\n%mem={o['mem']}\n%chk={name}.chk\n{route}\n\n"
        f"{safe}\n\n{charge} {mult}\n{_coords(mol3d)}\n\n"
    )


def xtb_command(charge: int, mult: int, opts: dict) -> str:
    uhf = mult - 1
    solv = f" --alpb {opts['solvent']}" if opts.get("solvent") else ""
    level = opts.get("level", "tight")
    return f"xtb molecule.xyz --opt {level} --gfn 2 --chrg {charge} --uhf {uhf}{solv}"


def crest_command(charge: int, mult: int, opts: dict) -> str:
    uhf = mult - 1
    solv = f" --alpb {opts['solvent']}" if opts.get("solvent") else ""
    ewin = opts.get("ewin", 6)
    nprocs = int(opts.get("nprocs", 4))
    return f"crest molecule.xyz --gfn2 --chrg {charge} --uhf {uhf}{solv} --ewin {ewin} -T {nprocs}"


def _metals_mod():
    from . import metals

    return metals


def _metal_and_species(m: Chem.Mol) -> dict:
    """Metals (oxidation state, coordination) and, for a salt, the one-species description."""
    from . import metals, species

    out: dict = {}
    try:
        if metals.has_metals(m):
            out["metals"] = metals.describe(m)
        if len(Chem.GetMolFrags(m)) > 1:
            sp = species.describe_species(Chem.MolToSmiles(m))
            out["species"] = {
                k: sp[k] for k in ("display", "charge", "balanced", "warning", "is_salt")
            }
    except Exception:  # noqa: BLE001, S110
        pass
    return out


def describe(
    text: str, fmt: str = "auto", *, outputs: tuple = ("ids",), opts: dict | None = None
) -> dict:
    """Everything the studio shows for one structure (first molecule; all of them for ids)."""
    opts = opts or {}
    given_q = opts.get("charge")
    mols = read_any(text, fmt, None if given_q in (None, "") else int(given_q))
    imported = mols[0].HasProp("_from_xyz")  # an XYZ file: its coordinates are the geometry
    xyz_mol = mols[0] if imported else None
    if imported:
        # the drawing, identifiers and stereo from the heavy-atom structure (same atom order)
        flat = Chem.RemoveHs(xyz_mol)
        rdDepictor.Compute2DCoords(flat)
        mols = [flat]
    if opts.get("largest_fragment", True) and len(mols) == 1:
        frags = Chem.GetMolFrags(mols[0], asMols=True)
        if len(frags) > 1 and opts.get("split"):
            mols = list(frags)
    from . import stereo  # local import: stereo imports nothing from here, keeps startup light

    for m_ in mols:
        if not m_.GetNumConformers():  # SMILES: one drawing for the editor, labels and 3D
            rdDepictor.Compute2DCoords(m_)
    mol = mols[0]
    charge = int(
        opts.get("charge", formal_charge(mol))
        if opts.get("charge") not in (None, "")
        else formal_charge(mol)
    )
    mult = int(opts.get("multiplicity") or multiplicity(mol))
    title = opts.get("title") or Chem.MolToSmiles(mol)
    res: dict = {
        "molecules": [
            {
                "smiles": Chem.MolToSmiles(m),
                "isomeric_smiles": Chem.MolToSmiles(m, isomericSmiles=True),
                "kekule_smiles": Chem.MolToSmiles(Chem.Mol(m), kekuleSmiles=True),
                "inchi": _metals_mod().inchi(m),
                "inchikey": Chem.InchiToInchiKey(_metals_mod().inchi(m) or "") or "",
                "formula": rdMolDescriptors.CalcMolFormula(m),
                "mw": round(Descriptors.MolWt(m), 4),
                "exact_mass": round(Descriptors.ExactMolWt(m), 5),
                "charge": formal_charge(m),
                "multiplicity": multiplicity(m),
                "heavy_atoms": m.GetNumHeavyAtoms(),
                "rotatable_bonds": rdMolDescriptors.CalcNumRotatableBonds(m),
                "hbd": rdMolDescriptors.CalcNumHBD(m),
                "hba": rdMolDescriptors.CalcNumHBA(m),
                "tpsa": round(rdMolDescriptors.CalcTPSA(m), 2),
                "logp": round(Descriptors.MolLogP(m), 2),
                "molfile": stereo.editor_molblock(m),
                **_metal_and_species(m),
            }
            for m in mols
        ],
        "charge": charge,
        "multiplicity": mult,
    }
    try:
        res["stereo"] = stereo.report(mol)
        res["stereo_svg"] = stereo.picture(mol)
    except Exception:  # noqa: BLE001 - a drawing problem never blocks the conversion
        res["stereo"] = None
    if {"xyz", "orca", "gaussian", "xtb", "crest"} & set(outputs):
        if xyz_mol is not None:
            # used exactly as given: its conformations are in it, nothing to keep or check
            geo = Geometry(xyz_mol, None, "imported XYZ", 1)
            res["keep_conformations"] = []
            res["imported_xyz"] = True
        else:
            torsions = stereo.torsion_targets(mol)
            geo = embed_3d(mol, n_conf=int(opts.get("conformers", 10)), torsions=torsions)
            # heavy-atom indices are the same in the 3D geometry (hydrogens are appended)
            res["keep_conformations"] = [
                [*c["atoms"], c["label"]]
                for c in (res.get("stereo") or {}).get("conformations", [])
            ]
        res["geometry"] = {
            "method": geo.method,
            "energy_kcal": geo.energy,
            "conformers": geo.conformers,
            "atoms": geo.mol.GetNumAtoms(),
        }
        res["xyz"] = xyz_block(
            geo.mol,
            f"{title} | imported XYZ"
            if xyz_mol is not None
            else f"{title} | {geo.method} lowest of {geo.conformers} conformers",
        )
        try:  # the drawn stereo measured again on this 3D geometry
            res["geometry_stereo"] = stereo.geometry_report(mol, geo.mol)
        except Exception:  # noqa: BLE001 - never block a conversion over the report
            res["geometry_stereo"] = []
        if "orca" in outputs:
            res["orca"] = orca_input(
                geo.mol, title=title, charge=charge, mult=mult, opts=opts.get("orca") or {}
            )
        if "gaussian" in outputs:
            res["gaussian"] = gaussian_input(
                geo.mol, title=title, charge=charge, mult=mult, opts=opts.get("gaussian") or {}
            )
        if "xtb" in outputs:
            res["xtb"] = xtb_command(charge, mult, opts.get("xtb") or {})
        if "crest" in outputs:
            res["crest"] = crest_command(charge, mult, opts.get("crest") or {})
        if geo.mol.HasProp("_metal_check"):
            from . import metal3d

            res["sdf3d"] = metal3d.viewer_molblock(geo.mol)  # dative bonds drawn as bonds
            res["geometry"]["metal_check"] = geo.mol.GetProp("_metal_check")
        else:
            res["sdf3d"] = Chem.MolToMolBlock(geo.mol)
    return res
