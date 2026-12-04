import uuid

from django.db import models


class BaseModel(models.Model):
    """Common base: UUID primary keys (safe to merge/federate across instances) + timestamps."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        abstract = True


from .settings_model import BackupFrequency, SetupProfile, SiteSettings  # noqa: E402, F401
