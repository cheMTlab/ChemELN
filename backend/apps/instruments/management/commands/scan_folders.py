from django.core.management.base import BaseCommand

from apps.instruments.folders import scan_all


class Command(BaseCommand):
    help = "Scan the watched instrument folders once (files over 10 MB are linked, not copied)."

    def handle(self, *args, **opts):
        self.stdout.write(f"{scan_all()} new file(s) taken in.")
