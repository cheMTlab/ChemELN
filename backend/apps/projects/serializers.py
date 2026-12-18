from drf_spectacular.utils import extend_schema_field, inline_serializer
from rest_framework import serializers

from apps.eln.models import Project
from apps.orgs.models import Role

from .models import (
    ActivityKind,
    CharacterisationRequest,
    Collaborator,
    CompoundRole,
    ExternalSample,
    FixedBlock,
    GeneralProcedure,
    Idea,
    IdeaComment,
    IdeaStatus,
    JournalProfile,
    Milestone,
    Paper,
    ProcedureApproval,
    ProgressSnapshot,
    ProjectCompound,
    ProjectMember,
    ProjectProfile,
    RouteNode,
    ScopeEntry,
    ScopeSet,
    SubmissionDocument,
    SubmissionRound,
    Task,
    TrainingItem,
    WorkProfile,
)

# Who can be put on a project by the PI.
ASSIGNABLE = {Role.PI, Role.POSTDOC, Role.PHD, Role.STUDENT}
SUPERVISORS = {Role.POSTDOC, Role.PHD}


class ProgressPartSerializer(serializers.Serializer):
    key = serializers.CharField()
    label = serializers.CharField()
    done = serializers.FloatField()
    total = serializers.FloatField()
    weight = serializers.FloatField()
    percent = serializers.IntegerField(allow_null=True)


class ProjectHealthSerializer(serializers.Serializer):
    level = serializers.ChoiceField(choices=["ok", "warn", "bad", "muted"])
    label = serializers.CharField()


class ProgressOverrideSerializer(serializers.Serializer):
    percent = serializers.IntegerField()
    note = serializers.CharField()
    by = serializers.CharField()
    at = serializers.DateTimeField(allow_null=True)


class ProjectProgressSerializer(serializers.Serializer):
    percent = serializers.IntegerField()
    computed_percent = serializers.IntegerField()
    override = ProgressOverrideSerializer(allow_null=True)
    parts = ProgressPartSerializer(many=True)
    health = ProjectHealthSerializer()
    signals = serializers.ListField(child=serializers.CharField())
    days_since_activity = serializers.IntegerField()
    open_tasks = serializers.IntegerField()
    hours_left = serializers.FloatField()


class ProjectMemberSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.display_name", read_only=True)
    user_email = serializers.CharField(source="user.email", read_only=True)
    group_role = serializers.SerializerMethodField()
    supervisor_name = serializers.CharField(
        source="supervisor.display_name", read_only=True, default=""
    )

    class Meta:
        model = ProjectMember
        fields = [
            "id",
            "project",
            "user",
            "user_name",
            "user_email",
            "group_role",
            "supervisor",
            "supervisor_name",
            "created_at",
        ]
        read_only_fields = ["created_at"]

    @extend_schema_field(serializers.ChoiceField(choices=Role.choices, allow_null=True))
    def get_group_role(self, obj) -> str | None:
        roles = self.context.get("roles")
        if roles is not None:
            return roles.get((obj.project.group_id, obj.user_id))
        m = obj.user.memberships.filter(group_id=obj.project.group_id).first()
        return m.role if m else None

    def validate(self, attrs):
        project = attrs.get("project", getattr(self.instance, "project", None))
        user = attrs.get("user", getattr(self.instance, "user", None))
        if self.instance and "project" in attrs and attrs["project"] != self.instance.project:
            raise serializers.ValidationError({"project": "Members do not move between projects."})
        role = _role(user, project)
        if role not in ASSIGNABLE:
            raise serializers.ValidationError(
                {"user": "Only PIs, PostDocs, PhDs and students of the group can join a project."}
            )
        sup = attrs.get("supervisor", getattr(self.instance, "supervisor", None))
        if sup is not None:
            if role != Role.STUDENT:
                raise serializers.ValidationError(
                    {"supervisor": "Only students have a supervisor."}
                )
            if (
                _role(sup, project) not in SUPERVISORS
                or not ProjectMember.objects.filter(project=project, user=sup).exists()
            ):
                raise serializers.ValidationError(
                    {"supervisor": "The supervisor must be a PhD or PostDoc of this project."}
                )
        return attrs


def _role(user, project) -> str | None:
    if user is None or project is None:
        return None
    m = user.memberships.filter(group_id=project.group_id).first()
    return m.role if m else None


