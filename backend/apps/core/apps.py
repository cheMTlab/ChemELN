import os
import sys
import threading
import time

from django.apps import AppConfig


class CoreConfig(AppConfig):
    name = "apps.core"
    label = "core"

    def ready(self):
        from django.conf import settings

        # development (no Celery beat): a background thread does the periodic housekeeping,
        # only in the serving process (not in tests, migrate or the autoreloader parent)
        serving = "runserver" in sys.argv and os.environ.get("RUN_MAIN") == "true"
        if settings.CHEMTLAB_COMPUTE == "thread" and serving:
            threading.Thread(target=_ticker, name="chemtlab-housekeeping", daemon=True).start()


def _ticker():
    from .tasks import tick

    n = 0
    while True:
        time.sleep(60)
        n += 1
        tick(n)
