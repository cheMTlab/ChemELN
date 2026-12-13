"""More TS-finder cases (December 2026): the families the first 115 lacked, and literature
references where one was found.

Same format as cases.py, plus:
- "state": "S1" searches the first excited singlet (excited-state g-xTB, ΔSCF); the complex is
  sent alone (S1 searches take one structure, not two reactants);
- "inversion": four map numbers, the three base atoms and then the top, for a pyramid turned
  inside out (no bonds change);
- "ref": a literature barrier in kcal/mol, with what it is ("kind") and where it is from.
  "low"/"high" where sources disagree; "overall" when it is measured from the separated
  reactants, not from the reaction complex.
"""

E = "[CH2:4]=[CH2:5]"
TMS = "[Si](C)(C)C"

MORE: list[dict] = [
    # --- SN2 identity reactions: references exist for these ------------------------------
    {
        "name": "SN2 Cl- + MeCl (identity)",
        "family": "SN2",
        "reactants": ["[Cl-:1]", "[CH3:2][Cl:3]"],
        "bonds": [[1, 2], [2, 3]],
        "ref": {
            "overall": 3.07,
            "kind": "ΔE‡ vs separated reactants, W1'",
            "source": "Parthiban, de Oliveira, Martin, arXiv physics/0011029",
        },
    },
    {
        "name": "SN2 F- + MeF (identity)",
        "family": "SN2",
        "reactants": ["[F-:1]", "[CH3:2][F:3]"],
        "bonds": [[1, 2], [2, 3]],
        "ref": {
            "overall": -0.37,
            "kind": "ΔE‡ vs separated reactants, W1'",
            "source": "Parthiban, de Oliveira, Martin, arXiv physics/0011029",
        },
    },
    # --- photochemical [2+2]: triplet (T1, stepwise) and S1 ------------------------------
    {
        "name": "Photo [2+2] T1 acrolein + ethylene (first C-C)",
        "family": "photo [2+2]",
        "reactants": ["O=C[CH:1]=[CH2:2]", E],
        "bonds": [[2, 4]],
        "total_mult": 3,
        "expect": "stepwise",
    },
    {
        "name": "Photo [2+2] T1 cyclopentenone + ethylene (first C-C)",
        "family": "photo [2+2]",
        "reactants": ["O=C1C=[CH:1]CC1", E],
        "bonds": [[1, 4]],
        "total_mult": 3,
        "expect": "stepwise",
    },
    {
        "name": "Photo [2+2] T1 cyclohexenone + ethylene (first C-C)",
        "family": "photo [2+2]",
        "reactants": ["O=C1C=[CH:1]CCC1", E],
        "bonds": [[1, 4]],
        "total_mult": 3,
        "expect": "stepwise",
    },
    {
        "name": "Paterno-Buchi T1 acetone + ethylene (C-O)",
        "family": "photo [2+2]",
        "reactants": ["CC(C)=[O:1]", E],
        "bonds": [[1, 4]],
        "total_mult": 3,
        "expect": "stepwise",
    },
    {
        "name": "Photo [2+2] T1 ethylene + ethylene (first C-C)",
        "family": "photo [2+2]",
        "reactants": ["[CH2:1]=[CH2:2]", E],
        "bonds": [[2, 4]],
        "total_mult": 3,
        "expect": "stepwise",
    },
    {
        "name": "Photo [2+2] S1 ethylene + ethylene (concerted)",
        "family": "photo [2+2]",
        "reactants": ["[CH2:1]=[CH2:2]", E],
        "bonds": [[1, 4], [2, 5]],
        "state": "S1",
        "expect": "any",
    },
    # --- enolate additions (aldol, Michael), THF ------------------------------------------
    {
        "name": "Enolate aldol acetaldehyde enolate + formaldehyde (THF)",
        "family": "enolate",
        "reactants": ["[CH2:1]=C[O-]", "[CH2:4]=O"],
        "bonds": [[1, 4]],
        "solvent": "thf",
    },
    {
        "name": "Enolate aldol acetone enolate + acetaldehyde (THF)",
        "family": "enolate",
        "reactants": ["[CH2:1]=C(C)[O-]", "C[CH:4]=O"],
        "bonds": [[1, 4]],
        "solvent": "thf",
    },
    {
        "name": "Enolate Michael acetone enolate + acrolein (THF)",
        "family": "enolate",
        "reactants": ["[CH2:1]=C(C)[O-]", "O=CC=[CH2:4]"],
        "bonds": [[1, 4]],
        "solvent": "thf",
    },
    {
        "name": "Enolate aldol lithium enolate + formaldehyde (THF)",
        "family": "enolate",
        "reactants": ["[CH2:1]=CO[Li]", "[CH2:4]=O"],
        "bonds": [[1, 4]],
        "solvent": "thf",
    },
    {
        "name": "Enolate aldol ester enolate + benzaldehyde (THF)",
        "family": "enolate",
        "reactants": ["[CH2:1]=C(OC)[O-]", "O=[CH:4]c1ccccc1"],
        "bonds": [[1, 4]],
        "solvent": "thf",
    },
    # --- Ireland-Claisen ------------------------------------------------------------------
    {
        "name": "Ireland-Claisen SiH3 ketene acetal",
        "family": "Ireland-Claisen",
        "reactants": ["[CH2:1]=C(O[SiH3])[O:3][CH2:4]C=[CH2:6]"],
        "bonds": [[1, 6], [3, 4]],
    },
    {
        "name": "Ireland-Claisen TMS ketene acetal",
        "family": "Ireland-Claisen",
        "reactants": [f"[CH2:1]=C(O{TMS})[O:3][CH2:4]C=[CH2:6]"],
        "bonds": [[1, 6], [3, 4]],
        "ref": {
            "low": 21.2,
            "high": 23.5,
            "kind": "ΔG‡, DFT, related (E/Z) silyl ketene acetals; experiment about 21.5",
            "source": "Beilstein J. Org. Chem. 2019, 15, 290 (uncatalysed reaction)",
        },
    },
    {
        "name": "Ireland-Claisen TMS ketene acetal, (E)-crotyl",
        "family": "Ireland-Claisen",
        "reactants": [f"[CH2:1]=C(O{TMS})[O:3][CH2:4]/C=[CH:6]/C"],
        "bonds": [[1, 6], [3, 4]],
    },
    {
        "name": "Ireland-Claisen TMS ketene acetal of a propanoate",
        "family": "Ireland-Claisen",
        "reactants": [f"C/[CH:1]=C(/O{TMS})[O:3][CH2:4]C=[CH2:6]"],
        "bonds": [[1, 6], [3, 4]],
    },
    {
        "name": "Ireland-Claisen lithium enolate",
        "family": "Ireland-Claisen",
        "reactants": ["[CH2:1]=C(O[Li])[O:3][CH2:4]C=[CH2:6]"],
        "bonds": [[1, 6], [3, 4]],
    },
    # --- electrocyclic: more than the two in cases.py -------------------------------------
    {
        "name": "Electrocyclic cyclobutene ring opening",
        "family": "electrocyclic",
        "reactants": ["[CH2:1]1C=C[CH2:4]1"],
        "bonds": [[1, 4]],
        "ref": {
            "low": 32.5,
            "high": 32.9,
            "kind": "Ea, gas-phase kinetics (an Arrhenius energy, about 1-2 above ΔE‡)",
            "source": "Walters et al.; photofragment study, bromine.cchem.berkeley.edu",
        },
    },
    {
        "name": "Electrocyclic cis-3,4-dimethylcyclobutene ring opening",
        "family": "electrocyclic",
        "reactants": ["C[C@H:1]1C=C[C@@H:4]1C"],
        "bonds": [[1, 4]],
    },
    {
        "name": "Electrocyclic Nazarov pentadienyl cation",
        "family": "electrocyclic",
        "reactants": ["[CH2:1]=C[CH+]C=[CH2:5]"],
        "bonds": [[1, 5]],
    },
    # --- pyramidal inversion at sulfur: sulfoxide radical cations (photoracemisation) -----
    {
        "name": "S inversion DMSO radical cation",
        "family": "S inversion",
        "reactants": ["[CH3:1][S:2](=[O:3])[CH3:4]"],
        "charges": [1],
        "mult": [2],
        "inversion": [1, 3, 4, 2],
        "ref": {
            "value": 11,
            "kind": "ΔE‡, computed, sulfoxide radical cation (about 33 for the neutral)",
            "source": "Univ. Zurich (ZORA) study of sulfoxide photoracemisation",
        },
    },
    {
        "name": "S inversion methyl phenyl sulfoxide radical cation",
        "family": "S inversion",
        "reactants": ["[CH3:1][S:2](=[O:3])[c:4]1ccccc1"],
        "charges": [1],
        "mult": [2],
        "inversion": [1, 3, 4, 2],
    },
    {
        "name": "S inversion methyl p-tolyl sulfoxide radical cation",
        "family": "S inversion",
        "reactants": ["[CH3:1][S:2](=[O:3])[c:4]1ccc(C)cc1"],
        "charges": [1],
        "mult": [2],
        "inversion": [1, 3, 4, 2],
    },
    {
        "name": "S inversion ethyl methyl sulfoxide radical cation",
        "family": "S inversion",
        "reactants": ["C[CH2:1][S:2](=[O:3])[CH3:4]"],
        "charges": [1],
        "mult": [2],
        "inversion": [1, 3, 4, 2],
    },
    {
        "name": "S inversion methyl phenyl sulfoxide (neutral, for comparison)",
        "family": "S inversion",
        "reactants": ["[CH3:1][S:2](=[O:3])[c:4]1ccccc1"],
        "inversion": [1, 3, 4, 2],
        "ref": {
            "low": 38.7,
            "high": 47.1,
            "kind": "ΔE‡, B3LYP/6-311G(d,p), simple sulfoxides (DMSO 41.5)",
            "source": "Marom et al., Chirality 2007, 19, 559",
        },
    },
    {
        "name": "S inversion DMSO (neutral, for comparison)",
        "family": "S inversion",
        "reactants": ["[CH3:1][S:2](=[O:3])[CH3:4]"],
        "inversion": [1, 3, 4, 2],
        "ref": {
            "value": 41.5,
            "kind": "ΔE‡, B3LYP/6-311G(d,p)",
            "source": "Marom et al., Chirality 2007, 19, 559",
        },
    },
]

