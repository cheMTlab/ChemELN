from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import views

router = DefaultRouter()
router.register("instruments", views.InstrumentViewSet, basename="instrument")
router.register("instrument-inbox", views.InboxViewSet, basename="instrument-inbox")
router.register("watch-folders", views.WatchFolderViewSet, basename="watch-folder")

urlpatterns = [
    path("instruments/upload/", views.instrument_upload, name="instrument-upload"),
    path("attachments/<uuid:pk>/spectrum/", views.attachment_spectrum, name="attachment-spectrum"),
    path("", include(router.urls)),
]
