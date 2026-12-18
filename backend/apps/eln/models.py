"""Electronic lab notebook: projects, experiments, reactions linked to the inventory, signing.

Lab books (model `Notebook`) follow abspace: every user has a personal lab book whose code is
their initials, PIs and staff create shared ownerless ones; entries are numbered CODE-NNN.
Signed experiments are immutable; signatures form a SHA-256 hash chain so any later tampering
with stored content or the signature ledger is detectable (21 CFR Part 11-style).
"""

import hashlib
import re

from django.conf import settings
from django.db import IntegrityError, models, transaction
from django.db.models.functions import Lower, Upper
from simple_history.models import HistoricalRecords

from apps.core.models import BaseModel


class ProjectStatus(models.TextChoices):
    ACTIVE = "active", "Active"
    ON_HOLD = "on_hold", "On hold"
    COMPLETED = "completed", "Closed"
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
    """A lab book. Personal (owned by a user, code = their initials, created lazily at their first
    entry) or shared (no owner, created by a PI or staff). `prefix` is the lab book's code: the
    prefix of its entries' codes (MR → MR-001), stored upper-case and unique, never renamed."""

    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="notebooks"
    )
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="notebooks",
        help_text="Empty: a shared lab book",
    )
    owner_name = models.CharField(max_length=100, blank=True)
    title = models.CharField(max_length=200)
    prefix = models.CharField(max_length=64, help_text="Code prefix of entries, e.g. MR → MR-001")
    start_number = models.PositiveIntegerField(
        default=1, help_text="Number of the first entry (e.g. 51 to continue a paper lab book)"
    )
    description = models.TextField(blank=True)
    visibility = models.CharField(
        max_length=8, choices=NotebookVisibility.choices, default=NotebookVisibility.GROUP
    )
    is_active = models.BooleanField(default=True, help_text="False once archived")
    archived_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["prefix"]
        constraints = [
            models.UniqueConstraint(Upper("prefix"), name="uniq_notebook_code"),
        ]

    def __str__(self) -> str:
        return f"{self.title} ({self.prefix})"

    @property
    def code(self) -> str:
        return self.prefix

    @property
    def archived(self) -> bool:
        return self.archived_at is not None or not self.is_active


class ExperimentKind(models.TextChoices):
    SYNTHESIS = "synthesis", "Synthesis"
    ANALYSIS = "analysis", "Analysis"
    BIOLOGY = "biology", "Biology"
    SCREENING = "screening", "Screening run"
    GENERAL = "general", "General"


class ExperimentStatus(models.TextChoices):
    DRAFT = "draft", "Draft"
    IN_PROGRESS = "in_progress", "In progress"
    COMPLETED = "completed", "Completed"
    DISCARDED = "discarded", "Discarded"


FINISHED_STATUSES = (ExperimentStatus.COMPLETED, ExperimentStatus.DISCARDED)


class ExperimentOutcome(models.TextChoices):
    WORKED = "worked", "Worked"
    FAILED = "failed", "Did not work"


