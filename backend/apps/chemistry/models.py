import hashlib

from django.conf import settings
from django.db import models
from simple_history.models import HistoricalRecords

from apps.core.models import BaseModel

from . import rdkit_utils
from .safety import SignalWord, StorageClass, validate_cas, validate_pictograms


class Compound(BaseModel):
    """A chemical substance, shared by everyone on the instance.

    Structures are canonicalised with RDKit, and the InChIKey prevents duplicates.
    Substances without a defined structure (mixtures, Celite, polymers) are allowed.
    """

    name = models.CharField(max_length=255, db_index=True)
    synonyms = models.JSONField(default=list, blank=True)
    cas = models.CharField(
        "CAS number", max_length=12, blank=True, db_index=True, validators=[validate_cas]
    )

    # Structure (filled from `set_structure`)
    smiles = models.TextField("canonical SMILES", blank=True)
    molfile = models.TextField(blank=True)
    inchi = models.TextField(blank=True)
    inchikey = models.CharField(max_length=27, unique=True, null=True, blank=True)
    formula = models.CharField(max_length=100, blank=True)
    mw = models.FloatField("molecular weight (g/mol)", null=True, blank=True)
    exact_mass = models.FloatField(null=True, blank=True)
    density = models.FloatField("density (g/mL)", null=True, blank=True)

    # Safety
    signal_word = models.CharField(
        max_length=10, choices=SignalWord.choices, blank=True, default=SignalWord.NONE
    )
    ghs_pictograms = models.JSONField(default=list, blank=True, validators=[validate_pictograms])
    h_statements = models.JSONField(default=list, blank=True)
    p_statements = models.JSONField(default=list, blank=True)
    storage_class = models.CharField(
        max_length=20, choices=StorageClass.choices, default=StorageClass.GENERAL
    )
    is_peroxide_former = models.BooleanField(default=False)
    # Physical properties (°C; boiling point at bp_pressure_mbar, 1013 mbar when empty)
    mp_low = models.FloatField("melting point from (°C)", null=True, blank=True)
    mp_high = models.FloatField("melting point to (°C)", null=True, blank=True)
    bp = models.FloatField("boiling point (°C)", null=True, blank=True)
    bp_pressure_mbar = models.FloatField(null=True, blank=True)
    refractive_index = models.FloatField("refractive index n20/D", null=True, blank=True)
    flash_point = models.FloatField("flash point (°C)", null=True, blank=True)
    solubility = models.CharField(max_length=255, blank=True)
    properties_source = models.CharField(max_length=100, blank=True)
    is_controlled = models.BooleanField(
        default=False, help_text="Controlled substance / drug precursor / dual-use"
    )

    pubchem_cid = models.PositiveIntegerField(null=True, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    history = HistoricalRecords()

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name

    def set_structure(self, text: str) -> None:
        """Set structure from SMILES or molfile; empty text clears it."""
        if not (text or "").strip():
            self.smiles = self.molfile = self.inchi = self.formula = ""
            self.inchikey = None
            self.mw = self.exact_mass = None
            return
        info = rdkit_utils.analyse(text)
        self.smiles = info.smiles
        self.molfile = info.molfile
        self.inchi = info.inchi
        self.inchikey = info.inchikey or None
        self.formula = info.formula
        self.mw = info.mw
        self.exact_mass = info.exact_mass


def sds_upload_to(instance, filename):
    return f"sds/{instance.compound_id}/{filename}"


class SafetyDataSheet(BaseModel):
    compound = models.ForeignKey(Compound, on_delete=models.CASCADE, related_name="sds")
    supplier = models.CharField(max_length=255, blank=True)
    language = models.CharField(max_length=10, default="en")
    revision_date = models.DateField(null=True, blank=True)
    file = models.FileField(upload_to=sds_upload_to, blank=True)
    url = models.URLField(blank=True)
    sha256 = models.CharField(max_length=64, blank=True, editable=False)

    class Meta:
        ordering = ["-revision_date"]

    def save(self, *args, **kwargs):
        if self.file and not self.sha256:
            digest = hashlib.sha256()
            for chunk in self.file.chunks():
                digest.update(chunk)
            self.sha256 = digest.hexdigest()
        super().save(*args, **kwargs)


class ComputeJob(BaseModel):
    """A local xtb optimisation or CREST conformer search."""

    KINDS = [
        ("xtb_sp", "xtb single point (GFN2)"),
        ("xtb_opt", "xtb geometry optimisation (GFN2)"),
        ("xtb_hess", "xtb optimisation + frequencies (GFN2)"),
        ("xtb_freq", "xtb frequencies at this geometry (TS check)"),
        ("xtb_ts", "xtb transition-state optimisation (P-RFO) + frequencies"),
        ("xtb_fukui", "xtb Fukui indices (reactive sites)"),
        ("xtb_ipea", "xtb vertical ionisation potential / electron affinity"),
        ("uvvis", "UV-Vis spectrum (sTDA-xTB)"),
        ("gxtb_st", "S1 and T1 energies (excited-state g-xTB, ΔSCF)"),
        ("mlp", "S0 and singlet excited states (OMNI-P3x ML potential)"),
        ("xtb_scan", "xtb relaxed dihedral scan (GFN2)"),
        ("crest", "CREST conformer search"),
        ("xtb_confs", "Conformer search (RDKit sampling + xtb)"),
    ]
    STATUSES = [
        ("waiting", "Waiting for the previous step"),
        ("queued", "Queued"),
        ("running", "Running"),
        ("done", "Done"),
        ("failed", "Failed"),
    ]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="compute_jobs"
    )
    kind = models.CharField(max_length=10, choices=KINDS)
    title = models.CharField(max_length=200, blank=True)
    smiles = models.TextField(blank=True)
    input_xyz = models.TextField()
    options = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=8, choices=STATUSES, default="queued")
    error = models.CharField(max_length=500, blank=True)
    log = models.TextField(blank=True)
    result_xyz = models.TextField(blank=True)
    energy_eh = models.FloatField(null=True, blank=True)
    ensemble = models.JSONField(default=list, blank=True)
    # Extra numbers: HOMO-LUMO gap, thermochemistry, scan summary ...
    results = models.JSONField(default=dict, blank=True)
    # Output files worth keeping: normal modes (g98.out), optimisation trajectory ...
    files = models.JSONField(default=dict, blank=True)
    # Multi-step workflows: each step starts from its parent's result
    workflow = models.UUIDField(null=True, blank=True, db_index=True)
    step = models.PositiveSmallIntegerField(default=0)
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.CASCADE, related_name="children"
    )
    start_from = models.CharField(
        max_length=20,
        blank=True,
        default="best",
        help_text="best | max (highest-energy frame, e.g. a scan maximum) | frame:N",
    )
    experiment = models.ForeignKey(
        "eln.Experiment",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="compute_jobs",
    )
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    # deleting puts a calculation in the bin; it is removed for good 48 hours later
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    # the calculation's number (one per TS search or workflow, per user, never reused) and this
    # structure's code in it: "3-TS1", "3-complex1", "3-sm2" (see numbering.py)
    calc_no = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    code = models.CharField(max_length=40, blank=True)
    # the owner's initials when it was numbered, shown in front of the code: NM-3-TS1. Stored, so
    # a later change of name leaves the code as it was
    initials = models.CharField(max_length=6, blank=True)

    @property
    def full_code(self) -> str:
        from .numbering import full_code

        return full_code(self.initials, self.code)

    class Meta:
        ordering = ["-created_at"]

    def save(self, *args, **kwargs):
        from . import numbering

        if (self._state.adding or kwargs.get("force_insert")) and not self.calc_no:
            numbering.assign(self)
        elif self.calc_no:
            numbering.renamed(self)
            fields = kwargs.get("update_fields")
            if fields is not None and "options" in fields and "code" not in fields:
                kwargs["update_fields"] = [*fields, "code"]
        super().save(*args, **kwargs)


