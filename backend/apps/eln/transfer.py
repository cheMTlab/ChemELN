"""Move a lab book between CheMTlab instances (or keep a portable copy): JSON export/import.

Everything written in the entries travels: narrative, conditions, reaction, stoichiometry,
characterisation, literature, steps, comments. Inventory bottles do not (they belong to the
other site): rows keep the substance, amounts and what was used. Attachments are listed by name
only. Signatures do not travel either: an imported entry is a copy, not the signed original."""

from __future__ import annotations

from django.db import transaction

from .models import Comment, Experiment, Notebook, ReactionComponent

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
    "completed_on",
]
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
    "notes",
    "used_mass_mg",
    "used_volume_ml",
    "addition",
    "characterization",
]


def _jsonable(v):
    if hasattr(v, "isoformat"):
        return v.isoformat()
    return v


def export_notebook(nb: Notebook) -> dict:
    exps = []
    for e in nb.experiments.order_by("created_at").prefetch_related(
        "components", "comments", "attachments"
    ):
        exps.append(
            {
                **{f: _jsonable(getattr(e, f)) for f in EXP_FIELDS},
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
            }
        )
    return {
        "format": FORMAT,
        "version": VERSION,
        "notebook": {
            "title": nb.title,
            "prefix": nb.prefix,
            "description": nb.description,
            "owner": nb.owner.display_name,
        },
        "experiments": exps,
    }


class ImportError_(ValueError):
    pass


@transaction.atomic
def import_notebook(data: dict, *, group, owner, user, prefix: str | None = None) -> Notebook:
    from .models import prefix_taken

    if data.get("format") != FORMAT:
        raise ImportError_("Not a CheMTlab lab-book export.")
    if int(data.get("version", 0)) > VERSION:
        raise ImportError_("This export comes from a newer CheMTlab: update first.")
    meta = data.get("notebook") or {}
    prefix = (prefix or meta.get("prefix") or owner.notebook_prefix()).upper()[:8]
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
        fields = {f: raw.get(f) for f in EXP_FIELDS if f in raw and f != "code"}
        for f in ("tags", "literature", "steps"):
            fields[f] = fields.get(f) or []
        for f in ("started_on", "completed_on"):
            fields[f] = fields.get(f) or None
        for f in list(fields):
            if fields[f] is None and f not in ("rating", "started_on", "completed_on"):
                fields.pop(f)
        code = raw.get("code") or ""
        old = code.rsplit("-", 1)
        keep = (
            len(old) == 2
            and old[0].upper() == prefix
            and old[1].isdigit()
            and not Experiment.objects.filter(code=code.upper()).exists()
        )
        exp = Experiment(group=group, notebook=nb, owner=owner, **fields)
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
        for c in raw.get("comments") or []:
            Comment.objects.create(
                experiment=exp,
                author=user,
                text=f"{c.get('author', '')} ({c.get('at', '')[:10]}): {c.get('text', '')}",
            )
    return nb
