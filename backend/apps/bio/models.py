"""Biology: plasmids, strains/cell lines, oligos, biological samples, well plates and assays."""

import string

from django.conf import settings
from django.db import models
from simple_history.models import HistoricalRecords

from apps.core.models import BaseModel

from . import sequence


def _next_code(model, prefix: str, field: str = "code") -> str:
    codes = model.objects.filter(**{f"{field}__startswith": prefix}).values_list(field, flat=True)
    nums = [int(c[len(prefix) :]) for c in codes if c[len(prefix) :].isdigit()]
    return f"{prefix}{(max(nums) + 1) if nums else 1:04d}"


class BiosafetyLevel(models.IntegerChoices):
    BSL1 = 1, "BSL-1"
    BSL2 = 2, "BSL-2"
    BSL3 = 3, "BSL-3"
    BSL4 = 4, "BSL-4"


class Plasmid(BaseModel):
    code = models.CharField(max_length=20, unique=True, editable=False)
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="plasmids"
    )
    name = models.CharField(max_length=255)
    alias = models.CharField(max_length=255, blank=True)
    backbone = models.CharField(max_length=150, blank=True)
    insert = models.CharField(max_length=255, blank=True)
    insert_species = models.CharField(max_length=100, blank=True)
    vector_type = models.CharField(
        max_length=50, blank=True, help_text="e.g. bacterial expression, mammalian, lentiviral"
    )
    resistance = models.JSONField(default=list, blank=True, help_text="e.g. ['Ampicillin']")
    origin = models.CharField(max_length=50, blank=True)
    promoter = models.CharField(max_length=100, blank=True)
    tags = models.JSONField(default=list, blank=True, help_text="Protein tags, e.g. His6, GFP")
    copy_number = models.CharField(max_length=20, blank=True)
    growth_temperature = models.CharField(max_length=20, blank=True)
    sequence = models.TextField(blank=True)
    features = models.JSONField(
        default=list, blank=True, help_text="[{name, type, start, end, strand}] (1-based)"
    )
    circular = models.BooleanField(default=True)
    size_bp = models.PositiveIntegerField(null=True, blank=True)
    gc_content = models.FloatField(null=True, blank=True, editable=False)
    source = models.CharField(max_length=255, blank=True, help_text="Lab, company or Addgene")
    addgene_id = models.CharField(max_length=20, blank=True)
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="derivatives"
    )
    verified = models.BooleanField(default=False, help_text="Sequence verified")
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )
    history = HistoricalRecords()

    class Meta:
        ordering = ["code"]

    def __str__(self) -> str:
        return f"{self.code} {self.name}"

    def save(self, *args, **kwargs):
        if not self.code:
            self.code = _next_code(Plasmid, settings.CHEMTLAB.get("PLASMID_PREFIX", "pCT"))
        self.sequence = sequence.clean(self.sequence)
        if self.sequence:
            self.size_bp = len(self.sequence)
            self.gc_content = sequence.gc_content(self.sequence)
        super().save(*args, **kwargs)


class StrainKind(models.TextChoices):
    BACTERIUM = "bacterium", "Bacterial strain"
    YEAST = "yeast", "Yeast strain"
    CELL_LINE = "cell_line", "Cell line"
    VIRUS = "virus", "Virus"
    OTHER = "other", "Other organism"


