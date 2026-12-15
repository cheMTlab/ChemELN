"""Electronic lab notebook: projects, experiments, reactions linked to the inventory, signing.

Notebook codes follow Open Enventory's lab-journal style (<initials>-<number>, e.g. AB-0042).
Signed experiments are immutable; signatures form a SHA-256 hash chain so any later tampering
with stored content or the signature ledger is detectable (21 CFR Part 11-style).
"""

import hashlib

from django.conf import settings
from django.db import IntegrityError, models, transaction
from simple_history.models import HistoricalRecords

from apps.core.models import BaseModel


class ProjectStatus(models.TextChoices):
    ACTIVE = "active", "Active"
    ON_HOLD = "on_hold", "On hold"
    ARCHIVED = "archived", "Archived"


class Project(BaseModel):
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="projects"
    )
    name = models.CharField(max_length=255)
    code = models.CharField(max_length=30, blank=True)
    description = models.TextField(blank=True)
    status = models.CharField(
        max_length=10, choices=ProjectStatus.choices, default=ProjectStatus.ACTIVE
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["name"]
        constraints = [models.UniqueConstraint(fields=["group", "name"], name="uniq_project_name")]

    def __str__(self) -> str:
        return self.name


class NotebookVisibility(models.TextChoices):
    GROUP = "group", "Readable by the whole group"
    PRIVATE = "private", "Only the owner and the group's PIs/admins"


class Notebook(BaseModel):
    """A personal lab book, set up by a PI or user manager for a student or researcher."""

    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="notebooks"
    )
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="notebooks"
    )
    title = models.CharField(max_length=200)
    prefix = models.CharField(max_length=8, help_text="Code prefix of entries, e.g. MR → MR-1")
    start_number = models.PositiveIntegerField(
        default=1, help_text="Number of the first entry (e.g. 51 to continue a paper lab book)"
    )
    description = models.TextField(blank=True)
    visibility = models.CharField(
        max_length=8, choices=NotebookVisibility.choices, default=NotebookVisibility.GROUP
    )
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["-is_active", "title"]

    def __str__(self) -> str:
        return f"{self.title} ({self.owner})"


class ExperimentKind(models.TextChoices):
    SYNTHESIS = "synthesis", "Synthesis"
    ANALYSIS = "analysis", "Analysis"
    BIOLOGY = "biology", "Biology"
    SCREENING = "screening", "Screening run"
    GENERAL = "general", "General"


class ExperimentStatus(models.TextChoices):
    PLANNED = "planned", "Planned"
    IN_PROGRESS = "in_progress", "In progress"
    COMPLETED = "completed", "Completed"
    FAILED = "failed", "Failed"


class ExperimentTemplate(BaseModel):
    group = models.ForeignKey(
        "orgs.ResearchGroup",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="experiment_templates",
        help_text="Empty: available to everyone",
    )
    name = models.CharField(max_length=150)
    kind = models.CharField(max_length=10, choices=ExperimentKind.choices)
    aim = models.TextField(blank=True)
    procedure = models.TextField(blank=True)
    components = models.JSONField(default=list, blank=True, help_text="Default reaction rows")

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Experiment(BaseModel):
    code = models.CharField(max_length=20, unique=True, editable=False)
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="experiments"
    )
    project = models.ForeignKey(
        Project, null=True, blank=True, on_delete=models.SET_NULL, related_name="experiments"
    )
    notebook = models.ForeignKey(
        Notebook, null=True, blank=True, on_delete=models.PROTECT, related_name="experiments"
    )
    parent = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="clones",
        help_text="Experiment this one was cloned from",
    )
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="experiments"
    )
    title = models.CharField(max_length=255)
    kind = models.CharField(
        max_length=10, choices=ExperimentKind.choices, default=ExperimentKind.SYNTHESIS
    )
    status = models.CharField(
        max_length=12, choices=ExperimentStatus.choices, default=ExperimentStatus.PLANNED
    )
    tags = models.JSONField(default=list, blank=True)
    template = models.ForeignKey(
        ExperimentTemplate, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    references = models.ManyToManyField("self", blank=True, symmetrical=False, related_name="+")

    # Narrative (Markdown)
    aim = models.TextField(blank=True)
    procedure = models.TextField(blank=True)
    observations = models.TextField(blank=True)
    conclusion = models.TextField(blank=True)

    # Reaction
    reaction_rxn = models.TextField(blank=True, help_text="MDL RXN from the structure editor")
    reaction_smiles = models.TextField(blank=True)
    temperature = models.CharField(max_length=50, blank=True, help_text="e.g. 80 °C, reflux")
    duration = models.CharField(max_length=50, blank=True, help_text="e.g. 16 h")
    atmosphere = models.CharField(max_length=50, blank=True)
    solvent = models.CharField(max_length=150, blank=True)
    workup = models.TextField(blank=True)
    reaction_type = models.CharField(
        max_length=100, blank=True, help_text="e.g. Suzuki coupling, amide coupling, reduction"
    )
    rating = models.PositiveSmallIntegerField(
        null=True, blank=True, help_text="How well it worked, 1 (poor) to 5 (excellent)"
    )
    literature = models.JSONField(
        default=list, blank=True, help_text="References: [{doi, citation, note}]"
    )
    steps = models.JSONField(
        default=list,
        blank=True,
        help_text="Steps 2…n of a multi-step sequence (step 1 uses the fields above)",
    )

    started_on = models.DateField(null=True, blank=True)
    completed_on = models.DateField(null=True, blank=True)
    inventory_deducted = models.BooleanField(default=False)

    # Signing
    signed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    signed_at = models.DateTimeField(null=True, blank=True)
    witnessed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    witnessed_at = models.DateTimeField(null=True, blank=True)

    history = HistoricalRecords()

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["group", "status"])]

    def __str__(self) -> str:
        return f"{self.code} {self.title}"

    @property
    def is_locked(self) -> bool:
        return self.signed_at is not None

    def save(self, *args, **kwargs):
        if self.code:
            return super().save(*args, **kwargs)
        # Two entries created at the same moment can be given the same next number: the
        # second one then takes the number after (instead of failing with a server error).
        nb = self.notebook if self.notebook_id else None
        for attempt in range(5):
            self.code = next_code(
                self.owner, nb.prefix if nb else None, start=nb.start_number if nb else 1
            )
            try:
                with transaction.atomic():
                    return super().save(*args, **kwargs)
            except IntegrityError:
                clash = Experiment.objects.filter(code=self.code).exclude(pk=self.pk).exists()
                if attempt == 4 or not clash:
                    raise


def next_code(user, prefix: str | None = None, start: int = 1) -> str:
    """Sequential, no leading zeros: NMT-1, NMT-2, … (or from `start` for a new lab book)."""
    prefix = (prefix or user.notebook_prefix()).upper() + "-"
    codes = Experiment.objects.filter(code__startswith=prefix).values_list("code", flat=True)
    nums = [int(c[len(prefix) :]) for c in codes if c[len(prefix) :].isdigit()]
    return f"{prefix}{max(max(nums) + 1, start) if nums else max(start, 1)}"


def prefix_taken(prefix: str, owner_id) -> bool:
    """Lab-book initials must be unique: nobody else may use them (in a lab book, or as the
    initials their own entries are numbered with)."""
    from django.db.models import Q

    p = (prefix or "").upper()
    if Notebook.objects.filter(prefix__iexact=p).exclude(owner_id=owner_id).exists():
        return True
    return Experiment.objects.filter(Q(code__istartswith=f"{p}-") & ~Q(owner_id=owner_id)).exists()


class ComponentRole(models.TextChoices):
    REACTANT = "reactant", "Reactant"
    REAGENT = "reagent", "Reagent"
    CATALYST = "catalyst", "Catalyst"
    SOLVENT = "solvent", "Solvent"
    PRODUCT = "product", "Product"


