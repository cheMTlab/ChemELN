"""Find a property: instant descriptors (RDKit) and the recipes behind the xtb ones.

Instant, from the structure alone (no 3D, no calculation):
- logP and molar refractivity: Crippen atom contributions (Wildman & Crippen 1999);
- TPSA (Ertl 2000), H-bond donors/acceptors, rotatable bonds, Fsp3;
- drug-likeness: QED (Bickerton 2012), Lipinski's rule of five (1997), Veber (2002);
- aqueous solubility: ESOL (Delaney 2004), the coefficients refitted by P. Walters on the same data;
- synthetic accessibility: SA score (Ertel & Schuffenhauer 2009), 1 easy … 10 hard.

With xtb (GFN2, ALPB implicit solvent), chains of jobs started from studio_views:
- logP by physics: the same molecule optimised in water and in octanol;
  logP = [G(water) − G(octanol)] / (RT ln 10). ALPB's octanol is dry octanol, so expect about one
  log unit of error, more for zwitterions and strong H-bond donors.
- pKa, isodesmic: HA + Ref⁻ → A⁻ + HRef with a reference acid of the same kind (acetic acid for a
  carboxylic acid, phenol for a phenol, methylammonium for an amine…); every species optimised
  with frequencies in water; pKa = pKa(HRef) + ΔG / (RT ln 10). The errors of the method largely
  cancel against a matched reference: typically within 1–2 units, best for close analogues.
"""

from __future__ import annotations

import math
import os
import sys

from rdkit import Chem, RDConfig
from rdkit.Chem import QED, Crippen, Descriptors, Lipinski, rdMolDescriptors

RT_LN10 = 1.987204e-3 * 298.15 * math.log(10)  # kcal/mol

# acid sites: (what, SMARTS on the heavy-atom molecule, its acidic atom is the first, reference
# acid SMILES, its conjugate base, pKa in water)
ACIDS = [
    (
        "aromatic carboxylic acid",
        "[OX2;H1][CX3](=[OX1])c",
        "OC(=O)c1ccccc1",
        "[O-]C(=O)c1ccccc1",
        4.20,
    ),
    ("carboxylic acid", "[OX2;H1][CX3]=[OX1]", "CC(=O)O", "CC(=O)[O-]", 4.76),
    ("phenol", "[OX2;H1]c", "Oc1ccccc1", "[O-]c1ccccc1", 9.99),
    ("thiophenol", "[SX2;H1]c", "Sc1ccccc1", "[S-]c1ccccc1", 6.62),
    ("thiol", "[SX2;H1][CX4]", "CS", "C[S-]", 10.33),
    ("alcohol", "[OX2;H1][CX4]", "CO", "C[O-]", 15.5),
    ("anilinium", "[NX4+;!H0]c", "[NH3+]c1ccccc1", "Nc1ccccc1", 4.60),
    ("ammonium", "[NX4+;!H0;!$(N~c)]", "C[NH3+]", "CN", 10.66),
    ("pyridinium", "[nX3+;H1]", "c1cc[nH+]cc1", "c1ccncc1", 5.23),
]
_AMINE = "!$(N-[C,S,P]=[O,S,N]);!$(N-S(=O)=O);!$(N-c);!$(N-[N,O]);!$(N-C=C)"
# basic sites (the pKa of the conjugate acid, pKaH)
BASES = [
    ("pyridine-type N", "[nX2;H0;+0]", "c1cc[nH+]cc1", "c1ccncc1", 5.23),
    (
        "aniline N",
        "[NX3;+0;!$(N-[C,S,P]=[O,S,N]);!$(N-S(=O)=O)]c",
        "[NH3+]c1ccccc1",
        "Nc1ccccc1",
        4.60,
    ),
    # primary, secondary and tertiary amines solvate differently: each has its own reference
    ("tertiary amine N", "[NX3;H0;+0;" + _AMINE + "]", "C[NH+](C)C", "CN(C)C", 9.80),
    ("secondary amine N", "[NX3;H1;+0;" + _AMINE + "]", "C[NH2+]C", "CNC", 10.73),
    ("primary amine N", "[NX3;H2;+0;" + _AMINE + "]", "C[NH3+]", "CN", 10.66),
]
# C–H acids: pKa in DMSO (Bordwell's scale), GFN2-xTB with ALPB(DMSO), a conformer search on
# every species. (what, SMARTS with the acidic carbon first, reference acid, its carbanion,
# its pKa(DMSO), mean error of the class in our benchmark (pKa units); None: not offered)
# Benchmark (docs/studio.md): 19 C–H acids against Bordwell's values; nitriles failed.
CH_ACIDS = [
    ("C–H next to a nitrile", "[CX4;!H0]C#N", None, None, None, None),
    (
        "1,3-dicarbonyl C–H",
        "[CX4;!H0]([CX3]=O)[CX3]=O",
        "CCOC(=O)CC(=O)OCC",
        "CCOC(=O)[CH-]C(=O)OCC",
        16.4,
        1.6,
    ),
    (
        "C–H next to a nitro group",
        "[CX4;!H0][N+](=O)[O-]",
        "C[N+](=O)[O-]",
        "[CH2-][N+](=O)[O-]",
        17.2,
        1.2,
    ),  # fmt: skip
    (
        "C–H next to a sulfone",
        "[CX4;!H0]S(=O)(=O)[#6]",
        "CS(C)(=O)=O",
        "[CH2-]S(C)(=O)=O",
        31.1,
        1.4,
    ),  # fmt: skip
    ("C–H next to a ketone", "[CX4;!H0][CX3](=O)[#6]", "CC(C)=O", "[CH2-]C(C)=O", 26.5, 0.7),
    (
        "benzylic C–H",
        "[CX4;!H0]c",
        "c1ccc2c(c1)Cc1ccccc1-2",
        "c1ccc2c(c1)[cH-]c1ccccc12",
        22.6,
        2.1,
    ),  # fmt: skip
    (
        "cyclopentadiene C–H",
        "[CX4;!H0;R]1[#6]=,:[#6][#6]=,:[#6]1",
        "c1ccc2c(c1)Cc1ccccc1-2",
        "c1ccc2c(c1)[cH-]c1ccccc12",
        22.6,
        2.1,
    ),  # fmt: skip
]
CH_UNRELIABLE = {
    "C–H next to a nitrile": (
        "Not offered: GFN2-xTB misplaces nitrile-stabilised carbanions by 3–7 pKa units in "
        "our benchmark (phenylacetonitrile, malononitrile), whichever reference is used. "
        "Use DFT for this one."
    )
}
# groups GFN2-xTB describes badly in a charged form (nitro, strongly delocalised anions)
TROUBLE = [("nitro group", "[N+](=O)[O-]"), ("nitro group", "N(=O)=O")]
REFS = {
    "crippen": "Wildman & Crippen 1999",
    "tpsa": "Ertl et al. 2000",
    "qed": "Bickerton et al. 2012",
    "esol": "Delaney 2004",
    "sa": "Ertl & Schuffenhauer 2009",
}