class ExperimentTemplate(BaseModel):
    group = models.ForeignKey(
        "orgs.ResearchGroup",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="experiment_templates",
        help_text="Empty: available to everyone",
    )
    name = models.CharField(max_length=300)
    kind = models.CharField(max_length=10, choices=ExperimentKind.choices, blank=True)
    aim = models.TextField(blank=True)
    procedure = models.TextField(blank=True)
    components = models.JSONField(default=list, blank=True, help_text="Default reaction rows")
    # abspace: a fixed snapshot of an experiment ("Save as template")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    source_experiment = models.ForeignKey(
        "Experiment", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    content = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Experiment(BaseModel):
    code = models.CharField(max_length=80, unique=True, editable=False)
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
    owner = models.ForeignKey(  # the author (abspace created_by_user_id)
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="experiments"
    )
    title = models.CharField(max_length=300, blank=True)
    kind = models.CharField(
        max_length=10, choices=ExperimentKind.choices, default=ExperimentKind.SYNTHESIS
    )
    status = models.CharField(
        max_length=12, choices=ExperimentStatus.choices, default=ExperimentStatus.DRAFT
    )
    outcome = models.CharField(  # noqa: DJ001 - NULL = not said (abspace)
        max_length=8, choices=ExperimentOutcome.choices, null=True, blank=True
    )
    tags = models.JSONField(default=list, blank=True)
    template = models.ForeignKey(
        ExperimentTemplate, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    references = models.ManyToManyField("self", blank=True, symmetrical=False, related_name="+")

    # Header (abspace): goal = aim, experiment type = reaction_type, notes = observations.
    # The project is always a Project Organizer project (the `project` FK above) or none;
    # `exploratory` marks test reactions for an idea that has no project yet. Both stay
    # editable after signing and are not part of the signed content.
    exploratory = models.BooleanField(
        default=False, help_text="Exploratory (idea test, no project yet)"
    )
    short_note = models.CharField(max_length=200, blank=True)
    is_final = models.BooleanField(default=False, help_text="The data are checked (locks nothing)")
    previous_experiment = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="next_steps",
        help_text="The step this one continues (synthetic pathway)",
    )
    # Narrative: aim, conclusion, workup plain text; procedure, observations (Notes) and
    # reference are sanitised rich text (HTML, see rich_text.py)
    aim = models.TextField(blank=True)
    procedure = models.TextField(blank=True)
    observations = models.TextField(blank=True)
    reference = models.TextField(blank=True)
    conclusion = models.TextField(blank=True)

    # Reaction
    reaction_rxn = models.TextField(blank=True, help_text="MDL RXN from the structure editor")
    reaction_smiles = models.TextField(blank=True)
    scheme_above_text = models.CharField(max_length=500, blank=True)
    scheme_below_text = models.CharField(max_length=500, blank=True)
    scheme_ket = models.TextField(blank=True, help_text="Ketcher KET drawing of the scheme")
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
    finished_on = models.DateField(null=True, blank=True)
    inventory_deducted = models.BooleanField(default=False)

    # Signing
    signed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    signed_at = models.DateTimeField(null=True, blank=True)
    witnessed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    witnessed_at = models.DateTimeField(null=True, blank=True)  # the countersignature

    # Trash (abspace): only staff see trashed experiments; the code stays taken
    deleted_at = models.DateTimeField(null=True, blank=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    # Screening (abspace kind "screening"): parameter columns and variants A, B, C…
    screening_columns = models.JSONField(default=list, blank=True)
    screening_result_label = models.CharField(max_length=50, blank=True)
    screening_reagents = models.JSONField(default=list, blank=True)
    screening_increments = models.JSONField(default=dict, blank=True)

    history = HistoricalRecords()

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["group", "status"])]

    def __str__(self) -> str:
        return f"{self.code} {self.title}"

    @property
    def is_locked(self) -> bool:
        return self.signed_at is not None

    @property
    def signed(self) -> bool:
        return self.signed_at is not None

    @property
    def counter_signed(self) -> bool:
        return self.witnessed_at is not None

    def save(self, *args, **kwargs):
        if self.code:
            return super().save(*args, **kwargs)
        # Two entries created at the same moment can be given the same next number: the
        # second one then takes the number after (instead of failing with a server error).
        nb = self.notebook if self.notebook_id else None
        for attempt in range(5):
            self.code = (
                next_experiment_code(nb)
                if nb
                else next_code_for_prefix(self.owner.initials or self.owner.notebook_prefix())
            )
            try:
                with transaction.atomic():
                    return super().save(*args, **kwargs)
            except IntegrityError:
                clash = Experiment.objects.filter(code=self.code).exclude(pk=self.pk).exists()
                if attempt == 4 or not clash:
                    raise


def code_number(prefix: str, code: str) -> int | None:
    """The number of `code` in the lab book `prefix` (MR-012 → 12), None for odd codes."""
    m = re.fullmatch(rf"{re.escape(prefix)}-(\d+)", (code or "").strip(), re.IGNORECASE)
    return int(m.group(1)) if m else None