class ProjectProfileSerializer(serializers.ModelSerializer):
    """What the PI sets on a project. Setting `progress_override` to null goes back to the
    computed percentage."""

    class Meta:
        model = ProjectProfile
        fields = [
            "color",
            "goal",
            "deadline",
            "weights",
            "progress_override",
            "override_note",
            "journal_profile",
            "manuscript_title",
            "si_general",
        ]

    def validate_weights(self, value):
        from .models import DEFAULT_WEIGHTS

        if not isinstance(value, dict):
            raise serializers.ValidationError("An object of weights.")
        for k, v in value.items():
            if k not in DEFAULT_WEIGHTS:
                raise serializers.ValidationError(f"Unknown part: {k}.")
            if not isinstance(v, (int, float)) or not 0 <= v <= 10:
                raise serializers.ValidationError(f"{k}: a number from 0 to 10.")
        return value

    def validate_progress_override(self, value):
        if value is not None and not 0 <= value <= 100:
            raise serializers.ValidationError("From 0 to 100.")
        return value

    def validate_color(self, value):
        import re

        if value and not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            raise serializers.ValidationError("A colour like #4263eb.")
        return value


class ProjectTimelineSerializer(serializers.Serializer):
    started_on = serializers.DateField()
    deadline = serializers.DateField(allow_null=True)
    closed_on = serializers.DateField(allow_null=True)
    closed_percent = serializers.IntegerField(allow_null=True)
    closed_by = serializers.CharField()
    signed_at = serializers.DateTimeField(allow_null=True)
    signed_by = serializers.CharField()
    sealed = serializers.BooleanField()
    can_close = serializers.BooleanField(help_text="Close, reopen, sign and archive: PI, staff")
    can_unseal = serializers.BooleanField(help_text="Staff only")


class OrganizerProjectSerializer(serializers.ModelSerializer):
    group_name = serializers.CharField(source="group.name", read_only=True)
    experiment_count = serializers.IntegerField(read_only=True, default=0)
    color = serializers.SerializerMethodField()
    goal = serializers.SerializerMethodField()
    deadline = serializers.SerializerMethodField()
    weights = serializers.SerializerMethodField()
    progress = serializers.SerializerMethodField()
    members = serializers.SerializerMethodField()
    my_access = serializers.SerializerMethodField()
    timeline = serializers.SerializerMethodField()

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
            "color",
            "goal",
            "deadline",
            "weights",
            "experiment_count",
            "progress",
            "members",
            "my_access",
            "timeline",
            "created_at",
        ]

    def _profile(self, obj) -> ProjectProfile:
        return ProjectProfile.for_project(obj)

    def get_color(self, obj) -> str:
        return self._profile(obj).color

    def get_goal(self, obj) -> str:
        return self._profile(obj).goal

    @extend_schema_field(serializers.DateField(allow_null=True))
    def get_deadline(self, obj):
        return self._profile(obj).deadline

    @extend_schema_field(serializers.DictField(child=serializers.FloatField()))
    def get_weights(self, obj) -> dict:
        return self._profile(obj).effective_weights()

    @extend_schema_field(ProjectProgressSerializer)
    def get_progress(self, obj) -> dict:
        from .services import summary

        return summary(obj)

    @extend_schema_field(ProjectMemberSerializer(many=True))
    def get_members(self, obj) -> list:
        ms = obj.members.select_related("user", "supervisor", "project")
        return ProjectMemberSerializer(ms, many=True, context=self.context).data

    @extend_schema_field(ProjectTimelineSerializer)
    def get_timeline(self, obj) -> dict:
        from apps.orgs.permissions import is_pi

        pr = self._profile(obj)
        user = self.context["request"].user
        return {
            "started_on": obj.created_at.date(),
            "deadline": pr.deadline,
            "closed_on": pr.closed_on,
            "closed_percent": pr.closed_percent,
            "closed_by": pr.closed_by.display_name if pr.closed_by else "",
            "signed_at": pr.signed_at,
            "signed_by": pr.signed_by.display_name if pr.signed_by else "",
            "sealed": pr.is_sealed,
            "can_close": not pr.is_sealed and is_pi(user, obj.group),
            "can_unseal": pr.is_sealed and user.is_staff,
        }

    @extend_schema_field(serializers.ChoiceField(choices=["manage", "write", "read"]))
    def get_my_access(self, obj) -> str:
        from apps.eln.permissions import can_manage_project, can_work_on_project

        user = self.context["request"].user
        if can_manage_project(user, obj):
            return "manage"
        if can_work_on_project(user, obj):
            return "write"
        return "read"


# --- ideas board ------------------------------------------------------------------------------
DOI_RE = r"^10\.\d{4,9}/\S+$"


class CharRequestSerializer(serializers.ModelSerializer):
    assignee_name = serializers.CharField(
        source="assignee.display_name", read_only=True, default=""
    )
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default="")
    attachment_name = serializers.CharField(source="attachment.name", read_only=True, default="")
    project_name = serializers.CharField(source="project.name", read_only=True)

    class Meta:
        model = CharacterisationRequest
        fields = [
            "id",
            "project",
            "project_name",
            "experiment",
            "experiment_code",
            "project_compound",
            "smiles",
            "label",
            "technique",
            "assignee",
            "assignee_name",
            "status",
            "attachment",
            "attachment_name",
            "closed_at",
            "notes",
            "created_at",
        ]
        read_only_fields = fields


