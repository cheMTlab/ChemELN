from django.apps import AppConfig


class ElnConfig(AppConfig):
    name = "apps.eln"
    label = "eln"
    verbose_name = "Electronic lab notebook"

    def ready(self):
        from django.db.models.signals import pre_save

        from apps.accounts.models import User

        pre_save.connect(_archive_on_deactivation, sender=User, dispatch_uid="eln_archive_books")


def _archive_on_deactivation(sender, instance, **kwargs):
    """A user deactivated (active → inactive): their lab books are archived (abspace). Turning
    them active again does not unarchive."""
    if instance.pk is None or instance.is_active:
        return
    was_active = sender.objects.filter(pk=instance.pk, is_active=True).exists()
    if was_active:
        from .identity import archive_own_notebooks

        archive_own_notebooks(instance)
