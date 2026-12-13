"""Tasks and the experimental side of CheMTlab, both ways (docs/project-organizer.md §3, §5):
tasks open experiments, screening campaigns and calculations; data put in the lab book fill
the characterisation register and close the requests. World: project A with a PostDoc and a
supervised student; the PostDoc has a lab book."""

import io
import zipfile

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.eln.models import Attachment, Experiment, ReactionComponent
from apps.projects import doi
from apps.projects.models import CharacterisationRequest, Idea, ProjectCompound, Task
from apps.screening.models import Campaign

pytestmark = pytest.mark.django_db

TASKS = "/api/organizer/tasks/"


def _task(api, world, user, title, **extra):
    api.force_authenticate(user)
    payload = {"project": str(world["a"].id), "title": title, **extra}
    return api.post(TASKS, payload, format="json")


# --- from the project to the lab book, the screening and the Studio ---------------------------
def test_screening_idea_opens_a_campaign_that_carries_it(api, world):
    p = world["people"]
    api.force_authenticate(p["postdoc"])
    res = api.post(
        "/api/organizer/ideas/",
        {
            "project": str(world["a"].id),
            "title": "Screen bases for the coupling",
            "kind": "screening",
            "text": "K2CO3, Cs2CO3, K3PO4",
            "reaction_smiles": "c1ccccc1Br.OB(O)c1ccccc1>>c1ccc(-c2ccccc2)cc1",
        },
        format="json",
    )
    iid = res.json()["id"]
    res = api.post(f"/api/organizer/ideas/{iid}/transition/", {"to": "accepted"}, format="json")
    assert res.status_code == 200, res.json()
    task = Task.objects.get(idea_id=iid)
    camp = task.campaign
    assert camp.project == world["a"] and camp.owner == p["postdoc"] and camp.status == "design"
    assert "K2CO3" in camp.objective and camp.reaction_smiles.endswith("cc1")
    assert task.kind.name == "Screening"
    assert res.json()["tasks"][0]["campaign_title"] == camp.title
    camp.status = "running"
    camp.save()
    assert Idea.objects.get(pk=iid).status == "in_progress"
    camp.status = "completed"
    camp.save()
    idea = Idea.objects.get(pk=iid)
    assert idea.status == "done" and "completed" in idea.outcome
    assert Task.objects.get(pk=task.pk).status == "done"


def test_a_synthesis_task_made_by_hand_opens_a_planned_experiment(api, world):
    p = world["people"]
    res = _task(api, world, p["postdoc"], "Synthesis of the biaryl", smiles="c1ccc(-c2ccccc2)cc1")
    assert res.status_code == 201, res.json()
    t = res.json()
    assert t["opens"] == "experiment" and t["experiment_code"]
    exp = Experiment.objects.get(pk=t["experiment"])
    assert exp.status == "planned" and exp.owner == p["postdoc"] and exp.project == world["a"]
    assert exp.components.get(role="product").smiles == "c1ccc(-c2ccccc2)cc1"
    # the product is in the register already
    assert ProjectCompound.objects.filter(project=world["a"], components__experiment=exp).exists()
    # the experiment finds its task
    rows = api.get(f"{TASKS}?experiment={exp.id}").json()["results"]
    assert [r["id"] for r in rows] == [t["id"]]


