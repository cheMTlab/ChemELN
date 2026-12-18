"""Project Organizer: research projects of a group, who works on them, and how far along
they are (docs/project-organizer.md).

`eln.Project` is extended, not duplicated: `ProjectProfile` adds the Organizer's settings and
is created the first time it is needed, so every existing project is an Organizer project.
"""

import datetime

from django.conf import settings
from django.db import models
from simple_history.models import HistoricalRecords

from apps.core.models import BaseModel

# Weights of the parts of a project's progress (Lab Organizer: tasks 3, characterisation 2,
# literature 1). Parts with weight 0 are shown but do not count.
DEFAULT_WEIGHTS = {"tasks": 3, "characterisation": 2}

PROJECT_COLORS = [
    "#4263eb",
    "#0ca678",
    "#f76707",
    "#ae3ec9",
    "#1098ad",
    "#e64980",
    "#74b816",
    "#f59f00",
]


class ProjectProfile(BaseModel):
    project = models.OneToOneField(
        "eln.Project", on_delete=models.CASCADE, related_name="organizer"
    )
    color = models.CharField(max_length=7, blank=True)
    goal = models.TextField(blank=True)
    deadline = models.DateField(null=True, blank=True)
    weights = models.JSONField(default=dict, blank=True, help_text="Overrides DEFAULT_WEIGHTS")
    progress_override = models.PositiveSmallIntegerField(
        null=True, blank=True, help_text="Percentage set by the PI instead of the computed one"
    )
    override_note = models.CharField(max_length=300, blank=True)
    override_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    override_at = models.DateTimeField(null=True, blank=True)
    journal_profile = models.ForeignKey(
        "JournalProfile",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
        help_text="The journal whose data requirements the checklist follows",
    )
    manuscript_title = models.CharField(max_length=300, blank=True)
    si_general = models.TextField(
        blank=True, help_text="General information of the SI (suppliers, drying, equipment)"
    )
    # time line: the start is the project's creation; closing records the end and the
    # percentage reached; signing archives it and nothing changes any more
    closed_on = models.DateField(null=True, blank=True)
    closed_percent = models.PositiveSmallIntegerField(null=True, blank=True)
    closed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    signed_at = models.DateTimeField(null=True, blank=True)
    signed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    history = HistoricalRecords()

    @property
    def is_sealed(self) -> bool:
        return self.signed_at is not None

    def __str__(self) -> str:
        return f"Organizer settings of {self.project}"

    def effective_weights(self) -> dict:
        w = dict(DEFAULT_WEIGHTS)
        for k, v in (self.weights or {}).items():
            if k in w and isinstance(v, (int, float)) and v >= 0:
                w[k] = v
        return w

    @classmethod
    def for_project(cls, project) -> "ProjectProfile":
        try:
            return project.organizer
        except cls.DoesNotExist:
            from apps.eln.models import Project

            n = Project.objects.filter(group_id=project.group_id, created_at__lt=project.created_at)
            color = PROJECT_COLORS[n.count() % len(PROJECT_COLORS)]
            profile, _ = cls.objects.get_or_create(project=project, defaults={"color": color})
            return profile


class ProjectMember(BaseModel):
    """Who works on a project, chosen by the PI. A PostDoc or PhD writes only in the projects
    they are a member of; a student sees only theirs. A student may have a supervisor (a
    PhD or PostDoc member of the same project) who gives them work and approves procedures."""

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="project_memberships"
    )
    supervisor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="supervised_project_memberships",
    )
    added_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    history = HistoricalRecords()

    class Meta:
        ordering = ["project__name", "user__last_name", "user__email"]
        constraints = [
            models.UniqueConstraint(fields=["project", "user"], name="uniq_project_member")
        ]

    def __str__(self) -> str:
        return f"{self.user} on {self.project}"


class IdeaKind(models.TextChoices):
    SYNTHESIS = "synthesis", "Synthesis"
    SCREENING = "screening", "Screening"
    COMPUTATIONAL = "computational", "Computational"
    CHARACTERISATION = "characterisation", "Characterisation"
    ANALYSIS = "analysis", "Analysis"
    LITERATURE = "literature", "Literature"
    OTHER = "other", "Other"


