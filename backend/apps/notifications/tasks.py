from celery import shared_task


@shared_task(name="notifications.send_reminders")
def send_reminders_task() -> int:
    from .services import send_reminders

    return send_reminders()
