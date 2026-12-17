from rest_framework import serializers

from apps.orgs.models import Role
from apps.orgs.permissions import contributor_group_ids

from .models import (
    Attachment,
    Comment,
    Experiment,
    ExperimentTemplate,
    Notebook,
    Project,
    ReactionComponent,
    ScreeningVariant,
    Signature,
    SynthesisCode,
)
from .row_serializers import (
    AnalysisOutSerializer,
    CompoundBottlesSerializer,
    ConditionOutSerializer,
    LinkedCompoundSerializer,
    LinkedContainerSerializer,
    SolventSerializer,
)


class GroupWritableMixin:
    def validate_group(self, group):
        if group.id not in contributor_group_ids(self.context["request"].user):
            raise serializers.ValidationError("You are not a member of this group.")
        return group


class NotebookSerializer(serializers.ModelSerializer):
    """A lab book. `code` (= prefix) and `name` (= title) are the abspace names."""

    group_name = serializers.CharField(source="group.name", read_only=True)
    owner_name = serializers.SerializerMethodField()
    owner_email = serializers.CharField(source="owner.email", read_only=True, default="")
    owner_user_id = serializers.UUIDField(source="owner_id", read_only=True, allow_null=True)
    code = serializers.CharField(source="prefix", read_only=True)
    name = serializers.CharField(source="title", read_only=True)
    archived = serializers.BooleanField(read_only=True)
    experiment_count = serializers.SerializerMethodField()
    campaign_count = serializers.IntegerField(read_only=True, default=0)
    last_entry = serializers.DateTimeField(read_only=True, default=None)
    can_write = serializers.SerializerMethodField()
    can_manage = serializers.SerializerMethodField()
    can_archive = serializers.SerializerMethodField()

    class Meta:
        model = Notebook
        fields = [
            "id",
            "code",
            "name",
            "group",
            "group_name",
            "owner",
            "owner_user_id",
            "owner_name",
            "owner_email",
            "title",
            "prefix",
            "start_number",
            "description",
            "visibility",
            "is_active",
            "archived",
            "archived_at",
            "experiment_count",
            "campaign_count",
            "last_entry",
            "can_write",
            "can_manage",
            "can_archive",
            "created_at",
        ]
        read_only_fields = ["is_active", "archived_at"]

    def get_owner_name(self, obj) -> str:
        return obj.owner_name or (obj.owner.display_name if obj.owner_id else "")

    def get_experiment_count(self, obj) -> int:
        if hasattr(obj, "exp_count"):
            return obj.exp_count
        from .permissions import readable_experiments

        request = self.context.get("request")
        if not request:
            return 0
        return readable_experiments(obj.experiments.all(), request.user).count()

    def _user(self):
        request = self.context.get("request")
        return request.user if request else None

    def get_can_write(self, obj) -> bool:
        """May the requester add entries (owner, or a PI/staff managing the owner; not archived)?"""
        from .permissions import notebook_write_problem

        user = self._user()
        return bool(user) and notebook_write_problem(user, obj) is None

    def get_can_manage(self, obj) -> bool:
        from .permissions import notebook_manage_problem

        user = self._user()
        return bool(user) and notebook_manage_problem(user, obj) is None

    def get_can_archive(self, obj) -> bool:
        from .permissions import notebook_archive_problem

        user = self._user()
        return bool(user) and notebook_archive_problem(user, obj) is None

    def validate_prefix(self, v):
        v = (v or "").upper().strip()
        import re

        if not v or len(v) > 64 or not re.fullmatch(r"[A-Z0-9_\-]+", v):
            raise serializers.ValidationError("Letters, digits, - and _ only, up to 64.")
        return v

    def validate(self, attrs):
        from .identity import prefix_taken

        prefix = attrs.get("prefix")
        owner = attrs.get("owner") or getattr(self.instance, "owner", None)
        if prefix and self.instance is not None and prefix != self.instance.prefix:
            raise serializers.ValidationError(
                {"prefix": "The code of a lab book cannot be changed."}
            )
        if prefix and self.instance is None and prefix_taken(prefix, getattr(owner, "id", None)):
            raise serializers.ValidationError(
                {"prefix": f"{prefix} is already used by someone else: choose other initials."}
            )
        if (
            "start_number" in attrs
            and self.instance is not None
            and self.instance.experiments.exists()
        ):
            raise serializers.ValidationError(
                {"start_number": "The first number can only be chosen before the first entry."}
            )
        return attrs


class NotebookCreateSerializer(serializers.Serializer):
    """abspace NotebookCreate (a shared lab book, by a PI or staff)."""

    code = serializers.RegexField(r"^[A-Za-z0-9_\-]+$", max_length=64)
    name = serializers.CharField(max_length=200, required=False, allow_blank=True, default="")
    owner_name = serializers.CharField(max_length=100, required=False, allow_blank=True, default="")
    group = serializers.UUIDField(required=False, allow_null=True, default=None)


class NotebookUpdateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200, required=False)
    archived = serializers.BooleanField(required=False)


class NextCodeSerializer(serializers.Serializer):
    code = serializers.CharField()
    notebook_code = serializers.CharField()


class OnboardSerializer(serializers.Serializer):
    email = serializers.EmailField()
    first_name = serializers.CharField(max_length=150, required=False, allow_blank=True, default="")
    last_name = serializers.CharField(max_length=150, required=False, allow_blank=True, default="")
    initials = serializers.CharField(max_length=8, required=False, allow_blank=True, default="")
    start_number = serializers.IntegerField(min_value=1, required=False, default=1)
    group = serializers.UUIDField()
    role = serializers.ChoiceField(choices=Role.choices, default=Role.STUDENT)
    notebook_title = serializers.CharField(
        max_length=200, required=False, allow_blank=True, default=""
    )
    password = serializers.CharField(required=False, allow_blank=True, default="")


class ProjectSerializer(GroupWritableMixin, serializers.ModelSerializer):
    group_name = serializers.CharField(source="group.name", read_only=True)
    experiment_count = serializers.IntegerField(read_only=True, default=0)
    campaign_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = Project
        fields = [
            "id",
            "group",
            "group_name",
            "name",
            "code",
            "description",
            "status",
            "experiment_count",
            "campaign_count",
            "created_at",
        ]


class TemplateSerializer(serializers.ModelSerializer):
    def validate_group(self, group):
        user = self.context["request"].user
        if group is None:
            if not user.is_staff:
                raise serializers.ValidationError("Choose the group this template is for.")
            return group  # instance-wide template
        if group.id not in contributor_group_ids(user):
            raise serializers.ValidationError("You are not a member of this group.")
        return group

    def validate(self, attrs):
        if not self.instance and "group" not in attrs and not self.context["request"].user.is_staff:
            raise serializers.ValidationError({"group": "Choose the group this template is for."})
        return attrs

    created_by_user_id = serializers.UUIDField(
        source="created_by_id", read_only=True, allow_null=True
    )
    created_by_name = serializers.CharField(
        source="created_by.display_name", read_only=True, default=""
    )
    source_experiment_id = serializers.SerializerMethodField()
    source_experiment_code = serializers.SerializerMethodField()
    reaction_smiles = serializers.SerializerMethodField()
    component_names = serializers.SerializerMethodField()
    can_delete = serializers.SerializerMethodField()

    class Meta:
        model = ExperimentTemplate
        fields = [
            "id",
            "group",
            "name",
            "kind",
            "aim",
            "procedure",
            "components",
            "created_by_user_id",
            "created_by_name",
            "created_at",
            "source_experiment_id",
            "source_experiment_code",
            "reaction_smiles",
            "component_names",
            "can_delete",
        ]

    def _source(self, t):
        from .permissions import can_read_experiment

        request = self.context.get("request")
        src = t.source_experiment
        if src is None or request is None or not can_read_experiment(request.user, src):
            return None
        if src.deleted_at and not request.user.is_staff:
            return None
        return src

    def get_source_experiment_id(self, t) -> str | None:
        src = self._source(t)
        return str(src.id) if src else None

    def get_source_experiment_code(self, t) -> str | None:
        src = self._source(t)
        return src.code if src else None

    def get_reaction_smiles(self, t) -> str:
        return (t.content or {}).get("reaction_smiles") or ""

    def get_component_names(self, t) -> list[str]:
        rows = (t.content or {}).get("components") or t.components or []
        return [r.get("name") or "" for r in rows if isinstance(r, dict)]

    def get_can_delete(self, t) -> bool:
        from .labbook import may_delete_template

        request = self.context.get("request")
        return bool(request) and may_delete_template(request.user, t)


class SourceProductSerializer(serializers.Serializer):
    component_id = serializers.UUIDField(allow_null=True)
    name = serializers.CharField(allow_null=True)
    experiment_id = serializers.UUIDField(allow_null=True)
    experiment_code = serializers.CharField(allow_null=True)


class LinkedExperimentSerializer(serializers.Serializer):
    experiment_id = serializers.UUIDField()
    experiment_code = serializers.CharField()


