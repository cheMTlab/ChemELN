"""Instruments that push data files into CheMTlab (NMR, LC-MS, plate readers…)."""

import hashlib
import secrets

from django.conf import settings
from django.db import models

from apps.core.models import BaseModel


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Instrument(BaseModel):
    group = models.ForeignKey(
        "orgs.ResearchGroup",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="instruments",
        help_text="Empty: shared facility instrument",
    )
    name = models.CharField(max_length=150)
    kind = models.CharField(
        max_length=50, blank=True, help_text="NMR, LC-MS, GC, IR, plate reader…"
    )
    location = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    token_prefix = models.CharField(max_length=8, editable=False)
    token_hash = models.CharField(max_length=64, unique=True, editable=False)
    is_active = models.BooleanField(default=True)
    last_seen = models.DateTimeField(null=True, blank=True, editable=False)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name

    def new_token(self) -> str:
        """Generate a token; only its hash is stored. Returns the plaintext once."""
        token = "ct_" + secrets.token_urlsafe(32)
        self.token_prefix = token[:8]
        self.token_hash = hash_token(token)
        return token


def inbox_upload_to(instance, filename):
    return f"instrument-inbox/{instance.instrument_id}/{filename}"


class InboxStatus(models.TextChoices):
    PENDING = "pending", "Waiting to be assigned"
    ASSIGNED = "assigned", "Attached to an experiment"
    IGNORED = "ignored", "Ignored"


LINK_ONLY_BYTES = 10 * 1024 * 1024  # bigger files are linked where they are, not copied


class InboxFile(BaseModel):
    instrument = models.ForeignKey(
        Instrument, null=True, blank=True, on_delete=models.PROTECT, related_name="files"
    )
    folder = models.ForeignKey(
        "WatchFolder", null=True, blank=True, on_delete=models.SET_NULL, related_name="files"
    )
    file = models.FileField(upload_to=inbox_upload_to, blank=True)
    link = models.CharField(
        max_length=1024, blank=True, help_text="Where a large file stays (not uploaded)"
    )
    name = models.CharField(max_length=255)
    size = models.PositiveBigIntegerField(default=0)
    sha256 = models.CharField(max_length=64)
    status = models.CharField(
        max_length=10, choices=InboxStatus.choices, default=InboxStatus.PENDING
    )
    experiment = models.ForeignKey(
        "eln.Experiment", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    attachment = models.ForeignKey(
        "eln.Attachment", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["-created_at"]


class WatchFolder(BaseModel):
    r"""A folder the server keeps an eye on (a local disk or a mounted share such as
    \\nmr-pc\export or /mnt/nmr). New files are attached to the experiment whose code is in
    the file or folder name (e.g. NMT-12_1H.fid); others wait in the inbox. Files over 10 MB
    are linked where they are instead of copied."""

    group = models.ForeignKey(
        "orgs.ResearchGroup", null=True, blank=True, on_delete=models.CASCADE, related_name="+"
    )
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="+")
    name = models.CharField(max_length=150, blank=True)
    path = models.CharField(max_length=1024)
    pattern = models.CharField(max_length=100, default="*", help_text="e.g. *.jdx")
    recursive = models.BooleanField(default=True)
    is_active = models.BooleanField(default=True)
    last_scan = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=500, blank=True)
    seen = models.JSONField(default=dict, blank=True, editable=False)  # relative path -> size:mtime

    class Meta:
        ordering = ["name", "path"]

    def __str__(self) -> str:
        return self.name or self.path
