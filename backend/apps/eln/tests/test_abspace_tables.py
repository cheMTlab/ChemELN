"""The reaction scheme and the tables of an experiment (ported from abspace tests/backend/eln:
test_reaction_scheme, test_scheme_automatic, test_scheme_view, test_inline_stoichiometry,
test_solvents_conditions, test_component_search). abspace 422 = 400 here."""

import json

import pytest

from apps.eln import chem, ket_merge
from apps.eln.models import Experiment, ReactionComponent, SynthesisCode
from apps.eln.scheme_sync import (
    parse_arrow_text,
    solvent_name,
    solvent_of_structure,
    solvent_smiles,
)

pytestmark = pytest.mark.django_db
E = "/api/experiments/"


@pytest.fixture
def anna(api, make_user, member_of):
    u = make_user("anna.rossi@example.org", first_name="Anna", last_name="Rossi")
    member_of(u, "phd")
    api.force_authenticate(u)
    return u


@pytest.fixture
def other(make_user, member_of):
    u = make_user("bruno.neri@example.org", first_name="Bruno", last_name="Neri")
    member_of(u, "phd")
    return u


def _new(api, **body):
    r = api.post(E, {"title": "Esterification", **body}, format="json")
    assert r.status_code == 201, r.json()
    return r.json()


@pytest.fixture
def exp(api, anna):
    return _new(api)


def _url(e, tail=""):
    return f"{E}{e['id']}/{tail}"


def _add(api, e, **row):
    r = api.post(_url(e, "components/"), row, format="json")
    assert r.status_code == 201, r.json()
    return r.json()


def _detail(api, e):
    return api.get(_url(e)).json()


def _patch(api, e, **body):
    return api.patch(_url(e), body, format="json")


def _drawing(reaction):
    parts = chem.split_reaction(reaction)
    additions = [
        {"role": role, "ket": ket_merge.molecule_ket(smiles)}
        for role in chem.REACTION_ROLES
        for smiles in parts[role]
    ]
    return json.dumps(ket_merge.add_to_reaction_ket(None, additions))


def _sign(api, e):
    assert _patch(api, e, status="completed").status_code == 200
    assert _patch(api, e, signed=True).status_code == 200


# --- reaction scheme (test_reaction_scheme) -------------------------------------------------------


def test_split_reaction_with_and_without_agents():
    assert chem.split_reaction("CCO.CC(=O)O>>CCOC(C)=O") == {
        "reactant": ["CCO", "CC(=O)O"],
        "agent": [],
        "product": ["CCOC(C)=O"],
    }
    assert chem.split_reaction("CCO>OS(=O)(=O)O>CCOC(C)=O")["agent"] == ["OS(=O)(=O)O"]
    assert chem.split_reaction("CCO") is None
    assert chem.split_reaction("(CC1=CC=C([B-](F)(F)F)C=C1.[K+]).BrCCBr>>C")["reactant"] == [
        "CC1=CC=C([B-](F)(F)F)C=C1.[K+]",
        "BrCCBr",
    ]
    assert chem.split_reaction("(C)C.(C).C>>C")["reactant"] == ["(C)C", "C", "C"]
    assert chem.reaction_problem("CCO>>C1CC") == "the product C1CC is not a valid structure"
    assert chem.reaction_problem(">>") == "the scheme is empty"


def test_patch_reaction_smiles_is_validated(api, exp):
    bad = _patch(api, exp, reaction_smiles="CCO>>C(C)(C)(C)(C)C")
    assert bad.status_code == 400
    assert "Invalid reaction scheme" in str(bad.json())
    assert _patch(api, exp, reaction_smiles="CCO").status_code == 400
    ok = _patch(api, exp, reaction_smiles=" CCO.CC(=O)O>>CCOC(C)=O ")
    assert ok.status_code == 200
    assert ok.json()["reaction_smiles"] == "CCO.CC(=O)O>>CCOC(C)=O"
    assert _patch(api, exp, reaction_smiles="").json()["reaction_smiles"] is None
    assert _patch(api, exp, reaction_smiles=None).status_code == 200


def test_scheme_matches_rows_by_structure_and_finds_compounds(api, exp, compound):
    compound("Ethanol", "CCO")
    acid = compound("Acetic acid", "CC(=O)O")
    _add(api, exp, name="EtOH abs.", smiles="OCC", molecular_weight=46.07)
    _add(api, exp, name="AcOH", compound_id=str(acid.id))
    # written directly, as an import would: new molecules do not become rows
    Experiment.objects.filter(pk=exp["id"]).update(
        reaction_smiles="CCO.CC(=O)O>O=S(=O)(O)O>CCOC(C)=O"
    )
    scheme = api.get(_url(exp, "scheme/")).json()
    mols = scheme["molecules"]
    assert [m["role"] for m in mols] == ["reactant", "reactant", "agent", "product"]
    assert mols[0]["component_name"] == "EtOH abs."
    assert mols[0]["inchikey"] == "LFQSCWFLJHTTHZ-UHFFFAOYSA-N"
    assert mols[1]["component_name"] == "AcOH" and mols[1]["compound"]["name"] == "Acetic acid"
    assert mols[2]["component_id"] is None and mols[2]["formula"] == "H2O4S"
    assert mols[3]["molecular_weight"] == pytest.approx(88.106) and mols[3]["compound"] is None
    assert scheme["missing"] == 2
    compound("Ethyl acetate", "O=C(OCC)C")
    mols = api.get(_url(exp, "scheme/")).json()["molecules"]
    assert mols[3]["compound"]["name"] == "Ethyl acetate"


def test_scheme_of_imported_invalid_or_missing_reaction(api, exp):
    Experiment.objects.filter(pk=exp["id"]).update(reaction_smiles="CCO>>C1CC")
    scheme = api.get(_url(exp, "scheme/")).json()
    assert [m["valid"] for m in scheme["molecules"]] == [True, False]
    assert scheme["missing"] == 1
    Experiment.objects.filter(pk=exp["id"]).update(reaction_smiles="")
    assert api.get(_url(exp, "scheme/")).json() == {
        "reaction_smiles": None,
        "molecules": [],
        "missing": 0,
    }


def test_signed_experiment_scheme_cannot_change(api, exp):
    _sign(api, exp)
    assert _patch(api, exp, reaction_smiles="CCO>>CC=O").status_code == 409


# --- scheme automatic (test_scheme_automatic) ------------------------------------------------------  # noqa: E501


def test_saving_a_scheme_adds_the_rows_of_its_new_molecules(api, exp, compound):
    compound("Ethyl acetate", "CCOC(C)=O")
    r = _patch(api, exp, reaction_smiles="CCO.CC(=O)O>O=S(=O)(O)O>CCOC(C)=O")
    assert r.status_code == 200, r.json()
    rows = r.json()["components"]
    assert [(c["role"], c["name"], c["smiles"]) for c in rows] == [
        ("reactant", "C2H6O", "CCO"),
        ("reactant", "C2H4O2", "CC(=O)O"),
        ("catalyst", "H2O4S", "O=S(=O)(O)O"),
        ("product", "Ethyl acetate", "CCOC(C)=O"),
    ]
    assert rows[0]["molecular_weight"] == pytest.approx(46.069)
    assert rows[3]["compound"]["name"] == "Ethyl acetate" and rows[3]["link_rule"] == "manual"
    assert rows[0]["compound"] is None and rows[0]["link_rule"] is None
    assert all(c["from_scheme"] for c in rows)
    assert api.get(_url(exp, "scheme/")).json()["missing"] == 0