class IdeaStatus(models.TextChoices):
    PROPOSED = "proposed", "Proposed"
    DISCUSSING = "discussing", "Discussing"
    ACCEPTED = "accepted", "Accepted"
    PARKED = "parked", "Parked"
    REJECTED = "rejected", "Rejected"
    IN_PROGRESS = "in_progress", "In progress"
    DONE = "done", "Done"
    FAILED = "failed", "Failed"


class Idea(BaseModel):
    """An idea or suggestion on the ideas board of a project.

    It travels both ways: a PI or PhD can hand work down, a student can propose upward. Who
    *does* the work is `assignee` (empty: the author); only someone who may assign work to the
    assignee can accept it (docs/project-organizer.md §3). Rejected and failed ideas stay, with
    their reason or outcome, as negative results."""

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="ideas")
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="ideas_written"
    )
    recipients = models.ManyToManyField(
        settings.AUTH_USER_MODEL, blank=True, related_name="ideas_received"
    )
    assignee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="ideas_assigned",
        help_text="Who would do the work (empty: the author)",
    )
    kind = models.CharField(max_length=20, choices=IdeaKind.choices, default=IdeaKind.SYNTHESIS)
    title = models.CharField(max_length=200)
    text = models.TextField(blank=True)
    smiles = models.TextField(blank=True)
    molfile = models.TextField(blank=True)
    reaction_smiles = models.TextField(blank=True)
    dois = models.JSONField(default=list, blank=True, help_text="DOIs, e.g. 10.1021/jacs.0c00001")
    priority = models.PositiveSmallIntegerField(
        null=True, blank=True, help_text="1 high, 2 medium, 3 low"
    )
    due = models.DateField(null=True, blank=True)
    status = models.CharField(
        max_length=12, choices=IdeaStatus.choices, default=IdeaStatus.PROPOSED
    )
    status_reason = models.CharField(
        max_length=500, blank=True, help_text="Why it was rejected or parked"
    )
    outcome = models.TextField(blank=True, help_text="What came out of it (done or failed)")
    decided_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    decided_at = models.DateTimeField(null=True, blank=True)
    # what acceptance creates (phase 3)
    template = models.ForeignKey(
        "eln.ExperimentTemplate", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    compute_kind = models.CharField(max_length=20, blank=True)
    technique = models.CharField(max_length=40, blank=True)
    experiment = models.ForeignKey(
        "eln.Experiment",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="ideas",
        help_text="The experiment the idea is about (e.g. the product to characterise)",
    )
    safety = models.JSONField(
        default=dict, blank=True, help_text="Safety check of the planned reaction, on acceptance"
    )

    history = HistoricalRecords()

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["project", "status"])]

    def __str__(self) -> str:
        return self.title

    @property
    def worker(self):
        return self.assignee or self.author


