from celery import shared_task


@shared_task(name="chemistry.run_compute_job", acks_late=True)
def run_compute_job(job_id: str) -> None:
    from .compute import run_job

    run_job(job_id)