def test_tasks_open_campaigns_and_calculations_or_nothing(api, world, monkeypatch):
    from apps.chemistry import compute

    monkeypatch.setattr(compute, "dispatch", lambda job: None)
    p = world["people"]
    t = _task(api, world, p["postdoc"], "HTE screen of ligands", assignee=None).json()
    assert t["opens"] == "campaign" and Campaign.objects.filter(pk=t["campaign"]).exists()
    t = _task(api, world, p["postdoc"], "xtb conformers of 3", smiles="CCO").json()
    assert t["opens"] == "calculation" and t["compute_job"]  # in the Studio
    t = _task(api, world, p["postdoc"], "Meeting with the PI").json()
    assert t["opens"] == "" and not (t["experiment"] or t["campaign"] or t["compute_draft"])
    # asked not to: only the task
    t = _task(api, world, p["postdoc"], "Synthesis of 4", open_linked=False).json()
    assert t["experiment"] is None
    # …and opened later from the task
    res = api.post(f"{TASKS}{t['id']}/open/", {}, format="json")
    assert res.status_code == 200 and res.json()["experiment_code"]
    assert api.post(f"{TASKS}{t['id']}/open/", {}, format="json").status_code == 400  # once


def test_no_lab_book_no_task(api, world):
    p = world["people"]
    res = _task(api, world, p["pi"], "Synthesis of 5", assignee=str(p["student"].id))
    assert res.status_code == 400 and "lab book" in res.json()["detail"]
    assert not Task.objects.filter(title="Synthesis of 5").exists()


# --- from the lab book to the characterisation register ---------------------------------------
JCAMP = """##TITLE= 1H
##JCAMP-DX= 5.01
##DATA TYPE= NMR SPECTRUM
##.OBSERVE FREQUENCY= 400.13
##.OBSERVE NUCLEUS= ^1H
##.SOLVENT NAME= CDCl3
##XUNITS= PPM
##YUNITS= ARBITRARY UNITS
##XYPOINTS= (XY..XY)
8.0, 1.0
7.5, 2.0
##END=
"""


def _product(world, **extra):
    return ReactionComponent.objects.create(
        experiment=world["exps"]["a"],
        role="product",
        name="Biphenyl",
        smiles="c1ccc(-c2ccccc2)cc1",
        **extra,
    )


def _attach(world, name, data: bytes, kind=""):
    return Attachment.objects.create(
        experiment=world["exps"]["a"], name=name, kind=kind, file=SimpleUploadedFile(name, data)
    )


def test_an_nmr_file_fills_the_characterisation_and_closes_the_request(api, world):
    p = world["people"]
    row = _product(world)
    pc = ProjectCompound.objects.get(components=row)
    api.force_authenticate(p["postdoc"])
    res = api.post(
        "/api/organizer/char-requests/ask/",
        {"project_compound": str(pc.id), "techniques": ["¹H NMR"]},
        format="json",
    )
    assert res.status_code == 201, res.json()
    req = CharacterisationRequest.objects.get(project_compound=pc)
    att = _attach(world, "spectrum.jdx", JCAMP.encode())  # the name says nothing: the file does
    row.refresh_from_db()
    c = row.characterization
    assert c["file_nmr_1h"] == str(att.pk)
    assert c["nmr_1h_freq"] == "400" and c["nmr_1h_solvent"] == "CDCl3"
    req.refresh_from_db()
    assert req.status == "done" and req.attachment == att


