from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import (
    method_views,
    outview_views,
    plot_views,
    property_views,
    refine_views,
    studio_views,
    views,
)

router = DefaultRouter()
router.register("compounds", views.CompoundViewSet, basename="compound")
router.register("sds", views.SafetyDataSheetViewSet, basename="sds")
router.register("compute-jobs", studio_views.ComputeJobViewSet, basename="compute-job")
router.register("mechanisms", studio_views.MechanismViewSet, basename="mechanism")
router.register("plot-templates", plot_views.PlotTemplateViewSet, basename="plot-template")

urlpatterns = [
    path("", include(router.urls)),
    path("chem/analyse/", views.analyse_structure, name="analyse-structure"),
    path("chem/depict/", views.depict_many, name="depict-many"),
    path("chem/species/", views.species, name="species"),
    path("chem/metal-complex/", views.metal_complex, name="metal-complex"),
    path("chem/studio/", studio_views.studio, name="structure-studio"),
    path("chem/edit-structure/", studio_views.edit_structure, name="edit-structure"),
    path("chem/dihedral-scan/", studio_views.dihedral_scan, name="dihedral-scan"),
    path("chem/workflows/", studio_views.create_workflow, name="compute-workflow"),
    path("compute-jobs/<uuid:pk>/thermo/", studio_views.job_thermo, name="compute-thermo"),
    path("compute-jobs/<uuid:pk>/cube/", studio_views.job_cube, name="compute-cube"),
    path("compute-jobs/<uuid:pk>/study/", studio_views.start_study, name="compute-study"),
    path("chem/studies/<uuid:workflow>/", studio_views.study_results, name="study-results"),
    path("chem/photoredox/", studio_views.start_photoredox, name="photoredox"),
    path("chem/reaction-profile/", studio_views.start_reaction_profile, name="reaction-profile"),
    path("chem/structure-search/", studio_views.structure_search, name="structure-search"),
    path("chem/ts-finder/", studio_views.start_finder, name="ts-finder"),
    path("chem/ts-finder/<uuid:finder>/", studio_views.finder_status, name="ts-finder-status"),
    path("chem/ts-finder/<uuid:finder>/stop/", studio_views.finder_stop, name="ts-finder-stop"),
    path(
        "chem/ts-finder/<uuid:finder>/keep-complex/",
        studio_views.finder_keep_complex,
        name="ts-finder-keep-complex",
    ),
    path(
        "chem/ts-finder/<uuid:finder>/choose-ts/",
        studio_views.finder_choose_ts,
        name="ts-finder-choose-ts",
    ),
    path(
        "chem/ts-finder/<uuid:finder>/mecp/",
        studio_views.finder_mecp,
        name="ts-finder-mecp",
    ),
    path(
        "chem/ts-finder/<uuid:finder>/reoptimise/",
        studio_views.finder_reoptimise,
        name="ts-finder-reoptimise",
    ),
    path("chem/bde/", studio_views.start_bde, name="bde"),
    path("chem/bde/<uuid:workflow>/", studio_views.bde_results, name="bde-results"),
    path("chem/excited/", studio_views.start_excited, name="excited"),
    path("chem/excited/<uuid:workflow>/", studio_views.excited_results, name="excited-results"),
    path("chem/descriptors/", property_views.describe_properties, name="descriptors"),
    path("chem/refine/", refine_views.refine_dft, name="refine-dft"),
    # View outputs: parse and show, keep nothing
    path("chem/view-outputs/", outview_views.view_outputs, name="view-outputs"),
    path("chem/excited-opt/", refine_views.start_excited_opt, name="excited-opt"),
    path(
        "chem/excited-opt/<uuid:workflow>/",
        refine_views.excited_opt_results,
        name="excited-opt-results",
    ),
    path("chem/methods/", method_views.method_list, name="methods"),
    path("chem/methods/<uuid:pk>/", method_views.method_detail, name="method-detail"),
    path("chem/methods/<uuid:pk>/test/", method_views.method_test, name="method-test"),
    path("chem/sterics/", property_views.steric_properties, name="sterics"),
    path("chem/logp/", property_views.start_logp, name="logp"),
    path("chem/logp/<uuid:workflow>/", property_views.logp_results, name="logp-results"),
    path("chem/pka/", property_views.start_pka, name="pka"),
    path("chem/pka/<uuid:workflow>/", property_views.pka_results, name="pka-results"),
    path(
        "chem/photoredox/<uuid:workflow>/",
        studio_views.photoredox_results,
        name="photoredox-results",
    ),
    path(
        "chem/compute/availability/", studio_views.compute_availability, name="compute-availability"
    ),
]
