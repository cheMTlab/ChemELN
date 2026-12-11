from celery import shared_task


@shared_task(name="projects.snapshot_progress")
def snapshot_progress() -> int:
    """Daily: store every active project's percentage for the trend chart."""
    from .services import snapshot_all

    return snapshot_all()
