import secrets
from datetime import date

from django.conf import settings
from django.db import models
from simple_history.models import HistoricalRecords

from apps.core.models import BaseModel

from .units import Unit

# Crockford base32 without ambiguous characters (no I, L, O, U)
_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def generate_barcode() -> str:
    prefix = settings.CHEMTLAB["BARCODE_PREFIX"]
    while True:
        code = prefix + "".join(secrets.choice(_ALPHABET) for _ in range(8))
        if not Container.objects.filter(barcode=code).exists():
            return code


class ContainerStatus(models.TextChoices):
    """Built-in statuses. Administrators can add more (StatusOption); these keys stay."""

    AVAILABLE = "available", "Available"
    ALMOST_FINISHED_AUTO = "almost_finished_auto", "Almost finished (automatic)"
    ALMOST_FINISHED = "almost_finished", "Almost finished (by user)"
    IN_USE = "in_use", "In use by"
    FINISHED = "finished", "Finished"
    BORROWED = "borrowed", "Borrowed / checked out"
    EMPTY = "empty", "Empty"  # older records: same meaning as finished
    MISSING = "missing", "Missing"
    DISPOSED = "disposed", "Disposed"


# still on the shelf and usable (reactions, screening, orders, sharing)
USABLE_STATUSES = (
    ContainerStatus.AVAILABLE,
    ContainerStatus.ALMOST_FINISHED_AUTO,
    ContainerStatus.ALMOST_FINISHED,
    ContainerStatus.IN_USE,
    ContainerStatus.BORROWED,
)
GONE_STATUSES = (ContainerStatus.FINISHED, ContainerStatus.EMPTY, ContainerStatus.DISPOSED)
ALMOST_FINISHED_FRACTION = 0.10


class StatusOption(BaseModel):
    """A bottle status people can pick. The built-in ones are created by a migration; an
    administrator can rename them, add new ones or hide the ones a lab does not use."""

    key = models.SlugField(max_length=40, unique=True)
    label = models.CharField(max_length=80)
    color = models.CharField(max_length=20, default="gray")
    position = models.PositiveSmallIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    is_system = models.BooleanField(default=False, help_text="Built in: cannot be deleted")
    user_selectable = models.BooleanField(
        default=True, help_text="Off for statuses only the system sets (almost finished, automatic)"
    )
    counts_as_stock = models.BooleanField(
        default=True, help_text="Bottles with this status are still usable stock"
    )

    class Meta:
        ordering = ["position", "label"]

    def __str__(self) -> str:
        return self.label


