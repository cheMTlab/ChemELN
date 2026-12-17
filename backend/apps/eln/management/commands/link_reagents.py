"""Link the lab-book reagents to the inventory or to other experiments' products (abspace
database/import/link_reagents.py)."""

from pathlib import Path

from django.core.management.base import BaseCommand
from django.db import transaction

from apps.eln import reagent_links


class Command(BaseCommand):
    help = "Link reagents without an origin to inventory compounds or products of experiments."

    def add_arguments(self, parser):
        parser.add_argument("--redo", action="store_true", help="Redo the automatic links")
        parser.add_argument("--dry-run", action="store_true", help="Report only, save nothing")
        parser.add_argument("--aliases", type=Path, help="CSV file alias,internal_code,note")

    def handle(self, *args, **opts):
        aliases = reagent_links.read_aliases(opts["aliases"]) if opts.get("aliases") else {}
        with transaction.atomic():
            report = reagent_links.link_reagents(redo=opts["redo"], aliases=aliases)
            for label, n in report.counts().items():
                self.stdout.write(f"{label}: {n}")
            for section, items in report.lists().items():
                self.stdout.write(f"\n{section}")
                for item in items:
                    self.stdout.write(f"- {item}")
            if opts["dry_run"]:
                transaction.set_rollback(True)
                self.stdout.write("\nDry run: nothing saved.")