def test_rows_that_match_are_not_added_again_and_only_drawn_rows_leave(api, exp):
    ethanol = _add(api, exp, name="EtOH", role="reactant", smiles="OCC")
    _add(api, exp, name="Water", role="reactant")
    assert _detail(api, exp)["reaction_smiles"] == "CCO>>"
    saved = _patch(api, exp, reaction_smiles="CCO.CC(=O)O>>CCOC(C)=O").json()
    assert [(c["name"], c["role"]) for c in saved["components"]] == [
        ("EtOH", "reactant"),
        ("Water", "reactant"),
        ("C2H4O2", "reactant"),
        ("C4H8O2", "product"),
    ]
    assert saved["components"][0]["id"] == ethanol["id"]
    again = _patch(api, exp, reaction_smiles="CCO>>CCOC(C)=O").json()
    assert [c["name"] for c in again["components"]] == ["EtOH", "Water", "C4H8O2"]
    same = _patch(api, exp, reaction_smiles="CCO>>CCOC(C)=O", scheme_below_text="rt").json()
    assert len(same["components"]) == 3
    redrawn = _patch(api, exp, reaction_smiles="CC>>CCOC(C)=O").json()["components"]
    assert (redrawn[0]["id"], redrawn[0]["smiles"]) == (ethanol["id"], "CC")
    assert [c["name"] for c in redrawn][1:] == ["Water", "C4H8O2"]


def test_a_drawn_row_with_a_product_code_or_used_elsewhere_stays(api, exp, anna):
    saved = _patch(api, exp, reaction_smiles="CCO.CC(=O)O>>CCOC(C)=O").json()
    acid = next(c for c in saved["components"] if c["smiles"] == "CC(=O)O")
    ester = next(c for c in saved["components"] if c["role"] == "product")
    SynthesisCode.objects.create(
        code=f"{saved['code']}-1", experiment_id=exp["id"], sequence=1, component_id=ester["id"]
    )
    second = _new(api, title="Uses the acid")
    ReactionComponent.objects.create(
        experiment_id=second["id"], role="reactant", name="Acid", source_component_id=acid["id"]
    )
    r = _patch(api, exp, reaction_smiles="CCO>>")
    assert r.status_code == 200, r.json()
    names = [c["name"] for c in r.json()["components"]]
    assert "C2H4O2" in names and "C4H8O2" in names


def test_temperature_over_the_arrow_and_time_under_it(api, exp):
    r = api.post(
        _url(exp, "conditions/"), {"temperature": "0 °C", "duration": "1 h"}, format="json"
    )
    assert r.status_code == 201, r.json()
    saved = _patch(api, exp, scheme_above_text="60 °C", scheme_below_text="2 h").json()
    assert [(c["temperature"], c["duration"]) for c in saved["conditions"]] == [
        ("0 °C", "1 h"),
        ("60 °C", "2 h"),
    ]


def test_texts_only_or_cleared_scheme_adds_no_rows(api, exp):
    assert _patch(api, exp, scheme_above_text="H2SO4").json()["components"] == []
    assert _patch(api, exp, reaction_smiles="").json()["components"] == []
    assert _patch(api, exp, reaction_smiles="CCO>>C1CC").status_code == 400
    assert _detail(api, exp)["components"] == []


def test_rows_added_by_a_scheme_save_come_with_the_drawing(api, exp):
    reaction = "CCO>>CC=O"
    saved = _patch(api, exp, reaction_smiles=reaction, scheme_ket=_drawing(reaction)).json()
    assert [c["role"] for c in saved["components"]] == ["reactant", "product"]
    assert saved["scheme_ket"] == _drawing(reaction)
    assert saved["scheme_drawing_version"]
    # a new SMILES without its drawing drops the drawing
    assert _patch(api, exp, reaction_smiles="CCO>>CC(=O)O").json()["scheme_ket"] is None


def test_duplicate_and_templates_do_not_add_rows(api, exp):
    _patch(api, exp, reaction_smiles="CCO>>CC=O")
    row = _detail(api, exp)["components"][0]
    ReactionComponent.objects.filter(pk=row["id"]).delete()
    copy = api.post(_url(exp, "duplicate/"))
    assert copy.status_code == 201, copy.json()
    assert copy.json()["reaction_smiles"] == "CCO>>CC=O" and len(copy.json()["components"]) == 1
    tpl = api.post(_url(exp, "template/"), {"name": "Oxidation"}, format="json").json()
    made = api.post(f"/api/experiment-templates/{tpl['id']}/experiments/")
    assert made.status_code == 201, made.json()
    assert made.json()["reaction_smiles"] == "CCO>>CC=O" and len(made.json()["components"]) == 1


def test_a_row_enters_the_scheme_in_the_part_of_its_role(api, exp):
    _add(api, exp, name="Ethanol", role="reactant", smiles="CCO")
    assert _detail(api, exp)["reaction_smiles"] == "CCO>>"
    _add(api, exp, name="Ethyl acetate", role="product", smiles="CCOC(C)=O")
    assert _detail(api, exp)["reaction_smiles"] == "CCO>>CCOC(C)=O"
    _add(api, exp, name="Pyridine", role="catalyst", smiles="c1ccncc1")
    assert _detail(api, exp)["reaction_smiles"] == "CCO>c1ccncc1>CCOC(C)=O"
    _add(api, exp, name="Acetic acid", role="reactant", smiles="OC(C)=O")
    d = _detail(api, exp)
    assert d["reaction_smiles"] == "CCO.CC(=O)O>c1ccncc1>CCOC(C)=O"
    assert d["scheme_ket"] is None
    scheme = api.get(_url(exp, "scheme/")).json()
    assert scheme["missing"] == 0 and all(m["component_id"] for m in scheme["molecules"])
    img = api.get(_url(exp, "scheme.svg/"))
    assert img.status_code == 200 and img["Content-Type"].startswith("image/svg+xml")
    assert api.get(_url(exp, "scheme.svg/"), HTTP_IF_NONE_MATCH=img["ETag"]).status_code == 304
    pdf = api.get(_url(exp, "scheme.svg/"), {"format": "pdf"})
    assert pdf.status_code == 200 and pdf["Content-Type"] == "application/pdf"
    assert pdf.content.startswith(b"%PDF")
    rxn = api.get(_url(exp, "scheme.svg/"), {"format": "rxn"})
    assert rxn.status_code == 200 and rxn.content.startswith(b"$RXN")
    assert api.get(_url(exp, "scheme.svg/"), {"format": "cdx"}).status_code == 400


