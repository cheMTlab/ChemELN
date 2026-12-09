"""Backups of the lab books and the inventory, at the frequency the administrator chooses
(monthly by default). Each backup is one zip in CHEMTLAB_BACKUP_DIR:

    notebooks/<prefix>-<title>.json   every lab book, in the same format as "Export" (re-importable)
    inventory.json                    compounds, locations, bottles, statuses and their history
                                      (Django fixture: `manage.py loaddata` restores it)
    manifest.json                     when, what, how many

The full database and file store are covered by the restic sidecar in production (docker/backup);
this one is the readable, per-lab copy that an administrator can download from Settings.
"""

from __future__ import annotations

import json
import zipfile
from datetime import timedelta
from pathlib import Path

from django.conf import settings
from django.core import serializers
from django.utils import timezone
from django.utils.text import slugify

INTERVAL = {"daily": timedelta(days=1), "weekly": timedelta(days=7), "monthly": timedelta(days=30)}


def backup_dir() -> Path:
    d = Path(getattr(settings, "CHEMTLAB_BACKUP_DIR", settings.BASE_DIR / "backups"))
    d.mkdir(parents=True, exist_ok=True)
    return d


def is_due(site, now=None) -> bool:
    now = now or timezone.now()
    return site.last_backup_at is None or now - site.last_backup_at >= INTERVAL.get(
        site.backup_frequency, INTERVAL["monthly"]
    )


def _inventory_fixture() -> str:
    from apps.chemistry.models import Compound
    from apps.inventory.models import Container, ContainerEvent, StatusOption
    from apps.locations.models import Location

    objects = [
        *Location.objects.order_by("created_at"),
        *Compound.objects.all(),
        *StatusOption.objects.all(),
        *Container.objects.all(),
        *ContainerEvent.objects.all(),
    ]
    return serializers.serialize("json", objects, indent=1)


def _write_zip(path: Path, now, counts: dict) -> None:
    from apps.eln.models import Notebook
    from apps.eln.transfer import export_notebook

    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for nb in Notebook.objects.all():
            data = export_notebook(nb)
            name = (
                f"notebooks/{slugify(nb.prefix or 'book')}-{slugify(nb.title)[:40] or nb.pk}.json"
            )
            z.writestr(name, json.dumps(data, indent=1, default=str))
            counts["notebooks"] += 1
        inv = _inventory_fixture()
        z.writestr("inventory.json", inv)
        counts["inventory_records"] = inv.count('"model":')
        z.writestr(
            "manifest.json",
            json.dumps({"created": now.isoformat(), "app": "CheMTlab", **counts}, indent=1),
        )


def make_backup(now=None) -> Path:
    from .settings_model import SiteSettings

    now = now or timezone.now()
    path = backup_dir() / f"chemtlab-backup-{now:%Y%m%d-%H%M%S}.zip"
    # written under another name and renamed when complete: a crash or full disk never leaves
    # a half-written zip that looks like a backup (and that pruning would keep instead of a
    # good one)
    part = path.with_name(path.name + ".partial")
    counts = {"notebooks": 0}
    try:
        _write_zip(part, now, counts)
        part.replace(path)
    finally:
        part.unlink(missing_ok=True)
    site = SiteSettings.get()
    site.last_backup_at = now
    site.last_backup_file = str(path)
    site.save(update_fields=["last_backup_at", "last_backup_file"])
    prune(site.backup_keep)
    return path


def list_backups() -> list[dict]:
    return [
        {"name": p.name, "size": p.stat().st_size, "created": p.stat().st_mtime}
        for p in sorted(backup_dir().glob("chemtlab-backup-*.zip"), reverse=True)
    ]


def prune(keep: int) -> None:
    for p in sorted(backup_dir().glob("chemtlab-backup-*.zip"), reverse=True)[max(1, keep) :]:
        p.unlink(missing_ok=True)


def run_if_due() -> Path | None:
    from .settings_model import SiteSettings

    site = SiteSettings.get()
    return make_backup() if is_due(site) else None
