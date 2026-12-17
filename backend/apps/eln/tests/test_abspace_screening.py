"""Screenings in the lab book and the automatic reagent linker (ported from abspace
tests/backend/eln/test_screening.py and test_reagent_links.py). abspace 422 = 400 here."""

import io
import zipfile
from decimal import Decimal
from xml.dom import minidom

import pytest

from apps.eln import reagent_links, screening
from apps.eln.models import Experiment, Notebook, ReactionComponent, ScreeningVariant
from apps.eln.reagent_links import CompoundIndex, code_tokens, formula_key, normalized_key

pytestmark = pytest.mark.django_db
E = "/api/experiments/"


@pytest.fixture
def anna(api, make_user, member_of):
    u = make_user("anna.rossi@example.org", first_name="Anna", last_name="Rossi")
    member_of(u, "phd")
    api.force_authenticate(u)
    return u


@pytest.fixture
def scr(api, anna):
    r = api.post("/api/eln/screenings/")
    assert r.status_code == 201, r.json()
    return r.json()


def _v(exp, vid=None):
    return f"{E}{exp['id']}/variants/" + (f"{vid}/" if vid else "")


def test_letters_and_increments():
    assert screening.next_variant_letter([]) == "A"
    assert screening.next_variant_letter(["A", "B"]) == "C"
    assert screening.next_variant_letter(["Z"]) == "AA"
    assert screening.next_variant_letter(["AZ", "B"]) == "BA"
    assert screening.increment_value("60 °C", "5") == "65 °C"
    assert screening.increment_value("0.5 h", "0.25") == "0.75 h"
    assert screening.increment_value("rt", "5") == "rt"
    assert screening.increment_value("1,5", "1") == "2.5"
    assert screening.increment_value("60", None) == "60"


def test_a_new_screening_has_its_columns_and_variant_a(scr):
    assert scr["kind"] == "screening" and scr["status"] == "draft"
    assert scr["screening_columns"] == ["Solvent", "Temperature (°C)", "Time"]
    assert [(v["letter"], v["code"]) for v in scr["variants"]] == [("A", scr["code"] + "A")]


