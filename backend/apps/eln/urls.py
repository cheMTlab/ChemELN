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
router.register("synthesis-codes", views.SynthesisCodeViewSet, basename="synthesis-code")

urlpatterns = [
    path("eln/ledger/", views.ledger_status, name="eln-ledger"),
    path("eln/next-code/", views.next_code, name="eln-next-code"),
    path("eln/screenings/", views.new_screening, name="eln-screenings"),
    path("eln/trash/", views.trash_list, name="eln-trash"),
    path("eln/experiment-groups/", views.experiment_groups, name="eln-experiment-groups"),
    path("eln/experiment-values/", views.experiment_values, name="eln-experiment-values"),
    path("eln/products/", views.products, name="eln-products"),
    path(
        "eln/stoichiometry/calculate/",
        views.stoichiometry_calculate,
        name="eln-stoichiometry-calculate",
    ),
    path("eln/reaction-check/", views.reaction_check, name="eln-reaction-check"),
    path("eln/resolve/", views.resolve_structure, name="eln-resolve"),
    path("dashboard/", views.dashboard, name="dashboard"),
    path("safety/cmr-people/", cmr_views.cmr_people, name="cmr-people"),
    path("safety/cmr-report/", cmr_views.cmr_report, name="cmr-report"),
    path("", include(router.urls)),
]
