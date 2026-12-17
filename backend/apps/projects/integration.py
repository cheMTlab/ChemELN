"""What an accepted idea or a new task becomes in the rest of CheMTlab, and how its state
follows the objects it created (docs/project-organizer.md §3):

- synthesis → a planned experiment in the worker's lab book (with the safety check);
- screening → a screening campaign being designed, in the worker's group;
- computation → a calculation in the worker's Studio: started at once when there is a
  structure, otherwise a draft started from the task;
- characterisation → a characterisation request;
- always → a task with the usual duration of its kind (it feeds the Daily work planner).

A task created by hand opens the same objects when its kind is Synthesis, Screening or
Computation. When the experiment, the campaign, the calculation or the request changes
state, the task and the idea follow, and the idea's author is told.
"""

from __future__ import annotations

import logging
import re

from django.db import transaction
from django.utils import timezone

from apps.eln.models import ComponentRole, Experiment, ExperimentStatus, Notebook, ReactionComponent

from . import kinds as K
from .models import (
    CharacterisationRequest,
    CharRequestStatus,
    Idea,
    IdeaKind,
    IdeaStatus,
    Task,
    TaskStatus,
)

log = logging.getLogger(__name__)
S = IdeaStatus
DEFAULT_COMPUTE = "xtb_opt"
DEFAULT_TECHNIQUE = "¹H NMR"
# what an idea of each kind opens (see kinds.LINKED for tasks made by hand)
IDEA_OPENS = {
    IdeaKind.SYNTHESIS: "experiment",
    IdeaKind.SCREENING: "campaign",
    IdeaKind.COMPUTATIONAL: "calculation",
}


class AcceptError(ValueError):
    pass


# --- acceptance ------------------------------------------------------------------------------
def on_accept(idea: Idea, decider) -> Task:
    """Create the task and the objects an accepted idea stands for. Runs inside the
    acceptance's transaction: if anything is missing (no lab book), nothing is accepted."""
    worker = idea.worker
    project = idea.project
    kinds = K.kinds_for(project.group, worker)
    kind = K.kind_named(kinds, K.IDEA_KIND.get(idea.kind, "Other")) or K.guess_kind(
        idea.title, kinds
    )
    task = Task(
        project=project,
        title=idea.title[:200],
        assignee=worker,
        assigned_by=decider,
        kind=kind,
        due=idea.due,
        priority=idea.priority or 2,
        idea=idea,
        notes=idea.text,
    )
    if idea.kind == IdeaKind.CHARACTERISATION:
        task.char_request = CharacterisationRequest.objects.create(
            project=project,
            experiment=idea.experiment,
            smiles=idea.smiles,
            label=idea.title[:200],
            technique=idea.technique or DEFAULT_TECHNIQUE,
            assignee=worker,
            requested_by=decider,
        )
        task.experiment = idea.experiment
        task.save()
        return task
    opens = IDEA_OPENS.get(idea.kind, "")
    _open(task, opens, idea=idea)
    task.save()
    if opens == "experiment":
        from apps.eln.safety import assess

        task.experiment.refresh_from_db()
        idea.safety = assess(task.experiment)
        Idea.objects.filter(pk=idea.pk).update(safety=idea.safety)
    if opens == "calculation":
        start_if_ready(task)
    return task


def open_linked(task: Task, smiles: str = "") -> str:
    """For a task made by hand: open the experiment, campaign or calculation its kind stands
    for. Returns what was opened ('' when the kind opens nothing or it is already open)."""
    opens = K.linked_to(task.kind)
    if not opens or _already_open(task, opens):
        return ""
    _open(task, opens, smiles=smiles)
    task.save()
    if opens == "calculation":
        start_if_ready(task)
    return opens


def _already_open(task: Task, opens: str) -> bool:
    return {
        "experiment": bool(task.experiment_id),
        "campaign": bool(task.campaign_id),
        "calculation": bool(task.compute_job_id or task.compute_draft),
    }[opens]


def _open(task: Task, opens: str, idea: Idea | None = None, smiles: str = "") -> None:
    worker, project = task.assignee, task.project
    origin = (
        f"From the idea “{idea.title}” ({idea.author.display_name})."
        if idea
        else f"From the task “{task.title}” in {project.name}."
    )
    text = (idea.text if idea else task.notes).strip()
    smiles = (idea.smiles if idea else smiles) or ""
    if opens == "experiment":
        task.experiment = _plan_experiment(
            project,
            worker,
            task.title,
            (text + "\n\n" if text else "") + origin,
            smiles=smiles,
            reaction_smiles=idea.reaction_smiles if idea else "",
            template=idea.template if idea else None,
            dois=idea.dois if idea else [],
        )
    elif opens == "campaign":
        task.campaign = _plan_campaign(
            project,
            worker,
            task.title,
            (text + "\n\n" if text else "") + origin,
            reaction_smiles=idea.reaction_smiles if idea else "",
            source=idea.experiment if idea else None,
        )
    elif opens == "calculation":
        task.compute_draft = compute_draft(task.title, smiles, idea.compute_kind if idea else "")


