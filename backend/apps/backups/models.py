"""Recurring backups of one research group's lab books (with their files) and inventory.

The whole server is backed up by restic (docs/data-safety.md); these are the readable,
per-group copies a PI or lab manager schedules, tests and restores from Lab Management →
Backups."""

from django.conf import settings
from django.db import models

from apps.core.models import BaseModel


class Frequency(models.TextChoices):
    DAILY = "daily", "Every day"
    WEEKLY = "weekly", "Every week"
    MONTHLY = "monthly", "Every month"
    CUSTOM = "custom", "Every few days"


class Retention(models.TextChoices):
    COUNT = "count", "Keep the last N backups"
    TIERS = "tiers", "Keep daily, weekly and monthly backups"


class Destination(models.TextChoices):
    LOCAL = "local", "The server's backup folder"
    SHARE = "share", "A network share"
    S3 = "s3", "S3-compatible storage"


class Format(models.TextChoices):
    FULL = "full", "Full every time"
    INCREMENTAL = "incremental", "Incremental (files only when new)"


class Notify(models.TextChoices):
    NEVER = "never", "Never"
    FAILURE = "failure", "When a backup or test fails"
    ALWAYS = "always", "After every backup and test"


class Who(models.TextChoices):
    PI = "pi", "Only the PI"
    PI_LAB = "pi_lab_manager", "The PI and lab managers (and IT)"


DEFAULT_GDPR_NOTE = (
    "Lab books name the people who wrote, signed and witnessed each entry, so backups hold "
    "personal data. They are kept only as long as the retention rule says and stay on the "
    "institution's own storage. When someone asks for their data to be erased, it is removed "
    "from the live system at once and disappears from backups as the old ones expire; a "
    "restore never brings back data that was erased on purpose without asking the data "
    "protection officer first."
)


class BackupPolicy(BaseModel):
    """What, when and where one group's backups go, and the group's own rules for them."""

    group = models.OneToOneField(
        "orgs.ResearchGroup", on_delete=models.CASCADE, related_name="backup_policy"
    )
    enabled = models.BooleanField(default=False)
    # schedule (server time zone)
    frequency = models.CharField(max_length=10, choices=Frequency.choices, default="weekly")
    interval_days = models.PositiveSmallIntegerField(default=3, help_text="For 'every few days'")
    time_of_day = models.TimeField(default="02:00")
    weekday = models.PositiveSmallIntegerField(default=6, help_text="0 = Monday … 6 = Sunday")
    day_of_month = models.PositiveSmallIntegerField(default=1)
    next_run_at = models.DateTimeField(null=True, blank=True)
    # what
    include_notebooks = models.BooleanField(default=True)
    include_attachments = models.BooleanField(default=True)
    include_inventory = models.BooleanField(default=True)
    format = models.CharField(max_length=12, choices=Format.choices, default="full")
    full_every = models.PositiveSmallIntegerField(
        default=7, help_text="Incremental: a full backup after this many runs"
    )
    # retention
    retention = models.CharField(max_length=6, choices=Retention.choices, default="count")
    keep_count = models.PositiveSmallIntegerField(default=8)
    keep_daily = models.PositiveSmallIntegerField(default=7)
    keep_weekly = models.PositiveSmallIntegerField(default=4)
    keep_monthly = models.PositiveSmallIntegerField(default=6)
    # where
    destination = models.CharField(max_length=6, choices=Destination.choices, default="local")
    destination_path = models.CharField(max_length=500, blank=True)
    # encryption: the passphrase is kept, itself encrypted with the server's secret key, so
    # scheduled backups and restore tests can run; anyone restoring elsewhere needs it
    encrypt = models.BooleanField(default=False)
    passphrase_enc = models.TextField(blank=True)
    # telling people
    notify = models.CharField(max_length=8, choices=Notify.choices, default="failure")
    # the group's rules ("Policies")
    change_roles = models.CharField(max_length=16, choices=Who.choices, default="pi_lab_manager")
    restore_roles = models.CharField(max_length=16, choices=Who.choices, default="pi")
    min_keep = models.PositiveSmallIntegerField(
        default=0, help_text="The group's own minimum (the instance minimum always applies)"
    )
    restore_test_every_days = models.PositiveSmallIntegerField(
        default=30, help_text="0 = no automatic restore tests"
    )
    data_location_note = models.CharField(max_length=500, blank=True)
    gdpr_note = models.TextField(default=DEFAULT_GDPR_NOTE, blank=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        verbose_name_plural = "backup policies"

    def __str__(self) -> str:
        return f"Backups of {self.group}"


class RunKind(models.TextChoices):
    BACKUP = "backup", "Backup"
    TEST = "test", "Restore test"
    RESTORE = "restore", "Restore"


class RunStatus(models.TextChoices):
    QUEUED = "queued", "Waiting"
    RUNNING = "running", "Running"
    OK = "ok", "Done"
    FAILED = "failed", "Failed"


class BackupRun(BaseModel):
    """One backup, restore test or restore, with what came of it."""

    policy = models.ForeignKey(BackupPolicy, on_delete=models.CASCADE, related_name="runs")
    kind = models.CharField(max_length=8, choices=RunKind.choices, default="backup")
    status = models.CharField(max_length=8, choices=RunStatus.choices, default="queued")
    trigger = models.CharField(max_length=10, default="manual")  # manual | schedule
    format = models.CharField(max_length=12, blank=True)
    # a test or restore: the backup it read; an incremental backup: its full backup
    source = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    file_path = models.CharField(max_length=1000, blank=True)
    size = models.PositiveBigIntegerField(default=0)
    encrypted = models.BooleanField(default=False)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    counts = models.JSONField(default=dict, blank=True)
    message = models.TextField(blank=True)
    pruned = models.BooleanField(default=False, help_text="File removed by the retention rule")
    by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["-created_at"]

    @property
    def duration_s(self) -> float | None:
        if self.started_at and self.finished_at:
            return round((self.finished_at - self.started_at).total_seconds(), 1)
        return None
