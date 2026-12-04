"""Lab maps: buildings, floors and labs drawn to scale (metres), with what is where
(instruments, fume hoods, benches, storage, safety equipment, consumables) and who works where.

Lab managers (and administrators) draw and change the maps and move people; everyone can read
them, report a problem on an item and, the first time, choose their own lab and place.
"""

from django.conf import settings
from django.db import models

from apps.core.models import BaseModel


class MapKind(models.TextChoices):
    SITE = "site", "Site"
    BUILDING = "building", "Building"
    FLOOR = "floor", "Floor"
    LAB = "lab", "Lab"


class LabMap(BaseModel):
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.CASCADE, related_name="children"
    )
    kind = models.CharField(max_length=10, choices=MapKind.choices, default=MapKind.LAB)
    name = models.CharField(max_length=120)
    location = models.ForeignKey(
        "locations.Location",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
        help_text="The matching place in the inventory's location tree (room or building)",
    )
    group = models.ForeignKey(
        "orgs.ResearchGroup",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="lab_maps",
        help_text="Group working here (empty: shared)",
    )
    width = models.FloatField(default=12, help_text="metres")
    height = models.FloatField(default=8, help_text="metres")
    background = models.FileField(upload_to="labmaps/", blank=True, help_text="Floor plan image")
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["kind", "name"]

    def __str__(self) -> str:
        return self.name


class ItemKind(models.TextChoices):
    ROOM = "room", "Room (link to its map)"
    FUME_HOOD = "fume_hood", "Fume hood"
    BENCH = "bench", "Bench"
    DESK = "desk", "Desk / write-up"
    GLOVEBOX = "glovebox", "Glovebox"
    INSTRUMENT = "instrument", "Instrument"
    STORAGE = "storage", "Storage (cabinet, fridge, freezer)"
    CONSUMABLES = "consumables", "Consumables (gloves, pipettes, vials…)"
    WASTE = "waste", "Waste"
    SAFETY = "safety", "Safety (shower, eyewash, extinguisher, first aid, spill kit)"
    GAS = "gas", "Gas cylinders / lines"
    DOOR = "door", "Door / exit"
    OTHER = "other", "Other"


SEAT_KINDS = {ItemKind.FUME_HOOD, ItemKind.BENCH, ItemKind.DESK, ItemKind.GLOVEBOX}


class ItemStatus(models.TextChoices):
    OK = "ok", "OK"
    LOW = "low", "Running low"
    ATTENTION = "attention", "Needs attention"
    OUT = "out", "Out of order"


class MapItem(BaseModel):
    map = models.ForeignKey(LabMap, on_delete=models.CASCADE, related_name="items")
    kind = models.CharField(max_length=20, choices=ItemKind.choices, default=ItemKind.BENCH)
    label = models.CharField(max_length=80, blank=True)
    x = models.FloatField(default=0)
    y = models.FloatField(default=0)
    w = models.FloatField(default=1.5)
    h = models.FloatField(default=0.8)
    capacity = models.PositiveSmallIntegerField(
        default=1, help_text="People who can work here (fume hoods, benches, desks)"
    )
    instrument = models.ForeignKey(
        "instruments.Instrument", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    storage = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    link_map = models.ForeignKey(
        LabMap, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    status = models.CharField(max_length=10, choices=ItemStatus.choices, default=ItemStatus.OK)
    status_note = models.CharField(max_length=300, blank=True)
    inspected_on = models.DateField(null=True, blank=True)
    inspect_every_days = models.PositiveSmallIntegerField(
        null=True, blank=True, help_text="e.g. 365 for a yearly fume-hood airflow check"
    )
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["map", "kind", "label"]

    def __str__(self) -> str:
        return self.label or self.get_kind_display()


class Seat(BaseModel):
    """Where a person works: a lab and (optionally) a fume hood, bench or desk in it.
    No map at all means "not at a bench" (office, computational)."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="lab_seat"
    )
    map = models.ForeignKey(
        LabMap, null=True, blank=True, on_delete=models.SET_NULL, related_name="seats"
    )
    item = models.ForeignKey(
        MapItem, null=True, blank=True, on_delete=models.SET_NULL, related_name="seats"
    )
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    def __str__(self) -> str:
        return f"{self.user} at {self.item or self.map or 'no lab'}"
