from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import messages, views

router = DefaultRouter()
router.register("notifications", views.NotificationViewSet, basename="notification")
router.register("messages", messages.MessageViewSet, basename="message")

urlpatterns = [path("", include(router.urls))]