class Strain(BaseModel):
    code = models.CharField(max_length=20, unique=True, editable=False)
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="strains"
    )
    name = models.CharField(max_length=255)
    kind = models.CharField(max_length=10, choices=StrainKind.choices)
    organism = models.CharField(max_length=150, blank=True, help_text="e.g. E. coli, H. sapiens")
    genotype = models.TextField(blank=True)
    parent = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="derivatives"
    )
    plasmids = models.ManyToManyField(Plasmid, blank=True, related_name="strains")
    resistance = models.JSONField(default=list, blank=True)
    biosafety_level = models.PositiveSmallIntegerField(
        choices=BiosafetyLevel.choices, default=BiosafetyLevel.BSL1
    )
    is_gmo = models.BooleanField("genetically modified", default=False)
    growth_conditions = models.CharField(max_length=255, blank=True)
    tissue = models.CharField(max_length=100, blank=True, help_text="Cell lines")
    passage = models.PositiveIntegerField(null=True, blank=True, help_text="Cell lines")
    mycoplasma_tested_on = models.DateField(null=True, blank=True)
    source = models.CharField(max_length=255, blank=True, help_text="e.g. ATCC CRL-1573")
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )
    history = HistoricalRecords()

    class Meta:
        ordering = ["code"]

    def __str__(self) -> str:
        return f"{self.code} {self.name}"

    def save(self, *args, **kwargs):
        if not self.code:
            prefix = "CL" if self.kind == StrainKind.CELL_LINE else "ST"
            self.code = _next_code(Strain, prefix)
        super().save(*args, **kwargs)


class Oligo(BaseModel):
    code = models.CharField(max_length=20, unique=True, editable=False)
    group = models.ForeignKey("orgs.ResearchGroup", on_delete=models.PROTECT, related_name="oligos")
    name = models.CharField(max_length=255)
    sequence = models.CharField(max_length=500, help_text="5'→3'")
    purpose = models.CharField(max_length=100, blank=True, help_text="PCR, sequencing, gRNA…")
    target = models.CharField(max_length=255, blank=True)
    modifications = models.CharField(max_length=255, blank=True, help_text="e.g. 5'-FAM")
    scale = models.CharField(max_length=50, blank=True)
    purification = models.CharField(max_length=50, blank=True)
    supplier = models.CharField(max_length=150, blank=True)
    tm = models.FloatField("Tm (°C)", null=True, blank=True, editable=False)
    gc_content = models.FloatField(null=True, blank=True, editable=False)
    plasmid = models.ForeignKey(
        Plasmid, null=True, blank=True, on_delete=models.SET_NULL, related_name="oligos"
    )
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["code"]

    def __str__(self) -> str:
        return f"{self.code} {self.name}"

    def save(self, *args, **kwargs):
        if not self.code:
            self.code = _next_code(Oligo, "OL")
        self.sequence = sequence.clean(self.sequence, allow_n=True)
        if self.sequence:
            self.tm = sequence.melting_temperature(self.sequence)
            self.gc_content = sequence.gc_content(self.sequence)
        super().save(*args, **kwargs)


class SampleKind(models.TextChoices):
    GLYCEROL = "glycerol", "Glycerol stock"
    DNA = "dna", "DNA prep"
    RNA = "rna", "RNA"
    CELLS = "cells", "Frozen cells"
    PROTEIN = "protein", "Protein"
    ANTIBODY = "antibody", "Antibody"
    SERUM = "serum", "Serum / tissue"
    OTHER = "other", "Other"


class BioSample(BaseModel):
    """A physical tube of biological material (stored in the shared location tree)."""

    barcode = models.CharField(max_length=64, unique=True)
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="bio_samples"
    )
    kind = models.CharField(max_length=10, choices=SampleKind.choices)
    name = models.CharField(max_length=255)
    plasmid = models.ForeignKey(
        Plasmid, null=True, blank=True, on_delete=models.PROTECT, related_name="samples"
    )
    strain = models.ForeignKey(
        Strain, null=True, blank=True, on_delete=models.PROTECT, related_name="samples"
    )
    location = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    box_position = models.CharField(max_length=10, blank=True, help_text="e.g. A1 in a 9×9 box")
    concentration = models.FloatField(null=True, blank=True)
    concentration_unit = models.CharField(max_length=20, blank=True, help_text="ng/µL, mg/mL…")
    volume_ul = models.FloatField("volume (µL)", null=True, blank=True)
    passage = models.PositiveIntegerField(null=True, blank=True)
    prepared_on = models.DateField(null=True, blank=True)
    prepared_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    is_available = models.BooleanField(default=True)
    notes = models.TextField(blank=True)
    history = HistoricalRecords()

    class Meta:
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"{self.barcode} {self.name}"

    def save(self, *args, **kwargs):
        if not self.barcode:
            from apps.inventory.models import generate_barcode

            self.barcode = "B" + generate_barcode()
        super().save(*args, **kwargs)