def _notebook(worker, group) -> Notebook | None:
    return (
        Notebook.objects.filter(owner=worker, group=group, is_active=True)
        .order_by("-updated_at")
        .first()
    )


def _plan_experiment(
    project, worker, title, aim, smiles="", reaction_smiles="", template=None, dois=()
) -> Experiment:
    group = project.group
    nb = _notebook(worker, group)
    if nb is None:
        raise AcceptError(
            f"{worker.display_name} has no active lab book in {group.name}: "
            "the PI opens one under Lab books, then try again."
        )
    exp = Experiment.objects.create(
        group=group,
        project=project,
        notebook=nb,
        owner=worker,
        title=title[:255],
        status=ExperimentStatus.DRAFT,
        aim=aim,
        reaction_smiles=reaction_smiles or "",
        template=template,
        literature=[{"doi": d, "citation": "", "note": "from the idea"} for d in dois],
    )
    from apps.eln.services import apply_template

    apply_template(exp)
    if smiles and not exp.components.filter(role=ComponentRole.PRODUCT).exists():
        ReactionComponent.objects.create(
            experiment=exp, role=ComponentRole.PRODUCT, name="Target", smiles=smiles
        )
    return exp


def _plan_campaign(project, worker, title, objective, reaction_smiles="", source=None):
    from apps.screening.models import Campaign, CampaignStatus

    return Campaign.objects.create(
        group=project.group,
        project=project,
        notebook=_notebook(worker, project.group),
        source_experiment=source,
        owner=worker,
        title=title[:255],
        objective=objective,
        reaction_smiles=reaction_smiles or (source.reaction_smiles if source else ""),
        status=CampaignStatus.DESIGN,
    )


def compute_draft(title: str, smiles: str = "", kind: str = "") -> dict:
    from apps.chemistry.models import ComputeJob

    allowed = {k for k, _ in ComputeJob.KINDS}
    kind = kind if kind in allowed else DEFAULT_COMPUTE
    return {"kind": kind, "smiles": smiles or "", "title": title[:200]}


def start_if_ready(task: Task):
    """Start the drafted calculation in the worker's Studio when it has a structure. If it
    cannot start now (no structure, too many running), the draft waits on the task."""
    if not (task.compute_draft or {}).get("smiles"):
        return None
    try:
        with transaction.atomic():
            return launch(task, task.assignee)
    except LaunchError as e:
        log.info("calculation of task %s left as a draft: %s", task.pk, e)
    except Exception:  # noqa: BLE001 - a structure that cannot be embedded: start it by hand
        log.exception("calculation of task %s could not start", task.pk)
    return None


class LaunchError(ValueError):
    pass


@transaction.atomic
def launch(task: Task, user):
    """Start the drafted calculation of a task, as `user` (the job is theirs)."""
    from rdkit import Chem

    from apps.chemistry import compute
    from apps.chemistry.compchem import embed_3d, xyz_block
    from apps.chemistry.models import ComputeJob
    from apps.chemistry.studio_views import MAX_ACTIVE

    if task.compute_job_id:
        raise LaunchError("This calculation has already been started.")
    d = task.compute_draft or {}
    mol = Chem.MolFromSmiles(d.get("smiles") or "")
    if mol is None or mol.GetNumAtoms() == 0:
        raise LaunchError("The idea has no structure to calculate: add a SMILES first.")
    active = ComputeJob.objects.filter(user=user, status__in=["queued", "running"]).count()
    if active >= MAX_ACTIVE:
        raise LaunchError(f"You already have {MAX_ACTIVE} calculations waiting or running.")
    geom = embed_3d(mol)
    job = ComputeJob.objects.create(
        user=user,
        kind=d.get("kind") or DEFAULT_COMPUTE,
        title=d.get("title", "")[:200],
        smiles=Chem.MolToSmiles(mol),
        input_xyz=xyz_block(geom.mol, d.get("title", "")),
        experiment=task.experiment,
    )
    task.compute_job = job
    task.save(update_fields=["compute_job", "updated_at"])
    if task.idea_id:
        system_move(task.idea, S.IN_PROGRESS, "")
    transaction.on_commit(lambda: compute.dispatch(job))
    return job