class TaskSerializer(serializers.ModelSerializer):
    project_name = serializers.CharField(source="project.name", read_only=True)
    assignee_name = serializers.CharField(source="assignee.display_name", read_only=True)
    kind_name = serializers.CharField(source="kind.name", read_only=True, default="")
    estimated_hours = serializers.FloatField(read_only=True)
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default="")
    experiment_status = serializers.CharField(
        source="experiment.status", read_only=True, default=""
    )
    compute_status = serializers.CharField(source="compute_job.status", read_only=True, default="")
    char_request_detail = CharRequestSerializer(source="char_request", read_only=True)
    idea_title = serializers.CharField(source="idea.title", read_only=True, default="")
    campaign_title = serializers.CharField(source="campaign.title", read_only=True, default="")
    campaign_status = serializers.CharField(source="campaign.status", read_only=True, default="")
    opens = serializers.SerializerMethodField(
        help_text="What a task of this kind opens: experiment, campaign, calculation or ''"
    )
    open_linked = serializers.BooleanField(
        write_only=True,
        required=False,
        default=True,
        help_text="On creation: open the experiment, campaign or calculation of its kind",
    )
    smiles = serializers.CharField(
        write_only=True,
        required=False,
        allow_blank=True,
        default="",
        help_text="On creation: the target structure (product of the experiment, molecule of "
        "the calculation)",
    )

    class Meta:
        model = Task
        fields = [
            "id",
            "project",
            "project_name",
            "title",
            "assignee",
            "assignee_name",
            "assigned_by",
            "kind",
            "kind_name",
            "hours",
            "estimated_hours",
            "due",
            "priority",
            "must_today",
            "idea",
            "idea_title",
            "experiment",
            "experiment_code",
            "experiment_status",
            "compute_job",
            "compute_status",
            "compute_draft",
            "char_request",
            "char_request_detail",
            "campaign",
            "campaign_title",
            "campaign_status",
            "opens",
            "open_linked",
            "smiles",
            "status",
            "done_at",
            "depends_on",
            "notes",
            "created_at",
        ]
        read_only_fields = [
            "assigned_by",
            "idea",
            "compute_job",
            "compute_draft",
            "campaign",
            "char_request",
            "status",
            "done_at",
            "must_today",
            "created_at",
        ]
        extra_kwargs = {
            "assignee": {"required": False, "allow_null": True},
            "depends_on": {"required": False},
        }

    def validate_assignee(self, v):
        if v is None and self.instance is not None:
            raise serializers.ValidationError("A task is always for someone.")
        return v  # on creation, empty: for whoever adds it

    def validate_priority(self, v):
        if v not in (1, 2, 3):
            raise serializers.ValidationError("1 (high), 2 (medium) or 3 (low).")
        return v

    def get_opens(self, obj) -> str:
        from .kinds import linked_to

        return linked_to(obj.kind)

    def validate_smiles(self, v):
        v = (v or "").strip()
        if v:
            from rdkit import Chem

            mol = Chem.MolFromSmiles(v)
            if mol is None or mol.GetNumAtoms() == 0:
                raise serializers.ValidationError("Cannot read this SMILES.")
        return v

    def validate_hours(self, v):
        if v is not None and not 0 < v <= 24 * 14:
            raise serializers.ValidationError("Between 0 and 336 hours.")
        return v

    def validate(self, attrs):
        project = attrs.get("project", getattr(self.instance, "project", None))
        if self.instance and "project" in attrs and attrs["project"] != self.instance.project:
            raise serializers.ValidationError({"project": "Tasks do not move between projects."})
        for d in attrs.get("depends_on", []):
            if d.project_id != project.pk:
                raise serializers.ValidationError({"depends_on": "Only tasks of this project."})
            if self.instance and d.pk == self.instance.pk:
                raise serializers.ValidationError({"depends_on": "A task cannot wait for itself."})
        exp = attrs.get("experiment")
        if exp is not None and exp.project_id != project.pk:
            raise serializers.ValidationError({"experiment": "Not an experiment of this project."})
        kind = attrs.get("kind")
        if kind is not None and kind.group_id not in (None, project.group_id):
            raise serializers.ValidationError({"kind": "A kind of another group."})
        return attrs


class IdeaCommentSerializer(serializers.ModelSerializer):
    author_name = serializers.CharField(source="author.display_name", read_only=True)

    class Meta:
        model = IdeaComment
        fields = ["id", "idea", "author", "author_name", "text", "created_at"]
        read_only_fields = ["idea", "author", "created_at"]