# references for cases already in cases.py
REFS: dict[str, dict] = {
    # rotations: experimental (or high-level) barriers, textbook values
    "Rotation ethane": {"value": 2.9, "kind": "experiment", "source": "textbook value (unchecked)"},
    "Rotation butane C2-C3": {
        "low": 4.5,
        "high": 6.0,
        "kind": "syn barrier",
        "source": "experiment / CCSD(T) estimates (unchecked)",
    },  # fmt: skip
    "Rotation biphenyl": {
        "value": 2.0,
        "kind": "0° and 90° barriers both about 2",
        "source": "CCSD(T) (unchecked)",
    },  # fmt: skip
    "Rotation formamide": {
        "low": 16.0,
        "high": 18.0,
        "kind": "C-N rotation",
        "source": "experiment (unchecked)",
    },  # fmt: skip
    "Rotation DMF amide": {
        "low": 20.5,
        "high": 21.0,
        "kind": "ΔG‡, NMR",
        "source": "experiment (unchecked)",
    },  # fmt: skip
    "[4+2] butadiene + ethylene": {
        "value": 22.9,
        "kind": "ΔE‡, CBS-QB3 (experiment: ΔH‡ about 23.5-25.8)",
        "source": "Lischka et al., multireference study of ethene + butadiene",
    },
    "[3+2] HN3 + ethylene": {
        "value": 19.0,
        "kind": "ΔH‡, CBS-QB3",
        "source": "Jones, Ess, Houk (hydrazoic acid cycloadditions)",
    },
}