def next_code_for_prefix(prefix: str, start: int = 1) -> str:
    """abspace next_experiment_code: the highest number among the codes PREFIX-N that are not in
    the trash, + 1 (at least `start`), skipping numbers held by trashed codes. Three digits at
    least: MR-001 … MR-999, MR-1000. Every experiment with the prefix counts, in any lab book;
    codes with suffixes (MR-12b) are ignored, gaps below the maximum are not refilled."""
    prefix = prefix.upper()
    active, taken = [], set()
    rows = Experiment.objects.filter(code__istartswith=f"{prefix}-").values_list(
        "code", "deleted_at"
    )
    for code, deleted_at in rows:
        n = code_number(prefix, code)
        if n is not None:
            taken.add(n)
            if deleted_at is None:
                active.append(n)
    number = max(max(active, default=0) + 1, start or 1)
    while number in taken:
        number += 1
    return f"{prefix}-{number:03d}"


def next_experiment_code(notebook: "Notebook") -> str:
    return next_code_for_prefix(notebook.prefix, notebook.start_number)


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
    name = models.CharField(max_length=300, blank=True)
    alternate_name = models.CharField(max_length=300, blank=True)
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
    # computed from the isolated mass when it can be, else typed (abspace product outcome)
    yield_percent = models.FloatField(null=True, blank=True)
    outcomes = models.JSONField(
        default=list, blank=True, help_text="Other results: [{label: 'ee', value: '92%'}] (≤12)"
    )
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
    # --- abspace row fields (spec_backend §8.1) ---
    # free text "98 %" / "1.6 M" (purity / molarity above follow it when it reads as one)
    purity_or_concentration = models.CharField(max_length=64, blank=True)
    # units the amounts are shown and typed in: mass_mg / volume_ml / actual_mass_mg stay the
    # stored amounts, the API gives mass_value = mass_mg in mass_unit (a unit chosen stays)
    mass_unit = models.CharField(max_length=16, default="mg")
    volume_unit = models.CharField(max_length=16, default="mL")
    actual_mass_unit = models.CharField(max_length=16, default="mg")
    concentration_solvent = models.CharField(max_length=100, blank=True)
    source_lot_number = models.CharField(max_length=100, blank=True)
    source_supplier = models.CharField(max_length=200, blank=True)
    # a reagent made in another experiment: that experiment's product row
    source_component = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="used_as_source"
    )
    # how the link was made: an automatic rule (reagent_links) or "manual"; "manual" with no
    # link = the user unlinked it, the automatic linker leaves it alone
    link_rule = models.CharField(max_length=32, blank=True)
    # the eye button: "structure" | "text" | "" (automatic); "side" | "above" | "below" |
    # "hidden" | "" (automatic)
    scheme_display = models.CharField(max_length=16, blank=True)
    scheme_place = models.CharField(max_length=16, blank=True)
    scheme_label = models.CharField(max_length=200, blank=True)
    is_internal_standard = models.BooleanField(default=False)
    is_overall_limiting = models.BooleanField(default=False)
    # made by the drawing of the scheme and not filled in since (removed with its molecule)
    from_scheme = models.BooleanField(default=False)

    class Meta:
        ordering = ["experiment", "step", "position", "created_at"]

    def __str__(self) -> str:
        return f"{self.get_role_display()}: {self.name}"


def row_order(c) -> tuple:
    """Order of the rows in the tables (abspace row_order): step, dragged position, as added."""
    return (c.step or 1, c.position if c.position is not None else 1_000_000, c.created_at)