class IdeaComment(BaseModel):
    idea = models.ForeignKey(Idea, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+")
    text = models.TextField()

    class Meta:
        ordering = ["created_at"]

    def __str__(self) -> str:
        return self.text[:60]


class ActivityKind(BaseModel):
    """A kind of work with its usual duration, as in Lab Organizer's settings. Group kinds are
    shared; a person may add their own (`user`). The order (`position`) is the order of the
    day: reactions first so they run while the rest is done, desk work last."""

    group = models.ForeignKey(
        "orgs.ResearchGroup",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="activity_kinds",
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="activity_kinds",
    )
    name = models.CharField(max_length=60)
    default_hours = models.FloatField(default=1)
    keywords = models.TextField(blank=True, help_text="Comma-separated, to guess from a title")
    is_passive = models.BooleanField(
        default=False, help_text="Runs on its own once started (reaction, calculation, drying)"
    )
    active_minutes = models.PositiveSmallIntegerField(
        default=0, help_text="Hands-on time of a passive kind (set-up and work-up)"
    )
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["position", "name"]

    def __str__(self) -> str:
        return self.name


class CharRequestStatus(models.TextChoices):
    OPEN = "open", "Open"
    IN_PROGRESS = "in_progress", "In progress"
    FILE_RECEIVED = "file_received", "File received: confirm"
    DONE = "done", "Done"
    CANCELLED = "cancelled", "Cancelled"


class CharacterisationRequest(BaseModel):
    """A request for one technique on one compound (¹H NMR, HRMS…). It closes itself when the
    instrument agent attaches a matching file to its experiment."""

    project = models.ForeignKey(
        "eln.Project", on_delete=models.CASCADE, related_name="char_requests"
    )
    experiment = models.ForeignKey(
        "eln.Experiment",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="char_requests",
    )
    project_compound = models.ForeignKey(
        "ProjectCompound",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="char_requests",
    )
    smiles = models.TextField(blank=True)
    label = models.CharField(max_length=200, blank=True, help_text="Compound name or number")
    technique = models.CharField(max_length=40)
    assignee = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="char_requests",
    )
    requested_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    status = models.CharField(
        max_length=14, choices=CharRequestStatus.choices, default=CharRequestStatus.OPEN
    )
    attachment = models.ForeignKey(
        "eln.Attachment", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    closed_at = models.DateTimeField(null=True, blank=True)
    notes = models.CharField(max_length=300, blank=True)

    history = HistoricalRecords()

    class Meta:
        ordering = ["status", "-created_at"]

    def __str__(self) -> str:
        return f"{self.technique} of {self.label or self.smiles[:30]}"


class TaskStatus(models.TextChoices):
    OPEN = "open", "Open"
    BLOCKED = "blocked", "Blocked"
    DONE = "done", "Done"
    CANCELLED = "cancelled", "Cancelled"


class Task(BaseModel):
    """A piece of work with a duration, for someone, in a project. Tasks feed the Daily work
    planner (phase 4). A task may come from an idea and point at what it is about: an
    experiment, a screening campaign, a calculation (a draft until it has a structure to
    start from) or a characterisation request; when that changes state, the task follows."""

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="tasks")
    title = models.CharField(max_length=200)
    assignee = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="tasks"
    )
    assigned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    kind = models.ForeignKey(
        ActivityKind, null=True, blank=True, on_delete=models.SET_NULL, related_name="tasks"
    )
    hours = models.FloatField(null=True, blank=True, help_text="Empty: the kind's default")
    due = models.DateField(null=True, blank=True)
    priority = models.PositiveSmallIntegerField(default=2, help_text="1 high, 2 medium, 3 low")
    must_today = models.DateField(null=True, blank=True, help_text="Starred for this day")
    depends_on = models.ManyToManyField(
        "self", symmetrical=False, blank=True, related_name="dependents"
    )
    idea = models.ForeignKey(
        Idea, null=True, blank=True, on_delete=models.SET_NULL, related_name="tasks"
    )
    experiment = models.ForeignKey(
        "eln.Experiment", null=True, blank=True, on_delete=models.SET_NULL, related_name="tasks"
    )
    compute_job = models.ForeignKey(
        "chemistry.ComputeJob",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="tasks",
    )
    compute_draft = models.JSONField(
        default=dict, blank=True, help_text="A calculation to launch: {kind, smiles, title}"
    )
    campaign = models.ForeignKey(
        "screening.Campaign",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="tasks",
    )
    char_request = models.ForeignKey(
        CharacterisationRequest,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="tasks",
    )
    status = models.CharField(max_length=10, choices=TaskStatus.choices, default=TaskStatus.OPEN)
    done_at = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True)

    history = HistoricalRecords()

    class Meta:
        ordering = ["status", "due", "priority", "created_at"]
        indexes = [models.Index(fields=["assignee", "status"])]

    def __str__(self) -> str:
        return self.title

    @property
    def estimated_hours(self) -> float:
        if self.hours and self.hours > 0:
            return self.hours
        return (self.kind.default_hours if self.kind else 0) or 1