def test_a_bruker_folder_is_read_and_written_data_close_requests(world):
    row = _product(world, characterization={"nmr_1h_solvent": "DMSO-d6"})
    pc = ProjectCompound.objects.get(components=row)
    req = CharacterisationRequest.objects.create(
        project=world["a"],
        project_compound=pc,
        experiment=row.experiment,
        technique="HRMS",
        label="1",
        assignee=world["people"]["postdoc"],
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("10/acqus", "##$NUC1= <13C>\n##$SFO1= 100.6\n##$SOLVENT= <DMSO>\n")
    _attach(world, "exp10.zip", buf.getvalue())
    row.refresh_from_db()
    assert row.characterization["nmr_13c_freq"] == "101"
    assert row.characterization["nmr_13c_solvent"] == "DMSO-d6"
    assert row.characterization["nmr_1h_solvent"] == "DMSO-d6"  # what was there stays
    # HRMS typed in the lab book answers the HRMS request
    req.refresh_from_db()
    assert req.status == "open"
    row.characterization = {**row.characterization, "hrms_found": "155.0855"}
    row.save()
    req.refresh_from_db()
    assert req.status == "done"


def test_several_products_the_file_name_decides_and_signed_books_stay(world):
    a = _product(world)
    b = ReactionComponent.objects.create(
        experiment=world["exps"]["a"], role="product", name="Bromobenzene", smiles="Brc1ccccc1"
    )
    nb = ProjectCompound.objects.get(components=b).number
    _attach(world, f"cpd_{nb}_1H.jdx", JCAMP.encode())
    a.refresh_from_db()
    b.refresh_from_db()
    assert "file_nmr_1h" in b.characterization and "file_nmr_1h" not in (a.characterization or {})
    _attach(world, "unknown.jdx", JCAMP.replace("^1H", "^13C").encode())
    a.refresh_from_db()
    assert "file_nmr_13c" not in (a.characterization or {})  # cannot tell whose: left alone
    exp = world["exps"]["a"]
    from django.utils import timezone

    Experiment.objects.filter(pk=exp.pk).update(signed_at=timezone.now())
    b.characterization = {}
    ReactionComponent.objects.filter(pk=b.pk).update(characterization={})
    _attach(world, f"cpd_{nb}_1H_again.jdx", JCAMP.encode())
    b.refresh_from_db()
    assert b.characterization == {}  # signed: never touched


# --- DOI ---------------------------------------------------------------------------------------
CROSSREF = {
    "title": ["Pd-catalysed C–H arylation of <i>N</i>-heteroarenes"],
    "author": [
        {"given": "Jean-Luc", "family": "Martin"},
        {"given": "Anna B.", "family": "Rossi"},
    ],
    "container-title": ["Journal of the American Chemical Society"],
    "short-container-title": ["J. Am. Chem. Soc."],
    "published-print": {"date-parts": [[2021, 3, 4]]},
}


def test_doi_parse():
    out = doi.parse(CROSSREF, "10.1021/jacs.1c00001")
    assert out["title"] == "Pd-catalysed C–H arylation of N-heteroarenes"
    assert out["authors"] == "J.-L. Martin, A. B. Rossi"
    assert out["journal"] == "J. Am. Chem. Soc." and out["year"] == 2021
    many = doi.authors([{"given": "A", "family": "X" * 30}] * 40)
    assert len(many) <= 400 and many.endswith("et al.")


def test_a_doi_fills_the_paper_when_lookups_are_on(api, world, settings, monkeypatch):
    from apps.chemistry import pubchem

    sent = []

    def fake(url, data=None):
        sent.append(url)
        return {"message": CROSSREF}

    monkeypatch.setattr(pubchem, "fetch_json", fake)
    api.force_authenticate(world["people"]["postdoc"])
    url = "/api/organizer/papers/"
    # off (the default): the DOI stays a link and nothing is sent
    res = api.post(url, {"project": str(world["a"].id), "doi": "10.1021/jacs.1c00001"})
    assert res.status_code == 201 and res.json()["title"] == "" and not sent
    assert api.get(f"{url}lookup/?doi=10.1021/jacs.1c00001").status_code == 503
    settings.CHEMTLAB = {**settings.CHEMTLAB, "ALLOW_EXTERNAL_LOOKUPS": True}
    res = api.post(
        url,
        {
            "project": str(world["a"].id),
            "doi": "https://doi.org/10.1021/jacs.1c00002",
            "year": 2020,
        },
    )
    body = res.json()
    assert res.status_code == 201 and body["journal"] == "J. Am. Chem. Soc."
    assert body["authors"].startswith("J.-L. Martin") and body["year"] == 2020  # kept as written
    assert sent == ["https://api.crossref.org/works/10.1021/jacs.1c00002"]  # only the DOI
    res = api.get(f"{url}lookup/?doi=doi:10.1021/jacs.1c00003")
    assert res.status_code == 200 and res.json()["year"] == 2021
