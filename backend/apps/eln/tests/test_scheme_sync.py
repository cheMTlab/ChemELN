"""The scheme follows the reagent table: rows added or removed show up in the drawing."""

import pytest
from rdkit.Chem import rdChemReactions

pytestmark = pytest.mark.django_db


@pytest.fixture
def exp(api, make_user, member_of, group):
    u = make_user("scheme@example.org")
    member_of(u)
    api.force_authenticate(u)
    return api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Esterification"}, format="json"
    ).json()


def _get(api, exp):
    return api.get(f"/api/experiments/{exp['id']}/").json()


def _add(api, exp, role, smiles, step=1):
    r = api.post(
        "/api/reaction-components/",
        {"experiment": exp["id"], "role": role, "smiles": smiles, "name": smiles, "step": step},
        format="json",
    )
    assert r.status_code == 201, r.json()
    return r.json()


def test_rows_added_to_the_table_are_drawn(api, exp):
    _add(api, exp, "reactant", "CC(=O)O")
    e = _get(api, exp)
    assert e["reaction_smiles"] == "CC(=O)O>>"
    rxn = rdChemReactions.ReactionFromRxnBlock(e["reaction_rxn"])
    assert rxn.GetNumReactantTemplates() == 1 and rxn.GetNumProductTemplates() == 0

    _add(api, exp, "reactant", "CCO")
    cat = _add(api, exp, "catalyst", "OS(=O)(=O)O")
    _add(api, exp, "solvent", "Cc1ccccc1")  # solvents are not drawn
    _add(api, exp, "product", "CCOC(C)=O")
    e = _get(api, exp)
    assert e["reaction_smiles"] == "CC(=O)O.CCO>OS(=O)(=O)O>CCOC(C)=O"
    rxn = rdChemReactions.ReactionFromRxnBlock(e["reaction_rxn"])
    # reagents stay out of the drawing; molecules are laid out left to right
    assert rxn.GetNumReactantTemplates() == 2 and rxn.GetNumProductTemplates() == 1
    xs = [
        [m.GetConformer().GetAtomPosition(i).x for i in range(m.GetNumAtoms())]
        for m in [*rxn.GetReactants(), *rxn.GetProducts()]
    ]
    assert all(max(a) < min(b) for a, b in zip(xs, xs[1:], strict=False))

    api.delete(f"/api/reaction-components/{cat['id']}/")
    assert _get(api, exp)["reaction_smiles"] == "CC(=O)O.CCO>>CCOC(C)=O"


def test_redrawing_keeps_bottle_rows_without_duplicates(api, exp):
    _add(api, exp, "reagent", "CCN(CC)CC")  # typed into the table, not drawn
    r = api.post(
        f"/api/experiments/{exp['id']}/import-reaction/",
        {"reaction": "CC(=O)O.OCC>>CC(=O)OCC"},
        format="json",
    )
    assert r.status_code == 200
    # draw again with the same molecules: the reagent stays, nothing is doubled
    r = api.post(
        f"/api/experiments/{exp['id']}/import-reaction/",
        {"reaction": "CC(=O)O.OCC>>CC(=O)OCC"},
        format="json",
    )
    rows = r.json()["components"]
    assert sorted(c["role"] for c in rows) == ["product", "reactant", "reactant", "reagent"]
    assert sum(c["is_limiting"] for c in rows) == 1
    assert _get(api, exp)["reaction_smiles"].split(">")[1] == "CCN(CC)CC"