# the user's twenty benchmark categories: barrier ones pick cases by family (at most `n`, the
# order of the files); property ones run in props.py
CATEGORIES: list[dict] = [
    {
        "no": 1,
        "title": "SN2",
        "names": ["SN2 Cl- + MeCl (identity)", "SN2 F- + MeF (identity)"],
        "families": ["SN2"],
        "n": 7,
    },
    {"no": 2, "title": "Diels-Alder", "families": ["[4+2]"], "n": 6},
    {"no": 3, "title": "[3+2] cycloaddition", "families": ["[3+2]"], "n": 6},
    {"no": 4, "title": "Photo [2+2] (T1 and S1)", "families": ["photo [2+2]"], "n": 6},
    {"no": 8, "title": "Enolate addition", "families": ["enolate"], "n": 5},
    {"no": 9, "title": "HAT", "families": ["HAT"], "n": 6},
    {"no": 10, "title": "XAT", "families": ["XAT"], "n": 6},
    {"no": 11, "title": "Ireland-Claisen", "families": ["Ireland-Claisen"], "n": 5},
    {
        "no": 12,
        "title": "Electrocyclic",
        "families": ["electrocyclic"],
        "names": [
            "Electrocyclisation (Z)-hexatriene",
            "Electrocyclisation butadiene -> cyclobutene",
        ],
        "n": 5,
    },
    {"no": 13, "title": "1,2-H shift", "families": ["1,2-H"], "n": 6},
    {"no": 14, "title": "Inversion at S (radical cations)", "families": ["S inversion"], "n": 6},
    {"no": 16, "title": "E2 elimination", "families": ["E2"], "n": 5},
    {"no": 17, "title": "Radical addition (Giese)", "families": ["radical add"], "n": 5},
    {"no": 18, "title": "Rotational barriers", "families": ["rotation"], "n": 5},
    {
        "no": 19,
        "title": "Sigmatropic ([3,3], [1,5]-H, retro-ene)",
        "names": [
            "Cope 1,5-hexadiene",
            "Claisen allyl vinyl ether",
            "[1,5]-H shift (Z)-pentadiene",
            "Oxy-Cope 3-hydroxy-1,5-hexadiene",
            "Retro-ene / 1,5-H: allyl ethyl ether",
        ],
        "n": 5,
    },
]


