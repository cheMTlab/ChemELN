"""Metal complexes: 2D reading, PubChem records put back together, 3D on the coordination
geometry, salts as one species. The 3D tests build on the template only (no xtb needed)."""

import pytest
from rdkit import Chem
from rdkit.Chem import rdMolDescriptors

from apps.chemistry import metal3d, metals, rdkit_utils
from apps.chemistry.metal_benchmark import SET, pubchem_set
from apps.chemistry.species import describe_species


@pytest.mark.parametrize(
    ("name", "smiles", "expected", "charge", "group"), SET, ids=[s[0] for s in SET]
)
def test_every_benchmark_complex_reads_right(name, smiles, expected, charge, group):
    geometry, ox = expected
    r = metals.read(smiles)
    first = metals.describe(r.mol)[0]
    assert first["oxidation_state"] == ox
    assert Chem.GetFormalCharge(r.mol) == charge
    assert first["geometry"] == geometry


def test_neutral_donors_keep_their_hydrogens():
    # drawn with plain bonds: NH3 stays NH3 (it used to become NH2, a wrong formula and mass)
    info = rdkit_utils.analyse("N[Pt](N)(Cl)Cl")
    assert info.formula == "H6Cl2N2Pt"
    assert (
        rdMolDescriptors.CalcMolFormula(metals.read("O#C[Cr](C#O)(C#O)(C#O)(C#O)C#O").mol)
        == "C6CrO6"
    )


def test_oxidation_state_can_be_set():
    r = metals.read("Cl[Fe-](Cl)(Cl)Cl")
    fe = next(a.GetIdx() for a in r.mol.GetAtoms() if a.GetSymbol() == "Fe")
    m = metals.set_oxidation_state(r.mol, fe, 2)
    assert metals.oxidation_state(m, fe) == 2
    assert Chem.GetFormalCharge(m) == -2
    assert metals.describe(m)[0]["stock"] == "iron(II)"


# CAS → metal, oxidation state, coordination number (sites), charge of the whole, counter-ions
PUBCHEM_EXPECTED = {
    "94928-86-6": ("Ir", 3, 6, 0, 0),  # Ir(ppy)3
    "676525-77-2": ("Ir", 3, 6, 0, 1),  # [Ir(ppy)2(dtbbpy)]PF6
    "870987-63-6": ("Ir", 3, 6, 0, 1),  # [Ir(dF(CF3)ppy)2(dtbbpy)]PF6
    "14323-06-9": ("Ru", 2, 6, 0, 2),  # [Ru(bpy)3]Cl2
    "14221-01-3": ("Pd", 0, 4, 0, 0),  # Pd(PPh3)4
    "3375-31-3": ("Pd", 2, 4, 0, 0),  # Pd(OAc)2 (κ2 acetates)
    "246047-72-3": ("Ru", 2, 5, 0, 0),  # Grubbs II
    "102-54-5": ("Fe", 2, 2, 0, 0),  # ferrocene: two η5 rings
    "1295-35-8": ("Ni", 0, 4, 0, 0),  # Ni(cod)2: four η2
    "13395-16-9": ("Cu", 2, 4, 0, 0),  # Cu(acac)2
    "64443-05-6": ("Cu", 1, 4, 0, 1),  # [Cu(MeCN)4]PF6
    "21679-46-9": ("Co", 3, 6, 0, 0),  # Co(acac)3
    "14126-40-0": ("Co", 2, 4, 0, 0),  # CoCl2(PPh3)2
    "14694-95-2": ("Rh", 1, 4, 0, 0),  # Wilkinson's catalyst (charge restored)
    "1291-32-3": ("Zr", 4, 4, 0, 0),  # Cp2ZrCl2
    "15663-27-1": ("Pt", 2, 4, 0, 0),  # cisplatin
    "14024-18-1": ("Fe", 3, 6, 0, 0),  # Fe(acac)3
    "52462-29-0": ("Ru", 2, 3, 0, 1),  # [Ru(p-cymene)Cl2]2: two Ru(p-cymene)Cl2 halves
    "14647-23-5": ("Ni", 2, 4, 0, 0),  # NiCl2(dppe)
    "14516-54-2": ("Mn", 1, 6, 0, 0),  # Mn(CO)5Br
    "15629-92-2": ("Ni", 2, 4, 0, 0),  # NiCl2(dppp)
}


@pytest.mark.parametrize("rec", pubchem_set(), ids=[r["cas"] for r in pubchem_set()])
def test_pubchem_records_are_put_back_together(rec):
    r = metals.prepare(rec["smiles"])
    assert Chem.GetFormalCharge(r.mol) == 0
    # the metal is no longer alone: every transition metal has ligands
    for a in r.mol.GetAtoms():
        if a.GetAtomicNum() in (24, 25, 26, 27, 28, 29, 44, 45, 46, 77, 78, 40):
            assert a.GetDegree() > 0, rec["title"]
    exp = PUBCHEM_EXPECTED.get(rec["cas"])
    if exp is None:
        return
    symbol, ox, cn, charge, counter = exp
    d = next(x for x in metals.describe(r.mol) if x["symbol"] == symbol)
    assert d["oxidation_state"] == ox
    assert d["coordination_number"] == cn
    assert len(Chem.GetMolFrags(r.mol)) - 1 == counter


