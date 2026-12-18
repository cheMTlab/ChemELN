"""Lab-book rules ported from abspace (spec_backend §1–§7): personal and shared lab books,
experiment codes CODE-NNN with floating drafts, status/dates/outcome, signing and
countersigning, copies, templates, trash, quick notes, text conflicts, pathway.

Errors are `LabBookError(status, message)`; the views turn them into HTTP responses
`{"detail": message}` (abspace 422 → 400 here, the DRF convention of ChemELN).
"""

from __future__ import annotations

import datetime
import html
import re
from collections.abc import Callable
from zoneinfo import ZoneInfo

from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework.exceptions import APIException

from apps.orgs.models import Membership, Role

from . import identity, permissions
from .models import (
    FINISHED_STATUSES,
    ComponentRole,
    ElnEvent,
    Experiment,
    ExperimentStatus,
    ExperimentTemplate,
    Notebook,
    ReactionComponent,
    ScreeningVariant,
    SynthesisCode,
    code_number,
    next_experiment_code,
)
from .rich_text import MAX_LENGTH, TextTooLong, clean_rich_text


class LabBookError(APIException):
    """An abspace rule refused the request: `{"detail": message}` with this HTTP status."""

    def __init__(self, status: int, message: str):
        super().__init__(detail=message)
        self.status_code = self.status = status
        self.message = message


def _raise(problem: tuple[int, str] | None) -> None:
    if problem:
        raise LabBookError(*problem)


NOT_FOUND = "Experiment not found"
SIGNED_LOCKED = "Experiment signed: it can no longer be edited"
TRASHED = "Experiment in the trash: restore it to edit it"
NOT_AUTHOR = "You can only edit and sign your own experiments"
SIGNED_NOT_REMOVABLE = "Experiment signed: it cannot be deleted or moved to the trash"
COPY_SUFFIX = " (copy)"
DEFAULT_SCREENING_COLUMNS = ["Solvent", "Temperature (°C)", "Time"]
PATHWAY_LIMIT = 200
ROME = ZoneInfo("Europe/Rome")
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

# rich-text fields: abspace name → ChemELN field
RICH_TEXT_FIELDS = {"procedure": "procedure", "notes": "observations", "reference": "reference"}
_TEXT_LABELS = {"procedure": "Procedure", "observations": "Notes", "reference": "Reference"}


def today() -> datetime.date:
    return timezone.localdate()


# --- lab books -------------------------------------------------------------------------------


def notebook_by_code(code: str) -> Notebook | None:
    return Notebook.objects.filter(prefix__iexact=(code or "").strip()).first()


def own_notebook(user) -> Notebook | None:
    """The personal lab book: the user's first lab book not archived, else their first one."""
    books = Notebook.objects.filter(owner=user).order_by("created_at")
    return books.filter(archived_at__isnull=True, is_active=True).first() or books.first()


def _home_group(user):
    from apps.orgs.models import ResearchGroup

    m = (
        Membership.objects.filter(user=user, role__in=list(permissions.ELN_ROLES))
        .order_by("created_at")
        .first()
    )
    if m:
        return m.group
    if user.is_staff:
        return ResearchGroup.objects.order_by("created_at").first()
    return None


def ensure_own_notebook(user) -> Notebook:
    """abspace _ensure_own_notebook: the personal lab book (code = initials), created at the first
    experiment. 409 when the code belongs to someone else's lab book, or when it is archived."""
    nb = own_notebook(user)
    if nb is None:
        initials = identity.ensure_initials(user)
        group = _home_group(user)
        if group is None:
            raise LabBookError(
                409,
                "You are not a member of any research group: ask the administrator to add you "
                "to one before writing in the lab book",
            )
        try:
            with transaction.atomic():
                nb, _ = Notebook.objects.get_or_create(
                    prefix=initials,
                    defaults={
                        "title": f"Lab book {initials}",
                        "owner": user,
                        "owner_name": user.get_full_name()[:100],
                        "group": group,
                        "created_by": user,
                    },
                )
        except IntegrityError:
            nb = notebook_by_code(initials)
        if nb is None or nb.owner_id != user.id:
            raise LabBookError(
                409,
                f"Lab book {initials} already exists and is not yours: ask the administrator to "
                "change your initials",
            )
    _raise(permissions.notebook_archived_problem(nb))
    return nb


def target_notebook(user, notebook_code: str | None = None, notebook_id=None) -> Notebook:
    """Where a new experiment goes: the lab book named (by code or id), else the personal one."""
    if notebook_id:
        nb = Notebook.objects.filter(pk=notebook_id).first()
        if nb is None:
            raise LabBookError(400, "This lab book does not exist: create it first")
    elif notebook_code and notebook_code.strip():
        nb = notebook_by_code(notebook_code)
        if nb is None:
            raise LabBookError(
                400, f"Lab book {notebook_code.strip().upper()} does not exist: create it first"
            )
    else:
        return ensure_own_notebook(user)
    _raise(permissions.notebook_write_problem(user, nb))
    return nb


def preview_own_next_code(user) -> dict:
    nb = own_notebook(user)
    if nb is not None:
        _raise(permissions.notebook_archived_problem(nb))
        return {"code": next_experiment_code(nb), "notebook_code": nb.prefix}
    initials = (
        user.initials or identity.pick_initials(user.email, user.get_full_name(), user.id)
    ).upper()
    return {"code": f"{initials}-1", "notebook_code": initials}


def preview_next_code(user, code: str) -> dict:
    nb = notebook_by_code(code)
    if nb is None:
        raise LabBookError(404, f"Lab book {code.strip().upper()} does not exist")
    _raise(permissions.notebook_write_problem(user, nb))
    return {"code": next_experiment_code(nb), "notebook_code": nb.prefix}


def check_id(param: str, value) -> None:
    """A filter that takes an id: anything else is 400, not a server error."""
    import uuid

    try:
        uuid.UUID(str(value))
    except ValueError:
        raise LabBookError(400, f"{param} must be an id (UUID), not {str(value)[:40]!r}") from None


def _author_filter(user, field: str, group_id=None, mine=False, people=None) -> Q:
    """Sidebar filters on the author (abspace _author_filter)."""
    q = Q()
    if people:
        related = Q(**{f"{field}_id__in": related_people(user, people)})
        q &= (related | Q(**{f"{field}_id": user.id})) if mine else related
    elif mine:
        q &= Q(**{f"{field}_id": user.id})
    if group_id:
        check_id("group_id", group_id)
        q &= Q(
            **{f"{field}_id__in": Membership.objects.filter(group_id=group_id).values("user_id")}
        )
    return q


