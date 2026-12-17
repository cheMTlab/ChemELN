"""What an accepted idea becomes in the rest of CheMTlab, and how its state follows the
objects it created (docs/project-organizer.md §3):

- synthesis → a planned experiment in the worker's lab book (with the safety check);
- computational → a calculation draft, launched only on confirmation;
- characterisation → a characterisation request;
- always → a task with the usual duration of its kind (it feeds the Daily work planner).

When the experiment, the calculation or the request changes state, the task and the idea
follow, and the idea's author is told.
"""

from __future__ import annotations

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

S = IdeaStatus
DEFAULT_COMPUTE = "xtb_opt"
DEFAULT_TECHNIQUE = "¹H NMR"


class AcceptError(ValueError):
    pass


# --- acceptance ------------------------------------------------------------------------------
def on_accept(idea: Idea, decider) -> Task:
    """Create the objects an accepted idea stands for. Runs inside the acceptance's
    transaction: if anything is missing (no lab book), nothing is accepted."""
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
    if idea.kind == IdeaKind.SYNTHESIS:
        task.experiment = _plan_experiment(idea, worker)
        task.experiment.refresh_from_db()
        from apps.eln.safety import assess

        idea.safety = assess(task.experiment)
        Idea.objects.filter(pk=idea.pk).update(safety=idea.safety)
    elif idea.kind == IdeaKind.COMPUTATIONAL:
        task.compute_draft = compute_draft(idea)
    elif idea.kind == IdeaKind.CHARACTERISATION:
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


def _plan_experiment(idea: Idea, worker) -> Experiment:
    group = idea.project.group
    nb = (
        Notebook.objects.filter(owner=worker, group=group, is_active=True)
        .order_by("-updated_at")
        .first()
    )
    if nb is None:
        raise AcceptError(
            f"{worker.display_name} has no active lab book in {group.name}: "
            "the PI opens one under Lab books, then the idea can be accepted."
        )
    aim = idea.text.strip()
    aim = (
        aim + "\n\n" if aim else ""
    ) + f"From the idea “{idea.title}” ({idea.author.display_name})."
    exp = Experiment.objects.create(
        group=group,
        project=idea.project,
        notebook=nb,
        owner=worker,
        title=idea.title[:255],
        status=ExperimentStatus.DRAFT,
        aim=aim,
        reaction_smiles=idea.reaction_smiles,
        template=idea.template,
        literature=[{"doi": d, "citation": "", "note": "from the idea"} for d in idea.dois],
    )
    from apps.eln.services import apply_template

    apply_template(exp)
    if idea.smiles and not exp.components.filter(role=ComponentRole.PRODUCT).exists():
        ReactionComponent.objects.create(
            experiment=exp, role=ComponentRole.PRODUCT, name="Target", smiles=idea.smiles
        )
    return exp


def compute_draft(idea: Idea) -> dict:
    from apps.chemistry.models import ComputeJob

    allowed = {k for k, _ in ComputeJob.KINDS}
    kind = idea.compute_kind if idea.compute_kind in allowed else DEFAULT_COMPUTE
    return {"kind": kind, "smiles": idea.smiles, "title": idea.title[:200]}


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
    if mol is None:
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
