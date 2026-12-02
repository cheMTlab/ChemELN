from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import studio_views, views

router = DefaultRouter()
router.register("compounds", views.CompoundViewSet, basename="compound")
router.register("sds", views.SafetyDataSheetViewSet, basename="sds")
router.register("compute-jobs", studio_views.ComputeJobViewSet, basename="compute-job")

urlpatterns = [
    path("", include(router.urls)),
    path("chem/analyse/", views.analyse_structure, name="analyse-structure"),
    path("chem/depict/", views.depict_many, name="depict-many"),
    path("chem/studio/", studio_views.studio, name="structure-studio"),
    path("chem/dihedral-scan/", studio_views.dihedral_scan, name="dihedral-scan"),
    path("chem/workflows/", studio_views.create_workflow, name="compute-workflow"),
    path(
        "chem/compute/availability/", studio_views.compute_availability, name="compute-availability"
    ),
]