class ComponentSerializer(serializers.ModelSerializer):
    container_barcode = serializers.CharField(
        source="container.barcode", read_only=True, default=""
    )
    container_left = serializers.SerializerMethodField()
    container_place = serializers.SerializerMethodField()
    container_label_code = serializers.CharField(
        source="container.label_code", read_only=True, default=""
    )
    container_status = serializers.CharField(source="container.status", read_only=True, default="")
    container_in_use_by = serializers.CharField(
        source="container.in_use_by.display_name", read_only=True, default=""
    )
    phys = serializers.SerializerMethodField()
    registered_barcode = serializers.CharField(
        source="registered_container.barcode", read_only=True, default=""
    )
    synthesis_code = serializers.SerializerMethodField()
    # abspace row fields (ReactionComponentOut), filled in to_representation
    experiment_id = serializers.UUIDField(read_only=True)
    is_substrate = serializers.BooleanField(read_only=True)
    molecular_weight = serializers.FloatField(read_only=True, allow_null=True)
    mmol_value = serializers.FloatField(read_only=True, allow_null=True)
    mass_value = serializers.FloatField(read_only=True, allow_null=True)
    volume_value = serializers.FloatField(read_only=True, allow_null=True)
    actual_mass_value = serializers.FloatField(read_only=True, allow_null=True)
    compound_id = serializers.UUIDField(read_only=True, allow_null=True)
    container_id = serializers.UUIDField(read_only=True, allow_null=True)
    source_component_id = serializers.UUIDField(read_only=True, allow_null=True)
    linked_compound = LinkedCompoundSerializer(read_only=True, allow_null=True)
    linked_container = LinkedContainerSerializer(read_only=True, allow_null=True)
    compound_bottles = CompoundBottlesSerializer(read_only=True, allow_null=True)
    source = SourceProductSerializer(read_only=True, allow_null=True)
    used_in = LinkedExperimentSerializer(read_only=True, many=True)

    class Meta:
        model = ReactionComponent
        fields = [
            "id",
            "experiment",
            "experiment_id",
            "is_substrate",
            "molecular_weight",
            "mmol_value",
            "mass_value",
            "mass_unit",
            "volume_value",
            "volume_unit",
            "actual_mass_value",
            "actual_mass_unit",
            "alternate_name",
            "purity_or_concentration",
            "concentration_solvent",
            "source_lot_number",
            "source_supplier",
            "compound_id",
            "container_id",
            "source_component_id",
            "link_rule",
            "scheme_display",
            "scheme_place",
            "scheme_label",
            "is_internal_standard",
            "is_overall_limiting",
            "from_scheme",
            "linked_compound",
            "linked_container",
            "compound_bottles",
            "source",
            "used_in",
            "role",
            "position",
            "compound",
            "container",
            "container_barcode",
            "container_left",
            "container_place",
            "container_label_code",
            "container_status",
            "container_in_use_by",
            "name",
            "smiles",
            "mw",
            "density",
            "purity",
            "molarity",
            "equivalents",
            "is_limiting",
            "step",
            "from_previous",
            "mmol",
            "mass_mg",
            "volume_ml",
            "actual_mass_mg",
            "product_purity",
            "yield_percent",
            "outcomes",
            "synthesis_code",
            "registered_container",
            "registered_barcode",
            "consumed",
            "notes",
            "phys",
            "used_mass_mg",
            "used_volume_ml",
            "addition",
            "characterization",
        ]
        read_only_fields = ["registered_container", "consumed", "from_scheme"]

    BLANK_IS_NULL = (
        "smiles",
        "alternate_name",
        "purity_or_concentration",
        "concentration_solvent",
        "source_lot_number",
        "source_supplier",
        "link_rule",
        "scheme_display",
        "scheme_place",
        "scheme_label",
    )

    def to_representation(self, c):
        """The ChemELN fields plus abspace's: amounts in the row's units, `compound` and
        `container` as the linked records (written as ids), source product, used in."""
        from .row_serializers import compound_bottles, compound_out, container_out
        from .rows import MASS_TO_MG, VOLUME_TO_ML, quantize, shown_amount
        from .scheme import shown_origins, source_out

        data = super().to_representation(c)
        user = getattr(self.context.get("request"), "user", None)
        data.update(
            experiment_id=str(c.experiment_id),
            is_substrate=c.is_limiting,
            molecular_weight=quantize(c.mw, 4),
            mmol_value=quantize(c.mmol, 4),
            mass_value=shown_amount(c.mass_mg, c.mass_unit, MASS_TO_MG),
            volume_value=shown_amount(c.volume_ml, c.volume_unit, VOLUME_TO_ML),
            actual_mass_value=shown_amount(c.actual_mass_mg, c.actual_mass_unit, MASS_TO_MG),
            compound_id=str(c.compound_id) if c.compound_id else None,
            container_id=str(c.container_id) if c.container_id else None,
            source_component_id=str(c.source_component_id) if c.source_component_id else None,
            compound_bottles=compound_bottles(c.compound, c.container),
            source=source_out(
                c.source_component,
                shown_origins([c], user) if c.source_component_id else set(),
            ),
            used_in=self._used_in(c, user),
        )
        data["linked_compound"] = data["compound"] = compound_out(c.compound, c.container)
        data["linked_container"] = data["container"] = container_out(c.container)
        if data.get("yield_percent") is not None:
            data["yield_percent"] = quantize(data["yield_percent"], 2)
        for k in self.BLANK_IS_NULL:
            data[k] = data.get(k) or None
        return data

    def _used_in(self, c, user) -> list[dict]:
        if c.role != "product" or user is None:
            return []
        from .permissions import readable_experiments

        qs = readable_experiments(
            Experiment.objects.filter(components__source_component=c).distinct(), user
        ).order_by("code")
        return [{"experiment_id": str(e.id), "experiment_code": e.code} for e in qs]

    def get_synthesis_code(self, c) -> dict | None:
        """Product rows: their product code {id, code, compound_id} (abspace SynthesisCode)."""
        if c.role != "product":
            return None
        sc = getattr(c, "synthesis_code", None)
        if sc is None:
            return None
        return {
            "id": str(sc.id),
            "code": sc.code,
            "compound_id": sc.compound_id and str(sc.compound_id),
        }

    def validate_yield_percent(self, v):
        if v is not None and not 0 <= v <= 999999:
            raise serializers.ValidationError("The yield is between 0 and 999999 %.")
        return v

    def validate_outcomes(self, value):
        """[{label: 1–24, value: 1–40}] at most 12 (ee, d.r., conversion…); null → []."""
        if value is None:
            return []
        if not isinstance(value, list) or len(value) > 12:
            raise serializers.ValidationError("At most 12 results.")
        out = []
        for o in value:
            if not isinstance(o, dict):
                raise serializers.ValidationError("Each result is {label, value}.")
            label = str(o.get("label") or "").strip()
            val = str(o.get("value") or "").strip()
            if not 1 <= len(label) <= 24 or not 1 <= len(val) <= 40:
                raise serializers.ValidationError(
                    "A result has a label (1–24 characters) and a value (1–40)."
                )
            out.append({"label": label, "value": val})
        return out

    def validate_characterization(self, value):
        """A flat map of short keys to text (one entry per technique field)."""
        if not isinstance(value, dict):
            raise serializers.ValidationError("Expected an object.")
        if len(value) > 120:
            raise serializers.ValidationError("Too many fields.")
        out = {}
        for k, v in value.items():
            if not isinstance(k, str) or len(k) > 40 or not k.replace("_", "").isalnum():
                raise serializers.ValidationError(f"Invalid field name {k!r}.")
            if v in (None, ""):
                continue
            if not isinstance(v, str | int | float):
                raise serializers.ValidationError(f"{k}: expected text.")
            out[k] = str(v)[:10000]
        return out

    def get_phys(self, c) -> dict | None:
        """Melting/boiling/flash point of the substance, for hints in the reagent table."""
        comp = c.compound or (c.container.compound if c.container else None)
        if comp is None:
            return None
        keys = ("mp_low", "mp_high", "bp", "bp_pressure_mbar", "flash_point", "refractive_index")
        data = {k: getattr(comp, k) for k in keys}
        return data if any(v is not None for v in data.values()) else None

    def get_container_place(self, c) -> str:
        """Where to find the bottle: location path and compartment (shelf, box, rack)."""
        if not c.container:
            return ""
        parts = [
            c.container.location.path if c.container.location_id else "",
            c.container.compartment,
        ]
        return " · ".join(p for p in parts if p)

    def get_container_left(self, c) -> str:
        return f"{c.container.amount.normalize()} {c.container.unit}" if c.container else ""


