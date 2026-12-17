"""Move a lab book between CheMTlab instances (or keep a portable copy): JSON export/import.

Everything written in the entries travels: narrative, conditions, reaction, stoichiometry,
characterisation, literature, steps, comments. Inventory bottles do not (they belong to the
other site): rows keep the substance, amounts and what was used. Attachments are listed by name
only. Signatures do not travel either: an imported entry is a copy, not the signed original."""

from __future__ import annotations

from django.db import transaction

from .models import AnalyticalData, Comment, Experiment, Notebook, ReactionComponent

FORMAT = "chemtlab-notebook"
VERSION = 1

EXP_FIELDS = [
    "code",
    "title",
    "kind",
    "status",
    "tags",
    "aim",
    "procedure",
    "observations",
    "conclusion",
    "reaction_rxn",
    "reaction_smiles",
    "temperature",
    "duration",
    "atmosphere",
    "solvent",
    "workup",
    "reaction_type",
    "rating",
    "literature",
    "steps",
    "started_on",
    "finished_on",
    "outcome",
    "exploratory",
    "short_note",
    "is_final",
    "reference",
    "scheme_above_text",
    "scheme_below_text",
]
# old exports: statuses and field names before the abspace lab book
_OLD_STATUS = {"planned": ("draft", None), "failed": ("completed", "failed")}
COMP_FIELDS = [
    "role",
    "position",
    "name",
    "smiles",
    "mw",
    "density",
    "purity",
    "molarity",
    "equivalents",
    "is_limiting",
    "step",
    "from_previous",
    "mmol",
    "mass_mg",
    "volume_ml",
    "actual_mass_mg",
    "product_purity",
    "yield_percent",
    "outcomes",
    "notes",
    "used_mass_mg",
    "used_volume_ml",
    "addition",
    "characterization",
]
# analysis field → longest text kept (None = any)
ANALYSIS_FIELDS = {
    "name": 200,
    "document_type": 64,
    "parameters": None,
    "result_type": 100,
    "result_value": None,
}


def _jsonable(v):
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return v


def export_notebook(nb: Notebook) -> dict:
    exps = []
    for e in nb.experiments.order_by("created_at").prefetch_related(
        "components", "comments", "attachments", "analyses"
    ):
        exps.append(
            {
                **{f: _jsonable(getattr(e, f)) for f in EXP_FIELDS},
                "project_name": e.project.name if e.project_id else "",
                "signed": bool(e.signed_at),
                "components": [{f: getattr(c, f) for f in COMP_FIELDS} for c in e.components.all()],
                "comments": [
                    {
                        "author": c.author.display_name,
                        "text": c.text,
                        "at": c.created_at.isoformat(),
                    }
                    for c in e.comments.select_related("author")
                ],
                "attachments": [a.name for a in e.attachments.all()],
                "analyses": [{f: getattr(a, f) for f in ANALYSIS_FIELDS} for a in e.analyses.all()],
            }
        )
    return {
        "format": FORMAT,
        "version": VERSION,
        "notebook": {
            "title": nb.title,
            "prefix": nb.prefix,
            "description": nb.description,
            "owner": nb.owner.display_name if nb.owner_id else nb.owner_name,
        },
        "experiments": exps,
    }


def _project_named(group, name):
    """The project of `group` with this name (case-insensitive), or None: the project of an
    entry is always a Project Organizer project; a name with no match is kept as a tag."""
    from .models import Project

    name = (name or "").strip()
    if not name:
        return None
    return Project.objects.filter(group=group, name__iexact=name).first()


class ImportError_(ValueError):
    pass


@transaction.atomic
def import_notebook(data: dict, *, group, owner, user, prefix: str | None = None) -> Notebook:
    from .identity import prefix_taken

    if data.get("format") != FORMAT:
        raise ImportError_("Not a CheMTlab lab-book export.")
    if int(data.get("version", 0)) > VERSION:
        raise ImportError_("This export comes from a newer CheMTlab: update first.")
    meta = data.get("notebook") or {}
    prefix = (prefix or meta.get("prefix") or owner.notebook_prefix()).upper()[:64]
    if prefix_taken(prefix, owner.id):
        raise ImportError_(f"The initials {prefix} are used by someone else here: choose others.")
    nb = Notebook.objects.create(
        group=group,
        owner=owner,
        created_by=user,
        prefix=prefix,
        title=(meta.get("title") or f"Lab book of {owner.display_name}")[:200],
        description=(
            (meta.get("description") or "") + "\n\nImported from another CheMTlab."
        ).strip(),
    )
    for raw in data.get("experiments") or []:
        raw = dict(raw)
        if "completed_on" in raw and "finished_on" not in raw:
            raw["finished_on"] = raw.pop("completed_on")
        if raw.get("status") in _OLD_STATUS:
            raw["status"], outcome = _OLD_STATUS[raw["status"]]
            raw.setdefault("outcome", outcome)
        fields = {f: raw.get(f) for f in EXP_FIELDS if f in raw and f != "code"}
        for f in ("tags", "literature", "steps"):
            fields[f] = fields.get(f) or []
        for f in ("started_on", "finished_on"):
            fields[f] = fields.get(f) or None
        for f in list(fields):
            if fields[f] is None and f not in ("rating", "started_on", "finished_on", "outcome"):
                fields.pop(f)
        code = raw.get("code") or ""
        old = code.rsplit("-", 1)
        keep = (
            len(old) == 2
            and old[0].upper() == prefix
            and old[1].isdigit()
            and not Experiment.objects.filter(code=code.upper()).exists()
        )
        project = _project_named(group, raw.get("project_name"))
        if project is None and (raw.get("project_name") or "").strip():
            tag = f"Project: {raw['project_name'].strip()}"[:200]
            fields["tags"] = [*fields["tags"], tag] if tag not in fields["tags"] else fields["tags"]
        if project is not None:
            fields["exploratory"] = False
        exp = Experiment(group=group, notebook=nb, owner=owner, project=project, **fields)
        if keep:
            exp.code = code.upper()  # same numbers as in the original lab book
        exp.save()
        note = f"Imported{' (signed in the original)' if raw.get('signed') else ''}"
        if raw.get("attachments"):
            note += ". Files not copied: " + ", ".join(raw["attachments"][:20])
        Comment.objects.create(experiment=exp, author=user, text=note)
        for c in raw.get("components") or []:
            ReactionComponent.objects.create(
                experiment=exp, **{f: c[f] for f in COMP_FIELDS if f in c and c[f] is not None}
            )
        for a in raw.get("analyses") or []:
            if (a.get("name") or "").strip():
                AnalyticalData.objects.create(
                    experiment=exp,
                    **{f: str(a.get(f) or "")[:n] for f, n in ANALYSIS_FIELDS.items()},
                )
        for c in raw.get("comments") or []:
            Comment.objects.create(
                experiment=exp,
                author=user,
                text=f"{c.get('author', '')} ({c.get('at', '')[:10]}): {c.get('text', '')}",
            )
    return nb
