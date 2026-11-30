from django.core.management.base import BaseCommand

from apps.notifications.services import send_reminders


class Command(BaseCommand):
    help = "Send the daily reminder digest (use from cron if Celery beat is not running)."

    def handle(self, *args, **opts):
        n = send_reminders()
        self.stdout.write(self.style.SUCCESS(f"Reminders sent to {n} user(s)."))