class WorkProfile(BaseModel):
    """How long a person's working day is, and when it starts (Lab Organizer's settings)."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="work_profile"
    )
    day_hours = models.FloatField(default=8)
    start_time = models.TimeField(default=datetime.time(9, 0))

    def __str__(self) -> str:
        return f"{self.user}: {self.day_hours} h from {self.start_time}"


class FixedBlock(BaseModel):
    """Something at a fixed time the planner works around: a meeting, a seminar. Personal
    (`user`) or for the whole group (`group`, set by the PI)."""

    KINDS = [("meeting", "Meeting"), ("seminar", "Seminar"), ("other", "Other")]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="fixed_blocks",
    )
    group = models.ForeignKey(
        "orgs.ResearchGroup",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="fixed_blocks",
    )
    title = models.CharField(max_length=120)
    kind = models.CharField(max_length=10, choices=KINDS, default="meeting")
    date = models.DateField(help_text="The day (the first one, if it repeats)")
    start = models.TimeField()
    end = models.TimeField()
    weekly = models.BooleanField(default=False, help_text="Same time every week")

    class Meta:
        ordering = ["date", "start"]

    def __str__(self) -> str:
        return f"{self.title} {self.date} {self.start}–{self.end}"

    def on(self, day) -> bool:
        if self.weekly:
            return day >= self.date and day.weekday() == self.date.weekday()
        return day == self.date


class DayPlan(BaseModel):
    """One person's plan for one day. `items` are what the planner placed:
    [{task, start, end, run_end, pinned, overnight}] in minutes from midnight; `excluded`
    tasks were taken out of this day by hand."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="day_plans"
    )
    date = models.DateField()
    day_start = models.PositiveSmallIntegerField(help_text="Minutes from midnight")
    day_end = models.PositiveSmallIntegerField()
    items = models.JSONField(default=list, blank=True)
    unplaced = models.JSONField(default=list, blank=True)
    excluded = models.JSONField(default=list, blank=True)
    made_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date"]
        constraints = [models.UniqueConstraint(fields=["user", "date"], name="uniq_day_plan")]

    def __str__(self) -> str:
        return f"{self.user} {self.date}"


class JournalProfile(BaseModel):
    """What a journal asks for, for new and known compounds. `rules`:
    {"new": {"required": [...], "identity_one_of": [[...], ...], "hrms_ppm": 5,
             "ea_percent": 0.4, "solid_needs_mp": bool, "chiral_needs_alpha": bool,
             "chiral_needs_ee": bool, "spectra_copies": [...]},
     "known": {"required": [...], "needs_reference": bool}}
    Technique keys: nmr_1h, nmr_13c, nmr_19f, nmr_31p, hrms, ea, ir, mp, alpha, hplc, xray, rf.
    Built-in profiles have no group; a group may add its own."""

    key = models.SlugField(max_length=40)
    name = models.CharField(max_length=120)
    publisher = models.CharField(max_length=80, blank=True)
    group = models.ForeignKey(
        "orgs.ResearchGroup",
        null=True,
        blank=True,
        on_delete=models.CASCADE,
        related_name="journal_profiles",
    )
    rules = models.JSONField(default=dict)
    source_url = models.URLField(blank=True)
    checked_on = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["key", "group"], name="uniq_journal_profile")
        ]

    def __str__(self) -> str:
        return self.name


class CompoundRole(models.TextChoices):
    TARGET = "target", "Target"
    STARTING = "starting", "Starting material"
    INTERMEDIATE = "intermediate", "Intermediate"
    SUBSTRATE = "substrate", "Substrate"
    PRODUCT = "product", "Product"
    BY_PRODUCT = "by_product", "By-product"
    CATALYST = "catalyst", "Catalyst / ligand"
    REAGENT = "reagent", "Reagent"
    OTHER = "other", "Other"


class ScopeSet(BaseModel):
    """A named set of compounds shown together as a scope (a project may have several:
    aryl bromides, heteroarenes, late-stage functionalisation…)."""

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="scope_sets")
    name = models.CharField(max_length=120)
    description = models.TextField(blank=True)
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["position", "created_at"]
        constraints = [
            models.UniqueConstraint(fields=["project", "name"], name="uniq_scope_set_name")
        ]

    def __str__(self) -> str:
        return self.name


class GeneralProcedure(BaseModel):
    """An experiment written up once in the SI as "General Procedure A", used by many
    compounds."""

    project = models.ForeignKey(
        "eln.Project", on_delete=models.CASCADE, related_name="general_procedures"
    )
    label = models.CharField(max_length=10, help_text="A, B, C…")
    title = models.CharField(max_length=200)
    experiment = models.ForeignKey(
        "eln.Experiment", on_delete=models.PROTECT, related_name="general_procedures"
    )
    text = models.TextField(blank=True, help_text="Empty: the experiment's procedure")

    class Meta:
        ordering = ["label"]
        constraints = [models.UniqueConstraint(fields=["project", "label"], name="uniq_gp_label")]

    def __str__(self) -> str:
        return f"GP {self.label}: {self.title}"


