"""Import from Lab Organizer (alebusso12/lab-organizer): its `data.json` into the Project
Organizer of one group, for one person (docs/project-organizer.md, "Coming from Lab
Organizer").

data.json: {"app": "lab-organizer", "version": 1, "collections": {name: {id: doc}}}, with
the collections projects, tasks, ideas, compounds, papers, people, fmlinks, log, settings,
plans. Statuses are in Italian. Files (spectra, structure pictures) are not in data.json and
are not imported. Nothing is fetched from GitHub or anywhere else.

Running it again does not duplicate anything: projects are matched by name, tasks and ideas
by title, papers by DOI or title, compounds by structure (or code), people by name.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date

from django.db import transaction

from apps.chemistry.models import Compound
from apps.eln.models import Project, ProjectStatus

from . import kinds as K
from .models import (
    ActivityKind,
    Collaborator,
    Idea,
    IdeaStatus,
    Paper,
    ProjectCompound,
    ProjectLogEntry,
    ProjectProfile,
    Task,
    TaskStatus,
    WorkProfile,
)

PROJECT_STATUS = {
    "attivo": ProjectStatus.ACTIVE,
    "pausa": ProjectStatus.ON_HOLD,
    "concluso": ProjectStatus.ARCHIVED,
}
IDEA_STATUS = {
    "nuova": IdeaStatus.PROPOSED,
    "valutare": IdeaStatus.DISCUSSING,
    "promossa": IdeaStatus.ACCEPTED,
    "scartata": IdeaStatus.REJECTED,
}
PAPER_STATUS = {"leggere": "to_read", "letto": "read", "chiave": "key"}
PEOPLE_STATUS = {
    "attiva": "active",
    "contattare": "to_contact",
    "attesa": "waiting",
    "conclusa": "ended",
}


class ImportProblem(ValueError):
    pass


@dataclass
class Report:
    created: dict = field(default_factory=dict)
    skipped: dict = field(default_factory=dict)
    warnings: list = field(default_factory=list)

    def add(self, what: str, made: bool) -> None:
        d = self.created if made else self.skipped
        d[what] = d.get(what, 0) + 1

    def as_dict(self) -> dict:
        return {"created": self.created, "skipped": self.skipped, "warnings": self.warnings}


def _date(v) -> date | None:
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def _rows(data: dict, name: str) -> list[tuple[str, dict]]:
    col = (data.get("collections") or {}).get(name) or {}
    if isinstance(col, list):  # tolerate an exported list
        return [(str(d.get("id", i)), d) for i, d in enumerate(col) if isinstance(d, dict)]
    return [(str(k), v) for k, v in col.items() if isinstance(v, dict)]


def check(data) -> None:
    if not isinstance(data, dict) or "collections" not in data:
        raise ImportProblem("Not a Lab Organizer data.json (no 'collections').")
    if data.get("app") not in (None, "lab-organizer"):
        raise ImportProblem(f"This file comes from '{data.get('app')}', not Lab Organizer.")


@transaction.atomic
def run(data: dict, *, group, user, dry_run: bool = False) -> dict:
    """Import `data` into `group` for `user` (the owner of the tasks, ideas and kinds).
    With `dry_run` nothing is kept: the report says what would happen."""
    check(data)
    r = Report()
    sid = transaction.savepoint()
    projects = _projects(data, group, user, r)
    kinds = _settings(data, group, user, r)
    _tasks(data, projects, user, kinds, r)
    _ideas(data, projects, user, r)
    _compounds(data, projects, r)
    _papers(data, projects, user, r)
    _people(data, group, r)
    _log(data, projects, user, r)
    if dry_run:
        transaction.savepoint_rollback(sid)
    else:
        transaction.savepoint_commit(sid)
    return r.as_dict()


def _projects(data, group, user, r: Report) -> dict:
    out = {}
    for pid, d in _rows(data, "projects"):
        name = (d.get("name") or "").strip()[:255]
        if not name:
            r.warnings.append(f"A project without a name ({pid}) was skipped.")
            continue
        project = Project.objects.filter(group=group, name=name).first()
        made = project is None
        if made:
            project = Project.objects.create(
                group=group,
                name=name,
                code=(d.get("code") or "")[:30],
                status=PROJECT_STATUS.get(d.get("status"), ProjectStatus.ACTIVE),
                created_by=user,
            )
            profile = ProjectProfile.for_project(project)
            if re.fullmatch(r"#[0-9a-fA-F]{6}", d.get("color") or ""):
                profile.color = d["color"]
            profile.goal = d.get("goal") or ""
            profile.deadline = _date(d.get("deadline"))
            profile.save()
        r.add("projects", made)
        out[pid] = project
    return out


def _settings(data, group, user, r: Report) -> list[ActivityKind]:
    group_kinds = K.kinds_for(group)
    main = dict(_rows(data, "settings")).get("main") or {}
    if main.get("day") or main.get("start"):
        wp, _ = WorkProfile.objects.get_or_create(user=user)
        try:
            wp.day_hours = min(16, max(1, float(main.get("day") or wp.day_hours)))
        except (TypeError, ValueError):
            pass
        if re.fullmatch(r"\d{1,2}:\d{2}", str(main.get("start") or "")):
            h, m = map(int, main["start"].split(":"))
            from datetime import time

            wp.start_time = time(min(h, 23), min(m, 59))
        wp.save()
        r.add("work profile", True)
    by_name = {k.name.lower(): k for k in group_kinds}
    for i, k in enumerate(main.get("kinds") or []):
        name = str(k.get("name") or "").strip()[:60]
        if not name:
            continue
        hours = float(k.get("hours") or 1)
        same = by_name.get(name.lower())
        if same:
            # the group's kind wins (the PI keeps those); say when the hours differ
            if abs(same.default_hours - hours) > 1e-9:
                r.warnings.append(
                    f"Activity kind {name}: the group's {same.default_hours:g} h is kept "
                    f"(yours was {hours:g} h); add a personal kind under another name if needed."
                )
            r.add("activity kinds", False)
            continue
        mine, made = ActivityKind.objects.get_or_create(
            group=group,
            user=user,
            name=name,
            defaults={
                "default_hours": hours,
                "keywords": k.get("keys") or "",
                "position": i,
                "is_passive": same.is_passive if same else False,
                "active_minutes": same.active_minutes if same else 0,
            },
        )
        r.add("activity kinds", made)
    return K.kinds_for(group, user)


def _tasks(data, projects, user, kinds, r: Report) -> None:
    for _, d in _rows(data, "tasks"):
        project = projects.get(str(d.get("projectId")))
        title = (d.get("title") or "").strip()[:200]
        if project is None or not title:
            r.add("tasks", False)
            continue
        if Task.objects.filter(project=project, title=title, assignee=user).exists():
            r.add("tasks", False)
            continue
        kind = K.kind_named(kinds, d.get("kind") or "") or K.guess_kind(title, kinds)
        notes = d.get("notes") or ""
        if d.get("elnRef") or d.get("elnUrl"):
            notes += f"\nELN: {d.get('elnRef') or ''} {d.get('elnUrl') or ''}".rstrip()
        try:
            hours = float(d["hours"]) if d.get("hours") not in (None, "") else None
        except (TypeError, ValueError):
            hours = None
        done = bool(d.get("done"))
        Task.objects.create(
            project=project,
            title=title,
            assignee=user,
            assigned_by=user,
            kind=kind,
            hours=hours if hours and hours > 0 else None,
            due=_date(d.get("due")),
            priority=d.get("priority") if d.get("priority") in (1, 2, 3) else 2,
            must_today=_date(d.get("focus")),
            status=TaskStatus.DONE if done else TaskStatus.OPEN,
            done_at=_date(d.get("doneAt")) if done else None,
            notes=notes.strip(),
        )
        r.add("tasks", True)


def _ideas(data, projects, user, r: Report) -> None:
    for _, d in _rows(data, "ideas"):
        project = projects.get(str(d.get("projectId")))
        text = (d.get("text") or "").strip()
        if project is None or not text:
            r.add("ideas", False)
            continue
        title, _, rest = text.partition("\n")
        title = title.strip()[:200]
        if Idea.objects.filter(project=project, title=title).exists():
            r.add("ideas", False)
            continue
        status = IDEA_STATUS.get(d.get("status"), IdeaStatus.PROPOSED)
        # created as it was: accepting here would open experiments and tasks
        Idea.objects.create(
            project=project,
            author=user,
            kind="other",
            title=title,
            text=rest.strip(),
            status=status,
            status_reason="Dropped in Lab Organizer" if status == IdeaStatus.REJECTED else "",
        )
        r.add("ideas", True)


def _compounds(data, projects, r: Report) -> None:
    for _, d in _rows(data, "compounds"):
        project = projects.get(str(d.get("projectId")))
        code = (d.get("code") or "").strip()[:20]
        if project is None or not code:
            r.add("compounds", False)
            continue
        names = d.get("names") or []
        name = (names[0] if names else "") or code
        compound = None
        smiles = (d.get("smiles") or "").strip()
        if smiles:
            from apps.chemistry.rdkit_utils import analyse

            try:
                key = analyse(smiles).inchikey
                compound = Compound.objects.filter(inchikey=key).first()
                if compound is None:
                    compound = Compound(name=name[:255])
                    compound.set_structure(smiles)
                    compound.save()
            except Exception:  # noqa: BLE001 - a SMILES RDKit cannot read
                r.warnings.append(f"Compound {code}: cannot read the SMILES, kept without it.")
        if compound is None:
            compound = Compound.objects.create(name=name[:255], formula=d.get("formula") or "")
        if (
            ProjectCompound.objects.filter(project=project, compound=compound).exists()
            or ProjectCompound.objects.filter(project=project, number=code).exists()
        ):
            r.add("compounds", False)
            continue
        data_lines = []
        for e in d.get("data") or []:
            tech = e.get("technique") or ""
            cond = f" ({e['cond']})" if e.get("cond") else ""
            text = f": {e['text'].strip()}" if (e.get("text") or "").strip() else ""
            if tech or text:
                data_lines.append(f"{tech}{cond}{text}")
        notes = "\n".join(filter(None, [d.get("notes") or "", *data_lines]))
        if d.get("elnRef"):
            notes += f"\nELN: {d['elnRef']}"
        n = re.match(r"\d+", code)
        ProjectCompound.objects.create(
            project=project,
            compound=compound,
            number=code,
            name=name[:255],
            sort_key=int(n.group(0)) * 10 if n else 9999,
            notes=notes.strip(),
        )
        if d.get("data"):
            r.warnings.append(
                f"Compound {code}: characterisation kept as notes; link it to the product "
                "row of its experiment to use it in the SI."
            )
        r.add("compounds", True)


def _papers(data, projects, user, r: Report) -> None:
    for _, d in _rows(data, "papers"):
        project = projects.get(str(d.get("projectId")))
        doi = re.sub(
            r"^(https?://(dx\.)?doi\.org/|doi:\s*)", "", (d.get("doi") or "").strip(), flags=re.I
        )[:200]
        title = (d.get("title") or "").strip()[:400]
        if project is None or not (doi or title):
            r.add("papers", False)
            continue
        same = Paper.objects.filter(project=project)
        if (doi and same.filter(doi=doi).exists()) or (
            not doi and same.filter(title=title).exists()
        ):
            r.add("papers", False)
            continue
        try:
            year = int(d.get("year")) if d.get("year") else None
        except (TypeError, ValueError):
            year = None
        Paper.objects.create(
            project=project,
            doi=doi,
            title=title,
            authors=(d.get("authors") or "")[:400],
            journal=(d.get("journal") or "")[:200],
            year=year,
            url=(d.get("url") or "")[:200] if str(d.get("url") or "").startswith("http") else "",
            status=PAPER_STATUS.get(d.get("status"), "to_read"),
            notes=d.get("notes") or "",
            added_by=user,
        )
        r.add("papers", True)


def _people(data, group, r: Report) -> None:
    for _, d in _rows(data, "people"):
        name = (d.get("name") or "").strip()[:150]
        if not name or Collaborator.objects.filter(group=group, name=name).exists():
            r.add("collaborators", False)
            continue
        email = d.get("email") or ""
        Collaborator.objects.create(
            group=group,
            name=name,
            affiliation=(d.get("affiliation") or "")[:200],
            role=(d.get("role") or "")[:120],
            email=email if re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) else "",
            status=PEOPLE_STATUS.get(d.get("status"), "active"),
            last_contact=_date(d.get("lastContact")),
            notes=d.get("notes") or "",
        )
        r.add("collaborators", True)


def _log(data, projects, user, r: Report) -> None:
    for _, d in _rows(data, "log"):
        project = projects.get(str(d.get("projectId")))
        text = (d.get("text") or "").strip()
        day = _date(d.get("date")) or date.today()
        if (
            project is None
            or not text
            or ProjectLogEntry.objects.filter(project=project, date=day, text=text).exists()
        ):
            r.add("log entries", False)
            continue
        ProjectLogEntry.objects.create(project=project, author=user, date=day, text=text)
        r.add("log entries", True)
    for _, d in _rows(data, "fmlinks"):
        project = projects.get(str(d.get("projectId")))
        url = str(d.get("url") or "")
        if project is None or not url.startswith("http"):
            r.add("links", False)
            continue
        label = (d.get("label") or url)[:300]
        if ProjectLogEntry.objects.filter(project=project, link=url[:500]).exists():
            r.add("links", False)
            continue
        ProjectLogEntry.objects.create(
            project=project, author=user, date=date.today(), text=f"Link: {label}", link=url[:500]
        )
        r.add("links", True)