PLATE_FORMATS = {
    6: (2, 3),
    12: (3, 4),
    24: (4, 6),
    48: (6, 8),
    96: (8, 12),
    384: (16, 24),
    1536: (32, 48),
}


def row_label(i: int) -> str:
    letters = string.ascii_uppercase
    return letters[i] if i < 26 else letters[i // 26 - 1] + letters[i % 26]


class PlateKind(models.TextChoices):
    ASSAY = "assay", "Assay plate"
    CULTURE = "culture", "Culture plate"
    LIBRARY = "library", "Compound library"
    PCR = "pcr", "PCR / qPCR"
    STORAGE = "storage", "Storage plate"


class Assay(BaseModel):
    group = models.ForeignKey("orgs.ResearchGroup", on_delete=models.PROTECT, related_name="assays")
    name = models.CharField(max_length=255)
    readout = models.CharField(
        max_length=30,
        default="absorbance",
        help_text="absorbance, fluorescence, luminescence, OD600, qPCR Ct, other",
    )
    wavelength = models.CharField(max_length=50, blank=True, help_text="e.g. 450 nm, ex485/em520")
    unit = models.CharField(max_length=30, blank=True)
    target = models.CharField(max_length=255, blank=True)
    higher_is_active = models.BooleanField(
        default=False, help_text="Off: inhibition assay (signal falls with activity)"
    )
    protocol = models.TextField(blank=True)

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Plate(BaseModel):
    barcode = models.CharField(max_length=64, unique=True)
    group = models.ForeignKey("orgs.ResearchGroup", on_delete=models.PROTECT, related_name="plates")
    name = models.CharField(max_length=255)
    kind = models.CharField(max_length=10, choices=PlateKind.choices, default=PlateKind.ASSAY)
    format = models.PositiveSmallIntegerField(default=96)
    assay = models.ForeignKey(
        Assay, null=True, blank=True, on_delete=models.SET_NULL, related_name="plates"
    )
    experiment = models.ForeignKey(
        "eln.Experiment", null=True, blank=True, on_delete=models.SET_NULL, related_name="plates"
    )
    location = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    template = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="+",
        help_text="Layout copied from this plate",
    )
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )
    history = HistoricalRecords()

    class Meta:
        ordering = ["-created_at"]

    def __str__(self) -> str:
        return f"{self.barcode} {self.name}"

    @property
    def shape(self) -> tuple[int, int]:
        return PLATE_FORMATS[self.format]

    def save(self, *args, **kwargs):
        if not self.barcode:
            from apps.inventory.models import generate_barcode

            self.barcode = "P" + generate_barcode()
        super().save(*args, **kwargs)


class WellRole(models.TextChoices):
    EMPTY = "empty", "Empty"
    SAMPLE = "sample", "Sample"
    POSITIVE = "positive", "Positive control"
    NEGATIVE = "negative", "Negative control"
    BLANK = "blank", "Blank"
    STANDARD = "standard", "Standard"


