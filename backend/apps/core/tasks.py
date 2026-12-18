"""Periodic housekeeping: watched instrument folders (every minute) and the lab-book and
inventory backup when it is due (checked hourly). Celery beat runs these in production; in
development a small background thread does (see apps.core.apps)."""

from celery import shared_task


@shared_task(name="core.scan_folders")
def scan_folders_task() -> int:
    from apps.instruments.folders import scan_all

    return scan_all()


@shared_task(name="core.backup_if_due")
def backup_if_due_task() -> str:
    from .backup import run_if_due

    p = run_if_due()
    return str(p) if p else ""


@shared_task(name="chemistry.autoclean")
def autoclean_task() -> int:
    from apps.chemistry.studio_views import autoclean, purge_bin

    moved = autoclean()
    purge_bin()
    return moved


def tick(n: int) -> None:
    """One minute of the development ticker: folders every minute, backups every hour."""
    import contextlib

    with contextlib.suppress(Exception):
        scan_folders_task()
    if n % 5 == 0:  # group backups that are due (Lab Management → Backups)
        from apps.backups.engine import run_due

        with contextlib.suppress(Exception):
            run_due()
    if n % 60 == 0:
        with contextlib.suppress(Exception):
            backup_if_due_task()
        with contextlib.suppress(Exception):
            autoclean_task()