PEOPLE = ("students", "researchers", "professors", "phds", "postdocs", "group")
_ROLES_OF = {"phds": [Role.PHD], "postdocs": [Role.POSTDOC]}


def related_people(user, people: str) -> set:
    """abspace related_authors: my students / my researchers / my professors; and the quick
    filters of the Experiment panel: my PhDs / my PostDocs (of the groups I lead, or whom I
    supervise in a project) and my group (every member of the groups where I hold a lab-book
    role)."""
    from apps.projects.models import ProjectMember

    if people not in PEOPLE:
        raise LabBookError(
            400, "people must be students, researchers, professors, phds, postdocs or group"
        )
    led = permissions.led_group_ids(user)
    mine = set(
        Membership.objects.filter(
            user=user, role__in=[Role.POSTDOC, Role.PHD, Role.STUDENT]
        ).values_list("group_id", flat=True)
    )
    out: set = set()
    if people == "group":
        groups = permissions.eln_group_ids(user)
        out |= set(
            Membership.objects.filter(
                group__in=groups, role__in=list(permissions.ELN_ROLES)
            ).values_list("user_id", flat=True)
        )
        return out | {user.id}  # the whole group, me included
    if people in _ROLES_OF:
        roles = _ROLES_OF[people]
        if led:
            out |= set(
                Membership.objects.filter(group__in=led, role__in=roles).values_list(
                    "user_id", flat=True
                )
            )
        supervised = ProjectMember.objects.filter(supervisor=user).values_list("user_id", flat=True)
        out |= set(
            Membership.objects.filter(user_id__in=list(supervised), role__in=roles).values_list(
                "user_id", flat=True
            )
        )
    elif people == "students":
        out |= set(ProjectMember.objects.filter(supervisor=user).values_list("user_id", flat=True))
        if led:
            out |= set(
                Membership.objects.filter(group__in=led, role=Role.STUDENT).values_list(
                    "user_id", flat=True
                )
            )
    elif people == "researchers":
        if led:
            out |= set(
                Membership.objects.filter(
                    group__in=led, role__in=[Role.POSTDOC, Role.PHD]
                ).values_list("user_id", flat=True)
            )
        sup = ProjectMember.objects.filter(user=user, supervisor__isnull=False).values_list(
            "supervisor_id", flat=True
        )
        out |= set(
            Membership.objects.filter(
                user_id__in=list(sup), role__in=[Role.POSTDOC, Role.PHD]
            ).values_list("user_id", flat=True)
        )
    else:
        if mine:
            out |= set(
                Membership.objects.filter(group__in=mine, role=Role.PI).values_list(
                    "user_id", flat=True
                )
            )
        sup = ProjectMember.objects.filter(user=user, supervisor__isnull=False).values_list(
            "supervisor_id", flat=True
        )
        out |= set(
            Membership.objects.filter(user_id__in=list(sup), role=Role.PI).values_list(
                "user_id", flat=True
            )
        )
    out.discard(user.id)
    return out


def notebook_summary(nb: Notebook, user, experiment_count: int | None = None) -> dict:
    if experiment_count is None:
        experiment_count = permissions.readable_experiments(nb.experiments.all(), user).count()
    return {
        "id": str(nb.id),
        "code": nb.prefix,
        "name": nb.title,
        "description": nb.description,
        "owner_name": nb.owner_name or (nb.owner.display_name if nb.owner else ""),
        "owner_user_id": str(nb.owner_id) if nb.owner_id else None,
        "group": str(nb.group_id),
        "experiment_count": experiment_count,
        "archived": nb.archived,
        "can_write": permissions.notebook_write_problem(user, nb) is None,
        "can_manage": permissions.notebook_manage_problem(user, nb) is None,
        "can_archive": permissions.notebook_archive_problem(user, nb) is None,
    }


def visible_notebooks(user, group_id=None, mine=False, people=None):
    """abspace list_notebooks: lab books annotated with `exp_count` (the non-trashed experiments
    the user sees, narrowed by the sidebar filters). Staff see all; others those with
    experiments they see, those whose owner they see, and (PIs) the shared ones."""
    filt = _author_filter(user, "experiments__owner", group_id, mine, people)
    vis = permissions.visible_author_q(user, "experiments__owner")
    qs = Notebook.objects.select_related("owner", "group").annotate(
        exp_count=Count(
            "experiments",
            filter=Q(experiments__deleted_at__isnull=True) & vis & filt,
            distinct=True,
        )
    )
    if not permissions.has_eln(user):
        return qs.none()
    shown = None
    if not user.is_staff:
        shown = permissions.visible_author_q(user, "owner")
        if permissions.is_manager(user):
            shown |= Q(owner__isnull=True)
    if mine or people or group_id:
        owner = _author_filter(user, "owner", group_id, mine, people)
        shown = owner if shown is None else (shown & owner)
    if shown is not None:
        qs = qs.filter(Q(exp_count__gt=0) | shown)
    return qs.order_by("prefix")


def list_notebooks(user, **filters) -> list[dict]:
    return [notebook_summary(nb, user, nb.exp_count) for nb in visible_notebooks(user, **filters)]


def seen_notebook(user, key) -> Notebook:
    """A lab book by code (case-insensitive) or id, 404 if the user does not list it."""
    qs = visible_notebooks(user)
    nb = qs.filter(prefix__iexact=str(key).strip()).first()
    if nb is None:
        try:
            nb = qs.filter(pk=key).first()
        except (ValueError, Exception):  # noqa: BLE001 - not a UUID
            nb = None
    if nb is None:
        raise LabBookError(404, "Lab book not found")
    return nb


CODE_RE = re.compile(r"^[A-Za-z0-9_\-]+$")


def create_notebook(user, code: str, name: str = "", owner_name: str = "", group=None) -> Notebook:
    """abspace create_notebook: a shared (ownerless) lab book, by a PI or staff."""
    if not permissions.is_manager(user):
        raise LabBookError(403, "Only supervising professors and administrators create lab books")
    code = (code or "").strip().upper()
    if not code or len(code) > 64 or not CODE_RE.match(code):
        raise LabBookError(400, "The code is 1–64 letters, digits, - or _")
    if notebook_by_code(code):
        raise LabBookError(409, f"Lab book {code} already exists")
    from apps.accounts.models import User

    if User.objects.filter(initials__iexact=code).exists():
        raise LabBookError(409, f"{code} is a user's initials: choose another code")
    if group is None:
        led = permissions.led_group_ids(user)
        group = Membership.objects.filter(user=user, group__in=led).order_by("created_at").first()
        group = group.group if group else _home_group(user)
    elif not (user.is_staff or group.id in permissions.led_group_ids(user)):
        raise LabBookError(403, "You can only create lab books in the groups you lead")
    if group is None:
        raise LabBookError(400, "Choose the research group of the lab book")
    try:
        return Notebook.objects.create(
            prefix=code,
            title=(name or "").strip()[:200] or f"Lab book {code}",
            owner=None,
            owner_name=(owner_name or "").strip()[:100],
            group=group,
            created_by=user,
        )
    except IntegrityError as e:
        raise LabBookError(409, f"Lab book {code} already exists") from e