class ReactionComponent(BaseModel):
    """One row of the stoichiometry table. Amounts are kept in mmol / mg / mL."""

    experiment = models.ForeignKey(Experiment, on_delete=models.CASCADE, related_name="components")
    role = models.CharField(max_length=10, choices=ComponentRole.choices)
    position = models.PositiveSmallIntegerField(default=0)
    compound = models.ForeignKey(
        "chemistry.Compound", null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    container = models.ForeignKey(
        "inventory.Container",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="reaction_uses",
    )
    name = models.CharField(max_length=255, blank=True)
    smiles = models.TextField(blank=True)
    mw = models.FloatField("molar mass (g/mol)", null=True, blank=True)
    density = models.FloatField("density (g/mL)", null=True, blank=True)
    purity = models.FloatField("purity (%)", null=True, blank=True)
    molarity = models.FloatField("concentration (mol/L)", null=True, blank=True)
    equivalents = models.FloatField(null=True, blank=True)
    is_limiting = models.BooleanField(default=False)
    step = models.PositiveSmallIntegerField(default=1)
    from_previous = models.BooleanField(
        default=False, help_text="Amount taken from the product of the previous step"
    )
    mmol = models.FloatField(null=True, blank=True)
    mass_mg = models.FloatField(null=True, blank=True)
    volume_ml = models.FloatField(null=True, blank=True)
    # Products
    actual_mass_mg = models.FloatField(null=True, blank=True)
    product_purity = models.FloatField(null=True, blank=True)
    yield_percent = models.FloatField(null=True, blank=True, editable=False)
    registered_container = models.ForeignKey(
        "inventory.Container", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    consumed = models.BooleanField(default=False, editable=False)
    # booked out of `booked_container` automatically as soon as the row has an amount (whatever
    # the reaction's status), in that bottle's unit; changes book the difference
    booked_amount = models.DecimalField(
        max_digits=14, decimal_places=4, null=True, blank=True, editable=False
    )
    booked_container = models.ForeignKey(
        "inventory.Container",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
        editable=False,
    )
    notes = models.CharField(max_length=255, blank=True)
    # What actually happened at the bench (may differ from the plan above)
    used_mass_mg = models.FloatField(null=True, blank=True, help_text="Mass actually weighed")
    used_volume_ml = models.FloatField(null=True, blank=True, help_text="Volume actually added")
    addition = models.CharField(
        max_length=200, blank=True, help_text="How and when it was added, e.g. dropwise over 30 min"
    )
    characterization = models.JSONField(
        default=dict,
        blank=True,
        help_text="Products: appearance, mp, rf, nmr_1h, nmr_13c, hrms, ir, other",
    )

    class Meta:
        ordering = ["experiment", "step", "position", "created_at"]

    def __str__(self) -> str:
        return f"{self.get_role_display()}: {self.name}"


def attachment_upload_to(instance, filename):
    return f"eln/{instance.experiment_id}/{filename}"


class Attachment(BaseModel):
    experiment = models.ForeignKey(Experiment, on_delete=models.CASCADE, related_name="attachments")
    file = models.FileField(upload_to=attachment_upload_to, blank=True)
    link = models.CharField(
        max_length=1024, blank=True, help_text="A large file left where it is (path or URL)"
    )
    name = models.CharField(max_length=255)
    kind = models.CharField(
        max_length=20, blank=True, help_text="e.g. NMR, MS, IR, HPLC, photo, other"
    )
    description = models.CharField(max_length=500, blank=True)
    size = models.PositiveBigIntegerField(default=0)
    sha256 = models.CharField(max_length=64, editable=False)
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["created_at"]

    def save(self, *args, **kwargs):
        if self.file and not self.sha256:
            h = hashlib.sha256()
            for chunk in self.file.chunks():
                h.update(chunk)
            self.sha256 = h.hexdigest()
            self.size = self.file.size
        super().save(*args, **kwargs)


class Comment(BaseModel):
    """Discussion and addenda. Allowed after signing (signed content itself never changes)."""

    experiment = models.ForeignKey(Experiment, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    text = models.TextField()
    is_addendum = models.BooleanField(default=False, editable=False)

    class Meta:
        ordering = ["created_at"]


class SignatureKind(models.TextChoices):
    SIGN = "sign", "Signed by author"
    WITNESS = "witness", "Witnessed"


class Signature(BaseModel):
    """Append-only ledger. hash = SHA256(prev_hash + content_hash + meta)."""

    experiment = models.ForeignKey(Experiment, on_delete=models.PROTECT, related_name="signatures")
    kind = models.CharField(max_length=10, choices=SignatureKind.choices)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    meaning = models.CharField(max_length=200, blank=True)
    content_hash = models.CharField(max_length=64)
    prev_hash = models.CharField(max_length=64, blank=True)
    hash = models.CharField(max_length=64, unique=True)
    seq = models.PositiveIntegerField(unique=True)

    class Meta:
        ordering = ["seq"]
