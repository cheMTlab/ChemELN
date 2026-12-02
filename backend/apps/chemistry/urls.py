from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import studio_views, views

router = DefaultRouter()
router.register("compounds", views.CompoundViewSet, basename="compound")
router.register("sds", views.SafetyDataSheetViewSet, basename="sds")
router.register("compute-jobs", studio_views.ComputeJobViewSet, basename="compute-job")
router.register("mechanisms", studio_views.MechanismViewSet, basename="mechanism")

urlpatterns = [
    path("", include(router.urls)),
    path("chem/analyse/", views.analyse_structure, name="analyse-structure"),
    path("chem/depict/", views.depict_many, name="depict-many"),
    path("chem/studio/", studio_views.studio, name="structure-studio"),
    path("chem/dihedral-scan/", studio_views.dihedral_scan, name="dihedral-scan"),
    path("chem/workflows/", studio_views.create_workflow, name="compute-workflow"),
    path("compute-jobs/<uuid:pk>/thermo/", studio_views.job_thermo, name="compute-thermo"),
    path("compute-jobs/<uuid:pk>/study/", studio_views.start_study, name="compute-study"),
    path("chem/studies/<uuid:workflow>/", studio_views.study_results, name="study-results"),
    path("chem/photoredox/", studio_views.start_photoredox, name="photoredox"),
    path(
        "chem/photoredox/<uuid:workflow>/",
        studio_views.photoredox_results,
        name="photoredox-results",
    ),
    path(
        "chem/compute/availability/", studio_views.compute_availability, name="compute-availability"
    ),
]