def test_a_scheme_from_a_lone_product_and_none_without_rows(api, exp):
    _add(api, exp, name="Benzene", role="product", smiles="c1ccccc1")
    assert _detail(api, exp)["reaction_smiles"] == ">>c1ccccc1"
    second = _new(api, title="Other")
    assert api.get(_url(second, "scheme.svg/")).status_code == 404
    _add(api, second, name="Water", role="solvent", smiles="O")
    assert _detail(api, second)["reaction_smiles"] is None


def test_solvents_rows_without_structure_and_molecules_drawn_do_not_change_it(api, exp):
    _add(api, exp, name="Ethanol", role="reactant", smiles="CCO")
    _add(api, exp, name="Dichloromethane", role="solvent", smiles="ClCCl")
    _add(api, exp, name="Ice", role="reactant")
    _add(api, exp, name="Ethanol again", role="reactant", smiles="OCC")
    _add(api, exp, name="Ethanol as product?", role="product", smiles="C(C)O")
    d = _detail(api, exp)
    assert d["reaction_smiles"] == "CCO>>" and len(d["components"]) == 5


def test_a_linked_row_without_its_own_smiles_is_drawn_from_the_compound(api, exp, compound):
    acid = compound("Acetic acid", "CC(=O)O")
    _add(api, exp, name="AcOH", role="reactant", compound_id=str(acid.id))
    assert _detail(api, exp)["reaction_smiles"] == "CC(=O)O>>"


def test_the_row_enters_the_drawing_after_the_last_reactant(api, exp):
    reaction = "CCO>>CC=O"
    ket = _drawing(reaction)
    _patch(api, exp, reaction_smiles=reaction, scheme_ket=ket)
    before = json.loads(ket)
    _add(api, exp, name="Acetic acid", role="reactant", smiles="CC(=O)O")
    d = _detail(api, exp)
    assert d["reaction_smiles"] == "CCO.CC(=O)O>>CC=O"
    drawn = json.loads(d["scheme_ket"])
    assert [a["location"] for a in drawn["mol0"]["atoms"]] == [
        a["location"] for a in before["mol0"]["atoms"]
    ]
    assert chem.scheme_drawing_matches(d["scheme_ket"], d["reaction_smiles"])
    assert d["scheme_drawing_version"] is not None


def test_when_the_drawing_cannot_be_updated_it_is_dropped(api, exp, monkeypatch):
    reaction = "CCO>>CC=O"
    _patch(api, exp, reaction_smiles=reaction, scheme_ket=_drawing(reaction))

    def failing(smiles):
        raise ValueError("atom")

    monkeypatch.setattr(ket_merge, "molecule_ket", failing)
    added = _add(api, exp, name="Acetic acid", role="reactant", smiles="CC(=O)O")
    assert added["name"] == "Acetic acid"
    d = _detail(api, exp)
    assert d["reaction_smiles"] == "CCO.CC(=O)O>>CC=O"
    assert d["scheme_ket"] is None and d["scheme_drawing_version"] is None


def test_multi_step_experiments_keep_a_scheme_that_follows_the_table(api, exp):
    _patch(api, exp, reaction_smiles="CCO>>CC=O")
    assert (
        api.post(
            _url(exp, "conditions/"), {"step": 2, "temperature": "80 °C"}, format="json"
        ).status_code
        == 201
    )
    _add(api, exp, name="Acetic acid", role="reactant", smiles="CC(=O)O", step=2)
    assert _detail(api, exp)["reaction_smiles"] == "CCO.CC(=O)O>>CC=O"


def test_a_signed_experiment_does_not_change(api, exp):
    _sign(api, exp)
    r = api.post(_url(exp, "components/"), {"name": "Ethanol", "smiles": "CCO"}, format="json")
    assert r.status_code == 409
    assert _detail(api, exp)["reaction_smiles"] is None


def test_a_product_changed_in_the_drawing_updates_its_row(api, exp):
    _patch(api, exp, reaction_smiles="CCO>>CC=O")
    product = next(c for c in _detail(api, exp)["components"] if c["role"] == "product")
    r = api.patch(
        _url(exp, f"components/{product['id']}/"), {"actual_mass_value": 10}, format="json"
    )
    assert r.status_code == 200, r.json()
    assert _patch(api, exp, reaction_smiles="CCO>>CC(=O)O").status_code == 200
    products = [c for c in _detail(api, exp)["components"] if c["role"] == "product"]
    assert [(p["id"], p["smiles"]) for p in products] == [(product["id"], "CC(=O)O")]
    assert products[0]["actual_mass_value"] == 10


# --- eye button, order, arrow texts (test_scheme_view) ---------------------------------------------  # noqa: E501


def test_arrow_texts_are_read_like_a_chemist_writes_them():
    parsed = parse_arrow_text("Pd(PPh3)4 (5 mol%); toluene/H2O (4:1)\nreflux, overnight")
    assert parsed.solvents == [("Toluene", "4"), ("Water", "1")]
    assert (parsed.temperature, parsed.duration, parsed.rest) == (
        "reflux",
        "overnight",
        ["Pd(PPh3)4 (5 mol%)"],
    )
    assert parse_arrow_text("1,4-Dioxane, 0 °C to rt, 30 min").solvents == [("1,4-Dioxane", None)]
    assert parse_arrow_text("0 °C to rt, 30 min").temperature == "0 °C to rt"
    assert parse_arrow_text("N,N-Dimethylformamide; -78 °C").solvents == [("DMF", None)]
    assert solvent_name("dichloromethane") == "DCM" and solvent_name("Pd/C") is None
    assert solvent_of_structure("O1CCCC1") == "THF" and solvent_of_structure("CCN") is None
    assert solvent_smiles("Tetrahydrofuran") == "C1CCOC1" and solvent_smiles("Ligand") is None


def test_the_eye_of_a_row_is_saved_for_reactants_solvents_and_conditions(api, exp):
    row = _add(api, exp, name="Pd(PPh3)4", role="catalyst")
    assert (row["scheme_display"], row["scheme_place"]) == (None, None)
    url = _url(exp, f"components/{row['id']}/")
    r = api.patch(url, {"scheme_display": "text", "scheme_place": "below"}, format="json")
    assert (r.json()["scheme_display"], r.json()["scheme_place"]) == ("text", "below")
    assert api.patch(url, {"scheme_place": "left"}, format="json").status_code == 400
    back = api.patch(url, {"scheme_display": None, "scheme_place": None}, format="json").json()
    assert (back["scheme_display"], back["scheme_place"]) == (None, None)
    solvent = api.post(_url(exp, "solvents/"), {"name": "THF"}, format="json").json()
    assert solvent["smiles"] == "C1CCOC1"
    r = api.patch(
        _url(exp, f"solvents/{solvent['id']}/"),
        {"scheme_display": "structure", "scheme_place": "above"},
        format="json",
    )
    assert (r.json()["scheme_display"], r.json()["scheme_place"]) == ("structure", "above")
    cond = api.post(_url(exp, "conditions/"), {"temperature": "80 °C"}, format="json").json()
    r = api.patch(_url(exp, f"conditions/{cond['id']}/"), {"scheme_place": "hidden"}, format="json")
    assert r.json()["scheme_place"] == "hidden"
    copy = api.post(_url(exp, "duplicate/")).json()
    assert copy["solvents"][0]["scheme_place"] == "above"