def pick() -> list[dict]:
    """The barrier cases of the twenty-category benchmark, each tagged with its category."""
    from cases import CASES

    every = CASES + MORE
    out = []
    for cat in CATEGORIES:
        names = cat.get("names") or []
        chosen = [c for c in every if c["name"] in names]
        fams = cat.get("families") or []
        chosen += [
            c for c in every if c["family"] in fams and c not in chosen and "(2D)" not in c["name"]
        ]
        for c in chosen[: cat["n"]]:
            out.append(
                {
                    **c,
                    "category": f"{cat['no']}. {cat['title']}",
                    "ref": c.get("ref") or REFS.get(c["name"]),
                }
            )
    return out


# named subsets: run_twenty.py --set NAME
SETS: dict[str, set[str]] = {
    # one or two per category: a quick regression run (about 1.5 h on 4 workers)
    "regression": {
        "SN2 Cl- + MeCl (identity)",
        "SN2 F- + MeCl",
        "[4+2] butadiene + ethylene",
        "[4+2] cyclopentadiene + maleic anhydride",
        "[3+2] HN3 + ethylene",
        "[3+2] diazomethane + ethylene",
        "Photo [2+2] T1 acrolein + ethylene (first C-C)",
        "Enolate aldol acetone enolate + acetaldehyde (THF)",
        "HAT CH3. + CH4",
        "HAT Cl. + CH4",
        "XAT CH3. + CH3I",
        "Ireland-Claisen TMS ketene acetal",
        "Electrocyclic cyclobutene ring opening",
        "1,2-H methylcarbene -> ethylene",
        "S inversion DMSO radical cation",
        "S inversion DMSO (neutral, for comparison)",
        "E2 MeO- + iPrBr",
        "Radical CH3. + ethylene",
        "Rotation ethane",
        "Claisen allyl vinyl ether",
        "Oxy-Cope 3-hydroxy-1,5-hexadiene",
    },
    # the reaction complex formed a picked bond when optimised freely (December 2026 run)
    "bonded": {
        "1,2-H ethyl cation",
        "Enolate Michael acetone enolate + acrolein (THF)",
        "Enolate aldol acetaldehyde enolate + formaldehyde (THF)",
        "Enolate aldol acetone enolate + acetaldehyde (THF)",
        "Enolate aldol ester enolate + benzaldehyde (THF)",
        "Enolate aldol lithium enolate + formaldehyde (THF)",
        "HAT CH3. + H2",
        "HAT HO. + CH4",
        "Paterno-Buchi T1 acetone + ethylene (C-O)",
        "Photo [2+2] T1 ethylene + ethylene (first C-C)",
        "Radical CH3. + acrylonitrile",
        "Radical CH3. + ethylene",
        "Radical HO. + ethylene",
        "SN2 CN- + MeBr",
        "SN2 F- + MeCl",
        "SN2 HO- + MeCl",
        "XAT CH3. + CF3I",
        "XAT CH3. + CH3I",
        "XAT CH3. + ICH2CN",
        "XAT Et. + BrCCl3",
        "XAT Ph. + CH3I",
        "XAT SiH3. + CH3Br",
    },
    # the S-centred radical cations (the planar-conformer step failed for all of them)
    "radical-cations": {
        "S inversion DMSO radical cation",
        "S inversion methyl p-tolyl sulfoxide radical cation",
        "S inversion ethyl methyl sulfoxide radical cation",
        "S inversion methyl phenyl sulfoxide radical cation",
    },
}
SETS["after-fixes"] = SETS["regression"] | SETS["bonded"] | SETS["radical-cations"]
