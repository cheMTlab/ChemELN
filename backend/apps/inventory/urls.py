from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import stocktake, views

router = DefaultRouter()
router.register("containers", views.ContainerViewSet, basename="container")
router.register("container-statuses", views.StatusOptionViewSet, basename="container-status")

urlpatterns = [
    path("containers/import/", views.import_containers, name="container-import"),
    path("lookup/", stocktake.lookup, name="barcode-lookup"),
    path("stocktake/", stocktake.stocktake, name="stocktake"),
    path("", include(router.urls)),
]