class ReactionSolvent(BaseModel):
    """A solvent of a reaction step (abspace eln_reaction_solvents)."""

    experiment = models.ForeignKey(Experiment, on_delete=models.CASCADE, related_name="solvents")
    step = models.PositiveSmallIntegerField(default=1)
    name = models.CharField(max_length=200)
    scheme_display = models.CharField(max_length=16, blank=True)
    scheme_place = models.CharField(max_length=16, blank=True)
    volume_text = models.CharField(max_length=64, blank=True)  # imported free text
    volume_value = models.DecimalField(max_digits=14, decimal_places=4, null=True, blank=True)
    volume_unit = models.CharField(max_length=16, default="mL")
    ratio = models.CharField(max_length=32, blank=True)
    concentration = models.CharField(max_length=64, blank=True)  # imported free text
    concentration_value = models.DecimalField(
        max_digits=14, decimal_places=4, null=True, blank=True
    )
    concentration_unit = models.CharField(max_length=16, blank=True)  # "M" or "mM"
    screening = models.CharField(max_length=8, blank=True)  # legacy variant letter
    compound = models.ForeignKey(
        "chemistry.Compound", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    container = models.ForeignKey(
        "inventory.Container", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["experiment", "step", "created_at"]

    def __str__(self) -> str:
        return self.name


class ReactionCondition(BaseModel):
    """Conditions of a reaction step: phase, temperature, time… (abspace)."""

    experiment = models.ForeignKey(Experiment, on_delete=models.CASCADE, related_name="conditions")
    step = models.PositiveSmallIntegerField(default=1)
    event = models.CharField(max_length=100, blank=True)
    temperature = models.CharField(max_length=100, blank=True)
    duration = models.CharField(max_length=100, blank=True)
    heat_cooling_source = models.CharField(max_length=100, blank=True)
    info = models.TextField(blank=True)
    screening = models.CharField(max_length=8, blank=True)
    scheme_display = models.CharField(max_length=16, blank=True)
    scheme_place = models.CharField(max_length=16, blank=True)

    class Meta:
        ordering = ["experiment", "step", "created_at"]

    def __str__(self) -> str:
        return f"{self.temperature} {self.duration}".strip()


class AnalyticalData(BaseModel):
    """An analysis block of an experiment (abspace eln_analytical_data): NMR, HPLC, GC-MS, TLC…
    Parameters are one text "Key: value, Key: value"; optionally about one product row."""

    experiment = models.ForeignKey(Experiment, on_delete=models.CASCADE, related_name="analyses")
    name = models.CharField(max_length=200)
    document_type = models.CharField(max_length=64, blank=True)
    parameters = models.TextField(blank=True)
    result_type = models.CharField(max_length=100, blank=True)
    result_value = models.TextField(blank=True)
    component = models.ForeignKey(
        ReactionComponent,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="analyses",
    )

    class Meta:
        ordering = ["experiment", "created_at"]

    def __str__(self) -> str:
        return self.name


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


class SynthesisCode(BaseModel):
    """Product code {experiment code}-{n} (abspace synthesis_codes). Never deleted by the ELN:
    when its product row goes, the code stays with its experiment."""

    code = models.CharField(max_length=64)
    experiment = models.ForeignKey(
        Experiment, null=True, on_delete=models.SET_NULL, related_name="synthesis_codes"
    )
    sequence = models.PositiveIntegerField()
    component = models.OneToOneField(
        ReactionComponent,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="synthesis_code",
    )
    compound = models.ForeignKey(
        "chemistry.Compound", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["experiment", "sequence"]
        constraints = [
            models.UniqueConstraint(Lower("code"), name="uniq_synthesis_code_lower"),
            models.UniqueConstraint(fields=["experiment", "sequence"], name="uniq_synthesis_seq"),
        ]

    def __str__(self) -> str:
        return self.code


class ElnEvent(BaseModel):
    """Trace of an experiment deleted for good (abspace eln_events): code, title, lab book and
    author survive in `changes` ({codice, titolo, quaderno, autore, autore_id})."""

    action = models.CharField(max_length=20)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    user_name = models.CharField(max_length=200, blank=True)
    changes = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["-created_at"]


class ScreeningVariant(BaseModel):
    """One variant (A, B, C…) of a screening (an experiment with kind "screening"). Its code is
    never stored: always experiment.code + letter (ABS-330A)."""

    experiment = models.ForeignKey(Experiment, on_delete=models.CASCADE, related_name="variants")
    letter = models.CharField(max_length=4)
    parameters = models.JSONField(default=dict, blank=True)
    yield_percent = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    result = models.CharField(max_length=100, blank=True)
    reagents = models.JSONField(default=dict, blank=True)
    product_results = models.JSONField(default=dict, blank=True)
    is_best = models.BooleanField(default=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["experiment", "letter"], name="uniq_variant_letter"),
        ]

    def __str__(self) -> str:
        return f"{self.experiment.code}{self.letter}"