def test_dppf_rings_go_to_iron_and_phosphorus_to_palladium():
    rec = next(r for r in pubchem_set() if r["cas"] == "72287-26-4")
    r = metals.prepare(rec["smiles"])
    by = {d["symbol"]: d for d in metals.describe(r.mol)}
    assert by["Fe"]["hapto"] == [5, 5] and by["Fe"]["oxidation_state"] == 2
    pd = next(a for a in r.mol.GetAtoms() if a.GetSymbol() == "Pd")
    assert sorted(n.GetSymbol() for n in pd.GetNeighbors()) == ["Cl", "Cl", "P", "P"]


def test_pasting_a_cas_gives_a_built_complex():
    """The CAS/name path: Compound.set_structure → analyse → a connected complex."""
    rec = next(r for r in pubchem_set() if r["cas"] == "94928-86-6")
    info = rdkit_utils.analyse(rec["smiles"])
    mol = Chem.MolFromSmiles(info.smiles, sanitize=False)
    assert len(Chem.GetMolFrags(mol)) == 1
    assert info.formula == "C33H24IrN3"


THREE_D = [
    "diamminesilver(I)", "triiodomercurate(II)", "tetrachlorocobaltate(II)", "cisplatin",
    "iron pentacarbonyl", "tetrachlorooxovanadate(IV)", "hexaamminecobalt(III)",
    "tris(ethylenediamine)cobalt(III)", "iron(III) acetylacetonate", "heptafluorozirconate(IV)",
    "octafluorozirconate(IV)", "nonaaquaneodymium(III)", "ferrocene", "titanocene dichloride",
    "cymantrene CpMn(CO)3", "Zeise's anion", "dimanganese decacarbonyl", "rhodium(II) acetate",
]  # fmt: skip


@pytest.mark.parametrize("name", THREE_D)
def test_template_keeps_the_metal_inside_its_ligands(name):
    smiles, (geometry, _ox) = next((s, e) for n, s, e, *_ in SET if n == name)
    built = metal3d.build(metals.read(smiles).mol, optimise=False)
    assert built.check["ok"], built.check["problems"]
    assert built.check["metals"][0]["geometry_found"] == geometry


def test_counter_ions_are_built_beside_the_complex():
    rec = next(r for r in pubchem_set() if r["cas"] == "676525-77-2")
    r = metals.prepare(rec["smiles"])
    built = metal3d.build(r.mol, optimise=False)
    assert built.check["ok"], built.check["problems"]
    # same atom order as the 2D structure (its atoms first, hydrogens appended)
    assert [a.GetSymbol() for a in built.mol.GetAtoms()][: r.mol.GetNumAtoms()] == [
        a.GetSymbol() for a in r.mol.GetAtoms()
    ]


def test_viewer_molfile_draws_dative_bonds():
    built = metal3d.build(metals.read("N[Pt](N)(Cl)Cl").mol, optimise=False)
    block = metal3d.viewer_molblock(built.mol)
    assert " 9 " not in "\n".join(line for line in block.splitlines() if len(line.split()) == 7)


def test_species_salt_and_balance():
    s = describe_species("[NH3+]c1ccccc1.[Cl-]")
    assert s["display"] == "[C6H8N]+ Cl−" and s["balanced"] and s["is_salt"]
    assert s["mw"] == pytest.approx(129.59, abs=0.01)
    bad = describe_species("[NH3+]c1ccccc1.[O-]S(=O)(=O)[O-]")
    assert not bad["balanced"] and "do not balance" in bad["warning"]
    hydrate = describe_species("[Cu+2].[O-]S(=O)(=O)[O-].O.O.O.O.O")
    assert hydrate["display"] == "Cu2+ [O4S]2− · 5 H2O"  # Hill order
    rec = next(r for r in pubchem_set() if r["cas"] == "14323-06-9")
    ru = describe_species(rec["smiles"])
    assert ru["display"] == "[C30H24N6Ru]2+ 2 Cl−" and ru["balanced"]


@pytest.mark.django_db
def test_endpoints(api, make_user):
    api.force_authenticate(make_user())
    r = api.post("/api/chem/species/", {"structure": "[Na+].[Cl-]"}, format="json")
    assert r.status_code == 200 and r.json()["display"] == "Na+ Cl−"
    r = api.post(
        "/api/chem/metal-complex/",
        {"structure": "Cl[Fe-](Cl)(Cl)Cl", "oxidation_states": {"1": 2}},
        format="json",
    )
    assert r.status_code == 200, r.json()
    body = r.json()
    assert body["charge"] == -2 and body["metals"][0]["stock"] == "iron(II)"
    assert (
        api.post("/api/chem/species/", {"structure": "not a molecule"}, format="json").status_code
        == 400
    )


def test_inchikey_of_a_complex_matches_the_pubchem_record():
    """Dative bonds would leave the InChI empty (no duplicate check in the inventory)."""
    rec = next(r for r in pubchem_set() if r["cas"] == "94928-86-6")
    info = rdkit_utils.analyse(rec["smiles"])
    assert info.inchikey
    assert info.inchikey == Chem.MolToInchiKey(Chem.MolFromSmiles(rec["smiles"]))
    assert rdkit_utils.analyse("N[Pt](N)(Cl)Cl").inchikey