class CalcCounter(models.Model):
    """The last calculation number given to a user (numbers only go up)."""

    user = models.OneToOneField(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="calc_counter"
    )
    last = models.PositiveIntegerField(default=0)

    def __str__(self) -> str:
        return f"{self.user_id}: {self.last}"


class Mechanism(BaseModel):
    """A free-energy profile (catalytic cycle or reaction path) built from computed species.

    data = {"species": [{"id", "label", "kind": "int" | "ts",
                         "terms": [{"job": <ComputeJob id>, "coef": 1}]}],
            "reaction_g": optional ΔG_r of one turnover (kcal/mol) for the energetic span}
    """

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="mechanisms"
    )
    title = models.CharField(max_length=200)
    notes = models.TextField(blank=True)
    data = models.JSONField(default=dict, blank=True)
    temperature = models.FloatField(default=298.15)
    cutoff = models.FloatField(default=100.0)
    concentration = models.CharField(max_length=5, default="1M")
    experiment = models.ForeignKey(
        "eln.Experiment",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="mechanisms",
    )

    class Meta:
        ordering = ["-updated_at"]

    def __str__(self) -> str:
        return self.title


class ComputeMethod(BaseModel):
    """A fast method added by an administrator, without code changes (a new tight-binding
    level, a machine-learning potential with a command-line driver...). It is offered in the
    method pickers once a test run on water has passed; methods.py runs it."""

    OUTPUTS = [
        ("xtb", "xtb style: xtbopt.xyz, 'TOTAL ENERGY … Eh' in the output"),
        ("extxyz", "XYZ / extended XYZ file with energy=… (Eh) in its comment line"),
        ("orca", "ORCA style: 'FINAL SINGLE POINT ENERGY' in the output, <name>.xyz"),
    ]
    CAPABILITIES = ("energy", "opt", "solvent")

    key = models.SlugField(max_length=40, unique=True)
    name = models.CharField(max_length=120)
    executable = models.CharField(max_length=500, help_text="Program path, or a .cmd/.sh launcher")
    template = models.CharField(
        max_length=1000,
        help_text="Arguments, with {xyz} {charge} {uhf} {mult} {nprocs} {opt} {solvent}",
    )
    opt_flag = models.CharField(max_length=200, blank=True, default="--opt")
    solvent_flag = models.CharField(
        max_length=200, blank=True, default="", help_text="e.g. --alpb {name}; empty: no solvent"
    )
    output_format = models.CharField(max_length=10, choices=OUTPUTS, default="xtb")
    output_file = models.CharField(
        max_length=200, blank=True, default="", help_text="Optimised geometry file (format default)"
    )
    capabilities = models.JSONField(default=list, blank=True)
    reference = models.CharField(max_length=500, blank=True, default="")
    reference_url = models.URLField(blank=True, default="")
    enabled = models.BooleanField(default=True)
    validated = models.BooleanField(default=False)
    validation_log = models.TextField(blank=True, default="")
    validated_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class PlotTemplate(BaseModel):
    """A saved Plot setup: the view, its style and the processing steps per kind of data, to
    apply to new files. setup = {"view", "style", "steps": {kind: [step, ...]}, ...}; the data
    itself is never stored here."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="plot_templates"
    )
    name = models.CharField(max_length=120)
    setup = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name
