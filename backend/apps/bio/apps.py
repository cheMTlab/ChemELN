from django.apps import AppConfig


class BioConfig(AppConfig):
    name = "apps.bio"
    label = "bio"
    verbose_name = "Biology: plasmids, strains, enzymes, plates"

    def ready(self):
        from . import signals  # noqa: F401