def test_rows_dragged_by_their_number_keep_the_new_order(api, exp, other):
    a = _add(api, exp, name="A", role="reactant")
    b = _add(api, exp, name="B", role="reactant")
    c = _add(api, exp, name="C", role="reactant", step=2)
    p = _add(api, exp, name="P", role="product", step=2)
    assert (
        api.patch(_url(exp, f"components/{c['id']}/"), {"step": 1}, format="json").status_code
        == 200
    )
    r = api.put(
        _url(exp, "components/order/"), {"ids": [c["id"], b["id"], a["id"], p["id"]]}, format="json"
    )
    assert r.status_code == 200, r.json()
    assert [(x["name"], x["step"]) for x in r.json()["components"]] == [
        ("C", 1),
        ("B", 1),
        ("A", 1),
        ("P", 2),
    ]
    _add(api, exp, name="D", role="reactant")
    assert [x["name"] for x in _detail(api, exp)["components"]] == ["C", "B", "A", "D", "P"]
    assert (
        api.put(_url(exp, "components/order/"), {"ids": [p["id"] + "x"]}, format="json").status_code
        == 404
    )
    assert api.put(_url(exp, "components/order/"), {"ids": []}, format="json").status_code == 400
    api.force_authenticate(other)
    r = api.put(_url(exp, "components/order/"), {"ids": [a["id"]]}, format="json")
    assert r.status_code in (403, 404)


def test_a_drawn_solvent_goes_into_the_solvents_another_agent_is_a_catalyst(api, exp):
    r = _patch(
        api, exp, reaction_smiles="Brc1ccccc1.OB(O)c1ccccc1>C1CCOC1.[Pd]>c1ccc(-c2ccccc2)cc1"
    )
    assert r.status_code == 200, r.json()
    body = r.json()
    assert [(c["role"], c["smiles"]) for c in body["components"]] == [
        ("reactant", "Brc1ccccc1"),
        ("reactant", "OB(O)c1ccccc1"),
        ("catalyst", "[Pd]"),
        ("product", "c1ccc(-c2ccccc2)cc1"),
    ]
    assert [(s["name"], s["step"], s["smiles"]) for s in body["solvents"]] == [
        ("THF", 1, "C1CCOC1")
    ]
    again = _patch(api, exp, reaction_smiles="Brc1ccccc1>C1CCOC1>c1ccccc1").json()
    assert [s["name"] for s in again["solvents"]] == ["THF"]


def test_solvents_temperature_and_time_typed_at_the_arrow_go_into_the_tables(api, exp):
    api.post(_url(exp, "solvents/"), {"name": "Dichloromethane"}, format="json")
    r = _patch(
        api,
        exp,
        reaction_smiles="CCO>>CC=O",
        scheme_above_text="PCC",
        scheme_below_text="DCM/MeCN (1:1), rt, 2 h",
    )
    assert r.status_code == 200, r.json()
    body = r.json()
    assert (body["scheme_above_text"], body["scheme_below_text"]) == (
        "PCC",
        "DCM/MeCN (1:1), rt, 2 h",
    )
    assert [(s["name"], s["ratio"]) for s in body["solvents"]] == [
        ("Dichloromethane", None),
        ("MeCN", "1"),
    ]
    assert [(c["temperature"], c["duration"]) for c in body["conditions"]] == [("rt", "2 h")]
    again = _patch(api, exp, scheme_below_text="DCM/MeCN (1:1), rt, 2 h").json()
    assert len(again["solvents"]) == 2 and len(again["conditions"]) == 1
    hot = _patch(api, exp, scheme_below_text="80 °C").json()
    assert [(c["temperature"], c["duration"]) for c in hot["conditions"]] == [
        ("rt", "2 h"),
        ("80 °C", None),
    ]
    assert hot["scheme_board_texts"] == ["PCC", "80 °C, Dichloromethane, MeCN (1), rt, 2 h"]


def test_a_structure_given_later_enters_the_scheme(api, exp):
    row = _add(api, exp, name="Ethanol", role="reactant")
    assert _detail(api, exp)["reaction_smiles"] is None
    r = api.patch(_url(exp, f"components/{row['id']}/"), {"smiles": "CCO"}, format="json")
    assert r.status_code == 200
    assert _detail(api, exp)["reaction_smiles"] == "CCO>>"


def test_rows_go_with_their_molecule_unless_never_drawn(api, exp):
    first = _patch(api, exp, reaction_smiles="CC.c1ccccc1>>CC=O").json()
    benzene = next(c for c in first["components"] if c["smiles"] == "c1ccccc1")
    r = api.patch(_url(exp, f"components/{benzene['id']}/"), {"equivalents": 2}, format="json")
    assert r.status_code == 200
    _add(api, exp, name="Ice", role="reactant")
    second = _patch(api, exp, reaction_smiles="CCO>>CC=O").json()
    assert sorted(c["smiles"] or c["name"] for c in second["components"]) == [
        "CC=O",
        "CCO",
        "Ice",
    ]


def test_molecules_drawn_before_the_arrow_are_reactants_then_take_their_side(api, exp):
    first = _patch(api, exp, reaction_smiles="CCO.CN(C)c1ccncc1>>").json()
    ids = {c["smiles"]: c["id"] for c in first["components"]}
    second = _patch(api, exp, reaction_smiles="CCO>CN(C)c1ccncc1>CCOC(C)=O").json()
    roles = {c["smiles"]: (c["role"], c["id"]) for c in second["components"]}
    assert roles["CN(C)c1ccncc1"] == ("catalyst", ids["CN(C)c1ccncc1"])
    assert roles["CCO"] == ("reactant", ids["CCO"])
    assert roles["CCOC(C)=O"][0] == "product"


def test_a_row_changed_by_hand_keeps_its_role_when_the_arrow_comes(api, exp):
    first = _patch(api, exp, reaction_smiles="CCO.CC=O>>").json()
    aldehyde = next(c for c in first["components"] if c["smiles"] == "CC=O")
    api.patch(_url(exp, f"components/{aldehyde['id']}/"), {"equivalents": 1.5}, format="json")
    second = _patch(api, exp, reaction_smiles="CCO>>CC=O").json()
    assert ("CC=O", "reactant") in [(c["smiles"], c["role"]) for c in second["components"]]


def test_the_eye_takes_the_molecule_out_and_puts_it_back(api, exp):
    _add(api, exp, name="Ethanol", smiles="CCO", role="reactant")
    row = _add(api, exp, name="Pyridine", smiles="c1ccncc1", role="reactant")
    assert "c1ccncc1" in _detail(api, exp)["reaction_smiles"].split(">")[0]
    url = _url(exp, f"components/{row['id']}/")
    assert api.patch(url, {"scheme_display": "text"}, format="json").status_code == 200
    d = _detail(api, exp)
    assert "c1ccncc1" not in d["reaction_smiles"]
    assert any(c["id"] == row["id"] for c in d["components"])
    r = api.patch(url, {"scheme_display": "structure", "scheme_place": "above"}, format="json")
    assert r.status_code == 200
    parts = _detail(api, exp)["reaction_smiles"].split(">")
    assert "c1ccncc1" in parts[1] and "c1ccncc1" not in parts[0]