def update_notebook(user, key, changes: dict) -> Notebook:
    """abspace update_notebook: rename (manage rule) and archive (role rank). Every request is
    checked, also one that changes nothing."""
    nb = seen_notebook(user, key)
    if "name" in changes or not changes:
        _raise(permissions.notebook_manage_problem(user, nb))
    if "archived" in changes:
        _raise(permissions.notebook_archive_problem(user, nb))
    fields = []
    if "name" in changes:
        name = (changes["name"] or "").strip()
        if not name or len(name) > 200:
            raise LabBookError(400, "The name is 1–200 characters")
        nb.title = name
        fields.append("title")
    if "archived" in changes and bool(changes["archived"]) != nb.archived:
        if changes["archived"]:
            nb.archived_at, nb.is_active = timezone.now(), False
        else:
            nb.archived_at, nb.is_active = None, True
        fields += ["archived_at", "is_active"]
    if fields:
        nb.save(update_fields=[*fields, "updated_at"])
    return nb


@transaction.atomic
def delete_notebook(user, key) -> None:
    nb = seen_notebook(user, key)
    _raise(permissions.notebook_manage_problem(user, nb))
    Notebook.objects.select_for_update().filter(pk=nb.pk).first()
    n = Experiment.objects.filter(notebook=nb).count()
    if n:
        raise LabBookError(
            409,
            f"Lab book {nb.prefix} still has {n} experiment{'s' if n != 1 else ''} (trash "
            "included): only an empty lab book can be deleted",
        )
    from apps.screening.models import Campaign

    if Campaign.objects.filter(notebook=nb).exists():
        raise LabBookError(409, f"Lab book {nb.prefix} still has screening campaigns")
    nb.delete()


# --- codes -----------------------------------------------------------------------------------


def save_with_next_code(nb: Notebook, build: Callable[[str], Experiment]) -> Experiment:
    """abspace _save_with_next_code: lock the lab book row, take the next code, build; on a
    unique-code clash retry once with a fresh code."""
    for attempt in (1, 2):
        try:
            with transaction.atomic():
                Notebook.objects.select_for_update().filter(pk=nb.pk).first()
                return build(next_experiment_code(nb))
        except IntegrityError:
            if attempt == 2:
                raise
    raise AssertionError("unreachable")


def check_manual_code(user, nb: Notebook, code: str) -> str:
    """abspace create_experiment: a code chosen by hand (PIs and staff), CODE-N (no padding)."""
    if not permissions.is_manager(user):
        raise LabBookError(
            403,
            "Only professors and administrators can choose the code by hand: leave it empty and "
            "it is assigned automatically",
        )
    if not re.fullmatch(rf"{re.escape(nb.prefix)}-[1-9]\d*", code):
        raise LabBookError(
            400,
            f"The code must be {nb.prefix}- followed by a number without leading zeros "
            f"(e.g. {nb.prefix}-12)",
        )
    existing = Experiment.objects.filter(code=code).values_list("deleted_at", flat=True).first()
    if existing is not None or Experiment.objects.filter(code=code).exists():
        where = " (in the trash: the code stays taken until it is deleted)" if existing else ""
        raise LabBookError(409, f"An experiment with code {code} already exists{where}")
    return code


def _renumberable(exp: Experiment, with_products: set) -> bool:
    return (
        exp.status == ExperimentStatus.DRAFT
        and exp.signed_at is None
        and exp.deleted_at is None
        and exp.id not in with_products
    )


def _products_coded() -> set:
    return set(
        SynthesisCode.objects.filter(experiment__isnull=False).values_list(
            "experiment_id", flat=True
        )
    )


def start_code(exp: Experiment) -> None:
    """abspace _start_code: a draft leaving Draft takes the first number after the experiments
    already started in its lab book; the drafts in between move up to make room."""
    nb = exp.notebook
    own = code_number(nb.prefix, exp.code) if nb else None
    if own is None or SynthesisCode.objects.filter(experiment=exp).exists():
        return
    Notebook.objects.select_for_update().filter(pk=nb.pk).first()
    others = list(Experiment.objects.select_for_update().filter(notebook=nb).exclude(pk=exp.pk))
    numbers = {e.id: code_number(nb.prefix, e.code) for e in others}
    started = [
        n for e in others if e.status != ExperimentStatus.DRAFT and (n := numbers[e.id]) is not None
    ]
    target = max(started, default=0) + 1
    if target >= own:
        return
    coded = _products_coded()
    movable = sorted(
        (
            e
            for e in others
            if _renumberable(e, coded)
            and numbers[e.id] is not None
            and target <= numbers[e.id] < own
        ),
        key=lambda e: numbers[e.id],
    )
    # every code with the prefix, wherever it lives, stays taken unless it moves
    taken = {
        n
        for c in Experiment.objects.filter(code__istartswith=f"{nb.prefix}-")
        .exclude(pk=exp.pk)
        .values_list("code", flat=True)
        if (n := code_number(nb.prefix, c)) is not None
    } - {numbers[e.id] for e in movable}
    slots = sorted(
        {own, *(numbers[e.id] for e in movable), *(n for n in range(target, own) if n not in taken)}
    )
    if not slots or slots[0] >= own:
        return
    moving = [exp, *movable]
    for e in moving:  # out of the way first: codes are unique
        Experiment.objects.filter(pk=e.pk).update(code=f"{nb.prefix}-tmp{e.pk}")
    for e, number in zip(moving, slots, strict=False):
        e.code = f"{nb.prefix}-{number}"
        Experiment.objects.filter(pk=e.pk).update(code=e.code)