class AttachmentSerializer(serializers.ModelSerializer):
    uploaded_by_name = serializers.CharField(
        source="uploaded_by.display_name", read_only=True, default=""
    )

    class Meta:
        model = Attachment
        fields = [
            "id",
            "experiment",
            "file",
            "link",
            "name",
            "kind",
            "description",
            "size",
            "sha256",
            "uploaded_by_name",
            "created_at",
        ]
        read_only_fields = ["size", "sha256", "name"]

    def validate(self, data):
        if not self.instance and not data.get("file") and not data.get("link"):
            raise serializers.ValidationError({"file": "Upload a file or give a link."})
        return data


class CommentSerializer(serializers.ModelSerializer):
    author_name = serializers.CharField(source="author.display_name", read_only=True)

    class Meta:
        model = Comment
        fields = ["id", "experiment", "author_name", "text", "is_addendum", "created_at"]
        read_only_fields = ["is_addendum"]


class SynthesisCodeSerializer(serializers.ModelSerializer):
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default="")

    class Meta:
        model = SynthesisCode
        fields = [
            "id",
            "code",
            "sequence",
            "experiment",
            "experiment_code",
            "component",
            "compound",
            "created_at",
        ]
        read_only_fields = fields


class ScreeningVariantSerializer(serializers.ModelSerializer):
    code = serializers.SerializerMethodField()

    class Meta:
        model = ScreeningVariant
        fields = [
            "id",
            "letter",
            "code",
            "parameters",
            "yield_percent",
            "result",
            "reagents",
            "product_results",
            "is_best",
        ]
        read_only_fields = fields

    def get_code(self, v) -> str:
        return f"{v.experiment.code}{v.letter}"

    def to_representation(self, v):
        data = super().to_representation(v)
        data["parameters"] = {
            str(k): str(x) for k, x in (v.parameters or {}).items() if x not in (None, "")
        }
        data["yield_percent"] = float(v.yield_percent) if v.yield_percent is not None else None
        from .screening import stored_cell

        cells = {k: stored_cell(c) for k, c in (v.reagents or {}).items()}
        data["reagents"] = {k: c for k, c in cells.items() if c is not None}
        data["product_results"] = {
            k: r for k, r in (v.product_results or {}).items() if isinstance(r, dict)
        }
        return data


class SignatureSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.display_name", read_only=True)

    class Meta:
        model = Signature
        fields = ["id", "kind", "user_name", "meaning", "content_hash", "hash", "seq", "created_at"]


class SummaryFieldsMixin(serializers.Serializer):
    """Fields of an experiment summary shared by the list and the detail (abspace
    ExperimentSummary): author, lab book code, signatures, best yield and product results."""

    owner_name = serializers.CharField(source="owner.display_name", read_only=True)
    created_by_user_id = serializers.UUIDField(source="owner_id", read_only=True)
    created_by_name = serializers.CharField(source="owner.display_name", read_only=True)
    notebook_code = serializers.CharField(source="notebook.prefix", read_only=True, default="")
    notebook_title = serializers.CharField(source="notebook.title", read_only=True, default="")
    parent_code = serializers.CharField(source="parent.code", read_only=True, default="")
    group_name = serializers.CharField(source="group.name", read_only=True)
    # the name of the Project Organizer project (read-only: the project is set by its id)
    project_name = serializers.CharField(source="project.name", read_only=True, default=None)
    experiment_type = serializers.CharField(
        source="reaction_type", max_length=100, required=False, allow_blank=True
    )
    is_locked = serializers.BooleanField(read_only=True)
    signed = serializers.BooleanField(required=False)
    counter_signed = serializers.BooleanField(required=False)
    signed_by_name = serializers.CharField(
        source="signed_by.display_name", read_only=True, default=""
    )
    signed_by_user_id = serializers.UUIDField(
        source="signed_by_id", read_only=True, allow_null=True
    )
    counter_signed_by = serializers.CharField(
        source="witnessed_by.display_name", read_only=True, default=""
    )
    counter_signed_by_user_id = serializers.UUIDField(
        source="witnessed_by_id", read_only=True, allow_null=True
    )
    counter_signed_at = serializers.DateTimeField(source="witnessed_at", read_only=True)
    deleted_by_name = serializers.SerializerMethodField()
    yield_percent = serializers.SerializerMethodField()
    outcomes = serializers.SerializerMethodField()
    best_variant = serializers.SerializerMethodField()
    reactants_count = serializers.SerializerMethodField()
    products_count = serializers.SerializerMethodField()
    attachments_count = serializers.SerializerMethodField()

    def get_deleted_by_name(self, obj) -> str:
        return obj.deleted_by.display_name if obj.deleted_at and obj.deleted_by_id else ""

    def _rows(self, obj):
        return list(obj.components.all())

    def get_yield_percent(self, obj) -> float | None:
        from .labbook import best_yield

        return best_yield(self._rows(obj))

    def get_outcomes(self, obj) -> list[dict]:
        from .labbook import best_outcomes

        return best_outcomes(self._rows(obj))

    def get_best_variant(self, obj) -> str | None:
        if obj.kind != "screening":
            return None
        best = next((v for v in obj.variants.all() if v.is_best), None)
        return f"{obj.code}{best.letter}" if best else None

    def get_reactants_count(self, obj) -> int:
        return sum(1 for c in self._rows(obj) if c.role == "reactant")

    def get_products_count(self, obj) -> int:
        return sum(1 for c in self._rows(obj) if c.role == "product")

    def get_attachments_count(self, obj) -> int:
        return len(obj.attachments.all())


SUMMARY_FIELDS = [
    "id",
    "code",
    "title",
    "kind",
    "status",
    "outcome",
    "tags",
    "group",
    "group_name",
    "project",
    "project_name",
    "exploratory",
    "experiment_type",
    "reaction_type",
    "notebook",
    "notebook_code",
    "notebook_title",
    "parent",
    "parent_code",
    "owner",
    "owner_name",
    "created_by_user_id",
    "created_by_name",
    "reaction_smiles",
    "scheme_above_text",
    "scheme_below_text",
    "started_on",
    "finished_on",
    "short_note",
    "is_final",
    "is_locked",
    "signed",
    "signed_at",
    "signed_by_name",
    "signed_by_user_id",
    "counter_signed",
    "counter_signed_by",
    "counter_signed_by_user_id",
    "counter_signed_at",
    "witnessed_at",
    "yield_percent",
    "outcomes",
    "best_variant",
    "reactants_count",
    "products_count",
    "attachments_count",
    "deleted_at",
    "deleted_by_name",
    "previous_experiment",
    "created_at",
    "updated_at",
]