# --- the idea follows its objects ------------------------------------------------------------
def system_move(idea: Idea, to: str, outcome: str) -> bool:
    """Move an idea because something it created changed (no person decides)."""
    from . import access, ideas

    idea.refresh_from_db()
    if to == idea.status or to not in access.TRANSITIONS.get(idea.status, set()):
        return False
    idea.status = to
    if outcome:
        idea.outcome = outcome
    idea.save()
    verb = {S.IN_PROGRESS: "started", S.DONE: "done", S.FAILED: "failed"}.get(to, to)
    ideas.tell(
        idea,
        None,
        "idea_status",
        f"Idea {verb}: {idea.title}",
        outcome or f"The idea is now {S(to).label.lower()}.",
    )
    return True


def _finish_tasks(tasks, when=None) -> list[Task]:
    done = []
    for t in tasks.exclude(status__in=[TaskStatus.DONE, TaskStatus.CANCELLED]):
        t.status, t.done_at = TaskStatus.DONE, (when or timezone.localdate())
        t.save(update_fields=["status", "done_at", "updated_at"])
        done.append(t)
    return done


def _ideas_of(tasks) -> list[Idea]:
    ids = {t.idea_id for t in tasks if t.idea_id}
    return list(Idea.objects.filter(pk__in=ids))


def experiment_changed(exp: Experiment) -> None:
    tasks = Task.objects.filter(experiment=exp, char_request__isnull=True)
    if not tasks.exists():
        return
    if exp.status == ExperimentStatus.IN_PROGRESS:
        for idea in _ideas_of(tasks):
            if idea.status == S.ACCEPTED:
                system_move(idea, S.IN_PROGRESS, "")
    elif exp.status in (ExperimentStatus.COMPLETED, ExperimentStatus.DISCARDED):
        _finish_tasks(tasks)
        ok = exp.status == ExperimentStatus.COMPLETED and exp.outcome != "failed"
        best = (
            exp.components.filter(role=ComponentRole.PRODUCT, yield_percent__isnull=False)
            .order_by("-yield_percent")
            .values_list("yield_percent", flat=True)
            .first()
        )
        text = f"{exp.code} {'completed' if ok else 'failed'}" + (
            f", yield {best:.0f}%" if ok and best is not None else ""
        )
        for idea in _ideas_of(tasks):
            system_move(idea, S.DONE if ok else S.FAILED, text)


def compute_job_changed(job) -> None:
    if job.status not in ("done", "failed"):
        return
    tasks = Task.objects.filter(compute_job=job)
    finished = _finish_tasks(tasks)
    if not finished:
        return
    ok = job.status == "done"
    text = f"Calculation {job.get_kind_display()} {'finished' if ok else 'failed'}" + (
        f": E = {job.energy_eh:.6f} Eh" if ok and job.energy_eh is not None else ""
    )
    if not ok and job.error:
        text += f" ({job.error[:200]})"
    for idea in _ideas_of(finished):
        system_move(idea, S.DONE if ok else S.FAILED, text)


def campaign_changed(campaign) -> None:
    """A screening campaign started or finished: its tasks and ideas follow."""
    from apps.screening.models import CampaignStatus, RunStatus

    tasks = Task.objects.filter(campaign=campaign)
    if not tasks.exists():
        return
    if campaign.status == CampaignStatus.RUNNING:
        for idea in _ideas_of(tasks):
            if idea.status == S.ACCEPTED:
                system_move(idea, S.IN_PROGRESS, "")
    elif campaign.status == CampaignStatus.COMPLETED:
        finished = _finish_tasks(tasks)
        runs = campaign.runs.all()
        done = runs.filter(status=RunStatus.DONE).count()
        text = f"Screening “{campaign.title}” completed: {done} of {runs.count()} runs done"
        for idea in _ideas_of(finished):
            system_move(idea, S.DONE, text)


# --- characterisation files ------------------------------------------------------------------
NUCLEI = {
    "1h": ["1h", "proton", "h1"],
    "13c": ["13c", "c13", "carbon"],
    "19f": ["19f", "f19"],
    "31p": ["31p", "p31"],
    "11b": ["11b", "b11"],
    "29si": ["29si", "si29"],
    "15n": ["15n", "n15"],
}
SUPERSCRIPT = str.maketrans("¹²³⁴⁵⁶⁷⁸⁹⁰", "1234567890")


def technique_key(technique: str) -> str:
    t = technique.translate(SUPERSCRIPT).lower()
    observed = re.sub(r"\{[^}]*\}", "", t)  # ¹³C{¹H}: ¹³C observed, ¹H decoupled
    for nucleus in NUCLEI:
        if nucleus in observed and "nmr" in t:
            return f"nmr_{nucleus}"
    for key, words in [
        ("hrms", ["hrms"]),
        ("ms", ["lrms", "mass"]),
        ("ir", ["ir"]),
        ("hplc", ["hplc", "sfc", "ee"]),
        ("xray", ["x-ray", "xray", "crystal"]),
        ("ea", ["elemental", "ea", "chn"]),
        ("alpha", ["[α]", "alpha", "rotation"]),
        ("uv", ["uv"]),
    ]:
        if any(re.search(rf"(^|[^a-z]){re.escape(w)}($|[^a-z])", t) for w in words):
            return key
    return t.strip()


