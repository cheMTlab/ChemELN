"""Group backups: build an archive, keep it safe, test it, restore from it.

An archive is one zip (``.zip``, or ``.zip.enc`` when encrypted):

    manifest.json        what is inside, with a SHA-256 for every file
    notebooks/<n>.json   each lab book in the same format as *Export*
    attachments/<sha>    each attached file once, named by its SHA-256
    inventory.json       the group's bottles with their activity log, compounds and places

An incremental archive leaves out attached files that its full backup already holds; its
manifest says which archive holds each file. Nothing here deletes or overwrites live records:
a restore adds lab books back as restored copies and recreates bottles that are gone.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import zipfile
from datetime import datetime, time, timedelta
from pathlib import Path

from django.conf import settings
from django.core import serializers
from django.db import transaction
from django.utils import timezone
from django.utils.text import slugify

from .models import BackupPolicy, BackupRun, Destination, Format, Frequency, Notify, RunKind

FORMAT = "chemtlab-group-backup"
VERSION = 1
MAGIC = b"CTGB1"


class BackupError(Exception):
    pass


# --- settings ----------------------------------------------------------------------------
def min_keep_instance() -> int:
    """No group may keep fewer backups than this (set by the administrator)."""
    return max(1, int(getattr(settings, "CHEMTLAB_GROUP_BACKUP_MIN_KEEP", 3)))


def share_roots() -> list[Path]:
    import re

    raw = getattr(settings, "CHEMTLAB_BACKUP_SHARES", "") or ""
    return [Path(p.strip()).resolve() for p in re.split(r"[;,]", raw) if p.strip()]


def s3_available() -> bool:
    import importlib.util

    return importlib.util.find_spec("boto3") is not None


def root_dir() -> Path:
    return Path(getattr(settings, "CHEMTLAB_BACKUP_DIR", settings.BASE_DIR / "backups"))


def effective_min_keep(policy: BackupPolicy) -> int:
    return max(min_keep_instance(), policy.min_keep or 0)


def check_share(path: str) -> Path:
    """The share folder if the administrator allows it; raises BackupError otherwise."""
    if not path.strip():
        raise BackupError("Give the folder on the network share.")
    roots = share_roots()
    if not roots:
        raise BackupError(
            "No network shares are set up on this server: ask the administrator to list them "
            "in CHEMTLAB_BACKUP_SHARES."
        )
    p = Path(path.strip()).resolve()
    if not any(p == r or r in p.parents for r in roots):
        raise BackupError("The folder must be inside: " + ", ".join(str(r) for r in roots))
    return p


def target_dir(policy: BackupPolicy) -> Path:
    name = f"{slugify(policy.group.name)[:40] or 'group'}-{str(policy.group_id)[:8]}"
    if policy.destination == Destination.SHARE:
        d = check_share(policy.destination_path) / name
    elif policy.destination == Destination.S3:
        raise BackupError("S3 storage needs the boto3 package on the server; it is not installed.")
    else:
        d = root_dir() / "groups" / name
    d.mkdir(parents=True, exist_ok=True)
    return d


# --- encryption --------------------------------------------------------------------------
def _server_fernet():
    from cryptography.fernet import Fernet

    key = hashlib.sha256(("chemtlab-backup-passphrase:" + settings.SECRET_KEY).encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def store_passphrase(policy: BackupPolicy, passphrase: str) -> None:
    policy.passphrase_enc = (
        _server_fernet().encrypt(passphrase.encode()).decode() if passphrase else ""
    )


def passphrase_of(policy: BackupPolicy) -> str:
    if not policy.passphrase_enc:
        return ""
    from cryptography.fernet import InvalidToken

    try:
        return _server_fernet().decrypt(policy.passphrase_enc.encode()).decode()
    except InvalidToken as e:  # the server's secret key changed
        raise BackupError("The stored passphrase can no longer be read: set it again.") from e


def _fernet(passphrase: str, salt: bytes):
    from cryptography.fernet import Fernet
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=390_000)
    return Fernet(base64.urlsafe_b64encode(kdf.derive(passphrase.encode())))


def encrypt_bytes(data: bytes, passphrase: str) -> bytes:
    salt = os.urandom(16)
    return MAGIC + salt + _fernet(passphrase, salt).encrypt(data)


def decrypt_bytes(data: bytes, passphrase: str) -> bytes:
    from cryptography.fernet import InvalidToken

    if not data.startswith(MAGIC):
        raise BackupError("Not an encrypted CheMTlab backup.")
    salt = data[len(MAGIC) : len(MAGIC) + 16]
    try:
        return _fernet(passphrase, salt).decrypt(data[len(MAGIC) + 16 :])
    except InvalidToken as e:
        raise BackupError("Wrong passphrase, or the file is damaged.") from e


# --- schedule ----------------------------------------------------------------------------
def next_run(policy: BackupPolicy, after: datetime | None = None) -> datetime:
    """The first scheduled time strictly after `after` (default: now)."""
    tz = timezone.get_current_timezone()
    after = timezone.localtime(after or timezone.now(), tz)
    at = (
        policy.time_of_day
        if isinstance(policy.time_of_day, time)
        else time.fromisoformat(str(policy.time_of_day))
    )

    def on(day) -> datetime:
        return timezone.make_aware(datetime.combine(day, at), tz)

    d = after.date()
    if policy.frequency == Frequency.CUSTOM:
        # the first one today (if the time is still ahead), then every N days after the last
        if not policy.runs.filter(kind=RunKind.BACKUP).exists() and on(d) > after:
            return on(d)
        return on(d + timedelta(days=max(1, policy.interval_days)))
    for i in range(0, 400):
        day = d + timedelta(days=i)
        if policy.frequency == Frequency.WEEKLY and day.weekday() != policy.weekday % 7:
            continue
        if policy.frequency == Frequency.MONTHLY:
            import calendar

            last = calendar.monthrange(day.year, day.month)[1]
            if day.day != min(max(1, policy.day_of_month), last):
                continue
        cand = on(day)
        if cand > after:
            return cand
    return on(d + timedelta(days=1))


def run_due(now: datetime | None = None) -> int:
    """Start every backup that is due (Celery beat, the development ticker or the
    `group_backups` command call this). The next time is set first, so a backup that keeps
    failing is tried once per scheduled time, not every few minutes."""
    now = now or timezone.now()
    n = 0
    for policy in due_policies(now):
        policy.next_run_at = next_run(policy, now)
        policy.save(update_fields=["next_run_at", "updated_at"])
        start(policy, RunKind.BACKUP, trigger="schedule")
        n += 1
    return n


def due_policies(now: datetime | None = None):
    now = now or timezone.now()
    busy = BackupRun.objects.filter(
        status__in=["queued", "running"], created_at__gte=now - timedelta(hours=6)
    ).values("policy_id")
    return (
        BackupPolicy.objects.filter(enabled=True, next_run_at__lte=now)
        .exclude(id__in=busy)
        .select_related("group")
    )


# --- building an archive -----------------------------------------------------------------
def _inventory_objects(group) -> list:
    from apps.chemistry.models import Compound
    from apps.inventory.models import Container, ContainerEvent
    from apps.locations.models import Location

    containers = list(Container.objects.filter(group=group).order_by("created_at"))
    compounds = Compound.objects.filter(id__in={c.compound_id for c in containers})
    places: dict = {}
    todo = {c.location_id for c in containers if c.location_id}
    while todo:  # each place and the places it sits in
        found = list(Location.objects.filter(id__in=todo - places.keys()))
        for loc in found:
            places[loc.id] = loc
        todo = {loc.parent_id for loc in found if loc.parent_id and loc.parent_id not in places}
    ordered = sorted(places.values(), key=lambda loc: loc.created_at)
    events = ContainerEvent.objects.filter(container__group=group).order_by("created_at")
    return [*ordered, *compounds, *containers, *events]


def _stored_files(run: BackupRun | None) -> dict[str, str]:
    """sha256 → id of the run whose archive holds the file (a full backup's own files)."""
    if run is None:
        return {}
    try:
        man = read_manifest(run)
    except BackupError:
        return {}
    return {
        sha: where or str(run.id)
        for sha, where in man.get("stored_in", {}).items()
        if where in ("", str(run.id))
    }


def _last_full(policy: BackupPolicy) -> tuple[BackupRun | None, int]:
    """The newest full backup still on disk, and how many backups were made since."""
    since = 0
    for r in policy.runs.filter(kind=RunKind.BACKUP, status="ok", pruned=False).order_by(
        "-created_at"
    ):
        if r.format == Format.FULL:
            return r, since
        since += 1
    return None, since


def build_archive(
    policy: BackupPolicy, now: datetime, base: BackupRun | None
) -> tuple[bytes, dict]:
    from apps.eln.models import Notebook
    from apps.eln.transfer import export_notebook

    group = policy.group
    base_files = _stored_files(base) if base else {}
    manifest: dict = {
        "format": FORMAT,
        "version": VERSION,
        "group": {"id": str(group.id), "name": group.name},
        "created": now.isoformat(),
        "kind": "incremental" if base else "full",
        "base": str(base.id) if base else None,
        "base_file": os.path.basename(base.file_path) if base else None,
        "include": {
            "notebooks": policy.include_notebooks,
            "attachments": policy.include_notebooks and policy.include_attachments,
            "inventory": policy.include_inventory,
        },
        "notebooks": [],
        "files": {},
        "stored_in": {},
    }
    counts = {
        "notebooks": 0,
        "experiments": 0,
        "attachments": 0,
        "files_copied": 0,
        "files_missing": 0,
        "bottles": 0,
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as z:

        def put(name: str, data: bytes) -> None:
            z.writestr(name, data)
            manifest["files"][name] = hashlib.sha256(data).hexdigest()

        if policy.include_notebooks:
            for nb in (
                Notebook.objects.filter(group=group).select_related("owner").order_by("created_at")
            ):
                fname = f"notebooks/{slugify(nb.prefix or 'book')}-{str(nb.id)[:8]}.json"
                put(fname, json.dumps(export_notebook(nb), indent=1, default=str).encode())
                entry = {
                    "file": fname,
                    "id": str(nb.id),
                    "title": nb.title,
                    "prefix": nb.prefix,
                    "owner_email": nb.owner.email if nb.owner else "",
                    "experiments": [],
                }
                for e in nb.experiments.order_by("created_at").prefetch_related("attachments"):
                    atts = []
                    for a in e.attachments.all():
                        item = {
                            "name": a.name,
                            "kind": a.kind,
                            "description": a.description,
                            "sha256": a.sha256,
                            "size": a.size,
                            "link": a.link,
                        }
                        if manifest["include"]["attachments"] and a.file and a.sha256:
                            counts["attachments"] += 1
                            if a.sha256 in base_files:
                                manifest["stored_in"].setdefault(a.sha256, base_files[a.sha256])
                            elif a.sha256 not in manifest["stored_in"]:
                                try:
                                    with a.file.open("rb") as f:
                                        put(f"attachments/{a.sha256}", f.read())
                                    manifest["stored_in"][a.sha256] = ""
                                    counts["files_copied"] += 1
                                except OSError:  # the file is gone from storage
                                    item["missing"] = True
                                    counts["files_missing"] += 1
                        atts.append(item)
                    entry["experiments"].append({"code": e.code, "attachments": atts})
                    counts["experiments"] += 1
                manifest["notebooks"].append(entry)
                counts["notebooks"] += 1
        if policy.include_inventory:
            objs = _inventory_objects(group)
            put("inventory.json", serializers.serialize("json", objs, indent=1).encode())
            counts["bottles"] = sum(1 for o in objs if o._meta.model_name == "container")
        manifest["counts"] = counts
        z.writestr("manifest.json", json.dumps(manifest, indent=1))
    return buf.getvalue(), counts


def _write_atomic(path: Path, data: bytes) -> None:
    part = path.with_name(path.name + ".partial")
    try:
        part.write_bytes(data)
        part.replace(path)
    finally:
        part.unlink(missing_ok=True)


# --- reading an archive ------------------------------------------------------------------
def open_archive(run: BackupRun) -> zipfile.ZipFile:
    p = Path(run.file_path)
    if run.pruned or not p.is_file():
        raise BackupError(f"The backup file {p.name} is no longer there.")
    data = p.read_bytes()
    if run.encrypted:
        data = decrypt_bytes(data, passphrase_of(run.policy))
    try:
        return zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as e:
        raise BackupError(f"{p.name} is not a readable zip.") from e


def read_manifest(run: BackupRun) -> dict:
    with open_archive(run) as z:
        try:
            m = json.loads(z.read("manifest.json"))
        except KeyError as e:
            raise BackupError("The backup has no manifest.") from e
    if m.get("format") != FORMAT:
        raise BackupError("Not a CheMTlab group backup.")
    return m


def _file_from(run: BackupRun, sha: str, cache: dict) -> bytes:
    """An attached file, from this archive or the full backup that holds it."""
    m = cache.setdefault(("m", run.id), read_manifest(run))
    where = m["stored_in"].get(sha)
    holder = (
        run if not where or where == str(run.id) else BackupRun.objects.filter(id=where).first()
    )
    if holder is None:
        raise BackupError("The full backup this one builds on has been removed.")
    z = cache.get(("z", holder.id)) or cache.setdefault(("z", holder.id), open_archive(holder))
    return z.read(f"attachments/{sha}")


# --- runs --------------------------------------------------------------------------------
def _finish(run: BackupRun, status: str, message: str = "") -> BackupRun:
    run.status, run.message, run.finished_at = status, message[:4000], timezone.now()
    run.save()
    _tell(run)
    return run


def _tell(run: BackupRun) -> None:
    from apps.notifications.services import notify
    from apps.orgs.models import Membership

    policy = run.policy
    if policy.notify == Notify.NEVER or (
        policy.notify == Notify.FAILURE and run.status != "failed"
    ):
        return
    pis = [
        m.user
        for m in Membership.objects.filter(group=policy.group, role="pi").select_related("user")
    ]
    people = [
        *pis,
        *([run.by] if run.by else []),
        *([policy.updated_by] if policy.updated_by else []),
    ]
    what = run.get_kind_display().lower()
    title = (
        f"{run.get_kind_display()} of {policy.group.name} failed"
        if run.status == "failed"
        else f"{run.get_kind_display()} of {policy.group.name} done"
    )
    body = run.message or f"The {what} finished ({_size(run.size)})."
    notify(people, "backup", title, body, "/backups?group=" + str(policy.group_id))


def _when(run: BackupRun) -> str:
    return f"{timezone.localtime(run.created_at):%d %b %Y %H:%M}"


def _size(n: int) -> str:
    for unit in ("bytes", "kB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit == "bytes" else f"{n:.1f} {unit}"
        n /= 1024
    return str(n)


def start(
    policy: BackupPolicy, kind: str, user=None, trigger: str = "manual", **extra
) -> BackupRun:
    """Queue a run and start it: inline in tests and commands, else Celery or a thread."""
    run = BackupRun.objects.create(policy=policy, kind=kind, by=user, trigger=trigger, counts=extra)
    return start_existing(run)


def start_existing(run: BackupRun) -> BackupRun:
    if getattr(settings, "CHEMTLAB_BACKUP_INLINE", False):
        execute(run.id)
    elif settings.CHEMTLAB_COMPUTE == "celery":
        from .tasks import run_task

        transaction.on_commit(lambda: run_task.delay(str(run.id)))
    else:
        import threading

        def work():
            from django.db import close_old_connections

            try:
                execute(run.id)
            finally:
                close_old_connections()

        transaction.on_commit(lambda: threading.Thread(target=work, daemon=True).start())
    return run


def execute(run_id) -> BackupRun:
    run = BackupRun.objects.select_related("policy__group").get(id=run_id)
    if run.status not in ("queued",):
        return run
    run.status, run.started_at = "running", timezone.now()
    run.save(update_fields=["status", "started_at", "updated_at"])
    try:
        if run.kind == RunKind.BACKUP:
            return backup(run)
        if run.kind == RunKind.TEST:
            return restore_test(run)
        return restore(run)
    except BackupError as e:
        return _finish(run, "failed", str(e))
    except Exception as e:  # noqa: BLE001 - a failed run is reported, never raised
        return _finish(run, "failed", f"Unexpected error: {e}")


def backup(run: BackupRun, protect: BackupRun | None = None) -> BackupRun:
    policy = run.policy
    now = run.started_at or timezone.now()
    base = None
    if policy.format == Format.INCREMENTAL:
        full, since = _last_full(policy)
        if full is not None and since + 1 < max(1, policy.full_every):
            base = full
    folder = target_dir(policy)
    data, counts = build_archive(policy, now, base)
    if policy.encrypt:
        phrase = passphrase_of(policy)
        if not phrase:
            raise BackupError("Encryption is on but no passphrase is set.")
        data = encrypt_bytes(data, phrase)
    kind = "incr" if base else "full"
    name = f"chemtlab-group-{now:%Y%m%d-%H%M%S}-{kind}-{str(run.id)[:6]}.zip" + (
        ".enc" if policy.encrypt else ""
    )
    path = folder / name
    _write_atomic(path, data)
    run.file_path, run.size, run.encrypted = str(path), len(data), policy.encrypt
    run.format, run.source, run.counts = ("incremental" if base else "full"), base, counts
    run.save()
    prune(policy, protect)
    c = counts
    missing = (
        f"; {c['files_missing']} missing from storage, not backed up" if c["files_missing"] else ""
    )
    _finish(
        run,
        "ok",
        f"{c['notebooks']} lab books, {c['experiments']} entries, {c['attachments']} files "
        f"({c['files_copied']} copied{missing}), {c['bottles']} bottles; {_size(len(data))}.",
    )
    # a restore test when one is due by the group's rule
    every = policy.restore_test_every_days
    if every and run.trigger == "schedule":
        last = policy.runs.filter(kind=RunKind.TEST, status="ok").order_by("-created_at").first()
        if last is None or last.created_at < now - timedelta(days=every):
            start(policy, RunKind.TEST, trigger="schedule", source=str(run.id))
    return run


def restore_test(run: BackupRun) -> BackupRun:
    """Open the backup as a restore would, check every file, and read every record (in a
    transaction that is rolled back, so nothing changes)."""
    src = _source(run)
    cache: dict = {}
    m = read_manifest(src)
    checked = 0
    with open_archive(src) as z:
        bad = z.testzip()
        if bad:
            raise BackupError(f"Damaged file in the archive: {bad}")
        for name, sha in m["files"].items():
            if hashlib.sha256(z.read(name)).hexdigest() != sha:
                raise BackupError(f"Checksum does not match: {name}")
            checked += 1
        for nb in m["notebooks"]:
            data = json.loads(z.read(nb["file"]))
            if len(data.get("experiments", [])) != len(nb["experiments"]):
                raise BackupError(f"Lab book {nb['title']} is incomplete.")
        objects = 0
        if "inventory.json" in m["files"]:
            objects = sum(1 for _ in serializers.deserialize("json", z.read("inventory.json")))
    files = 0
    for nb in m["notebooks"]:
        for e in nb["experiments"]:
            for a in e["attachments"]:
                if a["sha256"] in m["stored_in"]:
                    data = _file_from(src, a["sha256"], cache)
                    if hashlib.sha256(data).hexdigest() != a["sha256"]:
                        raise BackupError(f"Attached file {a['name']} is damaged.")
                    files += 1
    _close(cache)
    run.counts = {
        **run.counts,
        "checked": checked,
        "attachments": files,
        "inventory_records": objects,
        "notebooks": len(m["notebooks"]),
    }
    run.size = src.size
    run.save()
    return _finish(
        run,
        "ok",
        f"Backup of {_when(src)} can be restored: {len(m['notebooks'])} lab "
        f"books, {files} attached files and {objects} inventory records read back, every "
        "checksum matches.",
    )


def _source(run: BackupRun) -> BackupRun:
    sid = (run.counts or {}).get("source")
    src = run.source or (
        BackupRun.objects.filter(id=sid, policy=run.policy).first() if sid else None
    )
    if src is None:
        src = (
            run.policy.runs.filter(kind=RunKind.BACKUP, status="ok", pruned=False)
            .order_by("-created_at")
            .first()
        )
    if src is None:
        raise BackupError("There is no backup to read yet.")
    run.source = src
    return src


def _close(cache: dict) -> None:
    for k, v in cache.items():
        if k[0] == "z":
            v.close()


def restore(run: BackupRun) -> BackupRun:
    """Bring lab books back as restored copies and recreate bottles that are gone. A fresh
    backup is made first; if it fails, nothing is restored."""
    src = _source(run)
    opts = run.counts or {}
    fresh = BackupRun.objects.create(
        policy=run.policy, kind=RunKind.BACKUP, by=run.by, trigger="restore"
    )
    fresh.status, fresh.started_at = "running", timezone.now()
    fresh.save()
    try:
        backup(fresh, protect=src)  # never prune the backup being restored
    except Exception as e:  # noqa: BLE001 - whatever went wrong, restore nothing
        _finish(fresh, "failed", str(e))
        raise BackupError(f"Nothing restored: the backup taken first failed ({e}).") from e
    m = read_manifest(src)
    wanted = opts.get("notebooks", "all")
    restored_books, restored_files, recreated = 0, 0, 0
    cache: dict = {}
    with transaction.atomic(), open_archive(src) as z:
        for nb in m["notebooks"]:
            if wanted != "all" and nb["id"] not in wanted:
                continue
            restored_files += _restore_notebook(run, src, z, nb, cache)
            restored_books += 1
        if opts.get("inventory") and "inventory.json" in m["files"]:
            recreated = _restore_inventory(z.read("inventory.json"))
    _close(cache)
    run.counts = {
        **opts,
        "restored_notebooks": restored_books,
        "restored_files": restored_files,
        "recreated": recreated,
        "safety_backup": str(fresh.id),
    }
    run.save()
    return _finish(
        run,
        "ok",
        f"Restored {restored_books} lab books (as copies, with {restored_files} files) and "
        f"recreated {recreated} inventory records that were missing, from the backup of "
        f"{_when(src)}. A backup of how things were just before is in the "
        "history.",
    )


def _restore_notebook(
    run: BackupRun, src: BackupRun, z: zipfile.ZipFile, nb: dict, cache: dict
) -> int:
    from django.contrib.auth import get_user_model
    from django.core.files.base import ContentFile

    from apps.eln.models import Attachment
    from apps.eln.transfer import import_notebook

    group = run.policy.group
    owner = (
        get_user_model().objects.filter(email__iexact=nb.get("owner_email") or "").first() or run.by
    )
    if owner is None:
        raise BackupError(f"Nobody to own the restored lab book {nb['title']}.")
    data = json.loads(z.read(nb["file"]))
    data["notebook"]["title"] = (
        f"{data['notebook'].get('title', '')} (restored {timezone.localdate():%d %b %Y})"[:200]
    )
    book = import_notebook(
        data,
        group=group,
        owner=owner,
        user=run.by or owner,
        prefix=_free_prefix(nb.get("prefix") or owner.notebook_prefix(), owner),
    )
    files = 0
    exps = list(book.experiments.order_by("created_at"))
    for exp, entry in zip(exps, nb["experiments"], strict=False):
        for a in entry["attachments"]:
            if a["sha256"] not in m_stored(src, cache):
                if a.get("link"):
                    Attachment.objects.create(
                        experiment=exp,
                        name=a["name"],
                        kind=a.get("kind", ""),
                        link=a["link"],
                        size=a.get("size") or 0,
                        uploaded_by=run.by,
                    )
                continue
            content = _file_from(src, a["sha256"], cache)
            att = Attachment(
                experiment=exp,
                name=a["name"],
                kind=a.get("kind", ""),
                description=a.get("description", ""),
                uploaded_by=run.by,
            )
            att.file.save(a["name"], ContentFile(content), save=False)
            att.save()
            files += 1
    return files


def _free_prefix(prefix: str, owner) -> str:
    """Initials for the restored copy: lab-book codes are unique on the instance, so the copy of
    AB becomes ABR (then ABR2, ABR3…), never clashing with the live book's entry codes."""
    from apps.eln.identity import prefix_taken
    from apps.eln.models import Notebook

    base = (prefix or "BOOK").upper()[:60] + "R"
    for i in range(1, 1000):
        cand = base if i == 1 else f"{base}{i}"
        if not Notebook.objects.filter(prefix__iexact=cand).exists() and not prefix_taken(
            cand, owner.id
        ):
            return cand
    raise BackupError("No free initials for the restored lab book.")


def m_stored(run: BackupRun, cache: dict) -> dict:
    return cache.setdefault(("m", run.id), read_manifest(run))["stored_in"]


def _restore_inventory(raw: bytes) -> int:
    """Recreate records that no longer exist; never change one that does."""
    n = 0
    for obj in serializers.deserialize("json", raw):
        model = type(obj.object)
        if model.objects.filter(pk=obj.object.pk).exists():
            continue
        obj.save()
        n += 1
    return n


# --- retention ---------------------------------------------------------------------------
def keep_set(policy: BackupPolicy, runs: list[BackupRun]) -> set:
    """Which backups (newest first) the retention rule keeps; never fewer than the minimum."""
    runs = sorted(runs, key=lambda r: r.created_at, reverse=True)
    keep: set = set()
    if policy.retention == "tiers":
        for count, key in (
            (policy.keep_daily, lambda d: d.date()),
            (policy.keep_weekly, lambda d: tuple(d.isocalendar()[:2])),
            (policy.keep_monthly, lambda d: (d.year, d.month)),
        ):
            seen: list = []
            for r in runs:
                k = key(timezone.localtime(r.created_at))
                if k not in seen:
                    seen.append(k)
                    if len(seen) > count:
                        break
                    keep.add(r.id)
    else:
        keep.update(r.id for r in runs[: policy.keep_count])
    keep.update(r.id for r in runs[: effective_min_keep(policy)])
    # an incremental backup needs its full backup
    by_id = {r.id: r for r in runs}
    for rid in list(keep):
        if by_id[rid].source_id:
            keep.add(by_id[rid].source_id)
    return keep


def prune(policy: BackupPolicy, protect: BackupRun | None = None) -> int:
    runs = list(
        policy.runs.filter(kind=RunKind.BACKUP, status__in=["ok", "running"], pruned=False).exclude(
            file_path=""
        )
    )
    keep = keep_set(policy, runs)
    if protect is not None:
        keep |= {protect.id, *([protect.source_id] if protect.source_id else [])}
    gone = 0
    for r in runs:
        if r.id in keep:
            continue
        Path(r.file_path).unlink(missing_ok=True)
        r.pruned = True
        r.save(update_fields=["pruned", "updated_at"])
        gone += 1
    return gone