def _sa_score(mol: Chem.Mol) -> float | None:
    path = os.path.join(RDConfig.RDContribDir, "SA_Score")
    if not os.path.isdir(path):
        return None
    if path not in sys.path:
        sys.path.append(path)
    try:
        import sascorer  # type: ignore[import-not-found]

        return round(float(sascorer.calculateScore(mol)), 2)
    except Exception:  # noqa: BLE001 - an optional score never blocks the rest
        return None


def quick(mol: Chem.Mol) -> dict:
    """Instant descriptors of one molecule (heavy-atom graph, as drawn)."""
    m = Chem.RemoveHs(mol)
    logp = Crippen.MolLogP(m)
    mw = Descriptors.MolWt(m)
    rb = rdMolDescriptors.CalcNumRotatableBonds(m)
    heavy = m.GetNumHeavyAtoms()
    aromatic = sum(1 for a in m.GetAtoms() if a.GetIsAromatic())
    hbd, hba = Lipinski.NumHDonors(m), Lipinski.NumHAcceptors(m)
    tpsa = rdMolDescriptors.CalcTPSA(m)
    ro5 = [
        name
        for name, bad in (
            ("MW > 500", mw > 500),
            ("logP > 5", logp > 5),
            ("H-bond donors > 5", hbd > 5),
            ("H-bond acceptors > 10", hba > 10),
        )
        if bad
    ]
    # ESOL with the coefficients refitted on Delaney's data (log mol/L)
    log_s = (
        0.16 - 0.63 * logp - 0.0062 * mw + 0.066 * rb - 0.74 * (aromatic / heavy if heavy else 0)
    )
    try:
        qed = round(QED.qed(m), 2)
    except Exception:  # noqa: BLE001 - QED fails on some exotic valences
        qed = None
    return {
        "mw": round(mw, 2),
        "logp_crippen": round(logp, 2),
        "mr_crippen": round(Crippen.MolMR(m), 2),
        "tpsa": round(tpsa, 1),
        "hbd": hbd,
        "hba": hba,
        "rotatable_bonds": rb,
        "rings": rdMolDescriptors.CalcNumRings(m),
        "aromatic_rings": rdMolDescriptors.CalcNumAromaticRings(m),
        "fsp3": round(rdMolDescriptors.CalcFractionCSP3(m), 2),
        "heavy_atoms": heavy,
        "charge": Chem.GetFormalCharge(m),
        "qed": qed,
        "lipinski_violations": ro5,
        "veber_ok": rb <= 10 and tpsa <= 140,
        "log_s_esol": round(log_s, 2),
        "solubility_mg_ml": round(10**log_s * mw, 4),
        "sa_score": _sa_score(m),
        "acid_sites": sites(mol),
    }


