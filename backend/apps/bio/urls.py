from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import extra_views, lab_views, seq_views, views

extra_views.add_plasmid_actions(views.PlasmidViewSet)

router = DefaultRouter()
router.register("plasmids", views.PlasmidViewSet, basename="plasmid")
router.register("strains", views.StrainViewSet, basename="strain")
router.register("oligos", views.OligoViewSet, basename="oligo")
router.register("bio-samples", views.BioSampleViewSet, basename="bio-sample")
router.register("assays", views.AssayViewSet, basename="assay")
router.register("plates", views.PlateViewSet, basename="plate")
router.register("enzymes", extra_views.EnzymeViewSet, basename="enzyme")
router.register("antibodies", lab_views.AntibodyViewSet, basename="antibody")
router.register("proteins", lab_views.ProteinViewSet, basename="protein")
router.register("recipes", lab_views.RecipeViewSet, basename="recipe")
router.register("passages", lab_views.PassageViewSet, basename="passage")
router.register("wells", views.WellViewSet, basename="well")

urlpatterns = [
    path("bio/oligo-tools/", views.oligo_tools, name="oligo-tools"),
    path("bio/sequence-tools/", seq_views.sequence_tools, name="sequence-tools"),
    path("bio/enzymes/", seq_views.enzyme_list, name="restriction-enzymes"),
    path("bio/ec/", extra_views.ec_lookup, name="ec-lookup"),
    path("bio/box-map/", extra_views.box_map, name="box-map"),
    path("bio/overview/", extra_views.bio_overview, name="bio-overview"),
    path("", include(router.urls)),
]
