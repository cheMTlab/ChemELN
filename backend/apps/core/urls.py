from django.urls import path

from . import views

urlpatterns = [
    path("health/", views.health, name="health"),
    path("config/", views.instance_config, name="instance-config"),
    path("branding/logo/", views.branding_logo, name="branding-logo"),
    path("site-settings/", views.site_settings, name="site-settings"),
    path("instance-overview/", views.instance_overview, name="instance-overview"),
    path("backups/", views.backups, name="backups"),
    path("backups/<str:name>/", views.backup_download, name="backup-download"),
]