class ProjectCompound(BaseModel):
    """A molecule of the project: its number in the paper, its role, and the experiments and
    product rows that made it (their characterisation is what the SI shows)."""

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="compounds")
    compound = models.ForeignKey(
        "chemistry.Compound", on_delete=models.PROTECT, related_name="project_entries"
    )
    number = models.CharField(max_length=20, blank=True, help_text="As in the paper: 1, 2a…")
    sort_key = models.PositiveIntegerField(default=0)
    role = models.CharField(max_length=14, choices=CompoundRole.choices, default="product")
    name = models.CharField(max_length=255, blank=True, help_text="Empty: the compound's name")
    is_new = models.BooleanField(default=True, help_text="New compound (full data needed)")
    enantioenriched = models.BooleanField(default=False)
    reference = models.CharField(
        max_length=300, blank=True, help_text="For a known compound: where it was reported"
    )
    experiments = models.ManyToManyField("eln.Experiment", blank=True, related_name="+")
    components = models.ManyToManyField(
        "eln.ReactionComponent", blank=True, related_name="project_compounds"
    )
    primary = models.ForeignKey(
        "eln.ReactionComponent",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
        help_text="The product row whose data go into the SI (empty: the most complete)",
    )
    procedure = models.ForeignKey(
        GeneralProcedure,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="compounds",
    )
    scope_sets = models.ManyToManyField(ScopeSet, blank=True, related_name="compounds")
    molfile = models.TextField(blank=True, help_text="As drawn, when added by hand")
    notes = models.TextField(blank=True)

    history = HistoricalRecords()

    class Meta:
        ordering = ["project", "sort_key", "created_at"]
        constraints = [
            models.UniqueConstraint(fields=["project", "compound"], name="uniq_project_compound")
        ]

    def __str__(self) -> str:
        return f"{self.number or '?'} {self.display_name}"

    @property
    def display_name(self) -> str:
        return self.name or self.compound.name

    def best_component(self):
        """The product row whose characterisation is used: `primary`, else the one with the
        most data filled in."""
        if self.primary_id:
            return self.primary
        rows = list(self.components.all())
        if not rows:
            return None

        def filled(c):
            return sum(1 for v in (c.characterization or {}).values() if str(v or "").strip())

        return max(rows, key=lambda c: (filled(c), c.yield_percent or 0))


# --- §7: features for organic chemists --------------------------------------------------------
class RouteStatus(models.TextChoices):
    TO_TRY = "to_try", "To try"
    TRIED = "tried", "Tried"
    WORKS = "works", "Works"
    OPTIMISED = "optimised", "Optimised"
    SCALED = "scaled", "Scaled up"


ROUTE_DONE = {RouteStatus.WORKS, RouteStatus.OPTIMISED, RouteStatus.SCALED}


class RouteNode(BaseModel):
    """One step of the synthetic route, drawn as a retrosynthetic tree: the target at the
    top, its precursors below (`parent` is the compound this step makes)."""

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="route")
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.CASCADE, related_name="children"
    )
    label = models.CharField(max_length=120)
    smiles = models.TextField(blank=True)
    molfile = models.TextField(blank=True)
    status = models.CharField(max_length=10, choices=RouteStatus.choices, default="to_try")
    experiments = models.ManyToManyField("eln.Experiment", blank=True, related_name="+")
    notes = models.TextField(blank=True)
    position = models.PositiveSmallIntegerField(default=0)

    history = HistoricalRecords()

    class Meta:
        ordering = ["position", "created_at"]

    def __str__(self) -> str:
        return self.label

    def best_yield(self) -> float | None:
        from django.db.models import Max

        from apps.eln.models import ComponentRole, ReactionComponent

        return ReactionComponent.objects.filter(
            experiment__in=self.experiments.all(), role=ComponentRole.PRODUCT
        ).aggregate(m=Max("yield_percent"))["m"]


