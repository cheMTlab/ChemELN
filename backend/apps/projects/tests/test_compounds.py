"""Compound register, journal checklist, characterisation queue and SI data
(docs/project-organizer.md §5)."""

import pytest

from apps.eln.models import Attachment, Experiment, ReactionComponent
from apps.projects import compounds
from apps.projects.models import (
    CharacterisationRequest,
    GeneralProcedure,
    JournalProfile,
    ProjectCompound,
    ProjectProfile,
    Task,
)

pytestmark = pytest.mark.django_db

C = "/api/organizer/compounds/"

FULL = {
    "appearance": "white solid",
    "mp": "121–123 °C",
    "nmr_1h": "δ 8.05 (d, J = 7.6 Hz, 2H), 7.55 (t, 1H), 7.44 (t, 2H), 4.38 (q, 2H), 1.40 (t, 3H)",
    "nmr_1h_freq": "400",
    "nmr_1h_solvent": "CDCl3",
    "nmr_13c": "δ 166.6, 132.8, 130.5, 129.5 (2C), 128.3 (2C), 60.9, 14.3",
    "nmr_13c_freq": "101",
    "nmr_13c_solvent": "CDCl3",
    "hrms_found": "151.0756",
    "hrms_adduct": "M+H",
}


@pytest.fixture
def made(world):
    """Two products of project A: ethyl benzoate (fully characterised) and a bare one."""
    exp = world["exps"]["a"]
    full = ReactionComponent.objects.create(
        experiment=exp,
        role="product",
        name="Ethyl benzoate",
        smiles="CCOC(=O)c1ccccc1",
        characterization=FULL,
        actual_mass_mg=705,
        mw=150.17,
        yield_percent=94,
    )
    bare = ReactionComponent.objects.create(
        experiment=exp,
        role="product",
        name="Benzoic acid",
        smiles="OC(=O)c1ccccc1",
        characterization={"nmr_1h": "δ 12.0 (br s, 1H)"},
    )
    return {"exp": exp, "full": full, "bare": bare}


def _sync(api, world):
    api.force_authenticate(world["people"]["postdoc"])
    return api.post(f"{C}sync/", {"project": str(world["a"].id)}, format="json")


def test_products_join_the_register_by_themselves(api, world, made):
    # saving a product in a project's experiment puts it in the register at once
    assert ProjectCompound.objects.filter(project=world["a"]).count() == 2
    res = _sync(api, world)  # sync finds nothing left to do
    assert res.status_code == 200 and res.json() == {"added": 0, "linked": 0}
    ProjectCompound.objects.all().delete()
    # products saved before the register existed are added by sync
    assert _sync(api, world).json() == {"added": 2, "linked": 2}
    assert _sync(api, world).json() == {"added": 0, "linked": 0}  # once
    # the same structure made again in another experiment is linked, not added
    again = Experiment.objects.create(
        group=world["group"],
        owner=world["people"]["postdoc"],
        project=world["a"],
        title="repeat",
        notebook=made["exp"].notebook,
    )
    ReactionComponent.objects.create(experiment=again, role="product", smiles="O=C(OCC)c1ccccc1")
    assert _sync(api, world).json() == {"added": 0, "linked": 0}  # linked when saved
    rows = api.get(f"{C}?project={world['a'].id}").json()
    assert [r["number"] for r in rows] == ["1", "2"]
    eb = next(r for r in rows if r["formula"] == "C9H10O2")
    assert sorted(eb["experiment_codes"]) == sorted({made["exp"].code, again.code})


def test_only_people_on_the_project_change_the_register(api, world, made):
    _sync(api, world)
    pc = ProjectCompound.objects.first()
    api.force_authenticate(world["people"]["phd"])  # reads A, does not work on it
    assert api.patch(f"{C}{pc.id}/", {"number": "9"}, format="json").status_code == 403
    assert api.post(f"{C}sync/", {"project": str(world["a"].id)}).status_code == 403
    api.force_authenticate(world["people"]["technician"])
    assert api.get(f"{C}?project={world['a'].id}").json() == []


def test_reorder_and_renumber(api, world, made):
    _sync(api, world)
    ids = [r["id"] for r in api.get(f"{C}?project={world['a'].id}").json()]
    res = api.post(
        f"{C}reorder/",
        {"project": str(world["a"].id), "ids": ids[::-1], "renumber": True},
        format="json",
    )
    assert [(r["id"], r["number"]) for r in res.json()] == [(ids[1], "1"), (ids[0], "2")]


