from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import cmr_views, views

router = DefaultRouter()
router.register("notebooks", views.NotebookViewSet, basename="notebook")
router.register("projects", views.ProjectViewSet, basename="project")
router.register("experiment-templates", views.TemplateViewSet, basename="experiment-template")
router.register("experiments", views.ExperimentViewSet, basename="experiment")
router.register("reaction-components", views.ComponentViewSet, basename="reaction-component")
router.register("attachments", views.AttachmentViewSet, basename="attachment")
router.register("comments", views.CommentViewSet, basename="comment")

urlpatterns = [
    path("eln/ledger/", views.ledger_status, name="eln-ledger"),
    path("dashboard/", views.dashboard, name="dashboard"),
    path("safety/cmr-people/", cmr_views.cmr_people, name="cmr-people"),
    path("safety/cmr-report/", cmr_views.cmr_report, name="cmr-report"),
    path("", include(router.urls)),
]