class IdeaSerializer(serializers.ModelSerializer):
    project_name = serializers.CharField(source="project.name", read_only=True)
    author_name = serializers.CharField(source="author.display_name", read_only=True)
    assignee_name = serializers.CharField(
        source="assignee.display_name", read_only=True, default=""
    )
    worker_name = serializers.CharField(source="worker.display_name", read_only=True)
    decided_by_name = serializers.CharField(
        source="decided_by.display_name", read_only=True, default=""
    )
    recipient_names = serializers.SerializerMethodField()
    dois = serializers.ListField(child=serializers.CharField(), required=False)
    comment_count = serializers.IntegerField(read_only=True, default=0)
    allowed_moves = serializers.SerializerMethodField()
    can_edit = serializers.SerializerMethodField()
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default="")
    tasks = serializers.SerializerMethodField()

    class Meta:
        model = Idea
        fields = [
            "id",
            "project",
            "project_name",
            "author",
            "author_name",
            "recipients",
            "recipient_names",
            "assignee",
            "assignee_name",
            "worker_name",
            "kind",
            "title",
            "text",
            "smiles",
            "molfile",
            "reaction_smiles",
            "dois",
            "priority",
            "due",
            "status",
            "status_reason",
            "outcome",
            "decided_by_name",
            "decided_at",
            "template",
            "compute_kind",
            "technique",
            "experiment",
            "experiment_code",
            "safety",
            "tasks",
            "comment_count",
            "allowed_moves",
            "can_edit",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "author",
            "status",
            "status_reason",
            "outcome",
            "decided_at",
            "safety",
            "created_at",
            "updated_at",
        ]
        extra_kwargs = {"recipients": {"required": False}}

    @extend_schema_field(TaskSerializer(many=True))
    def get_tasks(self, obj) -> list:
        """What the accepted idea became (see TaskSerializer)."""
        rows = obj.tasks.select_related(
            "project",
            "assignee",
            "kind",
            "experiment",
            "compute_job",
            "char_request__assignee",
            "char_request__experiment",
            "char_request__attachment",
            "char_request__project",
            "idea",
        )
        return TaskSerializer(rows, many=True, context=self.context).data

    def validate_experiment(self, exp):
        from apps.eln.permissions import can_read_experiment

        if exp is not None and not can_read_experiment(self.context["request"].user, exp):
            raise serializers.ValidationError("You cannot read this experiment.")
        return exp

    def get_recipient_names(self, obj) -> list[str]:
        return [u.display_name for u in obj.recipients.all()]

    @extend_schema_field(serializers.ListField(child=serializers.CharField()))
    def get_allowed_moves(self, obj) -> list[str]:
        from .access import allowed_moves

        return allowed_moves(self.context["request"].user, obj)

    def get_can_edit(self, obj) -> bool:
        from .access import can_edit

        return can_edit(self.context["request"].user, obj)

    def validate_priority(self, v):
        if v is not None and v not in (1, 2, 3):
            raise serializers.ValidationError("1 (high), 2 (medium) or 3 (low).")
        return v

    def validate_dois(self, value):
        import re

        if not isinstance(value, list) or len(value) > 30:
            raise serializers.ValidationError("A list of up to 30 DOIs.")
        out = []
        for d in value:
            d = re.sub(r"^(https?://(dx\.)?doi\.org/|doi:\s*)", "", str(d).strip(), flags=re.I)
            if not re.match(DOI_RE, d):
                raise serializers.ValidationError(f"Not a DOI: {d[:60]}")
            if d not in out:
                out.append(d)
        return out

    def validate_project(self, project):
        from apps.eln.permissions import can_read_project

        if self.instance and project != self.instance.project:
            raise serializers.ValidationError("Ideas do not move between projects.")
        # the ideas board is open: everyone who sees the project may propose
        if not can_read_project(self.context["request"].user, project):
            raise serializers.ValidationError("You cannot see this project.")
        from apps.eln.permissions import is_sealed

        if is_sealed(project):
            raise serializers.ValidationError("This project is signed and archived.")
        return project

    def validate(self, attrs):
        molfile = attrs.get("molfile")
        if molfile and not attrs.get("smiles"):
            from apps.chemistry.rdkit_utils import analyse

            try:
                attrs["smiles"] = analyse(molfile).smiles
            except Exception as e:  # noqa: BLE001 - any parse problem is the user's input
                raise serializers.ValidationError({"molfile": "Cannot read this structure."}) from e
        return attrs


class IdeaMoveSerializer(serializers.Serializer):
    to = serializers.ChoiceField(choices=IdeaStatus.choices)
    reason = serializers.CharField(required=False, allow_blank=True, default="")
    outcome = serializers.CharField(required=False, allow_blank=True, default="")
    assignee = serializers.UUIDField(required=False, allow_null=True)


class ProjectPersonSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    name = serializers.CharField()
    role = serializers.ChoiceField(choices=Role.choices)
    member = serializers.BooleanField(help_text="Assigned to the project")
    can_assign = serializers.BooleanField(help_text="You may give them work in this project")


class ActivityKindSerializer(serializers.ModelSerializer):
    personal = serializers.SerializerMethodField()

    class Meta:
        model = ActivityKind
        fields = [
            "id",
            "group",
            "name",
            "default_hours",
            "keywords",
            "is_passive",
            "active_minutes",
            "position",
            "personal",
        ]
        read_only_fields = ["group"]

    def get_personal(self, obj) -> bool:
        return obj.user_id is not None

    def validate_default_hours(self, v):
        if not 0 < v <= 24:
            raise serializers.ValidationError("Between 0 and 24 hours.")
        return round(v * 4) / 4 or 0.25  # quarter hours, as in Lab Organizer


class WorkProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = WorkProfile
        fields = ["day_hours", "start_time"]

    def validate_day_hours(self, v):
        if not 1 <= v <= 16:
            raise serializers.ValidationError("Between 1 and 16 hours.")
        return v


class FixedBlockSerializer(serializers.ModelSerializer):
    mine = serializers.SerializerMethodField()

    class Meta:
        model = FixedBlock
        fields = ["id", "group", "title", "kind", "date", "start", "end", "weekly", "mine"]

    def get_mine(self, obj) -> bool:
        return obj.user_id == self.context["request"].user.pk

    def validate(self, attrs):
        start = attrs.get("start", getattr(self.instance, "start", None))
        end = attrs.get("end", getattr(self.instance, "end", None))
        if start and end and end <= start:
            raise serializers.ValidationError({"end": "Ends after it starts."})
        return attrs


class PlanItemSerializer(serializers.Serializer):
    task = TaskSerializer()
    start = serializers.IntegerField(help_text="Minutes from midnight")
    end = serializers.IntegerField()
    run_end = serializers.IntegerField()
    pinned = serializers.BooleanField()
    overnight = serializers.BooleanField()
    done = serializers.BooleanField()


class PlanBlockSerializer(serializers.Serializer):
    title = serializers.CharField()
    kind = serializers.CharField()
    start = serializers.IntegerField()
    end = serializers.IntegerField()


class DayPlanSerializer(serializers.Serializer):
    date = serializers.DateField()
    day_start = serializers.IntegerField()
    day_end = serializers.IntegerField()
    items = PlanItemSerializer(many=True)
    blocks = PlanBlockSerializer(many=True)
    unplaced = TaskSerializer(many=True, help_text="Chosen, but no slot was left")
    waiting = TaskSerializer(many=True, help_text="Waiting for another task")
    others = TaskSerializer(many=True, help_text="Open tasks not in today's plan")
    excluded = serializers.ListField(child=serializers.UUIDField())
    planned_hours = serializers.FloatField()
    made_at = serializers.DateTimeField()


class ReagentSerializer(serializers.Serializer):
    component = serializers.UUIDField()
    name = serializers.CharField()
    role = serializers.CharField()
    status = serializers.ChoiceField(choices=["ok", "missing", "unknown"])
    detail = serializers.CharField()


class JournalProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = JournalProfile
        fields = [
            "id",
            "key",
            "name",
            "publisher",
            "group",
            "rules",
            "source_url",
            "checked_on",
            "notes",
        ]
        read_only_fields = ["group"]


class CompoundCheckSerializer(serializers.Serializer):
    missing = serializers.ListField(child=serializers.CharField())
    missing_labels = serializers.ListField(child=serializers.CharField())
    problems = serializers.ListField(child=serializers.CharField())
    warnings = serializers.ListField(child=serializers.CharField())
    ok = serializers.BooleanField()
    ready_percent = serializers.IntegerField()
    hrms_ppm = serializers.FloatField(required=False)
    hrms_delta_mz = serializers.FloatField(required=False)
    ea_dev = serializers.DictField(child=serializers.FloatField(), required=False)