def test_search_by_substructure_and_formula(api, world, made):
    _sync(api, world)
    found = api.get(f"{C}?project={world['a'].id}&substructure=CCOC(=O)").json()
    assert [r["formula"] for r in found] == ["C9H10O2"]
    assert len(api.get(f"{C}?project={world['a'].id}&q=C7H6O2").json()) == 1


def test_checklist_follows_the_journal(api, world, made):
    _sync(api, world)
    rows = {r["formula"]: r for r in api.get(f"{C}?project={world['a'].id}").json()}
    # no profile: Lab Organizer's core set (¹H, ¹³C, HRMS within 5 ppm)
    eb = rows["C9H10O2"]["check"]
    assert eb["ok"] and abs(eb["hrms_ppm"] - 1.6) < 0.1
    acid = rows["C7H6O2"]["check"]
    assert set(acid["missing"]) == {"nmr_13c", "hrms"} and not acid["ok"]
    # a strict profile: spectra copies and melting point of solids
    jp = JournalProfile.objects.create(
        key="strict",
        name="Strict",
        rules={
            "new": {
                "required": ["nmr_1h", "nmr_13c"],
                "identity_one_of": [["hrms"], ["ea"]],
                "hrms_ppm": 1,
                "solid_needs_mp": True,
                "spectra_copies": ["nmr_1h"],
            }
        },
    )
    ProjectProfile.objects.filter(project=world["a"]).update(journal_profile=jp)
    ProjectProfile.for_project(world["a"])  # make sure it exists
    ProjectProfile.objects.filter(project=world["a"]).update(journal_profile=jp)
    eb = {r["formula"]: r for r in api.get(f"{C}?project={world['a'].id}").json()}["C9H10O2"]
    problems = " ".join(eb["check"]["problems"])
    assert "HRMS error +1.6 ppm (limit 1 ppm)" in problems
    assert "¹H NMR: no spectrum file linked" in problems
    # a known compound only needs what the profile says for known ones
    pc = ProjectCompound.objects.get(compound__formula="C7H6O2")
    pc.is_new = False
    pc.save()
    acid = {r["formula"]: r for r in api.get(f"{C}?project={world['a'].id}").json()}["C7H6O2"]
    assert acid["check"]["ok"]


def test_hrms_and_ea_arithmetic():
    # ethyl benzoate C9H10O2: [M+H]+ 151.0754, [M+Na]+ 173.0573
    assert compounds.hrms_calc("C9H10O2", "M+H") == pytest.approx(151.0754, abs=1e-4)
    assert compounds.hrms_calc("C9H10O2", "M+Na") == pytest.approx(173.0573, abs=1e-4)
    pct = compounds.mass_percent("C9H10O2")
    assert pct["C"] == pytest.approx(71.98, abs=0.01) and pct["H"] == pytest.approx(6.71, abs=0.01)


def test_ea_outside_tolerance_is_a_problem(world, made):
    made["full"].characterization = {**FULL, "ea_c": "71.40", "ea_h": "6.75"}
    made["full"].save()
    compounds.sync(world["a"])
    pc = ProjectCompound.objects.get(compound__formula="C9H10O2")
    res = compounds.check(pc, {"new": {"required": [], "ea_percent": 0.4}})
    assert any(p.startswith("EA C: 71.40 vs 71.98") for p in res["problems"])


def test_progress_uses_the_register(api, world, made):
    compounds.sync(world["a"])
    api.force_authenticate(world["people"]["pi"])
    d = api.get(f"/api/organizer/projects/{world['a'].id}/").json()
    part = next(x for x in d["progress"]["parts"] if x["key"] == "characterisation")
    assert (part["done"], part["total"]) == (1, 2)


