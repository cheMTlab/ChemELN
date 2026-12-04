"""Instance settings changed from the web page (not environment variables)."""

from django.db import models


class SetupProfile(models.TextChoices):
    SINGLE_USER = "single_user", "Single user"
    GROUP = "group", "One academic group"
    UNIVERSITY = "university", "Whole university / institute"
    SMALL_COMPANY = "small_company", "Small company (up to 10 people)"
    MEDIUM_COMPANY = "medium_company", "Medium company (up to 50 people)"
    LARGE_COMPANY = "large_company", "Large company (more than 50 people)"


class BackupFrequency(models.TextChoices):
    DAILY = "daily", "Every day"
    WEEKLY = "weekly", "Every week"
    MONTHLY = "monthly", "Every month"


class SiteSettings(models.Model):
    """One row (pk=1). Administrators: orders and backups. Root (the distributor): branding
    and the set-up profile."""

    # orders
    auto_approve_limit = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Orders up to this total are approved automatically when submitted",
    )
    # backups (lab books and inventory); monthly unless an administrator chooses otherwise
    backup_frequency = models.CharField(
        max_length=10, choices=BackupFrequency.choices, default=BackupFrequency.MONTHLY
    )
    backup_keep = models.PositiveSmallIntegerField(default=12, help_text="Backups kept")
    last_backup_at = models.DateTimeField(null=True, blank=True)
    last_backup_file = models.CharField(max_length=500, blank=True)
    # branding (root only)
    site_name = models.CharField(max_length=80, default="CheMTlab")
    tagline = models.CharField(
        max_length=160, default="Lab notebook, chemical inventory & screening", blank=True
    )
    logo = models.FileField(upload_to="branding/", blank=True)
    accent_color = models.CharField(max_length=20, default="#0071e3")
    setup_profile = models.CharField(
        max_length=20, choices=SetupProfile.choices, default=SetupProfile.GROUP
    )
    support_email = models.EmailField(blank=True)
    # a banner for everyone (maintenance, upgrades); root or administrators
    announcement = models.CharField(max_length=500, blank=True)
    announcement_level = models.CharField(
        max_length=10, choices=[("info", "Info"), ("warning", "Warning")], default="info"
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "site settings"
        verbose_name_plural = "site settings"

    def __str__(self) -> str:
        return f"Settings of {self.site_name}"

    @classmethod
    def get(cls) -> "SiteSettings":
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj
