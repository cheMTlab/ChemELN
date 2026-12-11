"""Import from Lab Organizer's data.json."""

import io
import json

import pytest

from apps.eln.models import Project
from apps.projects import importer
from apps.projects.models import (
    ActivityKind,
    Collaborator,
    Idea,
    Paper,
    ProjectCompound,
    ProjectLogEntry,
    ProjectProfile,
    Task,
    WorkProfile,
)

pytestmark = pytest.mark.django_db

DATA = {
    "app": "lab-organizer",
    "version": 1,
    "saved": "2026-12-01T10:00:00Z",
    "collections": {
        "projects": {
            "p1": {
                "name": "Photoredox",
                "code": "PR",
                "status": "attivo",
                "color": "#0ca678",
                "goal": "Decarboxylative couplings",
                "deadline": "2027-03-01",
            },
            "p2": {"name": "Old project", "status": "concluso"},
        },
        "tasks": {
            "t1": {
                "title": "Column of crude 3",
                "projectId": "p1",
                "kind": "",
                "hours": "",
                "due": "2026-12-20",
                "priority": 1,
                "focus": "",
                "done": False,
            },
            "t2": {
                "title": "Set up Suzuki",
                "projectId": "p1",
                "kind": "Synthesis",
                "hours": 4,
                "done": True,
                "doneAt": "2026-11-30",
                "elnRef": "AB-12",
            },
            "t3": {"title": "orphan", "projectId": "nope"},
        },
        "ideas": {
            "i1": {"text": "Try 4CzIPN\nCheaper than Ir", "projectId": "p1", "status": "valutare"},
            "i2": {"text": "Use Ni(cod)2", "projectId": "p1", "status": "scartata"},
            "i3": {"text": "Scale up", "projectId": "p1", "status": "promossa"},
        },
        "compounds": {
            "c1": {
                "code": "3",
                "projectId": "p1",
                "names": ["Ethyl benzoate"],
                "smiles": "CCOC(=O)c1ccccc1",
                "data": [
                    {"technique": "¹H NMR", "cond": "400 MHz, CDCl3", "text": "δ 8.05 (d, 2H)"}
                ],
            },
            "c2": {"code": "4", "projectId": "p1", "names": [], "smiles": "not a smiles"},
        },
        "papers": {
            "a1": {
                "title": "Photoredox review",
                "doi": "https://doi.org/10.1021/cr300503r",
                "status": "letto",
                "projectId": "p1",
                "year": "2013",
            },
            "a2": {"title": "To read later", "status": "leggere", "projectId": "p1"},
        },
        "people": {
            "x1": {
                "name": "Dr Crystal",
                "affiliation": "X-ray facility",
                "status": "attesa",
                "lastContact": "2026-11-20",
                "email": "x@example.org",
            },
        },
        "log": {"l1": {"date": "2026-11-29", "projectId": "p1", "text": "Catalyst works"}},
        "fmlinks": {
            "f1": {"label": "AB-12", "url": "https://findmolecule.example/AB-12", "projectId": "p1"}
        },
        "settings": {
            "main": {
                "day": 9,
                "start": "08:30",
                "kinds": [
                    {"name": "Synthesis", "hours": 3, "keys": "synth, reaction"},
                    {"name": "Glovebox", "hours": 1.5, "keys": "glovebox"},
                ],
            }
        },
        "plans": {},
    },
}


@pytest.fixture
def pi(make_user, member_of):
    u = make_user("pi@example.org")
    member_of(u, "pi")
    return u