def test_characterisation_queue(api, world, made):
    p = world["people"]
    compounds.sync(world["a"])
    pc = ProjectCompound.objects.get(compound__formula="C7H6O2")
    api.force_authenticate(p["postdoc"])
    res = api.post(
        "/api/organizer/char-requests/ask/",
        {
            "project_compound": str(pc.id),
            "techniques": ["¹³C NMR", "HRMS"],
            "assignee": str(p["student"].id),
        },
        format="json",
    )
    assert res.status_code == 201, res.json()
    assert {r["technique"] for r in res.json()} == {"¹³C NMR", "HRMS"}
    assert (
        Task.objects.filter(char_request__project_compound=pc, assignee=p["student"]).count() == 2
    )
    # the student sees them in their queue, starts one; the HRMS file closes the other
    api.force_authenticate(p["student"])
    mine = api.get("/api/organizer/char-requests/?assignee=me&status=open").json()["results"]
    assert len(mine) == 2
    c13 = next(r for r in mine if r["technique"] == "¹³C NMR")
    assert (
        api.post(f"/api/organizer/char-requests/{c13['id']}/start/").json()["status"]
        == "in_progress"
    )
    Attachment.objects.create(experiment=made["exp"], name="acid_HRMS.pdf", kind="MS", link="x")
    hrms = CharacterisationRequest.objects.get(technique="HRMS")
    assert hrms.status == "done"
    assert (
        api.post(f"/api/organizer/char-requests/{c13['id']}/cancel/").json()["status"]
        == "cancelled"
    )
    assert Task.objects.get(char_request_id=c13["id"]).status == "cancelled"
    # the PhD, not on A, cannot ask for work on A's compounds
    api.force_authenticate(p["phd"])
    res = api.post(
        "/api/organizer/char-requests/ask/",
        {"project_compound": str(pc.id), "techniques": ["IR"]},
        format="json",
    )
    assert res.status_code == 403


def test_si_data(api, world, made):
    p = world["people"]
    compounds.sync(world["a"])
    exp = made["exp"]
    exp.procedure = "To a solution of benzoic acid (1.0 equiv) in EtOH…"
    exp.save()
    gp = GeneralProcedure.objects.create(
        project=world["a"], label="A", title="Esterification", experiment=exp
    )
    ProjectCompound.objects.filter(compound__formula="C9H10O2").update(procedure=gp)
    ProjectProfile.for_project(world["a"])
    ProjectProfile.objects.filter(project=world["a"]).update(
        si_general="All reagents were used as received.", manuscript_title="A paper"
    )
    api.force_authenticate(p["student"])  # students on A read it too
    d = api.get(f"/api/organizer/projects/{world['a'].id}/si-data/").json()
    assert d["manuscript_title"] == "A paper"
    assert d["general"]["text"].startswith("All reagents")
    assert d["general"]["nmr"][0] == {"nucleus": "1h", "frequencies": ["400"]}
    assert d["general"]["solvents"] == ["CDCl3"]
    assert d["procedures"][0]["label"] == "A" and d["procedures"][0]["compounds"] == ["1"]
    assert d["procedures"][0]["text"].startswith("To a solution")
    first = d["compounds"][0]
    assert first["number"] == "1" and first["procedure"] == "A"
    assert first["product"]["yield_percent"] == 94 and first["characterization"]["mp"]
    assert [m["number"] for m in d["missing"]] == ["2"]
    api.force_authenticate(p["technician"])
    assert api.get(f"/api/organizer/projects/{world['a'].id}/si-data/").status_code == 404


def test_built_in_profiles_and_mz_tolerance(world, made):
    keys = set(JournalProfile.objects.filter(group=None).values_list("key", flat=True))
    assert keys == {
        "acs_joc",
        "acs_orglett",
        "wiley_angew",
        "wiley_chemeurj",
        "rsc_obc",
        "rsc_chemsci",
        "nature_chem",
    }
    joc = JournalProfile.objects.get(key="acs_joc")
    assert joc.source_url.startswith("https://") and joc.checked_on
    compounds.sync(world["a"])
    pc = ProjectCompound.objects.get(compound__formula="C9H10O2")
    # found 151.0756 vs calcd 151.07536: 0.0002 m/z, fine for JOC's 0.003 m/z
    res = compounds.check(pc, joc.rules)
    assert not any(p.startswith("HRMS") for p in res["problems"])
    assert res["hrms_delta_mz"] == pytest.approx(0.0002, abs=1e-4)
    row = made["full"]
    row.characterization = {**FULL, "hrms_found": "151.0790"}
    row.save()
    res = compounds.check(pc, joc.rules)
    assert "HRMS off by +0.0036 m/z (limit 0.003 m/z)" in res["problems"]
    # JOC wants a melting point for this white solid
    row.characterization = {k: v for k, v in FULL.items() if k != "mp"}
    row.save()
    assert "mp" in compounds.check(pc, joc.rules)["missing"]
