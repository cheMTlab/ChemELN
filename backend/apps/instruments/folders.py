"""Watched folders and the shared intake used by them and by chemtlab-agent.

`take_in()` decides what happens to one file: attached to the experiment whose code is in its
name or folder (NMT-12_1H.jdx, …/NMT-12/fid), or left in the inbox; copied when it is at most
10 MB, otherwise only linked where it is."""

from __future__ import annotations

import fnmatch
import hashlib
import os
import re
import time
from pathlib import Path

from django.core.files.base import ContentFile
from django.utils import timezone

from apps.eln.models import Attachment, Experiment

from .models import LINK_ONLY_BYTES, InboxFile, InboxStatus, WatchFolder

SETTLE = 5  # seconds a file must stay unchanged (still being written otherwise)
# lab-book codes: NMT-1, AB-0001, MR2-57 (initials up to 8, any number of digits)
CODE = re.compile(r"(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{0,7}-\d{1,6})(?!\d)")

KIND_BY_EXT = {
    "jdx": "NMR/IR (JCAMP)",
    "zip": "Raw data (zip)",
    "dx": "JCAMP",
    "fid": "NMR",
    "mzml": "MS",
    "mzxml": "MS",
    "raw": "MS",
    "cdf": "Chromatogram",
    "csv": "Data",
    "pdf": "Report",
    "png": "Image",
    "jpg": "Image",
}


def _code_forms(code: str) -> list[str]:
    """The code as written and without zero padding: a file named AA-009 finds AA-9."""
    prefix, _, number = code.rpartition("-")
    plain = f"{prefix}-{int(number)}"
    return [code] if plain == code else [code, plain]


def find_experiment(text: str, group_id=None) -> Experiment | None:
    for m in CODE.finditer(text):
        for code in _code_forms(m.group(1)):
            exp = Experiment.objects.filter(code__iexact=code).first()
            if exp and not exp.is_locked and (group_id is None or exp.group_id == group_id):
                return exp
    return None


def _attachment(
    exp: Experiment, name: str, *, data: bytes | None, link: str, size: int, sha: str, user=None
) -> Attachment:
    ext = name.lower().rsplit(".", 1)[-1] if "." in name else ""
    att = Attachment(
        experiment=exp,
        name=name,
        kind=KIND_BY_EXT.get(ext, "Instrument"),
        description="From an instrument" + (" (large file: linked, not copied)" if link else ""),
        uploaded_by=user,
        link=link,
        size=size,
        sha256=sha,
    )
    if data is not None:
        att.file.save(name, ContentFile(data), save=False)
    att.save()
    return att


def take_in(
    *,
    name: str,
    rel: str,
    size: int,
    sha: str,
    data: bytes | None,
    link: str = "",
    instrument=None,
    folder=None,
    group_id=None,
    user=None,
) -> InboxFile:
    """One file from an instrument or a watched folder. `data` is None for a large file that
    stays where it is (`link`)."""
    existing = InboxFile.objects.filter(sha256=sha, instrument=instrument, folder=folder).first()
    if existing:
        return existing
    item = InboxFile(
        instrument=instrument,
        folder=folder,
        name=name,
        size=size,
        sha256=sha,
        link=link if data is None else "",
    )
    if data is not None:
        item.file.save(name, ContentFile(data), save=False)
    exp = find_experiment(rel, group_id)
    if exp:
        item.attachment = _attachment(
            exp, name, data=data, link=item.link, size=size, sha=sha, user=user
        )
        item.experiment, item.status = exp, InboxStatus.ASSIGNED
    item.save()
    return item


def _sha(path: Path, limit: int | None = None) -> str:
    """SHA-256 of the file; for linked large files, of the first 10 MB plus size and mtime
    (fast, and still changes when the file does)."""
    h = hashlib.sha256()
    with path.open("rb") as f:
        read = 0
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
            read += len(chunk)
            if limit and read >= limit:
                st = path.stat()
                h.update(f"{st.st_size}:{int(st.st_mtime)}".encode())
                break
    return h.hexdigest()


def scan(folder: WatchFolder, now: float | None = None) -> int:
    """Take in the new or changed files of one folder. Returns how many were taken in."""
    root = Path(folder.path)
    now = now or time.time()
    if not root.is_dir():
        folder.last_error = "Folder not found or not reachable from the server."
        folder.last_scan = timezone.now()
        folder.save(update_fields=["last_error", "last_scan"])
        return 0
    seen = dict(folder.seen or {})
    taken, error = 0, ""
    walker = root.rglob("*") if folder.recursive else root.glob("*")
    for path in walker:
        try:
            if (
                not path.is_file()
                or path.name.startswith(".")
                or not fnmatch.fnmatch(path.name.lower(), (folder.pattern or "*").lower())
            ):
                continue
            st = path.stat()
            if now - st.st_mtime < SETTLE:
                continue
            rel = str(path.relative_to(root))
            stamp = f"{st.st_size}:{int(st.st_mtime)}"
            if seen.get(rel) == stamp:
                continue
            big = st.st_size > LINK_ONLY_BYTES
            take_in(
                name=path.name,
                rel=rel,
                size=st.st_size,
                sha=_sha(path, LINK_ONLY_BYTES if big else None),
                data=None if big else path.read_bytes(),
                link=str(path) if big else "",
                folder=folder,
                group_id=folder.group_id,
                user=folder.owner,
            )
            seen[rel] = stamp
            taken += 1
        except OSError as e:
            error = f"{path.name}: {e}"[:500]
    folder.seen = seen
    folder.last_scan = timezone.now()
    folder.last_error = error
    folder.save(update_fields=["seen", "last_scan", "last_error"])
    return taken


def scan_all() -> int:
    return sum(scan(f) for f in WatchFolder.objects.filter(is_active=True))


def can_read(path: str) -> bool:
    return os.path.isdir(path) and os.access(path, os.R_OK)


def watch_roots() -> list[Path]:
    """Folders under which users may add watched folders (CHEMTLAB_WATCH_ROOTS, separated by
    the OS path separator, e.g. /mnt/instruments:/srv/nmr). Empty: only administrators add
    folders (anywhere outside the app's own data)."""
    from django.conf import settings

    raw = getattr(settings, "CHEMTLAB_WATCH_ROOTS", "") or ""
    return [Path(r).resolve() for r in raw.split(os.pathsep) if r.strip()]


def check_path(path: str, user) -> str:
    """The resolved folder if this user may watch it; raises ValueError otherwise."""
    from django.conf import settings

    if not path.strip():
        raise ValueError("Give the folder.")
    p = Path(path.strip()).expanduser().resolve()
    private = [Path(settings.MEDIA_ROOT).resolve(), Path(settings.BASE_DIR).resolve()]
    backup = getattr(settings, "CHEMTLAB_BACKUP_DIR", None)
    if backup:
        private.append(Path(backup).resolve())
    if any(p == q or q in p.parents or p in q.parents for q in private):
        raise ValueError("This folder holds the app's own data and cannot be watched.")
    roots = watch_roots()
    if roots and not any(p == r or r in p.parents for r in roots):
        raise ValueError("Folders must be inside: " + ", ".join(str(r) for r in roots))
    if not roots and not user.is_staff:
        raise ValueError(
            "Ask an administrator to add this folder, or to allow instrument folders "
            "(CHEMTLAB_WATCH_ROOTS)."
        )
    return str(p)