def test_catalyst_label_and_internal_standard(api, exp):
    row = _add(api, exp, name="Pd(PPh3)4", role="reactant")
    assert (row["scheme_label"], row["is_internal_standard"]) == (None, False)
    url = _url(exp, f"components/{row['id']}/")
    body = {
        "role": "catalyst",
        "scheme_place": "above",
        "scheme_display": "text",
        "scheme_label": "  Pd cat. (5 mol%) ",
    }
    assert api.patch(url, body, format="json").json()["scheme_label"] == "Pd cat. (5 mol%)"
    assert api.patch(url, {"scheme_label": ""}, format="json").json()["scheme_label"] is None
    assert api.patch(url, {"is_internal_standard": True}, format="json").status_code == 400
    std = _add(api, exp, name="Mesitylene", smiles="Cc1cc(C)cc(C)c1", role="reactant")
    r = api.patch(
        _url(exp, f"components/{std['id']}/"),
        {"is_internal_standard": True, "scheme_place": "hidden"},
        format="json",
    )
    assert (r.json()["is_internal_standard"], r.json()["scheme_place"]) == (True, "hidden")
    assert "Cc1cc(C)cc(C)c1" not in (_detail(api, exp)["reaction_smiles"] or "")
    r = api.patch(
        _url(exp, f"components/{std['id']}/"), {"is_internal_standard": None}, format="json"
    )
    assert r.status_code == 400


def test_deleting_a_row_takes_its_molecule_out_of_the_scheme(api, exp):
    _add(api, exp, name="Ethanol", smiles="CCO", role="reactant")
    acid = _add(api, exp, name="Acetic acid", smiles="CC(=O)O", role="reactant")
    assert api.delete(_url(exp, f"components/{acid['id']}/")).status_code == 204
    assert _detail(api, exp)["reaction_smiles"] == "CCO>>"
    assert api.delete(_url(exp, f"components/{acid['id']}/")).status_code == 404


def test_reaction_check_compares_an_unsaved_drawing(api, exp):
    _add(api, exp, name="Ethanol", smiles="CCO", role="reactant")
    _add(api, exp, name="Ice", role="reactant")
    r = api.post(
        "/api/eln/reaction-check/",
        {"reaction_smiles": "CCO>>CC=O", "experiment_id": exp["id"]},
        format="json",
    )
    assert r.status_code == 200, r.json()
    body = r.json()
    assert [m["status"] for m in body["molecules"]] == ["in_scheme", "missing_in_stoichiometry"]
    assert [row["status"] for row in body["rows"]] == ["in_scheme", "missing_in_scheme"]
    assert body["rows"][1]["no_structure"] is True
    assert body["atom_economy"] == pytest.approx(95.6)
    bad = {"reaction_smiles": "CCO", "experiment_id": exp["id"]}
    assert api.post("/api/eln/reaction-check/", bad, format="json").status_code == 400


# --- inline stoichiometry (test_inline_stoichiometry) ----------------------------------------------  # noqa: E501


@pytest.fixture
def stoich(api, anna):
    return _new(
        api,
        title="Inline",
        components=[
            {
                "role": "reactant",
                "name": "Aniline",
                "is_substrate": True,
                "molecular_weight": 93.13,
                "mmol_value": 5.0,
                "equivalents": 1.0,
            },
            {
                "role": "reactant",
                "name": "Acetic anhydride",
                "molecular_weight": 102.09,
                "mmol_value": 6.0,
                "equivalents": 1.2,
            },
            {"role": "product", "name": "Acetanilide", "molecular_weight": 135.17},
        ],
    )


def _rows(e):
    return {c["name"]: c for c in e["components"]}


def test_patch_density_and_units_a_unit_chosen_stays(api, stoich):
    row = _rows(stoich)["Acetic anhydride"]
    url = _url(stoich, f"components/{row['id']}/")
    body = {
        "density": 1.08,
        "mass_value": 0.6125,
        "mass_unit": "g",
        "volume_value": 567.1,
        "volume_unit": "µL",
    }
    d = api.patch(url, body, format="json").json()
    assert d["density"] == 1.08
    assert (d["mass_value"], d["mass_unit"]) == (0.6125, "g")
    assert (d["volume_value"], d["volume_unit"]) == (567.1, "µL")
    assert d["mass_mg"] == pytest.approx(612.5) and d["volume_ml"] == pytest.approx(0.5671)
    # the unit alone changes the unit of the same number, as abspace stores (value, unit)
    d = api.patch(url, {"mass_unit": "mg"}, format="json").json()
    assert (d["mass_value"], d["mass_unit"]) == (0.6125, "mg")
    assert api.patch(url, {"mass_unit": "stone"}, format="json").status_code == 400