class ScopeEntry(BaseModel):
    """A cell of the substrate-scope table: one substrate, its result."""

    STATUS = [
        ("planned", "Planned"),
        ("running", "Running"),
        ("done", "Done"),
        ("failed", "Failed"),
    ]

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="scope")
    label = models.CharField(max_length=60, help_text="As in the table: 2a, 2b…")
    substrate_smiles = models.TextField(blank=True)
    product_smiles = models.TextField(blank=True)
    project_compound = models.ForeignKey(
        ProjectCompound, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    experiment = models.ForeignKey(
        "eln.Experiment", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    yield_percent = models.FloatField(null=True, blank=True)
    ee = models.FloatField(null=True, blank=True)
    dr = models.CharField(max_length=20, blank=True, help_text="e.g. >20:1")
    status = models.CharField(max_length=10, choices=STATUS, default="planned")
    task = models.ForeignKey(
        Task, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    idea = models.ForeignKey(
        Idea, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    position = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["position", "label"]

    def __str__(self) -> str:
        return self.label


class Paper(BaseModel):
    """Literature of a project (or of an idea), read or to read, as in Lab Organizer."""

    STATUS = [("to_read", "To read"), ("read", "Read"), ("key", "Key paper")]

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="papers")
    idea = models.ForeignKey(
        Idea, null=True, blank=True, on_delete=models.SET_NULL, related_name="papers"
    )
    doi = models.CharField(max_length=200, blank=True)
    title = models.CharField(max_length=400, blank=True)
    authors = models.CharField(max_length=400, blank=True)
    journal = models.CharField(max_length=200, blank=True)
    year = models.PositiveSmallIntegerField(null=True, blank=True)
    url = models.URLField(max_length=500, blank=True)
    status = models.CharField(max_length=8, choices=STATUS, default="to_read")
    important = models.BooleanField(default=False, help_text="Key paper, very pertinent")
    notes = models.TextField(blank=True, help_text="What it is relevant for")
    added_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["status", "-created_at"]

    def __str__(self) -> str:
        return self.title or self.doi


class Milestone(BaseModel):
    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="milestones")
    title = models.CharField(max_length=200)
    due = models.DateField(null=True, blank=True)
    done_at = models.DateField(null=True, blank=True)
    weight = models.FloatField(default=1)
    is_manuscript = models.BooleanField(
        default=False, help_text="Manuscript submission: shows how ready the SI data are"
    )

    class Meta:
        ordering = ["due", "created_at"]

    def __str__(self) -> str:
        return self.title


class Collaborator(BaseModel):
    """Someone outside the group (Lab Organizer's "people")."""

    STATUS = [
        ("active", "Active"),
        ("to_contact", "To contact"),
        ("waiting", "Waiting for a reply"),
        ("ended", "Ended"),
    ]

    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.CASCADE, related_name="collaborators"
    )
    name = models.CharField(max_length=150)
    affiliation = models.CharField(max_length=200, blank=True)
    role = models.CharField(max_length=120, blank=True)
    email = models.EmailField(blank=True)
    status = models.CharField(max_length=10, choices=STATUS, default="active")
    last_contact = models.DateField(null=True, blank=True)
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class ExternalSample(BaseModel):
    """A sample sent outside (X-ray, biological tests, external measurements)."""

    STATUS = [("sent", "Sent, waiting"), ("received", "Results received"), ("lost", "Lost")]

    project = models.ForeignKey(
        "eln.Project", on_delete=models.CASCADE, related_name="external_samples"
    )
    project_compound = models.ForeignKey(
        ProjectCompound, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    collaborator = models.ForeignKey(
        Collaborator, null=True, blank=True, on_delete=models.SET_NULL, related_name="samples"
    )
    sent_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    what = models.CharField(max_length=200, help_text="e.g. 5 mg of 3 for X-ray")
    purpose = models.CharField(max_length=200, blank=True)
    sent_on = models.DateField()
    remind_on = models.DateField(null=True, blank=True)
    status = models.CharField(max_length=10, choices=STATUS, default="sent")
    result = models.TextField(blank=True)

    class Meta:
        ordering = ["status", "-sent_on"]

    def __str__(self) -> str:
        return self.what


class ProcedureApproval(BaseModel):
    """A supervisor (or the PI) approved a supervised student's planned procedure: only then
    can the student start the experiment."""

    experiment = models.OneToOneField(
        "eln.Experiment", on_delete=models.CASCADE, related_name="approval"
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="+"
    )
    note = models.CharField(max_length=500, blank=True)

    history = HistoricalRecords()

    def __str__(self) -> str:
        return f"{self.experiment} approved by {self.approved_by}"


class TrainingItem(BaseModel):
    """A step of the group's training and safety checklist for new people."""

    KINDS = [("training", "Training"), ("safety", "Safety")]

    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.CASCADE, related_name="training_items"
    )
    title = models.CharField(max_length=200)
    kind = models.CharField(max_length=10, choices=KINDS, default="safety")
    description = models.TextField(blank=True)
    link = models.CharField(max_length=300, blank=True, help_text="SOP, video, document")
    position = models.PositiveSmallIntegerField(default=0)
    required_for = models.JSONField(
        default=list, blank=True, help_text="Roles who must do it (empty: students)"
    )

    class Meta:
        ordering = ["position", "title"]

    def __str__(self) -> str:
        return self.title


class TrainingRecord(BaseModel):
    item = models.ForeignKey(TrainingItem, on_delete=models.CASCADE, related_name="records")
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="training_records"
    )
    done_on = models.DateField()
    signed_off_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["item", "user"], name="uniq_training_record")
        ]