class ExperimentListSerializer(SummaryFieldsMixin, serializers.ModelSerializer):
    best_yield = serializers.SerializerMethodField()

    class Meta:
        model = Experiment
        fields = [*SUMMARY_FIELDS, "rating", "best_yield"]
        read_only_fields = fields

    def get_best_yield(self, obj) -> float | None:
        return self.get_yield_percent(obj)


class PathwayStepSerializer(ExperimentListSerializer):
    depth = serializers.SerializerMethodField()

    class Meta(ExperimentListSerializer.Meta):
        fields = [*ExperimentListSerializer.Meta.fields, "depth"]
        read_only_fields = fields

    def get_depth(self, obj) -> int:
        return self.context.get("depths", {}).get(obj.id, 0)


RICH_TEXT_MODEL_FIELDS = ("procedure", "observations", "reference")


class ExperimentSerializer(SummaryFieldsMixin, serializers.ModelSerializer):
    """The experiment detail and its PATCH (abspace ExperimentUpdate). `goal` = aim,
    `notes` = observations, `experiment_type` = reaction_type (both names are accepted).
    `signed: true` signs, `counter_signed: true` countersigns (rules in labbook.py)."""

    goal = serializers.CharField(source="aim", required=False, allow_blank=True)
    notes = serializers.CharField(source="observations", required=False, allow_blank=True)
    signed_by_name = serializers.CharField(
        source="signed_by.display_name", read_only=True, default=""
    )
    witnessed_by_name = serializers.CharField(
        source="witnessed_by.display_name", read_only=True, default=""
    )
    can_write = serializers.SerializerMethodField()
    can_edit = serializers.SerializerMethodField()
    can_sign = serializers.SerializerMethodField()
    can_countersign = serializers.SerializerMethodField()
    previous_step = serializers.SerializerMethodField()
    next_steps = serializers.SerializerMethodField()
    components = ComponentSerializer(many=True, read_only=True)
    attachments = AttachmentSerializer(many=True, read_only=True)
    comments = CommentSerializer(many=True, read_only=True)
    signatures = SignatureSerializer(many=True, read_only=True)
    variants = serializers.SerializerMethodField()
    solvents = SolventSerializer(many=True, read_only=True)
    conditions = ConditionOutSerializer(many=True, read_only=True)
    analyses = AnalysisOutSerializer(many=True, read_only=True)
    scheme_board_texts = serializers.SerializerMethodField()
    scheme_drawing_version = serializers.SerializerMethodField()

    class Meta:
        model = Experiment
        fields = [
            *SUMMARY_FIELDS,
            "solvents",
            "conditions",
            "analyses",
            "scheme_board_texts",
            "scheme_drawing_version",
            "template",
            "aim",
            "goal",
            "procedure",
            "observations",
            "notes",
            "reference",
            "conclusion",
            "reaction_rxn",
            "scheme_ket",
            "temperature",
            "duration",
            "atmosphere",
            "solvent",
            "workup",
            "rating",
            "literature",
            "steps",
            "inventory_deducted",
            "can_write",
            "can_edit",
            "can_sign",
            "can_countersign",
            "witnessed_by_name",
            "previous_step",
            "next_steps",
            "screening_columns",
            "screening_result_label",
            "screening_reagents",
            "screening_increments",
            "variants",
            "components",
            "attachments",
            "comments",
            "signatures",
        ]
        read_only_fields = [
            "code",
            "group",
            "notebook",
            "owner",
            "inventory_deducted",
            "signed_at",
            "witnessed_at",
            "finished_on",
            "deleted_at",
            "previous_experiment",
            "parent",
        ]
        extra_kwargs = {
            k: {"allow_null": True}
            for k in ("reaction_smiles", "scheme_ket", "scheme_above_text", "scheme_below_text")
        }
        # "New experiment" opens the page at once: the title and everything else are filled
        # in on the page.
        extra_kwargs["title"] = {"required": False, "allow_blank": True}

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not data.get("reaction_rxn") and data.get("reaction_smiles"):
            from .services import rxn_from_smiles

            data["reaction_rxn"] = rxn_from_smiles(data["reaction_smiles"])  # older records
        for k in ("reaction_smiles", "scheme_ket"):
            data[k] = data.get(k) or None  # abspace: no scheme = null
        return data

    def get_scheme_board_texts(self, obj) -> list[str] | None:
        from .scheme import board_texts

        return list(board_texts(obj)) if obj.reaction_smiles else None

    def get_scheme_drawing_version(self, obj) -> str | None:
        from .scheme import scheme_version

        if not (obj.reaction_smiles and obj.scheme_ket):
            return None
        return scheme_version(obj)

    def validate_screening_columns(self, value):
        """≤12 names, whitespace collapsed, ≤50 characters, case-insensitive duplicates out."""
        if not isinstance(value, list) or len(value) > 12:
            raise serializers.ValidationError("At most 12 columns.")
        out, seen = [], set()
        for name in value:
            name = " ".join(str(name or "").split())[:50]
            if name and name.casefold() not in seen:
                seen.add(name.casefold())
                out.append(name)
        return out

    def validate_screening_reagents(self, value):
        if not isinstance(value, list) or len(value) > 12:
            raise serializers.ValidationError("At most 12 reagent columns.")
        out = []
        for col in value:
            if not isinstance(col, dict):
                raise serializers.ValidationError("A reagent column is {name, role}.")
            name = str(col.get("name") or "")
            role = str(col.get("role") or "reactant")
            if not 1 <= len(name) <= 50 or len(role) > 20:
                raise serializers.ValidationError("A reagent column: name 1–50, role ≤20.")
            out.append({"name": name, "role": role})
        return out

    def validate_screening_increments(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("Expected an object.")
        out = {}
        for k, v in value.items():
            key = " ".join(str(k).split())[:50]
            val = str(v or "").strip()
            if len(val) > 20:
                raise serializers.ValidationError("An increment has at most 20 characters.")
            if key and val:
                out[key] = val
        return out

    def validate_reaction_smiles(self, value):
        from .chem import reaction_problem

        value = (value or "").strip()
        if value and (problem := reaction_problem(value)):
            raise serializers.ValidationError(f"Invalid reaction scheme: {problem}")
        return value

    def _user(self):
        request = self.context.get("request")
        return request.user if request else None

    def _actions(self, obj) -> dict:
        cache = self.context.setdefault("_actions", {})
        if obj.pk not in cache:
            from .permissions import experiment_actions

            user = self._user()
            cache[obj.pk] = (
                experiment_actions(user, obj)
                if user
                else {"can_edit": False, "can_sign": False, "can_countersign": False}
            )
        return cache[obj.pk]

    def get_can_write(self, obj) -> bool:
        """May the requester change this entry (author, or a PI/staff managing the author)?
        Signed entries are still `can_write`; `can_edit` is false once signed."""
        from .permissions import can_write_experiment

        user = self._user()
        return bool(user) and can_write_experiment(user, obj)

    def get_can_edit(self, obj) -> bool:
        return self._actions(obj)["can_edit"]

    def get_can_sign(self, obj) -> bool:
        """Editable, and finished (Completed or Discarded): the only time it can be signed."""
        from .models import FINISHED_STATUSES

        return self._actions(obj)["can_sign"] and obj.status in FINISHED_STATUSES

    def get_can_countersign(self, obj) -> bool:
        return self._actions(obj)["can_countersign"]

    def get_previous_step(self, obj) -> dict | None:
        from .labbook import pathway_neighbours

        user = self._user()
        return pathway_neighbours(user, obj)[0] if user else None

    def get_next_steps(self, obj) -> list[dict]:
        from .labbook import pathway_neighbours

        user = self._user()
        return pathway_neighbours(user, obj)[1] if user else []

    def get_variants(self, obj) -> list[dict]:
        rows = sorted(obj.variants.all(), key=lambda v: (len(v.letter), v.letter))
        return ScreeningVariantSerializer(rows, many=True).data

    def validate_rating(self, value):
        if value is not None and not 1 <= value <= 5:
            raise serializers.ValidationError("Rate from 1 to 5.")
        return value

    def validate_scheme_ket(self, value):
        import json

        value = (value or "").strip()
        if not value:
            return ""
        if len(value) > 2_000_000:
            raise serializers.ValidationError("The scheme drawing is too large.")
        try:
            data = json.loads(value)
        except ValueError:
            data = None
        if not isinstance(data, dict) or "root" not in data:
            raise serializers.ValidationError(
                "Invalid scheme drawing: the Ketcher KET format is required"
            )
        return value

    def validate_literature(self, value):
        if not isinstance(value, list) or len(value) > 50:
            raise serializers.ValidationError("Expected a list of references.")
        out = []
        for ref in value:
            if not isinstance(ref, dict):
                raise serializers.ValidationError("Each reference is an object.")
            row = {k: str(ref.get(k) or "")[:500] for k in ("doi", "citation", "note")}
            row["doi"] = row["doi"].strip().removeprefix("https://doi.org/").removeprefix("doi:")
            if row["doi"] or row["citation"]:
                out.append(row)
        return out

    def _clean_steps(self, steps):
        """Steps are edited as a whole list; drawings only change through import-reaction."""
        from .services import STEP_FIELDS, empty_step

        if not isinstance(steps, list) or not all(isinstance(s, dict) for s in steps):
            raise serializers.ValidationError({"steps": "Expected a list of steps."})
        old = list(getattr(self.instance, "steps", None) or [])
        if len(steps) != len(old):
            raise serializers.ValidationError(
                {"steps": "Use the add-step and remove-step actions to change the number of steps."}
            )
        out = []
        for i, s in enumerate(steps):
            row = {**empty_step(), **old[i]}
            for k in STEP_FIELDS:
                if k in s and k not in ("reaction_smiles", "reaction_rxn"):
                    row[k] = str(s[k] or "")[:2000]
            out.append(row)
        return out

    def validate(self, attrs):
        from .labbook import LabBookError, clean_text

        for k in ("reaction_smiles", "scheme_ket", "scheme_above_text", "scheme_below_text"):
            if k in attrs and attrs[k] is None:
                attrs[k] = ""

        labels = {"procedure": "procedure", "observations": "notes", "reference": "reference"}
        for f in RICH_TEXT_MODEL_FIELDS:
            if f in attrs:
                try:
                    attrs[f] = clean_text(labels[f], attrs[f])
                except LabBookError as e:
                    raise serializers.ValidationError({labels[f]: e.message}) from e
        if self.instance is not None and "title" in attrs and not attrs["title"].strip():
            raise serializers.ValidationError({"title": "The title cannot be empty"})
        if "title" in attrs:
            attrs["title"] = attrs["title"].strip()
        if "steps" in attrs:
            attrs["steps"] = self._clean_steps(attrs["steps"])
        if (
            self.instance
            and self.instance.status == "draft"
            and attrs.get("status") in ("in_progress", "completed")
        ):
            from apps.projects.access import needs_approval

            if needs_approval(self.context["request"].user, self.instance):
                raise serializers.ValidationError(
                    {"status": "Your supervisor approves the procedure before you start."}
                )
        project = attrs.get("project")
        group = getattr(self.instance, "group", None) or self.context.get("group")
        # exploratory = an idea test without a project yet: linking a project ends it
        has_project = (
            project is not None
            if "project" in attrs
            else bool(self.instance and self.instance.project_id)
        )
        if attrs.get("exploratory") and has_project:
            raise serializers.ValidationError(
                {"exploratory": "An exploratory experiment has no project: remove it first."}
            )
        if "project" in attrs and project is not None and "exploratory" not in attrs:
            attrs["exploratory"] = False
        if project and (not self.instance or project != self.instance.project):
            from .permissions import check_project_link

            if why := check_project_link(self.context["request"].user, project, group):
                raise serializers.ValidationError({"project": why})
        return attrs


class TemplateNameSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=300)


