from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("federation/partners", views.PartnerViewSet, basename="partner")

urlpatterns = [
    path("federation/catalogue/", views.catalogue, name="federation-catalogue"),
    path("federation/search/", views.federated_search, name="federation-search"),
    path("federation/status/", views.federation_status, name="federation-status"),
    path("experiments/<uuid:pk>/publish-zenodo/", views.publish_zenodo, name="publish-zenodo"),
    path("", include(router.urls)),
]