def _form(heavy: Chem.Mol, idx: int, dh: int) -> str:
    """SMILES with one proton taken from (dh = −1) or given to (dh = +1) atom idx."""
    rw = Chem.RWMol(heavy)
    a = rw.GetAtomWithIdx(idx)
    h = a.GetTotalNumHs()
    a.SetFormalCharge(a.GetFormalCharge() + dh)
    a.SetNumExplicitHs(max(0, h + dh))
    a.SetNoImplicit(True)
    m = rw.GetMol()
    Chem.SanitizeMol(m)
    return Chem.MolToSmiles(m)


def ch_sites(mol: Chem.Mol) -> list[dict]:
    """Acidic C–H (carbon acids) the DMSO-scale recipe knows; one per set of equivalent atoms."""
    heavy = Chem.RemoveHs(mol)
    rank = list(Chem.CanonicalRankAtoms(heavy, breakTies=False))
    out, seen, classes = [], set(), set()
    for what, smarts, ref_acid, ref_base, ref_pka, err in CH_ACIDS:
        for match in heavy.GetSubstructMatches(Chem.MolFromSmarts(smarts)):
            i = match[0]
            if i in seen or rank[i] in classes:
                continue
            seen.add(i)
            classes.add(rank[i])
            try:
                other = _form(heavy, i, -1)
            except Exception:  # noqa: BLE001, S112 - a form RDKit cannot write is skipped
                continue
            out.append(
                {
                    "kind": "acid", "atom": i, "label": f"C{i + 1}–H", "what": what,
                    "other_form": other, "ref_acid": ref_acid, "ref_base": ref_base,
                    "ref_pka": ref_pka, "ch": True, "scale": "DMSO", "solvent": "dmso",
                    "typical_error": err, "reliable": ref_pka is not None,
                    "note": CH_UNRELIABLE.get(what, ""),
                }
            )  # fmt: skip
    return out


def sites(mol: Chem.Mol) -> list[dict]:
    """Acidic protons and basic atoms the pKa recipe knows, each with its reference.

    atom is the heavy atom (0-based, the studio's numbering: heavy atoms come first in the 3D
    geometry too); kind 'acid' gives away a proton, 'base' takes one (pKaH)."""
    heavy = Chem.RemoveHs(mol)
    out, seen = [], set()
    for kind, table, dh in (("acid", ACIDS, -1), ("base", BASES, +1)):
        for what, smarts, ref_acid, ref_base, ref_pka in table:
            patt = Chem.MolFromSmarts(smarts)
            for match in heavy.GetSubstructMatches(patt):
                i = match[0]
                if (kind, i) in seen:
                    continue
                seen.add((kind, i))
                try:
                    other = _form(heavy, i, dh)
                except Exception:  # noqa: BLE001, S112 - a form RDKit cannot write is skipped
                    continue
                a = heavy.GetAtomWithIdx(i)
                out.append(
                    {
                        "kind": kind,
                        "atom": i,
                        "label": f"{a.GetSymbol()}{i + 1}",
                        "what": what,
                        "other_form": other,
                        "ref_acid": ref_acid,
                        "ref_base": ref_base,
                        "ref_pka": ref_pka,
                    }
                )
    return out + ch_sites(mol)


def pka_warning(mol: Chem.Mol, pka: float, ref_pka: float, ch: bool = False) -> str:
    """Why an xtb pKa should not be trusted ('' when nothing looks wrong)."""
    heavy = Chem.RemoveHs(mol)
    if ch:  # a carbanion against a carbanion of its class: the nitro check does not apply
        if abs(pka - ref_pka) > 10:
            return (
                "Unreliable: very far from the reference of its class, outside what the "
                "benchmark covered. Check with DFT."
            )
        return ""
    for what, smarts in TROUBLE:
        if heavy.HasSubstructMatch(Chem.MolFromSmarts(smarts)):
            return (
                f"Unreliable: GFN2-xTB describes the charged form of a molecule with a {what} "
                "badly (errors of several pKa units). Use DFT for this one."
            )
    if not -2 <= pka <= 18 or abs(pka - ref_pka) > 6:
        return (
            "Unreliable: far from the reference, outside what this recipe can do. GFN2-xTB "
            "fails for some strongly delocalised ions; check with DFT."
        )
    return ""


def logp_from(g_water: float, g_octanol: float) -> float:
    """Eh in, log10 P(octanol/water) out."""
    return (g_water - g_octanol) * 627.5094740631 / RT_LN10


def pka_from(g: dict, ref_pka: float) -> float:
    """Isodesmic pKa from the free energies (Eh) of the four species: hx, x, ref_hx, ref_x."""
    dg = (g["x"] + g["ref_hx"] - g["hx"] - g["ref_x"]) * 627.5094740631
    return ref_pka + dg / RT_LN10