def renumber_drafts(nb: Notebook, freed: int) -> None:
    """abspace _renumber_drafts: after a draft is deleted the later drafts move down, each to
    the lowest free number from the freed one. Started experiments never move."""
    prefix = nb.prefix
    taken = {
        n
        for c in Experiment.objects.filter(code__istartswith=f"{prefix}-").values_list(
            "code", flat=True
        )
        if (n := code_number(prefix, c)) is not None
    }
    coded = _products_coded()
    drafts = [
        e
        for e in Experiment.objects.select_for_update(skip_locked=True).filter(
            notebook=nb,
            status=ExperimentStatus.DRAFT,
            signed_at__isnull=True,
            deleted_at__isnull=True,
        )
        if (n := code_number(prefix, e.code)) is not None and n > freed and e.id not in coded
    ]
    for e in sorted(drafts, key=lambda e: code_number(prefix, e.code)):
        old = code_number(prefix, e.code)
        number = freed
        while number in taken:
            number += 1
        if number >= old:
            continue
        Experiment.objects.filter(pk=e.pk).update(code=f"{prefix}-{number}")
        taken.discard(old)
        taken.add(number)


# --- reading and locking one experiment --------------------------------------------------------


def visible_experiment(user, pk, lock: bool = False) -> Experiment:
    """404 for what the user does not see (trashed: staff only)."""
    qs = Experiment.objects.select_related("notebook", "owner")
    if lock:
        qs = qs.select_for_update(of=("self",))
    exp = permissions.readable_experiments(qs, user, trash=True).filter(pk=pk).first()
    if exp is None:
        raise LabBookError(404, NOT_FOUND)
    return exp


def check_not_trashed(exp: Experiment, user) -> None:
    if exp.deleted_at is not None:
        raise (
            LabBookError(409, TRASHED)
            if permissions.sees_trash(user)
            else LabBookError(404, NOT_FOUND)
        )


def check_author(exp: Experiment, user) -> None:
    if not permissions.may_edit_author(user, exp.owner):
        raise LabBookError(403, NOT_AUTHOR)


def check_editable(exp: Experiment, user) -> Experiment:
    """abspace _check_editable: 404 / 409 trashed / 409 signed / 403 not editor."""
    check_not_trashed(exp, user)
    if exp.signed_at is not None:
        raise LabBookError(409, SIGNED_LOCKED)
    check_author(exp, user)
    return exp


def editable_experiment(user, pk) -> Experiment:
    """Lock (re-read after waiting) and check: every write goes through here."""
    return check_editable(visible_experiment(user, pk, lock=True), user)


# --- text --------------------------------------------------------------------------------------


def clean_text(field: str, value: str | None) -> str:
    """Rich text as stored: '' for nothing readable. 400 when too long."""
    if value is not None and len(value) > MAX_LENGTH * 3 // 2:
        raise LabBookError(400, f"{field}: the text is too long")
    try:
        return clean_rich_text(value) or ""
    except TextTooLong:
        raise LabBookError(
            400,
            f"{field}: the text is too long (at most {MAX_LENGTH} characters with its formatting)",
        ) from None


def text_fingerprint(value: str | None) -> str:
    """'<UTF-8 bytes>-<FNV-1a 32 bit>' of a rich text as stored (None = '')."""
    data = (value or "").encode("utf-8")
    h = 0x811C9DC5
    for byte in data:
        h = ((h ^ byte) * 0x01000193) & 0xFFFFFFFF
    return f"{len(data)}-{h:08x}"


def parse_text_bases(header: str | None) -> dict[str, str]:
    """X-Text-Base: notes=<fp>, procedure=<fp>, reference=<fp> → {model field: fp}."""
    out = {}
    for part in (header or "")[:200].split(","):
        key, _, fp = part.partition("=")
        key = key.strip()
        if key in RICH_TEXT_FIELDS and fp.strip():
            out[RICH_TEXT_FIELDS[key]] = fp.strip()
    return out


def check_text_bases(exp: Experiment, data: dict, bases: dict[str, str]) -> None:
    for field, fp in bases.items():
        if field not in data or data[field] == (getattr(exp, field) or ""):
            continue
        if fp != text_fingerprint(getattr(exp, field)):
            raise LabBookError(
                409,
                f"{_TEXT_LABELS[field]} was changed elsewhere after this page loaded it (another "
                "device or person): your text was not saved. Copy it, reload the page and add it "
                "again.",
            )


def quick_note_stamp(now: datetime.datetime) -> str:
    local = now.astimezone(ROME)
    return f"{local.day} {_MONTHS[local.month - 1]} {local.year}, {local:%H:%M}"


