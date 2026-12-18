"""Celery tasks: beat checks for due group backups every 15 minutes; each run is its own task."""

from celery import shared_task


@shared_task(name="backups.run_due")
def run_due_task() -> int:
    from .engine import run_due

    return run_due()


@shared_task(name="backups.run")
def run_task(run_id: str) -> str:
    from .engine import execute

    return execute(run_id).status