def match_file(technique: str, name: str, kind: str) -> str:
    """Does an uploaded file satisfy a request? 'yes', 'maybe' (a person confirms) or 'no'."""
    key = technique_key(technique)
    tokens = set(re.split(r"[^a-z0-9]+", name.lower()))
    kind = (kind or "").lower()
    if key.startswith("nmr_"):
        nucleus = key[4:]
        if tokens & set(NUCLEI[nucleus]):
            return "yes"
        other = {n for n, words in NUCLEI.items() if tokens & set(words)}
        if other:
            return "no"
        return "maybe" if kind == "nmr" or "nmr" in tokens or "fid" in tokens else "no"
    if key == "hrms":
        if "hrms" in tokens:
            return "yes"
        return "maybe" if kind in ("ms", "hrms") or name.lower().endswith(".mzml") else "no"
    if key == "xray":
        return "yes" if tokens & {"xray", "cif"} or name.lower().endswith(".cif") else "no"
    if key in tokens or key == kind:
        return "yes"
    return "no"


def attachment_added(att) -> None:
    reqs = CharacterisationRequest.objects.filter(
        experiment=att.experiment_id,
        status__in=[CharRequestStatus.OPEN, CharRequestStatus.IN_PROGRESS],
    )
    for req in reqs:
        verdict = match_file(req.technique, att.name, att.kind)
        if verdict == "yes":
            close_request(req, att)
        elif verdict == "maybe":
            req.status, req.attachment = CharRequestStatus.FILE_RECEIVED, att
            req.save(update_fields=["status", "attachment", "updated_at"])
            from apps.notifications.services import notify

            if req.assignee:
                notify(
                    req.assignee,
                    "char_request",
                    f"{att.name}: is it the {req.technique} of {req.label}?",
                    "Confirm the file in the characterisation queue.",
                    f"/projects/{req.project_id}?tab=ideas",
                )


def close_request(req: CharacterisationRequest, att=None) -> None:
    req.status = CharRequestStatus.DONE
    req.attachment = att or req.attachment
    req.closed_at = timezone.now()
    req.save(update_fields=["status", "attachment", "closed_at", "updated_at"])
    finished = _finish_tasks(Task.objects.filter(char_request=req))
    for idea in _ideas_of(finished):
        open_reqs = CharacterisationRequest.objects.filter(
            tasks__idea=idea,
            status__in=[
                CharRequestStatus.OPEN,
                CharRequestStatus.IN_PROGRESS,
                CharRequestStatus.FILE_RECEIVED,
            ],
        )
        if not open_reqs.exists():
            name = req.attachment.name if req.attachment else "confirmed by hand"
            system_move(idea, S.DONE, f"{req.technique} received: {name}")


def request_characterisation(pc, techniques, assignee, requester, notes="") -> list:
    """One request and one task per technique for a compound of the register."""
    from . import kinds as K

    kinds = K.kinds_for(pc.project.group, assignee)
    kind = K.kind_named(kinds, "Characterization")
    row = pc.best_component()
    exp = row.experiment if row else None
    made = []
    for tech in dict.fromkeys(t.strip() for t in techniques if t.strip()):
        req = CharacterisationRequest.objects.create(
            project=pc.project,
            project_compound=pc,
            experiment=exp,
            smiles=pc.compound.smiles,
            label=f"{pc.number} {pc.display_name}".strip()[:200],
            technique=tech[:40],
            assignee=assignee,
            requested_by=requester,
            notes=notes[:300],
        )
        Task.objects.create(
            project=pc.project,
            title=f"{tech} of {pc.number or pc.display_name}"[:200],
            assignee=assignee,
            assigned_by=requester,
            kind=kind,
            experiment=exp,
            char_request=req,
        )
        made.append(req)
    if assignee.pk != requester.pk:
        from apps.notifications.services import notify

        notify(
            assignee,
            "char_request",
            f"{requester.display_name} asks for {', '.join(r.technique for r in made)}",
            f"Compound {pc.number} {pc.display_name}",
            "/projects/characterisation",
        )
    return made


def cancel_request(req) -> None:
    req.status = CharRequestStatus.CANCELLED
    req.closed_at = timezone.now()
    req.save(update_fields=["status", "closed_at", "updated_at"])
    for t in Task.objects.filter(char_request=req).exclude(status=TaskStatus.DONE):
        t.status = TaskStatus.CANCELLED
        t.save(update_fields=["status", "updated_at"])
