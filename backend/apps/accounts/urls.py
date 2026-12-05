from django.urls import include, path
from rest_framework.routers import DefaultRouter

from .views import MeView, UserViewSet, capability_list, tool_used

router = DefaultRouter()
router.register("users", UserViewSet, basename="user")

urlpatterns = [
    path("me/", MeView.as_view(), name="me"),
    path("me/tool-used/", tool_used, name="tool-used"),
    path("capabilities/", capability_list, name="capabilities"),
    path("", include(router.urls)),
]
