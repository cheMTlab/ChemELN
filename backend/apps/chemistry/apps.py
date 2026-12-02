import os
import sys
import threading

from django.apps import AppConfig


class ChemistryConfig(AppConfig):
    name = "apps.chemistry"
    label = "chemistry"

    def ready(self):
        # Development (thread mode): a restart of the dev server kills calculations running
        # in background threads. Put them back in the queue once the server is up.
        from django.conf import settings

        if getattr(settings, "CHEMTLAB_COMPUTE", "thread") != "thread":
            return
        if "runserver" not in sys.argv or os.environ.get("RUN_MAIN") != "true":
            return  # only in the serving process, not in tests, shells or the reloader parent
        threading.Timer(3.0, resume_interrupted_jobs).start()


def resume_interrupted_jobs():
    from django.db import close_old_connections

    from . import compute
    from .models import ComputeJob

    try:
        close_old_connections()
        stuck = list(ComputeJob.objects.filter(status__in=["running", "queued"]))
        for job in stuck:
            job.status = "queued"
            job.log = (job.log or "") + "\n--- resumed after a server restart ---\n"
            job.save(update_fields=["status", "log"])
            threading.Thread(target=compute._queued, args=(job.id,), daemon=True).start()
    except Exception:  # noqa: BLE001, S110 - never block the server start
        pass