def test_patch_product_actual_mass_unit_and_yield(api, stoich):
    row = _rows(stoich)["Acetanilide"]
    r = api.patch(
        _url(stoich, f"components/{row['id']}/"),
        {"actual_mass_value": 0.55, "actual_mass_unit": "g", "yield_percent": 81.456},
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert (r.json()["actual_mass_value"], r.json()["actual_mass_unit"]) == (0.55, "g")
    assert r.json()["yield_percent"] == 81.46


@pytest.mark.parametrize("field", ["mmol_value", "density", "mass_value", "yield_percent"])
def test_patch_non_numeric_is_400(api, stoich, field):
    row = _rows(stoich)["Aniline"]
    r = api.patch(_url(stoich, f"components/{row['id']}/"), {field: "lots"}, format="json")
    assert r.status_code == 400


def test_linked_compound_density_in_detail(api, stoich, compound):
    c = compound("Acetic anhydride", "CC(=O)OC(C)=O", density=1.08)
    row = _rows(stoich)["Acetic anhydride"]
    r = api.put(
        _url(stoich, f"components/{row['id']}/inventory-link/"),
        {"compound_id": str(c.id)},
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert r.json()["compound"]["density"] == 1.08 and r.json()["density"] is None
    assert r.json()["link_rule"] == "manual"


def test_batch_updates_rows_together_all_or_nothing(api, stoich):
    rows = _rows(stoich)
    url = _url(stoich, "components/batch/")
    r = api.patch(
        url,
        [
            {"component_id": rows["Aniline"]["id"], "mmol_value": 4.0},
            {"component_id": rows["Acetic anhydride"]["id"], "equivalents": 1.5},
        ],
        format="json",
    )
    assert r.status_code == 200, r.json()
    out = {c["name"]: c for c in r.json()}
    assert out["Aniline"]["mmol_value"] == 4.0 and out["Aniline"]["equivalents"] == 1.0
    assert out["Acetic anhydride"]["equivalents"] == 1.5
    assert out["Acetic anhydride"]["mmol_value"] == 6.0
    missing = "00000000-0000-0000-0000-000000000000"
    r = api.patch(
        url,
        [
            {"component_id": rows["Acetic anhydride"]["id"], "equivalents": 2.0},
            {"component_id": missing, "equivalents": 1.0},
        ],
        format="json",
    )
    assert r.status_code == 404
    assert _rows(_detail(api, stoich))["Acetic anhydride"]["equivalents"] == 1.5
    dup = [{"component_id": rows["Aniline"]["id"], "mmol_value": v} for v in (1, 2)]
    assert api.patch(url, dup, format="json").status_code == 400
    bad = [{"component_id": rows["Aniline"]["id"], "equivalents": "one"}]
    assert api.patch(url, bad, format="json").status_code == 400
    neg = [
        {"component_id": rows["Acetic anhydride"]["id"], "mass_value": 5.0},
        {"component_id": rows["Aniline"]["id"], "volume_value": -1},
    ]
    assert api.patch(url, neg, format="json").status_code == 400
    assert _rows(_detail(api, stoich))["Acetic anhydride"]["mass_value"] is None
    assert api.patch(url, [], format="json").json() == []


def test_batch_amounts_stay_in_the_rows_units(api, stoich):
    rows = _rows(stoich)
    r = api.patch(
        _url(stoich, "components/batch/"),
        [
            {
                "component_id": rows["Acetic anhydride"]["id"],
                "mmol_value": 7.5,
                "mass_value": 765.675,
                "volume_value": 0.709,
            },
            {
                "component_id": rows["Acetanilide"]["id"],
                "mmol_value": 5.0,
                "mass_value": 675.85,
                "yield_percent": 80.0,
            },
        ],
        format="json",
    )
    out = {c["name"]: c for c in r.json()}
    a = out["Acetic anhydride"]
    assert (a["mmol_value"], a["mass_value"], a["volume_value"], a["mass_unit"]) == (
        7.5,
        765.675,
        0.709,
        "mg",
    )
    assert (out["Acetanilide"]["mass_value"], out["Acetanilide"]["yield_percent"]) == (675.85, 80.0)


def test_batch_needs_the_author(api, stoich, other):
    api.force_authenticate(other)
    row = _rows(stoich)["Aniline"]["id"]
    r = api.patch(
        _url(stoich, "components/batch/"), [{"component_id": row, "equivalents": 2}], format="json"
    )
    assert r.status_code in (403, 404)


@pytest.fixture
def two_steps(api, anna):
    return _new(
        api,
        title="Two steps",
        components=[
            {"role": "reactant", "name": "A1", "is_substrate": True, "step": 1},
            {"role": "reactant", "name": "A2", "step": 1},
            {"role": "reactant", "name": "B1", "is_substrate": True, "step": 2},
            {"role": "reactant", "name": "B2", "step": 2},
        ],
    )


def _limiting(api, e, names=("A1", "A2", "B1", "B2")):
    now = _rows(_detail(api, e))
    return [now[n]["is_substrate"] for n in names]


def test_one_limiting_per_step(api, two_steps):
    rows = _rows(two_steps)
    url = _url(two_steps, f"components/{rows['A2']['id']}/")
    assert api.patch(url, {"is_substrate": True}, format="json").status_code == 200
    assert _limiting(api, two_steps) == [False, True, True, False]
    url = _url(two_steps, f"components/{rows['A2']['id']}/")
    assert api.patch(url, {"step": 2}, format="json").status_code == 200
    assert _limiting(api, two_steps) == [False, True, False, False]


def test_adding_a_limiting_row_clears_the_one_of_its_step_only(api, two_steps):
    body = {"role": "reactant", "name": "A3", "is_substrate": True, "step": 1}
    assert api.post(_url(two_steps, "components/"), body, format="json").status_code == 201
    assert _limiting(api, two_steps, ("A1", "A2", "A3", "B1")) == [False, False, True, True]


def test_batch_limiting_per_step(api, two_steps):
    rows = _rows(two_steps)
    url = _url(two_steps, "components/batch/")
    r = api.patch(
        url,
        [
            {"component_id": rows["A2"]["id"], "is_substrate": True, "equivalents": 1},
            {"component_id": rows["A1"]["id"], "is_substrate": False, "equivalents": 0.5},
        ],
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert _limiting(api, two_steps) == [False, True, True, False]
    r = api.patch(url, [{"component_id": rows["B2"]["id"], "is_substrate": True}], format="json")
    assert _limiting(api, two_steps) == [False, True, False, True]
    both = [{"component_id": rows[n]["id"], "is_substrate": True} for n in ("A1", "A2")]
    assert api.patch(url, both, format="json").status_code == 400


def test_creating_an_experiment_with_two_limiting_rows_in_one_step(api, anna):
    rows = [
        {"role": "reactant", "name": "A", "is_substrate": True},
        {"role": "reactant", "name": "B", "is_substrate": True},
    ]
    assert api.post(E, {"title": "x", "components": rows}, format="json").status_code == 400
    rows[1]["step"] = 2
    r = api.post(E, {"title": "x", "components": rows}, format="json")
    assert r.status_code == 201, r.json()
    assert [c["is_substrate"] for c in r.json()["components"]] == [True, True]


def test_one_limiting_reactant_of_the_whole_reaction(api, stoich):
    rows = _rows(stoich)
    url = _url(stoich, "components/")
    r = api.patch(f"{url}{rows['Aniline']['id']}/", {"is_overall_limiting": True}, format="json")
    assert r.status_code == 200 and r.json()["is_overall_limiting"] is True
    r = api.patch(
        f"{url}{rows['Acetic anhydride']['id']}/",
        {"step": 2, "is_overall_limiting": True},
        format="json",
    )
    assert r.status_code == 200
    names = [c["name"] for c in _detail(api, stoich)["components"] if c["is_overall_limiting"]]
    assert names == ["Acetic anhydride"]
    bad = api.patch(
        f"{url}{rows['Acetanilide']['id']}/", {"is_overall_limiting": True}, format="json"
    )
    assert bad.status_code == 400
    null = api.patch(f"{url}{rows['Aniline']['id']}/", {"is_overall_limiting": None}, format="json")
    assert null.status_code == 400


def test_stoichiometry_calculator_needs_no_login(api):
    url = "/api/eln/stoichiometry/calculate/"
    body = {"limiting_mmol": 2, "target_mw": 150, "equivalents": 1.5, "density": 1.2}
    assert api.post(url, body, format="json").json() == {
        "mmol": 3.0,
        "mass_mg": 450.0,
        "volume_uL": 375.0,
        "volume_mL": 0.375,
    }
    r = api.post(
        url,
        {"limiting_mass_mg": 400, "limiting_mw": 100, "target_mw": 64.06, "molarity": 1.6},
        format="json",
    ).json()
    assert (r["mmol"], r["volume_mL"]) == (4.0, 2.5)
    half = api.post(
        url, {"limiting_mmol": 1, "target_mw": 100, "purity_percent": 50}, format="json"
    )
    assert half.json()["mass_mg"] == 200.0 and half.json()["volume_mL"] is None
    both = {"limiting_mmol": 1, "limiting_mass_mg": 1, "limiting_mw": 1, "target_mw": 1}
    assert api.post(url, both, format="json").status_code == 400
    assert api.post(url, {"limiting_mass_mg": 1, "target_mw": 1}, format="json").status_code == 400


# --- solvents and conditions (test_solvents_conditions) --------------------------------------------  # noqa: E501


@pytest.fixture
def bench(api, anna):
    return _new(
        api,
        title="Buchwald",
        solvents=[
            {"name": "Toluene", "volume_text": "65.7 mL", "volume_value": 65.7, "volume_unit": "mL"}
        ],
        conditions=[{"temperature": "r.t.", "duration": "2 h"}],
    )


@pytest.fixture
def toluene(compound, group):
    from apps.inventory.models import Container

    c = compound(
        "Toluene anhydrous",
        "Cc1ccccc1",
        ghs_pictograms=["GHS02"],
        h_statements=["H225"],
        signal_word="danger",
    )
    bottle = Container.objects.create(
        compound=c, group=group, barcode="SYN-010", amount=1, unit="L", label_code="C07-375"
    )
    return c, bottle


def test_solvent_rows_are_added_changed_and_removed(api, bench):
    url = _url(bench, "solvents/")
    r = api.post(url, {"name": "  THF  ", "volume_value": 5}, format="json")
    assert r.status_code == 201, r.json()
    thf = r.json()
    assert (thf["name"], thf["volume_value"], thf["volume_unit"], thf["step"]) == (
        "THF",
        5.0,
        "mL",
        1,
    )
    r = api.patch(
        f"{url}{thf['id']}/",
        {"ratio": "1:1", "concentration": "0.5 M", "volume_unit": "µL"},
        format="json",
    )
    assert (r.json()["ratio"], r.json()["concentration"], r.json()["volume_unit"]) == (
        "1:1",
        "0.5 M",
        "µL",
    )
    assert api.delete(f"{url}{thf['id']}/").status_code == 204
    assert api.delete(f"{url}{thf['id']}/").status_code == 404
    assert [s["name"] for s in _detail(api, bench)["solvents"]] == ["Toluene"]


def test_a_new_volume_replaces_the_imported_text(api, bench):
    url = _url(bench, f"solvents/{bench['solvents'][0]['id']}/")
    assert api.patch(url, {"volume_value": 65.7}, format="json").json()["volume_text"] == "65.7 mL"
    r = api.patch(url, {"volume_value": 70}, format="json").json()
    assert (r["volume_text"], r["volume_value"]) == (None, 70.0)


def test_solvent_linked_to_an_inventory_bottle(api, bench, toluene):
    c, bottle = toluene
    url = _url(bench, f"solvents/{bench['solvents'][0]['id']}/inventory-link/")
    r = api.put(url, {"container_id": str(bottle.id)}, format="json")
    assert r.status_code == 200, r.json()
    s = r.json()
    assert (s["compound_id"], s["container_id"]) == (str(c.id), str(bottle.id))
    assert (s["compound"]["internal_code"], s["compound"]["ghs_pictograms"]) == (
        "C07-375",
        ["GHS02"],
    )
    assert (s["container"]["barcode"], s["container"]["quantity"]) == ("SYN-010", "1 L")
    missing = "00000000-0000-0000-0000-000000000000"
    assert api.put(url, {"container_id": missing}, format="json").status_code == 400
    r = api.put(url, {}, format="json").json()
    assert (r["compound_id"], r["container_id"], r["compound"]) == (None, None, None)


def test_condition_rows_with_event_and_info(api, bench):
    url = _url(bench, "conditions/")
    r = api.post(url, {"event": "addition", "temperature": "-20 °C"}, format="json")
    assert r.status_code == 201, r.json()
    row = r.json()
    assert (row["event"], row["temperature"], row["info"], row["step"]) == (
        "addition",
        "-20 °C",
        None,
        1,
    )
    r = api.patch(f"{url}{row['id']}/", {"duration": "15 min", "info": "dropwise"}, format="json")
    assert (r.json()["duration"], r.json()["info"]) == ("15 min", "dropwise")
    empty = api.post(url, {}, format="json").json()
    assert api.patch(f"{url}{row['id']}/", {"info": None}, format="json").json()["info"] is None
    assert [c["event"] for c in _detail(api, bench)["conditions"]] == [None, "addition", None]
    assert api.delete(f"{url}{empty['id']}/").status_code == 204


@pytest.mark.parametrize(
    "path, payload",
    [
        ("solvents", {"name": "   "}),
        ("solvents", {"name": "THF", "step": 0}),
        ("solvents", {"name": "THF", "volume_value": -1}),
        ("solvents", {"name": "x" * 201}),
        ("solvents", {"name": "THF", "concentration_unit": "mol/L"}),
        ("solvents", {"name": "THF", "screening": "a"}),
        ("solvents", {"name": "THF", "screening": "ABC"}),
        ("conditions", {"event": "x" * 101}),
        ("conditions", {"step": 0}),
        ("conditions", {"screening": "1"}),
    ],
)
def test_invalid_new_rows(api, bench, path, payload):
    assert api.post(_url(bench, f"{path}/"), payload, format="json").status_code == 400


def test_signed_experiment_locks_solvents_and_conditions(api, bench):
    s, c = bench["solvents"][0], bench["conditions"][0]
    _sign(api, bench)
    assert api.post(_url(bench, "solvents/"), {"name": "THF"}, format="json").status_code == 409
    assert (
        api.patch(_url(bench, f"solvents/{s['id']}/"), {"ratio": "1"}, format="json").status_code
        == 409
    )
    assert api.delete(_url(bench, f"conditions/{c['id']}/")).status_code == 409


def test_rows_belong_to_their_experiment_and_author(api, bench, other):
    second = _new(api, title="Other")
    s = bench["solvents"][0]
    assert (
        api.patch(_url(second, f"solvents/{s['id']}/"), {"ratio": "1"}, format="json").status_code
        == 404
    )
    api.force_authenticate(other)
    assert api.post(_url(bench, "conditions/"), {}, format="json").status_code in (403, 404)


def test_copies_and_templates_keep_solvents_conditions_and_links(api, bench, toluene):
    c, bottle = toluene
    s, cond = bench["solvents"][0], bench["conditions"][0]
    api.put(
        _url(bench, f"solvents/{s['id']}/inventory-link/"),
        {"container_id": str(bottle.id)},
        format="json",
    )
    api.patch(
        _url(bench, f"conditions/{cond['id']}/"),
        {"event": "stirring", "info": "under N2", "screening": "A"},
        format="json",
    )
    copy = api.post(_url(bench, "duplicate/")).json()
    assert [(x["compound_id"], x["container_id"], x["volume_text"]) for x in copy["solvents"]] == [
        (str(c.id), str(bottle.id), "65.7 mL")
    ]
    assert [(x["event"], x["info"], x["screening"]) for x in copy["conditions"]] == [
        ("stirring", "under N2", "A")
    ]
    tpl = api.post(_url(bench, "template/"), {"name": "Buchwald standard"}, format="json").json()
    new = api.post(f"/api/experiment-templates/{tpl['id']}/experiments/").json()
    assert [(x["compound_id"], x["container_id"]) for x in new["solvents"]] == [
        (str(c.id), str(bottle.id))
    ]
    assert [x["event"] for x in new["conditions"]] == ["stirring"]
    bottle.delete()
    new = api.post(f"/api/experiment-templates/{tpl['id']}/experiments/").json()
    assert [(x["compound_id"], x["container_id"]) for x in new["solvents"]] == [(str(c.id), None)]
    as_screening = api.post(_url(bench, "duplicate-as-screening/")).json()
    assert as_screening["solvents"] == [] and as_screening["conditions"] == []


def test_concentration_as_a_number_with_its_unit(api, bench):
    url = _url(bench, "solvents/")
    r = api.post(
        url,
        {"name": "THF", "volume_value": 10, "concentration_value": 0.05, "concentration_unit": "M"},
        format="json",
    )
    thf = r.json()
    assert (thf["concentration_value"], thf["concentration_unit"], thf["concentration"]) == (
        0.05,
        "M",
        None,
    )
    r = api.patch(
        f"{url}{thf['id']}/",
        {"concentration_value": 100, "concentration_unit": "mM"},
        format="json",
    )
    assert (r.json()["concentration_value"], r.json()["concentration_unit"]) == (100.0, "mM")
    r = api.patch(f"{url}{thf['id']}/", {"concentration_value": None}, format="json")
    assert r.json()["concentration_value"] is None


# --- products of other experiments (test_component_search) -----------------------------------------  # noqa: E501


@pytest.fixture
def made(api, anna):
    first = _new(api, title="Bromoanisole")
    product = _add(
        api,
        first,
        role="product",
        name="4-Bromoanisole",
        smiles="COc1ccc(Br)cc1",
        molecular_weight=187.04,
        mass_value=374.08,
        actual_mass_value=320.0,
        yield_percent=85.5,
    )
    second = _new(api, title="Coupling")
    return first, second, product


def test_product_row_values_and_invalid_smiles(api, made):
    first, _, product = made
    assert (product["mass_value"], product["actual_mass_value"], product["yield_percent"]) == (
        374.08,
        320.0,
        85.5,
    )
    bad = api.post(_url(first, "components/"), {"name": "Wrong", "smiles": "C1CC"}, format="json")
    assert bad.status_code == 400 and "Invalid SMILES" in str(bad.json())
    ok = api.post(
        _url(first, "components/"), {"name": "No structure", "smiles": "  "}, format="json"
    )
    assert ok.status_code == 201 and ok.json()["smiles"] is None


def test_product_search_excludes_the_current_experiment(api, made):
    first, second, product = made
    hits = api.get(
        "/api/eln/products/", {"q": "bromoan", "exclude_experiment": second["id"]}
    ).json()
    assert [(h["component_id"], h["experiment_id"]) for h in hits] == [(product["id"], first["id"])]
    assert len(api.get("/api/eln/products/", {"q": hits[0]["experiment_code"]}).json()) == 1
    assert (
        api.get("/api/eln/products/", {"q": "COc1ccc(Br)cc1"}).json()[0]["name"] == "4-Bromoanisole"
    )
    assert (
        api.get("/api/eln/products/", {"q": "bromoan", "exclude_experiment": first["id"]}).json()
        == []
    )


def test_reagent_from_another_experiments_product(api, made):
    first, second, product = made
    body = {
        "name": "4-Bromoanisole",
        "smiles": "COc1ccc(Br)cc1",
        "source_component_id": product["id"],
    }
    r = api.post(_url(second, "components/"), body, format="json")
    assert r.status_code == 201, r.json()
    assert r.json()["link_rule"] == "manual" and r.json()["source"]["experiment_id"] == first["id"]
    bad = api.post(
        _url(second, "components/"),
        {"name": "X", "source_component_id": r.json()["id"]},
        format="json",
    )
    assert bad.status_code == 400 and "is not the product of an experiment" in str(bad.json())
    used = _detail(api, first)["components"][0]["used_in"]
    assert [u["experiment_id"] for u in used] == [second["id"]]


@pytest.fixture
def used_product(api, made):
    first, second, product = made
    reagent = _add(api, second, name="4-Bromoanisole", source_component_id=product["id"])
    return first, second, product, reagent, _detail(api, second)["code"]


def test_used_product_is_not_deleted_until_unlinked(api, used_product):
    first, second, product, reagent, code = used_product
    url = _url(first, f"components/{product['id']}/")
    r = api.delete(url)
    assert r.status_code == 409
    assert (
        r.json()["detail"] == f"Product used as a reactant in {code}: unlink it before deleting it"
    )
    api.put(_url(second, f"components/{reagent['id']}/inventory-link/"), {}, format="json")
    unlinked = _detail(api, second)["components"][0]
    assert (unlinked["source"], unlinked["link_rule"]) == (None, "manual")
    assert api.delete(url).status_code == 204


def test_used_product_keeps_its_role_and_identity(api, used_product):
    first, _, product, _, code = used_product
    url = _url(first, f"components/{product['id']}/")
    r = api.patch(url, {"role": "reactant"}, format="json")
    assert r.status_code == 409
    assert (
        r.json()["detail"]
        == f"Product used as a reactant in {code}: unlink it before changing its role"
    )
    r = api.patch(url, {"name": "Other name"}, format="json")
    assert r.json()["detail"].endswith("unlink it before changing its name or structure")
    assert api.patch(url, {"role": "product", "equivalents": 1}, format="json").status_code == 200


def test_used_products_block_trash_and_delete(api, used_product, make_user):
    first, second, product, _, code = used_product
    admin = make_user("admin@example.org", is_staff=True)
    api.force_authenticate(admin)
    r = api.post(_url(first, "trash/"))
    assert r.status_code == 409
    assert r.json()["detail"] == (
        f"Products of {first['code']} used as reactants in {code}: unlink them before moving it "
        "to the trash"
    )


def test_take_a_container(api, anna, other, toluene, member_of):
    _, bottle = toluene
    url = f"/api/containers/{bottle.id}/take/"
    r = api.post(url)
    assert r.status_code == 200, r.json()
    assert r.json()["status"] == "in_use"
    assert api.post(url).status_code == 200  # already mine
    api.force_authenticate(other)
    assert api.post(url).status_code == 409


def test_resolve_a_name_from_the_inventory_only_by_default(api, anna, compound, settings):
    compound("Aniline", "Nc1ccccc1", cas="62-53-3")
    r = api.get("/api/eln/resolve/", {"q": "aniline"})
    assert r.json() == {"smiles": "Nc1ccccc1", "name": "Aniline", "source": "inventory"}
    assert api.get("/api/eln/resolve/", {"q": "62-53-3"}).json()["source"] == "inventory"
    assert not settings.CHEMTLAB["ALLOW_EXTERNAL_LOOKUPS"]
    assert api.get("/api/eln/resolve/", {"q": "unobtainium"}).status_code == 404


def test_invalid_id_filters_are_400_not_500(api, exp):
    for url, param in (
        ("/api/notebooks/", "group_id"),
        ("/api/notebooks/", "group"),
        (E, "group_id"),
        (E, "group"),
        (E, "compound"),
        ("/api/eln/experiment-groups/", "group_id"),
    ):
        r = api.get(url, {param: "not-an-id"})
        assert r.status_code == 400, (url, param, r.status_code)
        assert param in r.json()["detail"]
    assert api.get("/api/notebooks/", {"group_id": exp["group"]}).status_code == 200
