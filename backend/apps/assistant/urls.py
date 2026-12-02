from django.urls import path

from . import views

urlpatterns = [
    path("assistant/status/", views.status, name="assistant-status"),
    path("assistant/chat/", views.chat, name="assistant-chat"),
    path("assistant/warmup/", views.warmup, name="assistant-warmup"),
    path("assistant/ask/", views.ask, name="assistant-ask"),
    path("assistant/ask/<str:key>/", views.ask_result, name="assistant-ask-result"),
    path(
        "assistant/experiments/<uuid:pk>/<str:what>/",
        views.experiment_action,
        name="assistant-experiment",
    ),
]
