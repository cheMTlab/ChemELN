from django.urls import path

from . import views

urlpatterns = [
    path("assistant/status/", views.status, name="assistant-status"),
    path("assistant/chat/", views.chat, name="assistant-chat"),
    path(
        "assistant/experiments/<uuid:pk>/<str:what>/",
        views.experiment_action,
        name="assistant-experiment",
    ),
]
