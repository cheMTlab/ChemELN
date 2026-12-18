from django.urls import path

from . import views

urlpatterns = [
    path("group-backups/", views.groups, name="group-backups"),
    path("group-backups/options/", views.options, name="group-backup-options"),
    path("group-backups/<uuid:group_id>/", views.policy, name="group-backup-policy"),
    path("group-backups/<uuid:group_id>/runs/", views.runs, name="group-backup-runs"),
    path("group-backups/<uuid:group_id>/run/", views.run_now, name="group-backup-run"),
    path("group-backups/<uuid:group_id>/restore/", views.restore, name="group-backup-restore"),
    path(
        "group-backups/<uuid:group_id>/runs/<uuid:run_id>/contents/",
        views.contents,
        name="group-backup-contents",
    ),
    path(
        "group-backups/<uuid:group_id>/runs/<uuid:run_id>/download/",
        views.download,
        name="group-backup-download",
    ),
]