class Container(BaseModel):
    """A physical bottle, vial or bag of a compound, with a scannable barcode."""

    barcode = models.CharField(max_length=64, unique=True, default=generate_barcode)
    compound = models.ForeignKey(
        "chemistry.Compound", on_delete=models.PROTECT, related_name="containers"
    )
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="containers"
    )
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="containers",
    )
    location = models.ForeignKey(
        "locations.Location",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="containers",
    )
    # any StatusOption key (built-in or added by an administrator)
    status = models.CharField(max_length=40, default=ContainerStatus.AVAILABLE, db_index=True)
    # what the system detected (e.g. below 10% left), shown next to a different user status
    auto_status = models.CharField(max_length=40, blank=True)
    auto_note = models.CharField(max_length=255, blank=True)
    status_note = models.CharField(max_length=255, blank=True)
    status_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    status_at = models.DateTimeField(null=True, blank=True)
    in_use_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    # finished bottles with other bottles of the same compound go to the trash bin (kept forever)
    trashed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    trash_reason = models.CharField(max_length=255, blank=True)
    # human label code by carbon count: C07-12 = 12th bottle of a C7 compound in this group
    label_code = models.CharField(max_length=20, blank=True, db_index=True)

    amount = models.DecimalField(max_digits=14, decimal_places=4)
    initial_amount = models.DecimalField(max_digits=14, decimal_places=4, blank=True)
    unit = models.CharField(max_length=5, choices=Unit.choices)
    purity = models.DecimalField(
        "purity (%)", max_digits=6, decimal_places=3, null=True, blank=True
    )
    concentration = models.CharField(
        max_length=50, blank=True, help_text="For solutions, e.g. 1.0 M in THF"
    )
    grade = models.CharField(max_length=100, blank=True)

    supplier = models.CharField(max_length=150, blank=True)
    catalog_number = models.CharField(max_length=100, blank=True)
    lot_number = models.CharField(max_length=100, blank=True)
    price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    currency = models.CharField(max_length=3, blank=True)

    received_date = models.DateField(default=date.today)
    opened_date = models.DateField(null=True, blank=True)
    expiry_date = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True)
    tare_g = models.FloatField(
        "empty container mass (g)",
        null=True,
        blank=True,
        help_text="Weigh the bottle to know what is left: content = gross - tare",
    )
    compartment = models.CharField(
        max_length=100, blank=True, help_text="Shelf, box or rack position inside the location"
    )

    history = HistoricalRecords()

    class Meta:
        ordering = ["compound__name", "-received_date"]
        indexes = [models.Index(fields=["status", "expiry_date"])]

    def __str__(self) -> str:
        return f"{self.barcode} {self.compound} ({self.amount} {self.unit})"

    def save(self, *args, **kwargs):
        if self.initial_amount is None:
            self.initial_amount = self.amount
        if not self.currency:
            self.currency = settings.CHEMTLAB["CURRENCY"]
        if not self.label_code and self.compound_id and self.group_id:
            self.label_code = next_label_code(self.compound, self.group_id)
        super().save(*args, **kwargs)

    @property
    def is_expired(self) -> bool:
        return bool(self.expiry_date and self.expiry_date < date.today())

    @property
    def fraction_remaining(self) -> float | None:
        if not self.initial_amount:
            return None
        return float(self.amount / self.initial_amount)

    @property
    def storage_warning(self) -> str:
        if self.location and not self.location.allows(self.compound.storage_class):
            return (
                f"{self.compound.get_storage_class_display()} should not be stored in "
                f"{self.location.path}."
            )
        return ""


def carbon_count(compound) -> int:
    """Number of carbons from the formula (C, not Cl/Ca/Cs…); 0 for inorganics."""
    import re

    total = 0
    for m in re.finditer(r"C(?![a-z])(\d*)", compound.formula or ""):
        total += int(m.group(1) or 1)
    return total


def next_label_code(compound, group_id) -> str:
    """C{carbons:02d}-{n}: the next number for that carbon count in the group (never reused)."""
    prefix = f"C{carbon_count(compound):02d}-"
    codes = Container.objects.filter(group_id=group_id, label_code__startswith=prefix).values_list(
        "label_code", flat=True
    )
    nums = [int(c[len(prefix) :]) for c in codes if c[len(prefix) :].isdigit()]
    return f"{prefix}{(max(nums) + 1) if nums else 1}"


class EventKind(models.TextChoices):
    CREATED = "created", "Created"
    MOVED = "moved", "Moved"
    USED = "used", "Used"
    ADJUSTED = "adjusted", "Amount corrected"
    OPENED = "opened", "Opened"
    STATUS = "status", "Status changed"
    RETURNED = "returned", "Returned (booking reduced)"
    TRASHED = "trashed", "Moved to the trash bin"
    RESTORED = "restored", "Restored from the trash bin"


class ContainerEvent(BaseModel):
    """Human-readable activity log of a container (the full field history is in `history`)."""

    container = models.ForeignKey(Container, on_delete=models.CASCADE, related_name="events")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )
    kind = models.CharField(max_length=10, choices=EventKind.choices)
    amount_change = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    from_location = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    to_location = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    note = models.CharField(max_length=500, blank=True)

    class Meta:
        ordering = ["-created_at"]
