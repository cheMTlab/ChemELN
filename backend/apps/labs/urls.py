from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("lab-maps", views.LabMapViewSet, basename="labmap")
router.register("lab-map-items", views.MapItemViewSet, basename="labmapitem")
router.register("lab-seats", views.SeatViewSet, basename="labseat")
router.register("lab-tools", views.LabToolViewSet, basename="labtool")
router.register("lab-managers", views.LabManagerAssignmentViewSet, basename="labmanager")

urlpatterns = [path("", include(router.urls))]
