from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("suppliers", views.SupplierViewSet, basename="supplier")
router.register("supplier-offers", views.SupplierOfferViewSet, basename="supplier-offer")
router.register("cost-centres", views.CostCentreViewSet, basename="cost-centre")
router.register("orders", views.OrderViewSet, basename="order")

urlpatterns = [
    path("containers/<uuid:pk>/reorder/", views.reorder_container, name="container-reorder"),
    path("compounds/<uuid:pk>/prices/", views.compound_prices, name="compound-prices"),
    path("supplier-offers-parse/", views.parse_price_text, name="supplier-offers-parse"),
    path("", include(router.urls)),
]