class ProjectCompoundSerializer(serializers.ModelSerializer):
    smiles = serializers.CharField(source="compound.smiles", read_only=True)
    formula = serializers.CharField(source="compound.formula", read_only=True)
    compound_name = serializers.CharField(source="compound.name", read_only=True)
    display_name = serializers.CharField(read_only=True)
    experiment_codes = serializers.SerializerMethodField()
    procedure_label = serializers.CharField(source="procedure.label", read_only=True, default="")
    check = serializers.SerializerMethodField()
    open_requests = serializers.SerializerMethodField()
    scope_set_names = serializers.SerializerMethodField()
    best = serializers.SerializerMethodField(
        help_text="From the product row used for the data: yield, ee, experiment"
    )

    class Meta:
        model = ProjectCompound
        fields = [
            "id",
            "project",
            "compound",
            "compound_name",
            "display_name",
            "smiles",
            "formula",
            "number",
            "sort_key",
            "role",
            "name",
            "is_new",
            "enantioenriched",
            "reference",
            "experiments",
            "experiment_codes",
            "primary",
            "procedure",
            "procedure_label",
            "notes",
            "scope_sets",
            "scope_set_names",
            "best",
            "check",
            "open_requests",
        ]
        read_only_fields = ["project", "compound", "experiments", "sort_key"]
        extra_kwargs = {"scope_sets": {"required": False}}

    def get_scope_set_names(self, obj) -> list[str]:
        return [s.name for s in obj.scope_sets.all()]

    @extend_schema_field(
        inline_serializer(
            "CompoundBest",
            {
                "yield_percent": serializers.FloatField(allow_null=True),
                "ee": serializers.CharField(),
                "experiment": serializers.CharField(allow_null=True),
                "experiment_code": serializers.CharField(),
            },
        )
    )
    def get_best(self, obj) -> dict:
        row = obj.best_component()
        c = (row.characterization if row else None) or {}
        return {
            "yield_percent": row.yield_percent if row else None,
            "ee": str(c.get("hplc_ee") or ""),
            "experiment": str(row.experiment_id) if row else None,
            "experiment_code": row.experiment.code if row else "",
        }

    def get_experiment_codes(self, obj) -> list[str]:
        return sorted({c.experiment.code for c in obj.components.all()})

    @extend_schema_field(CompoundCheckSerializer)
    def get_check(self, obj) -> dict:
        from .compounds import check, rules_for

        return check(obj, self.context.get("rules") or rules_for(obj.project)[0])

    def get_open_requests(self, obj) -> list[str]:
        return [
            r.technique
            for r in obj.char_requests.all()
            if r.status in ("open", "in_progress", "file_received")
        ]

    def validate(self, attrs):
        inst = self.instance
        if (
            inst
            and attrs.get("primary")
            and not inst.components.filter(pk=attrs["primary"].pk).exists()
        ):
            raise serializers.ValidationError({"primary": "Not a product row of this compound."})
        proc = attrs.get("procedure")
        if inst and proc is not None and proc.project_id != inst.project_id:
            raise serializers.ValidationError({"procedure": "A procedure of another project."})
        project = inst.project if inst else attrs.get("project")
        for ss in attrs.get("scope_sets") or []:
            if project is not None and ss.project_id != project.pk:
                raise serializers.ValidationError({"scope_sets": "A scope of another project."})
        return attrs


class ProjectCompoundCreateSerializer(serializers.Serializer):
    """A compound added by hand (drawn or typed), not from an experiment."""

    project = serializers.PrimaryKeyRelatedField(queryset=Project.objects.all())
    smiles = serializers.CharField(required=False, allow_blank=True, default="")
    molfile = serializers.CharField(required=False, allow_blank=True, default="")
    name = serializers.CharField(required=False, allow_blank=True, default="", max_length=255)
    number = serializers.CharField(
        required=False, allow_blank=True, default="", max_length=20, help_text="Empty: the next"
    )
    role = serializers.ChoiceField(choices=CompoundRole.choices, default="target")
    is_new = serializers.BooleanField(default=True)
    scope_sets = serializers.PrimaryKeyRelatedField(
        queryset=ScopeSet.objects.all(), many=True, required=False
    )

    def validate(self, attrs):
        if not (attrs["smiles"].strip() or attrs["molfile"].strip()):
            raise serializers.ValidationError("Draw the structure or give its SMILES.")
        for ss in attrs.get("scope_sets") or []:
            if ss.project_id != attrs["project"].pk:
                raise serializers.ValidationError({"scope_sets": "A scope of another project."})
        return attrs


class ScopeSetSerializer(serializers.ModelSerializer):
    compound_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = ScopeSet
        fields = ["id", "project", "name", "description", "position", "compound_count"]


class GeneralProcedureSerializer(serializers.ModelSerializer):
    experiment_code = serializers.CharField(source="experiment.code", read_only=True)

    class Meta:
        model = GeneralProcedure
        fields = ["id", "project", "label", "title", "experiment", "experiment_code", "text"]

    def validate(self, attrs):
        project = attrs.get("project", getattr(self.instance, "project", None))
        exp = attrs.get("experiment", getattr(self.instance, "experiment", None))
        if exp and project and exp.project_id != project.pk:
            raise serializers.ValidationError({"experiment": "Not an experiment of this project."})
        return attrs