class Well(BaseModel):
    plate = models.ForeignKey(Plate, on_delete=models.CASCADE, related_name="wells")
    row = models.PositiveSmallIntegerField()
    col = models.PositiveSmallIntegerField()
    role = models.CharField(max_length=10, choices=WellRole.choices, default=WellRole.EMPTY)
    label = models.CharField(max_length=100, blank=True, help_text="Sample name or ID")
    compound = models.ForeignKey(
        "chemistry.Compound", null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    strain = models.ForeignKey(
        Strain, null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    plasmid = models.ForeignKey(
        Plasmid, null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    sample = models.ForeignKey(
        BioSample, null=True, blank=True, on_delete=models.PROTECT, related_name="+"
    )
    concentration = models.FloatField(null=True, blank=True)
    concentration_unit = models.CharField(max_length=20, blank=True, default="µM")
    volume_ul = models.FloatField(null=True, blank=True)
    replicate = models.PositiveSmallIntegerField(null=True, blank=True)
    group_label = models.CharField(
        max_length=100, blank=True, help_text="Wells sharing this label form one dose-response"
    )
    excluded = models.BooleanField(default=False, help_text="Outlier, ignored in analysis")
    metadata = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["plate", "row", "col"]
        constraints = [models.UniqueConstraint(fields=["plate", "row", "col"], name="uniq_well")]

    @property
    def name(self) -> str:
        return f"{row_label(self.row)}{self.col + 1}"


class Measurement(BaseModel):
    well = models.ForeignKey(Well, on_delete=models.CASCADE, related_name="measurements")
    channel = models.CharField(max_length=50, default="signal", help_text="Read name / channel")
    timepoint = models.FloatField(default=0, help_text="Minutes from start (kinetic reads)")
    value = models.FloatField()

    class Meta:
        ordering = ["well", "channel", "timepoint"]
        indexes = [models.Index(fields=["well", "channel"])]


class StorageTemp(models.TextChoices):
    MINUS80 = "-80", "-80 °C"
    MINUS20 = "-20", "-20 °C"
    FRIDGE = "4", "4 °C"
    RT = "rt", "Room temperature"
    LN2 = "ln2", "Liquid nitrogen"


class EnzymeForm(models.TextChoices):
    LYOPHILISED = "lyophilised", "Lyophilised powder"
    SOLUTION = "solution", "Solution"
    GLYCEROL = "glycerol", "Glycerol stock (50 %)"
    IMMOBILISED = "immobilised", "Immobilised"
    LYSATE = "lysate", "Cell lysate / CFE"


class Enzyme(BaseModel):
    code = models.CharField(max_length=20, unique=True, editable=False)
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="enzymes"
    )
    name = models.CharField(max_length=255)
    ec_number = models.CharField("EC number", max_length=20, blank=True, help_text="e.g. 3.1.1.3")
    ec_class = models.CharField(max_length=2, blank=True, editable=False)
    systematic_name = models.CharField(max_length=255, blank=True)
    organism = models.CharField(max_length=150, blank=True, help_text="Source organism")
    uniprot_id = models.CharField("UniProt ID", max_length=20, blank=True)
    variant = models.CharField(max_length=150, blank=True, help_text="Mutations, e.g. F87A/A328V")
    form = models.CharField(max_length=12, choices=EnzymeForm.choices, default=EnzymeForm.SOLUTION)
    supplier = models.CharField(max_length=150, blank=True)
    catalog_number = models.CharField(max_length=100, blank=True)
    lot_number = models.CharField(max_length=100, blank=True)
    concentration = models.FloatField(null=True, blank=True)
    concentration_unit = models.CharField(max_length=20, blank=True, default="mg/mL")
    activity = models.FloatField(null=True, blank=True)
    activity_unit = models.CharField(max_length=20, blank=True, default="U/mL")
    specific_activity = models.FloatField("specific activity (U/mg)", null=True, blank=True)
    amount = models.FloatField(null=True, blank=True, help_text="Volume (µL) or mass (mg) left")
    amount_unit = models.CharField(max_length=10, blank=True, default="µL")
    storage_temperature = models.CharField(
        max_length=4, choices=StorageTemp.choices, default=StorageTemp.MINUS20
    )
    location = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    box_position = models.CharField(max_length=10, blank=True)
    buffer = models.CharField(max_length=255, blank=True)
    cofactors = models.CharField(
        max_length=150, blank=True, help_text="e.g. NAD(P)H, PLP, FAD, Mg2+"
    )
    optimum_ph = models.FloatField(null=True, blank=True)
    optimum_temperature = models.FloatField("optimum T (°C)", null=True, blank=True)
    expression_plasmid = models.ForeignKey(
        Plasmid, null=True, blank=True, on_delete=models.SET_NULL, related_name="enzymes"
    )
    expression_strain = models.ForeignKey(
        Strain, null=True, blank=True, on_delete=models.SET_NULL, related_name="enzymes"
    )
    prepared_on = models.DateField(null=True, blank=True)
    expiry_date = models.DateField(null=True, blank=True)
    is_available = models.BooleanField(default=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )
    history = HistoricalRecords()

    class Meta:
        ordering = ["ec_number", "name"]

    def __str__(self) -> str:
        return f"{self.code} {self.name}"

    def save(self, *args, **kwargs):
        from .ec import classify

        if not self.code:
            self.code = _next_code(Enzyme, "EZ")
        info = classify(self.ec_number)
        self.ec_class = info.get("class", "") if info["valid"] else ""
        super().save(*args, **kwargs)


class PlasmidEventKind(models.TextChoices):
    CREATED = "created", "Registered"
    DERIVED = "derived", "Derived (cloned) from parent"
    PREPPED = "prepped", "DNA prep made"
    SEQUENCED = "sequenced", "Sequenced"
    TRANSFORMED = "transformed", "Transformed into a strain"
    SHIPPED = "shipped", "Shipped / shared"
    RECEIVED = "received", "Received"
    NOTE = "note", "Note"


class PlasmidEvent(BaseModel):
    plasmid = models.ForeignKey(Plasmid, on_delete=models.CASCADE, related_name="events")
    kind = models.CharField(max_length=12, choices=PlasmidEventKind.choices)
    date = models.DateField(null=True, blank=True)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    note = models.CharField(max_length=500, blank=True)
    sample = models.ForeignKey(
        BioSample, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    strain = models.ForeignKey(
        Strain, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["-date", "-created_at"]


# --- antibodies, purified proteins, buffers & media, cell culture ------------------------------


class Clonality(models.TextChoices):
    MONO = "mono", "Monoclonal"
    POLY = "poly", "Polyclonal"
    RECOMB = "recombinant", "Recombinant"


class Antibody(BaseModel):
    code = models.CharField(max_length=20, unique=True, editable=False)
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="antibodies"
    )
    target = models.CharField(
        max_length=200, help_text="Antigen, e.g. GFP, β-actin, phospho-ERK1/2"
    )
    host = models.CharField(max_length=50, blank=True, help_text="mouse, rabbit, goat…")
    clonality = models.CharField(max_length=12, choices=Clonality.choices, default=Clonality.MONO)
    clone = models.CharField(max_length=100, blank=True)
    isotype = models.CharField(max_length=50, blank=True)
    conjugate = models.CharField(
        max_length=100, blank=True, help_text="HRP, Alexa Fluor 488, biotin…"
    )
    reactivity = models.CharField(max_length=200, blank=True, help_text="Species it recognises")
    applications = models.CharField(
        max_length=200, blank=True, help_text="WB 1:1000, IF 1:200, FACS…"
    )
    supplier = models.CharField(max_length=150, blank=True)
    catalog_number = models.CharField(max_length=100, blank=True)
    lot_number = models.CharField(max_length=100, blank=True)
    rrid = models.CharField("RRID", max_length=50, blank=True)
    concentration = models.CharField(max_length=50, blank=True)
    storage_temperature = models.CharField(
        max_length=4, choices=StorageTemp.choices, default=StorageTemp.FRIDGE
    )
    location = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    box_position = models.CharField(max_length=10, blank=True)
    is_available = models.BooleanField(default=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["target"]

    def __str__(self) -> str:
        return f"{self.code} anti-{self.target}"

    def save(self, *args, **kwargs):
        if not self.code:
            self.code = _next_code(Antibody, "AB")
        super().save(*args, **kwargs)


class Protein(BaseModel):
    """A purified protein stock: what it is, how concentrated, how much is left."""

    code = models.CharField(max_length=20, unique=True, editable=False)
    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="proteins"
    )
    name = models.CharField(max_length=255)
    construct = models.CharField(
        max_length=255, blank=True, help_text="Tags, mutations, domain boundaries"
    )
    uniprot_id = models.CharField("UniProt ID", max_length=20, blank=True)
    sequence = models.TextField(blank=True, help_text="Amino-acid sequence (one letter)")
    mw_kda = models.FloatField("molar mass (kDa)", null=True, blank=True)
    extinction = models.FloatField("ε280 (M⁻¹ cm⁻¹)", null=True, blank=True)
    concentration_mg_ml = models.FloatField(null=True, blank=True)
    volume_ul = models.FloatField("volume left (µL)", null=True, blank=True)
    aliquots = models.PositiveIntegerField(null=True, blank=True)
    buffer = models.CharField(max_length=255, blank=True)
    purity = models.CharField(max_length=100, blank=True, help_text="e.g. >95 % (SDS-PAGE)")
    expression_plasmid = models.ForeignKey(
        Plasmid, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    expression_strain = models.ForeignKey(
        Strain, null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    prepared_on = models.DateField(null=True, blank=True)
    storage_temperature = models.CharField(
        max_length=4, choices=StorageTemp.choices, default=StorageTemp.MINUS80
    )
    location = models.ForeignKey(
        "locations.Location", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    box_position = models.CharField(max_length=10, blank=True)
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return f"{self.code} {self.name}"

    def save(self, *args, **kwargs):
        if not self.code:
            self.code = _next_code(Protein, "PR")
        super().save(*args, **kwargs)


class Recipe(BaseModel):
    """A buffer, medium or solution recipe; the page scales it to any volume."""

    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="recipes"
    )
    name = models.CharField(max_length=200)
    kind = models.CharField(
        max_length=20, default="buffer", help_text="buffer, medium, stain, solution"
    )
    volume_ml = models.FloatField(default=1000, help_text="Volume the amounts below are for")
    components = models.JSONField(
        default=list,
        blank=True,
        help_text="[{name, amount, unit, note}] (unit: g, mg, mL, µL, M, mM…)",
    )
    ph = models.FloatField("pH", null=True, blank=True)
    instructions = models.TextField(blank=True)
    sterilise = models.CharField(max_length=100, blank=True, help_text="autoclave, filter 0.22 µm…")
    storage = models.CharField(max_length=100, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.name


class Passage(BaseModel):
    """One entry of a cell line's culture log: passage number, split, medium, checks."""

    group = models.ForeignKey(
        "orgs.ResearchGroup", on_delete=models.PROTECT, related_name="passages"
    )
    strain = models.ForeignKey(Strain, on_delete=models.CASCADE, related_name="passages")
    date = models.DateField()
    passage_number = models.PositiveIntegerField()
    split_ratio = models.CharField(max_length=20, blank=True, help_text="e.g. 1:5")
    confluency = models.PositiveSmallIntegerField(
        null=True, blank=True, help_text="% before the split"
    )
    medium = models.CharField(max_length=200, blank=True)
    flask = models.CharField(max_length=50, blank=True, help_text="T75, 6-well…")
    mycoplasma = models.CharField(
        max_length=20, blank=True, help_text="negative / positive / not tested"
    )
    frozen_vials = models.PositiveSmallIntegerField(default=0)
    notes = models.CharField(max_length=500, blank=True)
    by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+"
    )

    class Meta:
        ordering = ["strain", "-date", "-passage_number"]

    def __str__(self) -> str:
        return f"{self.strain} P{self.passage_number}"
