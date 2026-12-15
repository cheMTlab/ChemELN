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
    Signature,
)


class GroupWritableMixin:
    def validate_group(self, group):
        if group.id not in contributor_group_ids(self.context["request"].user):
            raise serializers.ValidationError("You are not a member of this group.")
        return group


class NotebookSerializer(serializers.ModelSerializer):
    group_name = serializers.CharField(source="group.name", read_only=True)
    owner_name = serializers.CharField(source="owner.display_name", read_only=True)
    owner_email = serializers.CharField(source="owner.email", read_only=True)
    experiment_count = serializers.IntegerField(read_only=True, default=0)
    campaign_count = serializers.IntegerField(read_only=True, default=0)
    last_entry = serializers.DateTimeField(read_only=True, default=None)
    can_write = serializers.SerializerMethodField()

    class Meta:
        model = Notebook
        fields = [
            "id",
            "group",
            "group_name",
            "owner",
            "owner_name",
            "owner_email",
            "title",
            "prefix",
            "start_number",
            "description",
            "visibility",
            "is_active",
            "experiment_count",
            "campaign_count",
            "last_entry",
            "can_write",
            "created_at",
        ]

    def get_can_write(self, obj) -> bool:
        """May the requester add entries (owner or PI, book not archived)?"""
        from .permissions import can_write_notebook

        request = self.context.get("request")
        return bool(request and can_write_notebook(request.user, obj))

    def validate_prefix(self, v):
        v = (v or "").upper().strip()
        if not v.isalnum() or len(v) > 8:
            raise serializers.ValidationError("Letters and digits only, up to 8.")
        return v

    def validate(self, attrs):
        from .models import prefix_taken

        prefix = attrs.get("prefix")
        owner = attrs.get("owner") or getattr(self.instance, "owner", None)
        if prefix and (self.instance is None or prefix != self.instance.prefix):
            if prefix_taken(prefix, getattr(owner, "id", None)):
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

    class Meta:
        model = ExperimentTemplate
        fields = ["id", "group", "name", "kind", "aim", "procedure", "components"]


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

    class Meta:
        model = ReactionComponent
        fields = [
            "id",
            "experiment",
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
        read_only_fields = ["yield_percent", "registered_container", "consumed"]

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


class SignatureSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.display_name", read_only=True)

    class Meta:
        model = Signature
        fields = ["id", "kind", "user_name", "meaning", "content_hash", "hash", "seq", "created_at"]


class ExperimentListSerializer(serializers.ModelSerializer):
    owner_name = serializers.CharField(source="owner.display_name", read_only=True)
    project_name = serializers.CharField(source="project.name", read_only=True, default="")
    notebook_title = serializers.CharField(source="notebook.title", read_only=True, default="")
    parent_code = serializers.CharField(source="parent.code", read_only=True, default="")
    group_name = serializers.CharField(source="group.name", read_only=True)
    is_locked = serializers.BooleanField(read_only=True)
    best_yield = serializers.FloatField(read_only=True, default=None)

    class Meta:
        model = Experiment
        fields = [
            "id",
            "code",
            "title",
            "kind",
            "status",
            "tags",
            "group",
            "group_name",
            "project",
            "project_name",
            "notebook",
            "notebook_title",
            "parent",
            "parent_code",
            "owner",
            "owner_name",
            "reaction_smiles",
            "reaction_type",
            "rating",
            "started_on",
            "completed_on",
            "is_locked",
            "signed_at",
            "witnessed_at",
            "best_yield",
            "created_at",
            "updated_at",
        ]


LOCK_EXEMPT = {"status", "tags", "completed_on", "project"}


class ExperimentSerializer(GroupWritableMixin, serializers.ModelSerializer):
    owner_name = serializers.CharField(source="owner.display_name", read_only=True)
    project_name = serializers.CharField(source="project.name", read_only=True, default="")
    notebook_title = serializers.CharField(source="notebook.title", read_only=True, default="")
    parent_code = serializers.CharField(source="parent.code", read_only=True, default="")
    group_name = serializers.CharField(source="group.name", read_only=True)
    signed_by_name = serializers.CharField(
        source="signed_by.display_name", read_only=True, default=""
    )
    witnessed_by_name = serializers.CharField(
        source="witnessed_by.display_name", read_only=True, default=""
    )
    is_locked = serializers.BooleanField(read_only=True)
    can_write = serializers.SerializerMethodField()
    components = ComponentSerializer(many=True, read_only=True)
    attachments = AttachmentSerializer(many=True, read_only=True)
    comments = CommentSerializer(many=True, read_only=True)
    signatures = SignatureSerializer(many=True, read_only=True)

    class Meta:
        model = Experiment
        fields = [
            "id",
            "code",
            "title",
            "kind",
            "status",
            "tags",
            "group",
            "group_name",
            "project",
            "project_name",
            "notebook",
            "notebook_title",
            "parent",
            "parent_code",
            "owner",
            "owner_name",
            "template",
            "aim",
            "procedure",
            "observations",
            "conclusion",
            "reaction_rxn",
            "reaction_smiles",
            "temperature",
            "duration",
            "atmosphere",
            "solvent",
            "workup",
            "reaction_type",
            "rating",
            "literature",
            "steps",
            "started_on",
            "completed_on",
            "inventory_deducted",
            "is_locked",
            "can_write",
            "signed_by_name",
            "signed_at",
            "witnessed_by_name",
            "witnessed_at",
            "components",
            "attachments",
            "comments",
            "signatures",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "code",
            "owner",
            "inventory_deducted",
            "signed_at",
            "witnessed_at",
        ]
        # "New experiment" opens the page at once: only the group is needed; the title and
        # everything else are filled in on the page.
        extra_kwargs = {"title": {"required": False, "allow_blank": True}}

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if not data.get("reaction_rxn") and data.get("reaction_smiles"):
            from .services import rxn_from_smiles

            data["reaction_rxn"] = rxn_from_smiles(data["reaction_smiles"])  # older records
        return data

    def get_can_write(self, obj) -> bool:
        """May the requester change this entry (owner or PI, lab book not archived)?
        Signed entries are still `can_write`; `is_locked` says what is frozen."""
        from .permissions import can_write_experiment

        request = self.context.get("request")
        return bool(request and can_write_experiment(request.user, obj))

    def validate_rating(self, value):
        if value is not None and not 1 <= value <= 5:
            raise serializers.ValidationError("Rate from 1 to 5.")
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
        if self.instance and self.instance.is_locked:
            blocked = set(attrs) - LOCK_EXEMPT
            if blocked:
                raise serializers.ValidationError(
                    "Signed experiments cannot be changed. Add a comment (addendum) instead."
                )
        if "steps" in attrs:
            attrs["steps"] = self._clean_steps(attrs["steps"])
        notebook = attrs.get("notebook")
        if notebook is not None and (not self.instance or notebook != self.instance.notebook):
            from .permissions import can_write_notebook

            if not can_write_notebook(self.context["request"].user, notebook):
                raise serializers.ValidationError(
                    {"notebook": "Only the owner of this lab book (or the PI) can add entries."}
                )
            attrs["group"] = notebook.group
        if (
            self.instance
            and self.instance.status == "planned"
            and attrs.get("status")
            in (
                "in_progress",
                "completed",
            )
        ):
            from apps.projects.access import needs_approval

            if needs_approval(self.context["request"].user, self.instance):
                raise serializers.ValidationError(
                    {"status": "Your supervisor approves the procedure before you start."}
                )
        project = attrs.get("project")
        group = attrs.get("group", getattr(self.instance, "group", None))
        if project and (not self.instance or project != self.instance.project):
            from .permissions import check_project_link

            if why := check_project_link(self.context["request"].user, project, group):
                raise serializers.ValidationError({"project": why})
        return attrs