class CharRequestCreateSerializer(serializers.Serializer):
    project_compound = serializers.PrimaryKeyRelatedField(queryset=ProjectCompound.objects.all())
    techniques = serializers.ListField(child=serializers.CharField(max_length=40), min_length=1)
    assignee = serializers.UUIDField(required=False, allow_null=True)
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class SiDataSerializer(serializers.Serializer):
    """The data of the Supporting Information, compiled into a document by the frontend."""

    project = serializers.CharField()
    manuscript_title = serializers.CharField()
    journal = serializers.CharField()
    general = serializers.DictField()
    procedures = serializers.ListField(child=serializers.DictField())
    compounds = serializers.ListField(child=serializers.DictField())
    missing = serializers.ListField(child=serializers.DictField())


# --- §7 ----------------------------------------------------------------------------------------
class RouteNodeSerializer(serializers.ModelSerializer):
    best_yield = serializers.SerializerMethodField()
    experiment_codes = serializers.SerializerMethodField()

    class Meta:
        model = RouteNode
        fields = [
            "id",
            "project",
            "parent",
            "label",
            "smiles",
            "molfile",
            "status",
            "experiments",
            "experiment_codes",
            "best_yield",
            "notes",
            "position",
        ]
        extra_kwargs = {"experiments": {"required": False}}

    def get_best_yield(self, obj) -> float | None:
        return obj.best_yield()

    def get_experiment_codes(self, obj) -> list[str]:
        return [e.code for e in obj.experiments.all()]

    def validate(self, attrs):
        project = attrs.get("project", getattr(self.instance, "project", None))
        parent = attrs.get("parent")
        if parent is not None:
            if parent.project_id != project.pk:
                raise serializers.ValidationError({"parent": "A step of another project."})
            node = parent
            while node is not None:
                if self.instance and node.pk == self.instance.pk:
                    raise serializers.ValidationError(
                        {"parent": "A step cannot be its own precursor."}
                    )
                node = node.parent
        for e in attrs.get("experiments", []):
            if e.project_id != project.pk:
                raise serializers.ValidationError(
                    {"experiments": f"{e.code} is not in this project."}
                )
        if attrs.get("molfile") and not attrs.get("smiles"):
            from apps.chemistry.rdkit_utils import analyse

            try:
                attrs["smiles"] = analyse(attrs["molfile"]).smiles
            except Exception as e:  # noqa: BLE001
                raise serializers.ValidationError({"molfile": "Cannot read this structure."}) from e
        return attrs


class ScopeEntrySerializer(serializers.ModelSerializer):
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default="")
    compound_number = serializers.CharField(
        source="project_compound.number", read_only=True, default=""
    )
    task_status = serializers.CharField(source="task.status", read_only=True, default="")

    class Meta:
        model = ScopeEntry
        fields = [
            "id",
            "project",
            "label",
            "substrate_smiles",
            "product_smiles",
            "project_compound",
            "compound_number",
            "experiment",
            "experiment_code",
            "yield_percent",
            "ee",
            "dr",
            "status",
            "task",
            "task_status",
            "idea",
            "position",
        ]
        read_only_fields = ["task", "idea"]

    def validate(self, attrs):
        project = attrs.get("project", getattr(self.instance, "project", None))
        for key in ("experiment", "project_compound"):
            v = attrs.get(key)
            if v is not None and v.project_id != project.pk:
                raise serializers.ValidationError({key: "Not in this project."})
        for key, lo, hi in (("yield_percent", 0, 100), ("ee", -100, 100)):
            v = attrs.get(key)
            if v is not None and not lo <= v <= hi:
                raise serializers.ValidationError({key: f"Between {lo} and {hi}."})
        return attrs


class DoiLookupSerializer(serializers.Serializer):
    doi = serializers.CharField()
    title = serializers.CharField()
    authors = serializers.CharField()
    journal = serializers.CharField()
    year = serializers.IntegerField(allow_null=True)
    url = serializers.CharField()


class PaperSerializer(serializers.ModelSerializer):
    ref = serializers.CharField(
        write_only=True,
        required=False,
        allow_blank=True,
        help_text="A DOI or a link to the paper: the rest is filled in from it",
    )

    class Meta:
        model = Paper
        fields = [
            "id",
            "project",
            "idea",
            "ref",
            "doi",
            "title",
            "authors",
            "journal",
            "year",
            "url",
            "status",
            "important",
            "notes",
            "created_at",
        ]

    def validate_ref(self, v):
        from .doi import split_reference

        if not (v or "").strip():
            return ""
        try:
            return split_reference(v)
        except ValueError as e:
            raise serializers.ValidationError(str(e)) from e

    def validate_doi(self, v):
        import re

        v = re.sub(r"^(https?://(dx\.)?doi\.org/|doi:\s*)", "", (v or "").strip(), flags=re.I)
        if v and not re.match(DOI_RE, v):
            raise serializers.ValidationError("Not a DOI.")
        return v

    def validate(self, attrs):
        ref = attrs.pop("ref", "")
        if ref:
            attrs["doi"], attrs["url"] = ref
        if not (attrs.get("doi") or attrs.get("url") or attrs.get("title") or self.instance):
            raise serializers.ValidationError({"ref": "Paste a DOI or a link to the paper."})
        project = attrs.get("project") or getattr(self.instance, "project", None)
        if ref and attrs["doi"] and project is not None:
            same = Paper.objects.filter(project=project, doi__iexact=attrs["doi"])
            if self.instance:
                same = same.exclude(pk=self.instance.pk)
            if same.exists():
                raise serializers.ValidationError({"ref": "This paper is already in the list."})
        return attrs


