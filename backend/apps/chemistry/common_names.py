"""Friendly names for frequent reagents and solvents, keyed by canonical SMILES (RDKit).

Used when a drawn molecule is not in the inventory yet, so reagent tables say "Ethanol"
rather than "C2H6O".
"""

from functools import lru_cache

from rdkit import Chem

_NAMES = {
    "O": "Water",
    "CO": "Methanol",
    "CCO": "Ethanol",
    "CC(C)O": "Isopropanol",
    "CCCCO": "n-Butanol",
    "CC(C)(C)O": "tert-Butanol",
    "CC(C)CCO": "Isoamyl alcohol",
    "OCCO": "Ethylene glycol",
    "CC(C)=O": "Acetone",
    "CCC(C)=O": "Butanone",
    "CC(=O)O": "Acetic acid",
    "O=CO": "Formic acid",
    "CC(=O)OC(C)=O": "Acetic anhydride",
    "CCOC(C)=O": "Ethyl acetate",
    "CC(=O)OCCC(C)C": "Isoamyl acetate",
    "CCOC(=O)c1ccccc1": "Ethyl benzoate",
    "O=C(O)c1ccccc1": "Benzoic acid",
    "O=Cc1ccccc1": "Benzaldehyde",
    "Oc1ccccc1": "Phenol",
    "Nc1ccccc1": "Aniline",
    "c1ccccc1": "Benzene",
    "Cc1ccccc1": "Toluene",
    "Cc1ccccc1C": "o-Xylene",
    "Clc1ccccc1": "Chlorobenzene",
    "Brc1ccccc1": "Bromobenzene",
    "COc1ccc(Br)cc1": "4-Bromoanisole",
    "OB(O)c1ccccc1": "Phenylboronic acid",
    "COc1ccc(-c2ccccc2)cc1": "4-Methoxybiphenyl",
    "C1CCOC1": "Tetrahydrofuran",
    "CC1CCCO1": "2-Methyltetrahydrofuran",
    "C1COCCO1": "1,4-Dioxane",
    "CCOCC": "Diethyl ether",
    "COC(C)(C)C": "MTBE",
    "COCCOC": "1,2-Dimethoxyethane",
    "ClCCl": "Dichloromethane",
    "ClC(Cl)Cl": "Chloroform",
    "ClC(Cl)(Cl)Cl": "Carbon tetrachloride",
    "CC#N": "Acetonitrile",
    "CN(C)C=O": "N,N-Dimethylformamide",
    "CC(=O)N(C)C": "N,N-Dimethylacetamide",
    "CS(C)=O": "Dimethyl sulfoxide",
    "CN1CCCC1=O": "N-Methyl-2-pyrrolidone",
    "CCCCCC": "Hexane",
    "CCCCCCC": "Heptane",
    "C1CCCCC1": "Cyclohexane",
    "CCCCC": "Pentane",
    "c1ccncc1": "Pyridine",
    "CCN(CC)CC": "Triethylamine",
    "CCN(C(C)C)C(C)C": "DIPEA",
    "C1CCC2=NCCCN2CC1": "DBU",
    "CN(C)c1ccncc1": "DMAP",
    "C1CN2CCN1CC2": "DABCO",
    "O=S(=O)(O)O": "Sulfuric acid",
    "Cl": "Hydrochloric acid",
    "O=[N+]([O-])O": "Nitric acid",
    "O=P(O)(O)O": "Phosphoric acid",
    "Cc1ccc(S(=O)(=O)O)cc1": "p-Toluenesulfonic acid",
    "O=C(O)C(F)(F)F": "Trifluoroacetic acid",
    "[Na+].[OH-]": "Sodium hydroxide",
    "[K+].[OH-]": "Potassium hydroxide",
    "O=C([O-])[O-].[K+].[K+]": "Potassium carbonate",
    "O=C([O-])[O-].[Na+].[Na+]": "Sodium carbonate",
    "O=C([O-])O.[Na+]": "Sodium bicarbonate",
    "O=C([O-])[O-].[Cs+].[Cs+]": "Caesium carbonate",
    "O=P([O-])([O-])[O-].[K+].[K+].[K+]": "Potassium phosphate",
    "[Cl-].[Na+]": "Sodium chloride",
    "[BH4-].[Na+]": "Sodium borohydride",
    "[Li+].[AlH4-]": "Lithium aluminium hydride",
    "[Li]CCCC": "n-Butyllithium",
    "C[Mg]Br": "Methylmagnesium bromide",
    "O=S(=O)([O-])[O-].[Mg+2]": "Magnesium sulfate",
    "O=S(=O)([O-])[O-].[Na+].[Na+]": "Sodium sulfate",
    "O=C1CCC(=O)N1Br": "N-Bromosuccinimide",
    "CC(C)(C)OC(=O)OC(=O)OC(C)(C)C": "Boc anhydride",
    "N": "Ammonia",
    "OO": "Hydrogen peroxide",
    "[H][H]": "Hydrogen",
    "O=C=O": "Carbon dioxide",
}


@lru_cache(maxsize=1)
def _table() -> dict[str, str]:
    out = {}
    for smi, name in _NAMES.items():
        mol = Chem.MolFromSmiles(smi)
        if mol is not None:
            out[Chem.MolToSmiles(mol)] = name
    return out


def common_name(smiles: str) -> str | None:
    mol = Chem.MolFromSmiles(smiles or "")
    if mol is None:
        return None
    return _table().get(Chem.MolToSmiles(mol))
