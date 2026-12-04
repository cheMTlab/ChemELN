from django.core.management.base import BaseCommand

from apps.core import backup


class Command(BaseCommand):
    help = "Back up the lab books and the inventory now (or only when due, with --if-due)."

    def add_arguments(self, parser):
        parser.add_argument("--if-due", action="store_true", help="Only when the schedule says so")

    def handle(self, *args, if_due=False, **opts):
        p = backup.run_if_due() if if_due else backup.make_backup()
        self.stdout.write(f"Backup written: {p}" if p else "No backup due.")