class MilestoneSerializer(serializers.ModelSerializer):
    si_ready_percent = serializers.SerializerMethodField()

    class Meta:
        model = Milestone
        fields = [
            "id",
            "project",
            "title",
            "due",
            "done_at",
            "weight",
            "is_manuscript",
            "si_ready_percent",
        ]

    def get_si_ready_percent(self, obj) -> int | None:
        if not obj.is_manuscript:
            return None
        from .compounds import checklist

        return checklist(obj.project)["ready_percent"]


class CollaboratorSerializer(serializers.ModelSerializer):
    class Meta:
        model = Collaborator
        fields = [
            "id",
            "group",
            "name",
            "affiliation",
            "role",
            "email",
            "status",
            "last_contact",
            "notes",
        ]


class ExternalSampleSerializer(serializers.ModelSerializer):
    collaborator_name = serializers.CharField(
        source="collaborator.name", read_only=True, default=""
    )
    compound_number = serializers.CharField(
        source="project_compound.number", read_only=True, default=""
    )

    class Meta:
        model = ExternalSample
        fields = [
            "id",
            "project",
            "project_compound",
            "compound_number",
            "collaborator",
            "collaborator_name",
            "what",
            "purpose",
            "sent_on",
            "remind_on",
            "status",
            "result",
        ]

    def validate(self, attrs):
        project = attrs.get("project", getattr(self.instance, "project", None))
        c = attrs.get("collaborator")
        if c is not None and c.group_id != project.group_id:
            raise serializers.ValidationError({"collaborator": "A collaborator of another group."})
        pc = attrs.get("project_compound")
        if pc is not None and pc.project_id != project.pk:
            raise serializers.ValidationError({"project_compound": "Not in this project."})
        return attrs


class ApprovalSerializer(serializers.ModelSerializer):
    approved_by_name = serializers.CharField(source="approved_by.display_name", read_only=True)

    class Meta:
        model = ProcedureApproval
        fields = ["id", "experiment", "approved_by", "approved_by_name", "note", "created_at"]
        read_only_fields = ["approved_by", "created_at"]


class TrainingItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = TrainingItem
        fields = ["id", "group", "title", "kind", "description", "link", "position", "required_for"]


class TrainingStatusSerializer(serializers.Serializer):
    item = TrainingItemSerializer()
    done_on = serializers.DateField(allow_null=True)
    signed_off_by = serializers.CharField(allow_blank=True)


class SnapshotSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProgressSnapshot
        fields = ["date", "percent"]


class ScreenSummarySerializer(serializers.Serializer):
    id = serializers.UUIDField()
    title = serializers.CharField()
    status = serializers.CharField()
    runs = serializers.IntegerField()
    done = serializers.IntegerField()
    response = serializers.CharField()
    best = serializers.FloatField(allow_null=True)
    best_factors = serializers.DictField()


class ReportSerializer(serializers.Serializer):
    week = serializers.DateField()
    markdown = serializers.CharField()


class SubmissionDocumentSerializer(serializers.ModelSerializer):
    uploaded_by_name = serializers.CharField(
        source="uploaded_by.display_name", read_only=True, default=""
    )

    class Meta:
        model = SubmissionDocument
        fields = [
            "id",
            "round",
            "kind",
            "file",
            "name",
            "size",
            "uploaded_by_name",
            "created_at",
        ]
        read_only_fields = ["name", "size"]
        extra_kwargs = {"file": {"write_only": True}}


class SubmissionRoundSerializer(serializers.ModelSerializer):
    title = serializers.SerializerMethodField()
    documents = SubmissionDocumentSerializer(many=True, read_only=True)

    class Meta:
        model = SubmissionRound
        fields = [
            "id",
            "project",
            "number",
            "title",
            "journal",
            "submitted_on",
            "decision",
            "notes",
            "documents",
        ]
        read_only_fields = ["number"]
        validators = []  # the number is given by the view: the next free one

    ORDINALS = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth"]

    def get_title(self, obj) -> str:
        if obj.number == 0:
            return "Submission"
        n = obj.number
        word = self.ORDINALS[n - 1] if n <= len(self.ORDINALS) else f"{n}th"
        return f"{word} round of revision"