def test_variants_are_added_edited_and_removed(api, scr):
    a = scr["variants"][0]
    r = api.patch(
        _v(scr, a["id"]),
        {
            "parameters": {"Solvent": " THF ", "Time": "2 h"},
            "yield_percent": 61,
            "result": "92:8 er",
        },
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert r.json()["parameters"] == {"Solvent": "THF", "Time": "2 h"}
    assert (r.json()["yield_percent"], r.json()["result"]) == (61, "92:8 er")
    b = api.post(_v(scr))
    assert b.status_code == 201, b.json()
    assert (b.json()["letter"], b.json()["code"]) == ("B", scr["code"] + "B")
    assert b.json()["parameters"] == {"Solvent": "THF", "Time": "2 h"}
    assert b.json()["yield_percent"] is None
    r = api.patch(
        _v(scr, b.json()["id"]), {"parameters": {"Solvent": "Toluene", "Time": ""}}, format="json"
    )
    assert r.json()["parameters"] == {"Solvent": "Toluene"}
    assert api.delete(_v(scr, b.json()["id"])).status_code == 204
    assert api.delete(_v(scr, b.json()["id"])).status_code == 404
    assert [v["letter"] for v in api.get(f"{E}{scr['id']}/").json()["variants"]] == ["A"]


def test_columns_result_label_and_increments(api, scr):
    r = api.patch(
        f"{E}{scr['id']}/",
        {
            "screening_columns": ["Ligand", " Base ", "ligand", ""],
            "screening_result_label": "ee (%)",
            "screening_increments": {"Temperature (°C)": "5", " Time ": " ", "x": " 1 "},
        },
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert r.json()["screening_columns"] == ["Ligand", "Base"]
    assert r.json()["screening_result_label"] == "ee (%)"
    assert r.json()["screening_increments"] == {"Temperature (°C)": "5", "x": "1"}
    api.patch(
        _v(scr, scr["variants"][0]["id"]),
        {"parameters": {"Temperature (°C)": "60", "Solvent": "THF"}},
        format="json",
    )
    assert api.post(_v(scr)).json()["parameters"] == {"Temperature (°C)": "65", "Solvent": "THF"}


def test_an_experiment_has_no_variants(api, anna):
    exp = api.post(E, {"title": "Plain"}, format="json").json()
    r = api.post(_v(exp))
    assert r.status_code == 409
    assert (
        r.json()["detail"] == f"{exp['code']} is an experiment, not a screening: it has no variants"
    )
    r = api.get(f"{E}{exp['id']}/screening-export/")
    assert r.status_code == 409 and r.json()["detail"] == f"{exp['code']} is not a screening"


def test_someone_else_cannot_edit_the_variants(api, scr, make_user, member_of):
    bob = make_user("bob@example.org")
    member_of(bob, "phd")
    api.force_authenticate(bob)
    assert api.post(_v(scr)).status_code in (403, 404)


def test_duplicating_a_screening_keeps_its_variants_without_results(api, scr):
    a = scr["variants"][0]
    api.patch(
        _v(scr, a["id"]), {"parameters": {"Solvent": "THF"}, "yield_percent": 50}, format="json"
    )
    api.post(_v(scr))
    copy = api.post(f"{E}{scr['id']}/duplicate/").json()
    assert copy["kind"] == "screening"
    assert [(v["letter"], v["parameters"], v["yield_percent"]) for v in copy["variants"]] == [
        ("A", {"Solvent": "THF"}, None),
        ("B", {"Solvent": "THF"}, None),
    ]


def test_a_reagent_from_the_inventory_with_its_equivalents(api, scr, compound, group):
    from apps.inventory.models import Container

    base = compound("Potassium carbonate", "O=C([O-])[O-].[K+].[K+]")
    Container.objects.create(compound=base, group=group, amount=1, unit="kg", label_code="C08-123")
    r = api.patch(
        f"{E}{scr['id']}/",
        {"screening_reagents": [{"name": "Base", "role": "base"}]},
        format="json",
    )
    assert r.json()["screening_reagents"] == [{"name": "Base", "role": "base"}]
    a = api.patch(
        _v(scr, scr["variants"][0]["id"]),
        {"reagents": {"Base": {"compound_id": str(base.id), "equivalents": 2}}},
        format="json",
    )
    assert a.status_code == 200, a.json()
    cell = a.json()["reagents"]["Base"]
    assert (cell["name"], cell["internal_code"], cell["equivalents"]) == (
        "Potassium carbonate",
        "C08-123",
        2,
    )
    assert cell["molecular_weight"] == pytest.approx(base.mw)
    assert api.post(_v(scr)).json()["reagents"]["Base"]["compound_id"] == str(base.id)
    cleared = api.patch(
        _v(scr, scr["variants"][0]["id"]), {"reagents": {"Base": None}}, format="json"
    )
    assert cleared.json()["reagents"] == {}
    missing = {"reagents": {"Base": {"compound_id": "00000000-0000-0000-0000-000000000000"}}}
    assert api.patch(_v(scr, scr["variants"][0]["id"]), missing, format="json").status_code == 400


def test_results_for_each_product_and_exports(api, scr):
    base = f"{E}{scr['id']}/"
    p1 = api.post(f"{base}components/", {"name": "Mono", "role": "product"}, format="json").json()
    p2 = api.post(f"{base}components/", {"name": "Bis", "role": "product"}, format="json").json()
    url = _v(scr, scr["variants"][0]["id"])
    r = api.patch(
        url,
        {
            "product_results": {
                p1["id"]: {"yield_percent": 40},
                p2["id"]: {"yield_percent": 12, "result": "3:1 dr"},
            }
        },
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert r.json()["product_results"][p2["id"]] == {"yield_percent": 12, "result": "3:1 dr"}
    bad = api.patch(url, {"product_results": {"999999": {"yield_percent": 1}}}, format="json")
    assert bad.status_code == 400
    for fmt, magic in (("xlsx", b"PK"), ("docx", b"PK"), ("pdf", b"%PDF")):
        res = api.get(f"{base}screening-export/", {"format": fmt})
        assert res.status_code == 200, fmt
        assert res.content.startswith(magic)
        assert f"{scr['code']}_screening.{fmt}" in res["Content-Disposition"]
    assert api.get(f"{base}screening-export/", {"format": "csv"}).status_code == 400
    sheet = zipfile.ZipFile(io.BytesIO(api.get(f"{base}screening-export/").content))
    xml = sheet.read("xl/worksheets/sheet1.xml").decode()
    assert "Yield P1 Mono (%)" in xml and "3:1 dr" in xml


def test_chart_as_excel_and_students_cannot_export(api, scr, make_user, member_of):
    url = f"{E}{scr['id']}/screening-chart.xlsx/"
    spec = {
        "title": "Yield vs time",
        "x_label": "Time",
        "y_label": "Yield",
        "kind": "line",
        "x": ["1", "2"],
        "series": [{"label": "Yield (%)", "values": [40, None]}],
    }
    r = api.post(url, spec, format="json")
    assert r.status_code == 200, r.content
    assert r.content.startswith(b"PK")
    assert api.post(url, {**spec, "series": []}, format="json").status_code == 400
    student = make_user("stu@example.org")
    member_of(student, "student")
    api.force_authenticate(student)
    assert api.post(url, spec, format="json").status_code in (403, 404)


def test_cells_outside_the_limits(api, scr, compound):
    odd = compound("Strange base", density=500)
    url = _v(scr, scr["variants"][0]["id"])
    r = api.patch(
        url, {"reagents": {"Base": {"compound_id": str(odd.id), "equivalents": 2}}}, format="json"
    )
    assert r.status_code == 200, r.json()
    cell = r.json()["reagents"]["Base"]
    assert (cell["name"], cell.get("molecular_weight"), cell.get("density")) == (
        "Strange base",
        None,
        None,
    )
    r = api.patch(
        url, {"reagents": {"Base": {"compound_id": str(odd.id), "density": 1.2}}}, format="json"
    )
    assert r.json()["reagents"]["Base"]["density"] == 1.2
    huge = compound("Polymer")
    type(huge).objects.filter(pk=huge.pk).update(smiles="C" * 2001)
    r = api.patch(url, {"reagents": {"Base": {"compound_id": str(huge.id)}}}, format="json")
    assert r.status_code == 400 and "cannot go in the cell" in r.json()["detail"]
    v = ScreeningVariant.objects.get(pk=scr["variants"][0]["id"])
    v.reagents = {
        "Base": {"name": "K2CO3", "molecular_weight": 138.2, "density": 500},
        "Ligand": {"name": "x" * 400},
    }
    v.save()
    reagents = api.get(f"{E}{scr['id']}/").json()["variants"][0]["reagents"]
    assert reagents["Base"] == {"name": "K2CO3", "molecular_weight": 138.2}
    assert reagents["Ligand"] == {}


def test_word_export_with_control_characters_is_a_valid_document():
    data = screening.ScreeningData(
        title="ABS-330  Base\x01",
        info=[("Project", "+cmd")],
        reaction_header=["Role", "Name"],
        reaction_rows=[["Reactant", "=1+1"]],
        variants_header=["Code", "Base\x07"],
        variants_rows=[["ABS-330A", "=SUM(A1:A2)"]],
    )
    doc = zipfile.ZipFile(io.BytesIO(screening.build_docx(data))).read("word/document.xml")
    minidom.parseString(doc)  # noqa: S318
    sheet = zipfile.ZipFile(io.BytesIO(screening.build_xlsx(data))).read("xl/worksheets/sheet1.xml")
    minidom.parseString(sheet)  # noqa: S318
    assert b"<f>" not in sheet and b"=SUM(A1:A2)" in sheet and b"\x01" not in sheet


def test_the_best_conditions_fill_the_product_row_and_the_dashboard(api, scr):
    base = f"{E}{scr['id']}/"
    assert api.patch(base, {"screening_result_label": "ee"}, format="json").status_code == 200
    product = api.post(
        f"{base}components/", {"name": "Product", "role": "product"}, format="json"
    ).json()
    a = scr["variants"][0]
    api.patch(_v(scr, a["id"]), {"yield_percent": 61, "result": "80 %"}, format="json")
    b = api.post(_v(scr)).json()
    api.patch(_v(scr, b["id"]), {"yield_percent": 85, "result": "92 %"}, format="json")
    r = api.patch(_v(scr, b["id"]), {"is_best": True}, format="json")
    assert r.status_code == 200 and r.json()["is_best"] is True
    detail = api.get(base).json()
    assert [v["is_best"] for v in detail["variants"]] == [False, True]
    row = next(c for c in detail["components"] if c["id"] == product["id"])
    assert row["yield_percent"] == 85 and row["outcomes"] == [{"label": "ee", "value": "92 %"}]
    api.patch(_v(scr, a["id"]), {"is_best": True}, format="json")
    detail = api.get(base).json()
    assert [v["is_best"] for v in detail["variants"]] == [True, False]
    card = next(e for e in api.get(E, {"mine": "true"}).json()["results"] if e["id"] == scr["id"])
    assert card["best_variant"] == scr["code"] + "A"
    assert card["yield_percent"] == 61 and card["outcomes"] == [{"label": "ee", "value": "80 %"}]


def test_a_catalyst_of_a_variant_has_a_label(api, scr):
    r = api.patch(
        _v(scr, scr["variants"][0]["id"]),
        {
            "reagents": {
                "Catalyst": {
                    "name": "Pd(PPh3)4",
                    "smiles": "[Pd]",
                    "label": "  Pd cat. ",
                    "equivalents": 0.05,
                }
            }
        },
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert r.json()["reagents"]["Catalyst"]["label"] == "Pd cat."


def test_signed_screening_variants_are_locked(api, scr):
    assert api.patch(f"{E}{scr['id']}/", {"status": "completed"}, format="json").status_code == 200
    assert api.patch(f"{E}{scr['id']}/", {"signed": True}, format="json").status_code == 200
    assert api.post(_v(scr)).status_code == 409


# --- automatic reagent links ----------------------------------------------------------------------


def test_keys():
    assert normalized_key("Dibromomethane (NMR STD)") == "dibromomethane"
    assert normalized_key("C2 5% mol") == "c2"
    assert normalized_key("Sodium sulfate anhydrous") == "sodiumsulfate"
    assert code_tokens("NM-032") == code_tokens("NM032") == ("NM", "32")
    assert formula_key("K2CO3") == formula_key("CK2O3") and formula_key("Toluene") is None


@pytest.fixture
def index():
    index = CompoundIndex()
    index.add(1, "C00-167", "SodiumNitrite", [], "NNaO2", Decimal("68.99"))
    index.add(2, "C07-375", "Toluene", ["Methylbenzene"], "C7H8", Decimal("92.14"))
    index.add(3, "C01-4", "Dibromomethane", [], "CH2Br2", Decimal("173.83"))
    index.add(4, "C00-12", "Potassium carbonate", [], "CK2O3", Decimal("138.21"))
    index.add(5, "C10-1", "(R)-Limonene", [], "C10H16", Decimal("136.24"))
    index.add(6, "C10-2", "(S)-Limonene", [], "C10H16", Decimal("136.24"))
    return index


@pytest.mark.parametrize(
    "name, mw, lot, rule, compound_id",
    [
        ("Sodium nitrite", 69.0, "C00-167 12-R02", "lot_code", 1),
        ("methylbenzene", 92.1, None, "name", 2),
        ("Dibromomethane (NMR STD)", 173.8, None, "normalized_name", 3),
        ("K2CO3", 138.2, None, "formula", 4),
    ],
)
def test_rules(index, name, mw, lot, rule, compound_id):
    match = index.match(name, mw, lot)
    assert (match.rule, match.target_id) == (rule, compound_id)


def test_molecular_weight_ambiguity_and_isotopes(index):
    match = index.match("Toluene", 180.0, None)
    assert match.rule == "name" and match.target_id is None and match.candidates == [2]
    assert index.match("K2CO3", None, None).target_id is None
    assert index.match("Toluene", None, None).target_id == 2
    assert index.match("C10H16", 136.2, None).candidates == [5, 6]
    index.add(7, "C00-292", "Deuterium chloride", [], "HCl", Decimal("37.47"), "[2H]Cl")
    assert index.match("HCl", 36.46, None) is None
    match = index.match("Toluene", 92.14, "C00-167")
    assert match.rule == "lot_code" and match.target_id is None
    assert index.match("C2 5% mol", 515.0, None) is None


@pytest.fixture
def lab(make_user, member_of, group, compound):
    from apps.inventory.models import Container

    owner = make_user("lab@example.org")
    member_of(owner)
    toluene = compound("Toluene", "Cc1ccccc1")
    Container.objects.create(
        compound=toluene, group=group, amount=1, unit="L", label_code="C07-375"
    )
    nb = Notebook.objects.create(group=group, owner=owner, title="Test", prefix="TST")
    exp = Experiment.objects.create(
        notebook=nb, group=group, owner=owner, code="TST-001", title="T"
    )
    return toluene, exp


def _reagent(exp, name, **fields):
    return ReactionComponent.objects.create(
        experiment=exp, role="reactant", name=name, **{"mw": 92.14, **fields}
    )


def test_links_and_records_the_rule_manual_decisions_kept(lab):
    toluene, exp = lab
    a = _reagent(exp, "toluene")
    b = _reagent(exp, "Toluene (dry)", link_rule="manual")
    c = _reagent(exp, "Something", source_lot_number="C07-375 shelf 2")
    before = Experiment.objects.get(pk=exp.pk).updated_at
    report = reagent_links.link_reagents()
    a.refresh_from_db()
    b.refresh_from_db()
    c.refresh_from_db()
    assert (a.compound_id, a.link_rule) == (toluene.id, "name")
    assert (b.compound_id, b.link_rule) == (None, "manual")
    assert (c.compound_id, c.link_rule) == (toluene.id, "lot_code")
    assert report.linked["name"] == 1 and report.linked["lot_code"] == 1
    assert Experiment.objects.get(pk=exp.pk).updated_at == before
    reagent_links.link_reagents(redo=True)
    a.refresh_from_db()
    assert a.link_rule == "name"


def test_signed_and_trashed_experiments_are_not_touched(lab):
    from django.utils import timezone

    toluene, exp = lab
    a = _reagent(exp, "toluene")
    Experiment.objects.filter(pk=exp.pk).update(signed_at=timezone.now())
    assert reagent_links.link_reagents().signed == 1
    Experiment.objects.filter(pk=exp.pk).update(signed_at=None, deleted_at=timezone.now())
    reagent_links.link_reagents()
    a.refresh_from_db()
    assert a.compound_id is None


def test_reagent_linked_to_the_product_of_another_experiment(lab):
    _, exp = lab
    first = Experiment.objects.create(
        notebook=exp.notebook, group=exp.group, owner=exp.owner, code="TST-002", title="Made"
    )
    product = ReactionComponent.objects.create(
        experiment=first, role="product", name="Bromide", mw=187.0
    )
    r = _reagent(exp, "Bromide from before", mw=187.0, source_lot_number="TST-002")
    report = reagent_links.link_reagents()
    r.refresh_from_db()
    assert (r.source_component_id, r.link_rule) == (product.id, "product")
    assert report.linked["product"] == 1


def test_aliases_win_and_the_command_runs(lab, tmp_path):
    from django.core.management import call_command

    toluene, exp = lab
    r = _reagent(exp, "Tol. (old bottle)", mw=10.0)
    path = tmp_path / "aliases.csv"
    path.write_text("alias,internal_code,note\nTol. (old bottle),C07-375,\nnobody,,\n")
    assert reagent_links.read_aliases(path) == {"Tol. (old bottle)": "C07-375"}
    out = io.StringIO()
    call_command("link_reagents", "--dry-run", "--aliases", str(path), stdout=out)
    r.refresh_from_db()
    assert r.compound_id is None and "Dry run" in out.getvalue()
    report = reagent_links.link_reagents(aliases=reagent_links.read_aliases(path))
    r.refresh_from_db()
    assert (r.compound_id, r.link_rule) == (toluene.id, "alias")
    assert report.alias_mw_differs