@transaction.atomic
def append_quick_note(user, pk, text: str, field: str = "notes") -> Experiment:
    """abspace append_quick_note: a stamped paragraph appended under the lock."""
    if field not in ("notes", "procedure"):
        raise LabBookError(400, "field must be notes or procedure")
    text = (text or "").replace("\x00", "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        raise LabBookError(400, "The note is empty")
    if len(text) > 150_000:
        raise LabBookError(400, f"The note is too long (at most {MAX_LENGTH} characters)")
    lines = "<br>".join(html.escape(line, quote=False) for line in text.split("\n"))
    try:
        paragraph = clean_rich_text(
            f"<p><strong>{quick_note_stamp(timezone.now())}</strong> {lines}</p>"
        )
    except TextTooLong:
        paragraph = None
    exp = editable_experiment(user, pk)
    if paragraph is None:
        raise LabBookError(400, f"The note is too long (at most {MAX_LENGTH} characters)")
    model_field = RICH_TEXT_FIELDS[field]
    current = getattr(exp, model_field) or ""
    if len(current) + len(paragraph) > MAX_LENGTH:
        raise LabBookError(
            400,
            f"{field}: the text would be too long (at most {MAX_LENGTH} characters with its "
            "formatting)",
        )
    setattr(exp, model_field, current + paragraph)
    exp.save(update_fields=[model_field, "updated_at"])
    return exp


# --- update (status, dates, outcome, signatures) ----------------------------------------------


# Fields that stay editable after signing (not part of the signed content, see
# services.content_snapshot): the Project Organizer project and the exploratory flag.
EDITABLE_WHEN_SIGNED = frozenset({"project", "exploratory"})


def only_project_fields(data: dict) -> bool:
    return bool(data) and set(data) <= EDITABLE_WHEN_SIGNED


def apply_update_rules(exp: Experiment, user, data: dict, sign, countersign, bases) -> dict:
    """abspace update_experiment, the rules before saving `data` (already validated). Returns
    what else to do: {"sign": bool, "countersign": bool}. Raises LabBookError.
    The project and the exploratory flag stay editable after signing, by whoever may edit the
    experiment (nothing else may come with them)."""
    check_not_trashed(exp, user)
    if exp.signed and only_project_fields(data) and sign is not False:
        check_author(exp, user)
        if countersign and not exp.counter_signed:
            _raise(permissions.countersign_problem(user, exp))
        return {"sign": False, "countersign": bool(countersign) and not exp.counter_signed}
    if exp.signed and (data or sign is False):
        raise LabBookError(409, SIGNED_LOCKED if data else "A signature cannot be undone")
    if exp.counter_signed and countersign is False:
        raise LabBookError(409, "A countersignature cannot be undone")
    # every request is checked, also one that changes nothing
    if data or sign is not None or countersign is None:
        check_author(exp, user)
    else:
        _raise(permissions.countersign_problem(user, exp))
    status = data.get("status")
    if status == ExperimentStatus.DRAFT and exp.status != ExperimentStatus.DRAFT:
        raise LabBookError(409, f"{exp.code} has left Draft: it cannot go back, its code is fixed")
    if (
        "started_on" in data
        and data["started_on"] != exp.started_on
        and exp.status != ExperimentStatus.DRAFT
    ):
        raise LabBookError(409, f"{exp.code} has started: its start date cannot be changed")
    if status not in (None, ExperimentStatus.DRAFT) and exp.status == ExperimentStatus.DRAFT:
        data["started_on"] = today()
        start_code(exp)
        exp.code = Experiment.objects.values_list("code", flat=True).get(pk=exp.pk)
    if status and status != exp.status:
        if status in FINISHED_STATUSES:
            data["finished_on"] = today()
        elif status == ExperimentStatus.IN_PROGRESS:
            data["finished_on"] = None
    check_text_bases(exp, data, bases)
    final_status = status or exp.status
    do_sign = bool(sign) and not exp.signed
    if do_sign and final_status not in FINISHED_STATUSES:
        raise LabBookError(409, "Finish the experiment (Completed or Discarded) before signing it")
    do_countersign = bool(countersign) and not exp.counter_signed
    if do_countersign:
        if not (exp.signed or do_sign):
            raise LabBookError(409, "Only an already signed experiment can be countersigned")
        if exp.signed:
            _raise(permissions.countersign_problem(user, exp))
        else:  # signed in this same request by this user: the signer cannot countersign
            raise LabBookError(
                400,
                "The countersignature must come from a different person than the one who signed",
            )
    return {"sign": do_sign, "countersign": do_countersign}


# --- copies -----------------------------------------------------------------------------------

COMPONENT_COPIED = (
    "role",
    "position",
    "compound_id",
    "container_id",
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
    "notes",
    "addition",
    # abspace: every column but the results and from_scheme (links and link_rule copied)
    "alternate_name",
    "purity_or_concentration",
    "mass_unit",
    "volume_unit",
    "actual_mass_unit",
    "concentration_solvent",
    "source_lot_number",
    "source_supplier",
    "source_component_id",
    "link_rule",
    "scheme_display",
    "scheme_place",
    "scheme_label",
    "is_internal_standard",
    "is_overall_limiting",
)
SOLVENT_COPIED = (
    "step",
    "name",
    "volume_text",
    "volume_value",
    "volume_unit",
    "ratio",
    "concentration",
    "concentration_value",
    "concentration_unit",
    "screening",
    "compound_id",
    "container_id",
    "scheme_display",
    "scheme_place",
)
CONDITION_COPIED = (
    "step",
    "event",
    "temperature",
    "duration",
    "heat_cooling_source",
    "info",
    "screening",
    "scheme_display",
    "scheme_place",
)


def _source_usable(user, source_id) -> bool:
    """The source product stays linked in a copy only if the copier sees it (not trashed)."""
    src = (
        ReactionComponent.objects.select_related("experiment")
        .filter(pk=source_id, role=ComponentRole.PRODUCT)
        .first()
    )
    return (
        src is not None
        and src.experiment.deleted_at is None
        and permissions.can_see_author(user, src.experiment.owner_id)
    )


def _drop_lost_source(row: dict, user) -> dict:
    if row.get("source_component_id") and not _source_usable(user, row["source_component_id"]):
        row["source_component_id"] = None
        if not row.get("compound_id") and not row.get("container_id"):
            row["link_rule"] = ""
    return row


def _component_rows(src: Experiment, skip_solvents: bool = False, user=None) -> list[dict]:
    rows = []
    for c in src.components.all().order_by("step", "position", "created_at"):
        if skip_solvents and c.role == ComponentRole.SOLVENT:
            continue
        row = {f: getattr(c, f) for f in COMPONENT_COPIED}
        rows.append(_drop_lost_source(row, user) if user is not None else row)
    return rows


def _table_rows(src: Experiment) -> dict:
    return {
        "solvents": [{f: getattr(s, f) for f in SOLVENT_COPIED} for s in src.solvents.all()],
        "conditions": [{f: getattr(c, f) for f in CONDITION_COPIED} for c in src.conditions.all()],
    }


def _create_tables(exp: Experiment, tables: dict) -> None:
    from .models import ReactionCondition, ReactionSolvent

    for row in tables.get("solvents") or []:
        ReactionSolvent.objects.create(experiment=exp, **row)
    for row in tables.get("conditions") or []:
        ReactionCondition.objects.create(experiment=exp, **row)


def _copy_title(title: str) -> str:
    return title[: 300 - len(COPY_SUFFIX)] + COPY_SUFFIX if (title or "").strip() else ""


def _new_experiment(nb: Notebook, user, fields: dict, rows: list[dict]) -> Experiment:
    def build(code: str) -> Experiment:
        exp = Experiment.objects.create(
            code=code, notebook=nb, group=nb.group, owner=user, **fields
        )
        for row in rows:
            ReactionComponent.objects.create(experiment=exp, **row)
        return exp

    return save_with_next_code(nb, build)


def duplicate(user, pk, as_screening: bool = False) -> Experiment:
    """abspace duplicate_experiment: the copy goes to the copier's personal lab book."""
    if not permissions.has_eln(user):
        raise LabBookError(403, "Your role has no access to the lab books")
    src = visible_experiment(user, pk)
    if as_screening and src.kind == "screening":
        raise LabBookError(400, "This is already a screening: use Duplicate")
    nb = ensure_own_notebook(user)
    project = src.project
    if project is not None:
        why = permissions.check_project_link(user, project, nb.group)
        project = None if why else project
    fields = {
        "title": _copy_title(src.title),
        "status": ExperimentStatus.DRAFT,
        "started_on": today(),
        "parent": src,
        "project": project,
        "exploratory": src.exploratory and project is None,
        "reaction_type": src.reaction_type,
        "reaction_smiles": src.reaction_smiles,
        "reaction_rxn": src.reaction_rxn,
        "scheme_above_text": src.scheme_above_text,
        "scheme_below_text": src.scheme_below_text,
        "scheme_ket": src.scheme_ket,
        "procedure": src.procedure,
        "reference": src.reference,
        "literature": list(src.literature or []),
        "tags": list(src.tags or []),
        "kind": src.kind,
        "steps": [dict(s) for s in (src.steps or [])],
        "workup": src.workup,
    }
    if as_screening:
        fields |= {
            "observations": src.observations,
            "kind": "screening",
            "screening_columns": list(DEFAULT_SCREENING_COLUMNS),
        }
    else:
        fields |= {
            "temperature": src.temperature,
            "duration": src.duration,
            "atmosphere": src.atmosphere,
            "solvent": src.solvent,
        }
        if src.kind == "screening":
            fields |= {
                "screening_columns": list(src.screening_columns or []),
                "screening_result_label": src.screening_result_label,
                "screening_reagents": list(src.screening_reagents or []),
                "screening_increments": dict(src.screening_increments or {}),
            }
    rows = _component_rows(src, skip_solvents=as_screening, user=user)
    with transaction.atomic():
        copy = _new_experiment(nb, user, fields, rows)
        if not as_screening:
            _create_tables(copy, _table_rows(src))
        if as_screening:
            ScreeningVariant.objects.create(experiment=copy, letter="A", parameters={})
        elif src.kind == "screening":
            for v in src.variants.all():
                ScreeningVariant.objects.create(
                    experiment=copy,
                    letter=v.letter,
                    parameters=dict(v.parameters or {}),
                    reagents={k: dict(c) for k, c in (v.reagents or {}).items()},
                )
    _book(copy, user)
    return copy


def _book(exp: Experiment, user) -> None:
    from apps.inventory import booking

    booking.sync_experiment(exp, user)  # the copy books its bottles like any reaction


def create_screening(user) -> Experiment:
    """abspace create_screening: a new draft screening with variant A."""
    if not permissions.has_eln(user):
        raise LabBookError(403, "Your role has no access to the lab books")
    nb = ensure_own_notebook(user)
    with transaction.atomic():
        exp = _new_experiment(
            nb,
            user,
            {
                "title": "",
                "started_on": today(),
                "kind": "screening",
                "screening_columns": list(DEFAULT_SCREENING_COLUMNS),
            },
            [],
        )
        ScreeningVariant.objects.create(experiment=exp, letter="A", parameters={})
    return exp


# --- templates --------------------------------------------------------------------------------

TEMPLATE_FIELDS = (
    "reaction_type",
    "reaction_smiles",
    "reaction_rxn",
    "scheme_above_text",
    "scheme_below_text",
    "scheme_ket",
    "procedure",
    "reference",
    "temperature",
    "duration",
    "atmosphere",
    "solvent",
    "workup",
)


def template_group(user, src: Experiment):
    """abspace _template_group: the saver's group; a PI: the author's group if they lead it,
    else their only led group, else none (private)."""
    led = permissions.led_group_ids(user)
    seated = Membership.objects.filter(
        user=user, role__in=[Role.POSTDOC, Role.PHD, Role.STUDENT]
    ).first()
    if seated:
        return seated.group
    if led:
        author_groups = set(
            Membership.objects.filter(user=src.owner).values_list("group_id", flat=True)
        )
        both = sorted(author_groups & led)
        if both:
            from apps.orgs.models import ResearchGroup

            return ResearchGroup.objects.get(pk=both[0])
        if len(led) == 1:
            from apps.orgs.models import ResearchGroup

            return ResearchGroup.objects.get(pk=next(iter(led)))
    return None


def visible_templates(user):
    if not permissions.has_eln(user):
        return ExperimentTemplate.objects.none()
    if user.is_staff:
        return ExperimentTemplate.objects.all()
    groups = permissions.eln_group_ids(user)
    return ExperimentTemplate.objects.filter(
        Q(created_by=user)
        | Q(group__in=groups)
        | Q(group__isnull=True, created_by__isnull=True)  # ChemELN instance-wide templates
    )


def may_delete_template(user, tpl: ExperimentTemplate) -> bool:
    if user.is_staff or (tpl.created_by_id and tpl.created_by_id == user.id):
        return True
    return bool(tpl.group_id) and tpl.group_id in permissions.led_group_ids(user)


@transaction.atomic
def save_template(user, pk, name: str) -> ExperimentTemplate:
    name = (name or "").strip()
    if not name or len(name) > 300:
        raise LabBookError(400, "The template name is 1–300 characters")
    if not permissions.has_eln(user):
        raise LabBookError(403, "Your role has no access to the lab books")
    src = visible_experiment(user, pk)

    def plain(row):
        return {
            k: (str(v) if (k.endswith("_id") or k.endswith("_value")) and v is not None else v)
            for k, v in row.items()
        }

    rows = [plain(row) for row in _component_rows(src)]
    tables = {k: [plain(r) for r in v] for k, v in _table_rows(src).items()}
    content = {f: getattr(src, f) for f in TEMPLATE_FIELDS} | {"components": rows} | tables
    return ExperimentTemplate.objects.create(
        name=name,
        kind=src.kind,
        created_by=user,
        group=template_group(user, src),
        source_experiment=src,
        content=content,
    )


def experiment_from_template(user, tpl: ExperimentTemplate) -> Experiment:
    """abspace experiment_from_template: a draft in the user's personal lab book."""
    from apps.chemistry.models import Compound
    from apps.inventory.models import Container

    if not permissions.has_eln(user):
        raise LabBookError(403, "Your role has no access to the lab books")
    nb = ensure_own_notebook(user)
    content = tpl.content or {}
    if not content:  # a ChemELN template made by hand: aim, procedure, rows
        rows = [
            {
                k: v
                for k, v in row.items()
                if k in {"role", "name", "smiles", "mw", "density", "equivalents", "molarity"}
            }
            | {"position": i + 1}
            for i, row in enumerate(tpl.components or [])
        ]
        fields = {"aim": tpl.aim, "procedure": tpl.procedure, "kind": tpl.kind or "synthesis"}
    else:
        rows = []
        for raw in content.get("components", []):
            row = {k: raw.get(k) for k in COMPONENT_COPIED if k in raw}
            if (
                row.get("compound_id")
                and not Compound.objects.filter(pk=row["compound_id"]).exists()
            ):
                row["compound_id"] = None
            if row.get("container_id"):
                cont = Container.objects.filter(pk=row["container_id"]).first()
                if cont is None or (
                    row.get("compound_id") and str(cont.compound_id) != str(row["compound_id"])
                ):
                    row["container_id"] = None
            rows.append(_drop_lost_source(row, user))
        fields = {f: content.get(f) or "" for f in TEMPLATE_FIELDS} | {
            "kind": tpl.kind or "synthesis"
        }
    fields |= {
        "title": tpl.name[:300],
        "started_on": today(),
        "status": ExperimentStatus.DRAFT,
        "template": tpl,
    }
    with transaction.atomic():
        exp = _new_experiment(nb, user, fields, rows)
        _create_tables(exp, _template_tables(content))
    _book(exp, user)
    return exp


def _template_tables(content: dict) -> dict:
    """Solvents and conditions of a template, links re-checked (a bottle gone, or no longer of
    that compound, is dropped)."""
    from decimal import Decimal

    from apps.chemistry.models import Compound
    from apps.inventory.models import Container

    solvents = []
    for raw in content.get("solvents") or []:
        row = {k: raw.get(k) for k in SOLVENT_COPIED if k in raw}
        for k in ("volume_value", "concentration_value"):
            if row.get(k) is not None:
                row[k] = Decimal(str(row[k]))
        if row.get("compound_id") and not Compound.objects.filter(pk=row["compound_id"]).exists():
            row["compound_id"] = None
        if row.get("container_id"):
            cont = Container.objects.filter(pk=row["container_id"]).first()
            if cont is None or (
                row.get("compound_id") and str(cont.compound_id) != str(row["compound_id"])
            ):
                row["container_id"] = None
        solvents.append(row)
    conditions = [
        {k: raw.get(k) for k in CONDITION_COPIED if k in raw}
        for raw in content.get("conditions") or []
    ]
    return {"solvents": solvents, "conditions": conditions}


# --- trash, delete ----------------------------------------------------------------------------


def _check_removable(exp: Experiment, action: str, user=None) -> None:
    """Only an unsigned experiment whose products no other experiment uses as reagents (trash
    included) goes away."""
    from .rows import users_of

    if exp.signed_at is not None:
        raise LabBookError(409, SIGNED_NOT_REMOVABLE)
    ids = list(
        ReactionComponent.objects.select_for_update()
        .filter(experiment=exp)
        .values_list("id", flat=True)
    )
    used = users_of(ids, user, exclude_experiment=exp) if ids else []
    if used:
        raise LabBookError(
            409,
            f"Products of {exp.code} used as reactants in {', '.join(used)}: unlink them before "
            f"{action}",
        )


def _check_only_draft(exp: Experiment) -> None:
    if exp.status != ExperimentStatus.DRAFT:
        raise LabBookError(
            409,
            f"{exp.code} is {exp.status.replace('_', ' ')}: only a draft can be deleted, the code "
            "of the other statuses is fixed",
        )


def _trace(exp: Experiment, user) -> None:
    ElnEvent.objects.create(
        action="deleted",
        user=user,
        user_name=user.display_name,
        changes={
            "codice": exp.code,
            "titolo": exp.title,
            "quaderno": exp.notebook.prefix if exp.notebook_id else "",
            "autore": exp.owner.display_name if exp.owner_id else None,
            "autore_id": str(exp.owner_id) if exp.owner_id else None,
        },
    )


def _really_delete(exp: Experiment, user) -> None:
    from apps.inventory import booking

    for c in exp.components.all():
        booking.release_component(c, user)
    exp.references.clear()
    exp.delete()


def _need_trash_right(user) -> None:
    if not permissions.sees_trash(user):
        raise LabBookError(403, "Only administrators use the trash")


@transaction.atomic
def trash(user, pk) -> Experiment:
    _need_trash_right(user)
    exp = visible_experiment(user, pk, lock=True)
    if exp.deleted_at is not None:
        raise LabBookError(409, f"{exp.code} is already in the trash")
    _check_only_draft(exp)
    _check_removable(exp, "moving it to the trash", user)
    now = timezone.now()
    Experiment.objects.filter(pk=exp.pk).update(deleted_at=now, deleted_by=user)
    exp.deleted_at, exp.deleted_by = now, user
    return exp


@transaction.atomic
def restore(user, pk) -> Experiment:
    _need_trash_right(user)
    exp = visible_experiment(user, pk, lock=True)
    if exp.deleted_at is None:
        raise LabBookError(409, f"{exp.code} is not in the trash")
    Experiment.objects.filter(pk=exp.pk).update(deleted_at=None, deleted_by=None)
    exp.deleted_at, exp.deleted_by = None, None
    return exp


@transaction.atomic
def delete_for_good(user, pk) -> None:
    _need_trash_right(user)
    exp = visible_experiment(user, pk, lock=True)
    if exp.deleted_at is None:
        raise LabBookError(
            409,
            "Only items in the trash can be deleted permanently: move "
            f"{exp.code} to the trash first",
        )
    _check_removable(exp, "deleting it", user)
    if exp.signatures.exists():
        raise LabBookError(409, SIGNED_NOT_REMOVABLE)
    _trace(exp, user)
    _really_delete(exp, user)


@transaction.atomic
def delete_draft(user, pk) -> None:
    """abspace delete_draft: a draft deleted for good by who may edit it; later drafts move
    down."""
    if not permissions.has_eln(user):
        raise LabBookError(403, "Your role has no access to the lab books")
    exp = visible_experiment(user, pk, lock=True)
    _check_only_draft(exp)
    check_author(exp, user)
    _check_removable(exp, "deleting it", user)
    if exp.signatures.exists():
        raise LabBookError(409, SIGNED_NOT_REMOVABLE)
    nb = exp.notebook
    freed = None
    if nb is not None:
        Notebook.objects.select_for_update().filter(pk=nb.pk).first()
        freed = code_number(nb.prefix, exp.code)
    _trace(exp, user)
    _really_delete(exp, user)
    if freed is not None:
        renumber_drafts(nb, freed)


def trash_list(user) -> dict:
    _need_trash_right(user)
    items = (
        Experiment.objects.filter(deleted_at__isnull=False)
        .select_related("notebook", "owner", "deleted_by")
        .order_by("-deleted_at")
    )
    deleted = ElnEvent.objects.filter(action="deleted").order_by("-created_at")[:20]
    return {
        "items": items,
        "deleted": [
            {
                "code": e.changes.get("codice", "?"),
                "title": e.changes.get("titolo"),
                "user_name": e.user_name,
                "deleted_at": e.created_at,
            }
            for e in deleted
        ],
    }


# --- pathway ----------------------------------------------------------------------------------


def _seen(user, exp: Experiment | None) -> bool:
    return (
        exp is not None
        and exp.deleted_at is None
        and permissions.can_see_author(user, exp.owner_id)
    )


def pathway_neighbours(user, exp: Experiment) -> tuple[dict | None, list[dict]]:
    prev = exp.previous_experiment if exp.previous_experiment_id else None
    previous = {"id": str(prev.id), "code": prev.code} if _seen(user, prev) else None
    following = [
        {"id": str(n.id), "code": n.code}
        for n in permissions.readable_experiments(
            Experiment.objects.filter(previous_experiment=exp), user
        ).order_by("code")
    ]
    return previous, following


def pathway(user, pk) -> list[tuple[Experiment, int]]:
    exp = visible_experiment(user, pk)
    if exp.deleted_at is not None:
        raise LabBookError(404, NOT_FOUND)
    root, seen = exp, {exp.id}
    while root.previous_experiment_id and len(seen) < PATHWAY_LIMIT:
        prev = root.previous_experiment
        if prev is None or prev.id in seen or not _seen(user, prev):
            break
        seen.add(prev.id)
        root = prev
    steps, frontier, done = [], [(root, 0)], {root.id}
    while frontier and len(steps) < PATHWAY_LIMIT:
        current, depth = frontier.pop(0)
        steps.append((current, depth))
        nxt = permissions.readable_experiments(
            Experiment.objects.filter(previous_experiment=current), user
        ).order_by("code")
        for n in nxt:
            if n.id not in done:
                done.add(n.id)
                frontier.append((n, depth + 1))
    return steps


@transaction.atomic
def set_previous_step(user, pk, code: str | None) -> Experiment:
    exp = editable_experiment(user, pk)
    if code is None or not str(code).strip():
        exp.previous_experiment = None
    else:
        code = str(code).strip()[:64]
        prev = (
            permissions.readable_experiments(Experiment.objects.all(), user)
            .filter(code__iexact=code)
            .first()
        )
        if prev is None:
            raise LabBookError(400, f"No experiment {code} among those you see")
        walker, guard = prev, 0
        while walker is not None and guard < PATHWAY_LIMIT:
            if walker.id == exp.id:
                raise LabBookError(
                    409, f"{prev.code} follows {exp.code}: it cannot be its previous step too"
                )
            walker = walker.previous_experiment
            guard += 1
        exp.previous_experiment = prev
    exp.save(update_fields=["previous_experiment", "updated_at"])
    return exp


def create_next_step(user, pk) -> Experiment:
    """abspace create_next_step: a draft continuing the experiment, product 1 as its limiting
    reactant."""
    if not permissions.has_eln(user):
        raise LabBookError(403, "Your role has no access to the lab books")
    prev = visible_experiment(user, pk)
    if prev.deleted_at is not None:
        raise LabBookError(404, NOT_FOUND)
    nb = ensure_own_notebook(user)
    product = (
        prev.components.filter(role=ComponentRole.PRODUCT)
        .order_by("step", "position", "created_at")
        .first()
    )
    rows = []
    if product is not None:
        rows.append(
            {
                "role": ComponentRole.REACTANT,
                "name": product.name,
                "smiles": product.smiles,
                "mw": product.mw,
                "compound_id": product.compound_id,
                "source_component_id": product.id,
                "link_rule": "manual",
                "is_limiting": True,
                "position": 1,
            }
        )
    smiles = f"{product.smiles}>>" if product is not None and product.smiles else ""
    with transaction.atomic():
        exp = _new_experiment(
            nb,
            user,
            {
                "title": "",
                "started_on": today(),
                "previous_experiment": prev,
                "reaction_smiles": smiles,
            },
            rows,
        )
    return exp


# --- summaries --------------------------------------------------------------------------------


def best_yield(components) -> float | None:
    ys = [
        c.yield_percent
        for c in components
        if c.role == ComponentRole.PRODUCT and c.yield_percent is not None
    ]
    return max(ys, default=None)


def best_outcomes(components) -> list[dict]:
    products = sorted(
        (c for c in components if c.role == ComponentRole.PRODUCT),
        key=lambda c: (c.step, c.position, c.created_at),
    )
    with_yield = [c for c in products if c.yield_percent is not None]
    best = max(with_yield, key=lambda c: c.yield_percent, default=None)
    for p in ([best] if best is not None else []) + products:
        out = [
            o
            for o in (p.outcomes or [])
            if isinstance(o, dict) and o.get("label") and o.get("value")
        ]
        if out:
            return out
    return []


def field_values(user) -> dict:
    """Names already used in the experiments the user sees: the projects (Project Organizer
    projects linked to them) and the experiment types."""
    qs = permissions.readable_experiments(Experiment.objects.all(), user)

    def used(field):
        vals = qs.exclude(**{f"{field}__isnull": True}).values_list(field, flat=True).distinct()
        return sorted({v for v in vals if v and v.strip()}, key=str.lower)[:500]

    return {"projects": used("project__name"), "types": used("reaction_type")}


def experiment_groups(user, qs, by: str) -> list[dict]:
    """By project: one group per Project Organizer project (`value` = its id, `label` = its
    name; null = no project). By type: `value` = `label` = the type."""
    field = {"project": "project_id", "type": "reaction_type"}.get(by)
    if field is None:
        raise LabBookError(400, "by must be project or type")
    names = {}
    if by == "project":
        from .models import Project

        ids = {v for v in qs.values_list("project_id", flat=True) if v}
        names = dict(Project.objects.filter(pk__in=ids).values_list("id", "name"))
    groups: dict = {}
    for value, owner_id, updated in qs.values_list(field, "owner_id", "updated_at"):
        if by == "project":
            key = str(value) if value else None
            label = names.get(value) if value else None
        else:
            key = label = (value or "").strip() or None
        g = groups.setdefault(
            key,
            {"value": key, "label": label, "count": 0, "owners": set(), "updated_at": None},
        )
        g["count"] += 1
        g["owners"].add(owner_id)
        if g["updated_at"] is None or updated > g["updated_at"]:
            g["updated_at"] = updated
    from apps.orgs.models import ResearchGroup

    out = []
    for g in groups.values():
        names = ResearchGroup.objects.filter(memberships__user_id__in=g.pop("owners")).values_list(
            "name", flat=True
        )
        g["research_groups"] = sorted(set(names), key=str.lower)
        out.append(g)
    return sorted(out, key=lambda g: (g["value"] is None, (g["label"] or "").lower()))