class ProgressSnapshot(BaseModel):
    """The project's percentage on one day, for the trend chart (taken daily by Celery)."""

    project = models.ForeignKey(
        "eln.Project", on_delete=models.CASCADE, related_name="progress_snapshots"
    )
    date = models.DateField()
    percent = models.PositiveSmallIntegerField()
    parts = models.JSONField(default=list)
    health = models.JSONField(default=dict)

    class Meta:
        ordering = ["date"]
        constraints = [
            models.UniqueConstraint(fields=["project", "date"], name="uniq_progress_snapshot")
        ]


class ProjectLogEntry(BaseModel):
    """A note in the project's log (Lab Organizer's progress log), also used for links."""

    project = models.ForeignKey("eln.Project", on_delete=models.CASCADE, related_name="log")
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    date = models.DateField()
    text = models.TextField()
    link = models.CharField(max_length=500, blank=True)

    class Meta:
        ordering = ["-date", "-created_at"]

    def __str__(self) -> str:
        return self.text[:60]


# --- submission and revisions -----------------------------------------------------------------
class Decision(models.TextChoices):
    PENDING = "pending", "Waiting"
    MINOR = "minor", "Minor revision"
    MAJOR = "major", "Major revision"
    ACCEPTED = "accepted", "Accepted"
    REJECTED = "rejected", "Rejected"


class SubmissionRound(BaseModel):
    """Round 0 is the submission; 1, 2… are the rounds of revision."""

    project = models.ForeignKey(
        "eln.Project", on_delete=models.CASCADE, related_name="submission_rounds"
    )
    number = models.PositiveSmallIntegerField(default=0)
    journal = models.CharField(max_length=200, blank=True)
    submitted_on = models.DateField(null=True, blank=True)
    decision = models.CharField(max_length=10, choices=Decision.choices, default="pending")
    notes = models.TextField(blank=True)

    class Meta:
        ordering = ["project", "number"]
        constraints = [
            models.UniqueConstraint(fields=["project", "number"], name="uniq_submission_round")
        ]

    def __str__(self) -> str:
        return f"{self.project} round {self.number}"


class DocumentKind(models.TextChoices):
    MAIN = "main", "Main text"
    SI = "si", "Supporting Information"
    COVER = "cover", "Cover letter"
    REVIEWS = "reviews", "Reviewers' comments"
    RESPONSE = "response", "Response to reviewers"
    OTHER = "other", "Other"


def submission_upload_to(instance, filename):
    return f"organizer/{instance.round.project_id}/submission/{instance.round.number}/{filename}"


class SubmissionDocument(BaseModel):
    round = models.ForeignKey(SubmissionRound, on_delete=models.CASCADE, related_name="documents")
    kind = models.CharField(max_length=10, choices=DocumentKind.choices, default="other")
    file = models.FileField(upload_to=submission_upload_to)
    name = models.CharField(max_length=255)
    size = models.PositiveBigIntegerField(default=0)
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["round", "kind", "created_at"]

    def __str__(self) -> str:
        return self.name
