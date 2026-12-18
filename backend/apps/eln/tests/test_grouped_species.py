"""A salt (or a protonated product with its counter-anion) drawn as one species stays one row,
one molecule in the scheme, with the molar mass of the whole salt."""

import pytest
from rdkit.Chem import rdChemReactions

from apps.eln import services
from apps.eln.models import Experiment

pytestmark = pytest.mark.django_db

ANILINIUM_CL = "[NH3+]c1ccccc1.[Cl-]"
REACTION = f"({ANILINIUM_CL}).CC(=O)Cl>>(CC(=O)[NH2+]c1ccccc1.[Cl-])"


@pytest.fixture
def exp(api, make_user, member_of, group):
    u = make_user("salt@example.org", first_name="Sal", last_name="Tee")
    member_of(u)
    api.force_authenticate(u)
    res = api.post("/api/experiments/", {"group": str(group.id), "title": "Salts"}, format="json")
    assert res.status_code == 201, res.json()
    return res.json()


def test_side_splitting_keeps_groups():
    assert services._sides(REACTION) == [
        [ANILINIUM_CL, "CC(=O)Cl"],
        [],
        ["CC(=O)[NH2+]c1ccccc1.[Cl-]"],
    ]
    assert services._sides("CC(=O)O.OCC>>CC(=O)OCC")[0] == ["CC(=O)O", "OCC"]
    assert services.reaction_smiles_of([ANILINIUM_CL, "C"], [], ["CC"]) == f"({ANILINIUM_CL}).C>>CC"


def test_salt_is_one_row_with_the_whole_molar_mass(api, exp):
    res = api.post(
        f"/api/experiments/{exp['id']}/import-reaction/", {"reaction": REACTION}, format="json"
    )
    assert res.status_code == 200, res.json()
    rows = res.json()["components"]
    assert [c["role"] for c in rows] == ["reactant", "reactant", "product"]
    salt = rows[0]
    assert "." in salt["smiles"]  # cation and anion together
    assert salt["mw"] == pytest.approx(129.59, abs=0.05)  # anilinium chloride, not aniline
    assert salt["is_limiting"]

    e = Experiment.objects.get(pk=exp["id"])
    assert e.reaction_smiles.startswith("(") and e.reaction_smiles.count("(") >= 2
    rxn = rdChemReactions.ReactionFromSmarts(e.reaction_smiles, useSmiles=True)
    assert (rxn.GetNumReactantTemplates(), rxn.GetNumProductTemplates()) == (2, 1)
    drawn = rdChemReactions.ReactionFromRxnBlock(e.reaction_rxn)
    assert (drawn.GetNumReactantTemplates(), drawn.GetNumProductTemplates()) == (2, 1)


def test_editing_the_table_keeps_the_salt_together(api, exp):
    api.post(
        f"/api/experiments/{exp['id']}/import-reaction/", {"reaction": REACTION}, format="json"
    )
    api.post(
        "/api/reaction-components/",
        {"experiment": exp["id"], "role": "reactant", "smiles": "CCN(CC)CC", "name": "Et3N"},
        format="json",
    )
    e = Experiment.objects.get(pk=exp["id"])
    reactants, _, products = services._sides(e.reaction_smiles)
    assert services._canon(ANILINIUM_CL) in map(services._canon, reactants)
    assert "CCN(CC)CC" in reactants and len(reactants) == 3
    assert products == ["CC(=O)[NH2+]c1ccccc1.[Cl-]"]