class QuickNoteSerializer(serializers.Serializer):
    text = serializers.CharField(max_length=150_000, trim_whitespace=False)
    field = serializers.ChoiceField(choices=["notes", "procedure"], default="notes")


class PreviousStepSerializer(serializers.Serializer):
    code = serializers.CharField(max_length=64, allow_null=True, allow_blank=True, required=False)


class PathwaySerializer(serializers.Serializer):
    steps = PathwayStepSerializer(many=True)


class TrashSerializer(serializers.Serializer):
    class DeletedSerializer(serializers.Serializer):
        code = serializers.CharField()
        title = serializers.CharField(allow_null=True)
        user_name = serializers.CharField()
        deleted_at = serializers.DateTimeField()

    items = ExperimentListSerializer(many=True)
    deleted = DeletedSerializer(many=True)


class ExperimentGroupSerializer(serializers.Serializer):
    value = serializers.CharField(allow_null=True)
    label = serializers.CharField(allow_null=True)
    count = serializers.IntegerField()
    research_groups = serializers.ListField(child=serializers.CharField())
    updated_at = serializers.DateTimeField(allow_null=True)


class ExperimentValuesSerializer(serializers.Serializer):
    projects = serializers.ListField(child=serializers.CharField())
    types = serializers.ListField(child=serializers.CharField())


class ProductHitSerializer(serializers.Serializer):
    component_id = serializers.UUIDField()
    name = serializers.CharField()
    smiles = serializers.CharField()
    molecular_weight = serializers.FloatField(allow_null=True)
    experiment_id = serializers.UUIDField()
    experiment_code = serializers.CharField()


class SynthesisCodeCreateSerializer(serializers.Serializer):
    component = serializers.UUIDField()


class SynthesisCodeUpdateSerializer(serializers.Serializer):
    code = serializers.CharField(max_length=64, allow_null=True, required=False)
    compound = serializers.UUIDField(allow_null=True, required=False)
