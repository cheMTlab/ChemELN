"""python manage.py import_lab_organizer data.json --group "Synthesis Lab" --user me@uni.edu"""

import json

from django.core.management.base import BaseCommand, CommandError

from apps.accounts.models import User
from apps.orgs.models import ResearchGroup
from apps.projects import importer


class Command(BaseCommand):
    help = "Import a Lab Organizer data.json into the Project Organizer of a group."

    def add_arguments(self, parser):
        parser.add_argument("path", help="Lab Organizer's data.json")
        parser.add_argument("--group", required=True, help="Group name or id")
        parser.add_argument("--user", required=True, help="Email of the person it belongs to")
        parser.add_argument("--dry-run", action="store_true", help="Report, keep nothing")

    def handle(self, *args, **o):
        try:
            with open(o["path"], encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError) as e:
            raise CommandError(f"Cannot read {o['path']}: {e}") from e
        g = o["group"]
        group = ResearchGroup.objects.filter(name=g).first()
        if group is None:
            try:
                group = ResearchGroup.objects.filter(pk=g).first()
            except Exception:  # noqa: BLE001 - not a UUID
                group = None
        if group is None:
            raise CommandError(f"No group {g!r}.")
        user = User.objects.filter(email__iexact=o["user"]).first()
        if user is None or not user.memberships.filter(group=group).exists():
            raise CommandError(f"{o['user']} is not a member of {group}.")
        try:
            report = importer.run(data, group=group, user=user, dry_run=o["dry_run"])
        except importer.ImportProblem as e:
            raise CommandError(str(e)) from e
        verb = "Would import" if o["dry_run"] else "Imported"
        for what, n in sorted(report["created"].items()):
            self.stdout.write(f"{verb} {n} {what}")
        for what, n in sorted(report["skipped"].items()):
            self.stdout.write(f"Skipped {n} {what} (already there or incomplete)")
        for w in report["warnings"]:
            self.stdout.write(self.style.WARNING(w))
