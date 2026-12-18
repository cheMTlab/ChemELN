"""Run group backups without Celery, e.g. from cron or the Windows Task Scheduler:

python manage.py group_backups              every backup that is due (run every 15 minutes)
python manage.py group_backups --now GROUP  one group's backup now (group name or id)
python manage.py group_backups --test GROUP a restore test of that group's latest backup
"""

from django.core.management.base import BaseCommand, CommandError
from django.db.models import Q

from apps.backups import engine
from apps.backups.models import BackupPolicy, RunKind


class Command(BaseCommand):
    help = "Run the group backups that are due (or one group's backup or restore test now)."

    def add_arguments(self, parser):
        parser.add_argument("--now", metavar="GROUP", help="Back up this group now")
        parser.add_argument("--test", metavar="GROUP", help="Restore-test this group's last backup")

    def handle(self, *args, now=None, test=None, **opts):
        from django.conf import settings

        settings.CHEMTLAB_BACKUP_INLINE = True  # run here, not in a thread that exits with us
        which = now or test
        if which:
            q = Q(group__name__iexact=which)
            if len(which) >= 32:
                q |= Q(group_id=which)
            policy = BackupPolicy.objects.filter(q).select_related("group").first()
            if policy is None:
                raise CommandError(f"No backup settings for a group called {which!r}.")
            run = engine.start(policy, RunKind.TEST if test else RunKind.BACKUP)
            run.refresh_from_db()
            self.stdout.write(
                f"{run.get_kind_display()} of {policy.group}: {run.status}. {run.message}"
            )
            if run.status != "ok":
                raise CommandError("Failed.")
            return
        n = engine.run_due()
        self.stdout.write(f"{n} group backup(s) run." if n else "No group backup due.")
