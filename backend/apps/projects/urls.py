from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("organizer/projects", views.OrganizerProjectViewSet, basename="organizer-project")
router.register("organizer/members", views.ProjectMemberViewSet, basename="organizer-member")
router.register("organizer/ideas", views.IdeaViewSet, basename="organizer-idea")
router.register("organizer/tasks", views.TaskViewSet, basename="organizer-task")
router.register(
    "organizer/char-requests", views.CharRequestViewSet, basename="organizer-char-request"
)

router.register("organizer/kinds", views.ActivityKindViewSet, basename="organizer-kind")
router.register("organizer/compounds", views.ProjectCompoundViewSet, basename="organizer-compound")
router.register(
    "organizer/procedures", views.GeneralProcedureViewSet, basename="organizer-procedure"
)
router.register(
    "organizer/journal-profiles", views.JournalProfileViewSet, basename="organizer-journal"
)
router.register("organizer/blocks", views.FixedBlockViewSet, basename="organizer-block")
router.register("organizer/route", views.RouteNodeViewSet, basename="organizer-route")
router.register("organizer/scope", views.ScopeEntryViewSet, basename="organizer-scope")
router.register(
    "organizer/submission-rounds", views.SubmissionRoundViewSet, basename="organizer-round"
)
router.register(
    "organizer/submission-documents",
    views.SubmissionDocumentViewSet,
    basename="organizer-submission-document",
)
router.register("organizer/scope-sets", views.ScopeSetViewSet, basename="organizer-scope-set")
router.register("organizer/papers", views.PaperViewSet, basename="organizer-paper")
router.register("organizer/milestones", views.MilestoneViewSet, basename="organizer-milestone")
router.register("organizer/samples", views.ExternalSampleViewSet, basename="organizer-sample")
router.register(
    "organizer/collaborators", views.CollaboratorViewSet, basename="organizer-collaborator"
)
router.register("organizer/approvals", views.ApprovalViewSet, basename="organizer-approval")
router.register("organizer/training", views.TrainingViewSet, basename="organizer-training")
router.register("organizer/today", views.TodayViewSet, basename="organizer-today")

urlpatterns = [
    path("organizer/work-profile/", views.WorkProfileView.as_view(), name="organizer-work-profile"),
    path(
        "organizer/import-lab-organizer/",
        views.LabOrganizerImportView.as_view(),
        name="organizer-import",
    ),
    path("", include(router.urls)),
]