def test_import_everything(group, pi):
    rep = importer.run(DATA, group=group, user=pi)
    assert rep["created"]["projects"] == 2 and rep["skipped"]["tasks"] == 1  # the orphan
    p = Project.objects.get(name="Photoredox")
    assert p.code == "PR" and p.status == "active"
    prof = ProjectProfile.for_project(p)
    assert (
        prof.color == "#0ca678"
        and prof.goal.startswith("Decarb")
        and str(prof.deadline) == "2027-03-01"
    )
    assert Project.objects.get(name="Old project").status == "archived"
    col = Task.objects.get(title="Column of crude 3")
    assert col.kind.name == "Workup / purification" and col.priority == 1 and col.status == "open"
    suzuki = Task.objects.get(title="Set up Suzuki")
    assert (
        suzuki.status == "done" and str(suzuki.done_at) == "2026-11-30" and "AB-12" in suzuki.notes
    )
    ideas = {i.title: i for i in Idea.objects.all()}
    assert (
        ideas["Try 4CzIPN"].status == "discussing" and ideas["Try 4CzIPN"].text == "Cheaper than Ir"
    )
    assert ideas["Use Ni(cod)2"].status == "rejected"
    assert ideas["Scale up"].status == "accepted" and not ideas["Scale up"].tasks.exists()
    eb = ProjectCompound.objects.get(number="3")
    assert eb.compound.formula == "C9H10O2" and "δ 8.05" in eb.notes
    assert ProjectCompound.objects.get(number="4").compound.smiles == ""
    assert any("cannot read the SMILES" in w for w in rep["warnings"])
    assert Paper.objects.get(status="read").doi == "10.1021/cr300503r"
    assert Collaborator.objects.get().status == "waiting"
    assert ProjectLogEntry.objects.filter(project=p).count() == 2  # note + link
    wp = WorkProfile.objects.get(user=pi)
    assert wp.day_hours == 9 and wp.start_time.strftime("%H:%M") == "08:30"
    # Synthesis is the group's own; Glovebox becomes a personal kind
    assert list(ActivityKind.objects.filter(user=pi).values_list("name", flat=True)) == ["Glovebox"]


def test_running_it_again_adds_nothing(group, pi):
    importer.run(DATA, group=group, user=pi)
    counts = (
        Project.objects.count(),
        Task.objects.count(),
        Idea.objects.count(),
        ProjectCompound.objects.count(),
        Paper.objects.count(),
        Collaborator.objects.count(),
        ProjectLogEntry.objects.count(),
    )
    rep = importer.run(DATA, group=group, user=pi)
    assert not {k: v for k, v in rep["created"].items() if k != "work profile"}
    assert counts == (
        Project.objects.count(),
        Task.objects.count(),
        Idea.objects.count(),
        ProjectCompound.objects.count(),
        Paper.objects.count(),
        Collaborator.objects.count(),
        ProjectLogEntry.objects.count(),
    )


def test_dry_run_keeps_nothing(group, pi):
    rep = importer.run(DATA, group=group, user=pi, dry_run=True)
    assert rep["created"]["tasks"] == 2
    assert not Project.objects.exists() and not Task.objects.exists()


def test_not_lab_organizer(group, pi):
    with pytest.raises(importer.ImportProblem):
        importer.run({"hello": 1}, group=group, user=pi)
    with pytest.raises(importer.ImportProblem):
        importer.run({"app": "other", "collections": {}}, group=group, user=pi)


def test_upload_permissions(api, group, pi, make_user, member_of):
    phd = make_user("phd@example.org")
    member_of(phd, "phd")

    def upload(as_user, **extra):
        api.force_authenticate(as_user)
        f = io.BytesIO(json.dumps(DATA).encode())
        f.name = "data.json"
        return api.post(
            "/api/organizer/import-lab-organizer/",
            {"file": f, "group": str(group.id), **extra},
            format="multipart",
        )

    # a PhD cannot create projects through an import
    res = upload(phd)
    assert res.status_code == 400 and "Only the PI creates projects" in res.json()["detail"]
    # the PI imports for the PhD (dry run first)
    res = upload(pi, user=str(phd.id), dry_run="true")
    assert res.status_code == 200 and res.json()["created"]["projects"] == 2
    assert not Project.objects.exists()
    res = upload(pi, user=str(phd.id))
    assert res.status_code == 200
    assert Task.objects.filter(assignee=phd).count() == 2
    # now the projects exist: the PhD may import into them
    assert upload(phd).status_code == 200
    # nobody imports for someone else unless they are the PI
    assert upload(phd, user=str(pi.id)).status_code == 403


def test_management_command(group, pi, tmp_path):
    from django.core.management import call_command

    path = tmp_path / "data.json"
    path.write_text(json.dumps(DATA), encoding="utf-8")
    out = io.StringIO()
    call_command(
        "import_lab_organizer",
        str(path),
        "--group",
        group.name,
        "--user",
        "pi@example.org",
        stdout=out,
    )
    assert "Imported 2 projects" in out.getvalue()
