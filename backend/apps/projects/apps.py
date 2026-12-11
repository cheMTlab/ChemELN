from django.apps import AppConfig


class ProjectsConfig(AppConfig):
    name = "apps.projects"
    label = "projects"
    verbose_name = "Project Organizer"

    def ready(self):
        from . import signals  # noqa: F401
