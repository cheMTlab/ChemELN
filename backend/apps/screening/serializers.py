from rest_framework import serializers

from apps.orgs.permissions import contributor_group_ids

from .design import GENERATORS
from .models import Campaign, Response, Run, Variable


class VariableSerializer(serializers.ModelSerializer):
    class Meta:
        model = Variable
        fields = [
            "id",
            "campaign",
            "name",
            "kind",
            "unit",
            "low",
            "high",
            "levels",
            "level_info",
            "position",
            "target",
        ]

    def validate_level_info(self, value):
        from .materials import clean_level_info

        return clean_level_info(value)

    def validate(self, attrs):
        kind = attrs.get("kind", getattr(self.instance, "kind", None))
        low = attrs.get("low", getattr(self.instance, "low", None))
        high = attrs.get("high", getattr(self.instance, "high", None))
        levels = attrs.get("levels", getattr(self.instance, "levels", []))
        if kind == "continuous":
            if low is None or high is None or low >= high:
                raise serializers.ValidationError("Continuous variables need low < high.")
        elif not levels:
            raise serializers.ValidationError("Give at least one level.")
        elif kind == "discrete":
            try:
                [float(x["value"] if isinstance(x, dict) else x) for x in levels]
            except (TypeError, ValueError) as e:
                raise serializers.ValidationError("Discrete levels must be numbers.") from e
        return attrs


class ResponseSerializer(serializers.ModelSerializer):
    class Meta:
        model = Response
        fields = ["id", "campaign", "name", "unit", "goal", "target", "weight", "position"]

    def validate_weight(self, value):
        if value < 0:
            raise serializers.ValidationError("The weight cannot be negative.")
        return value

    def validate(self, attrs):
        goal = attrs.get("goal", getattr(self.instance, "goal", None))
        target = attrs.get("target", getattr(self.instance, "target", None))
        if goal == "target" and target is None:
            raise serializers.ValidationError({"target": "Give the target value to hit."})
        return attrs


class RunSerializer(serializers.ModelSerializer):
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default="")

    class Meta:
        model = Run
        fields = [
            "id",
            "campaign",
            "index",
            "label",
            "plate",
            "well",
            "factors",
            "results",
            "status",
            "failure_reason",
            "source",
            "experiment",
            "experiment_code",
            "lots",
            "notes",
            "performed_at",
        ]
        extra_kwargs = {"index": {"required": False}}
        # the unique (campaign, index) check would make index required: the view numbers new
        # runs itself, and validate() refuses a number already taken
        validators = []

    def validate(self, attrs):
        campaign = attrs.get("campaign", getattr(self.instance, "campaign", None))
        index = attrs.get("index")
        if index is not None and campaign is not None:
            taken = Run.objects.filter(campaign=campaign, index=index)
            if self.instance is not None:
                taken = taken.exclude(pk=self.instance.pk)
            if taken.exists():
                raise serializers.ValidationError({"index": f"Run {index} already exists."})
        return attrs


class CampaignSerializer(serializers.ModelSerializer):
    group_name = serializers.CharField(source="group.name", read_only=True)
    project_name = serializers.CharField(source="project.name", read_only=True, default=None)
    owner_name = serializers.CharField(source="owner.display_name", read_only=True)
    variables = VariableSerializer(many=True, read_only=True)
    responses = ResponseSerializer(many=True, read_only=True)
    run_count = serializers.IntegerField(read_only=True, default=None)
    done_count = serializers.IntegerField(read_only=True, default=None)
    source_code = serializers.CharField(source="source_experiment.code", read_only=True, default="")
    source_title = serializers.CharField(
        source="source_experiment.title", read_only=True, default=""
    )
    # the reaction to show: the campaign's own, else the one of the lab-book entry it screens
    reaction_display = serializers.SerializerMethodField()

    class Meta:
        model = Campaign
        fields = [
            "id",
            "group",
            "group_name",
            "project",
            "project_name",
            "exploratory",
            "notebook",
            "source_experiment",
            "source_code",
            "source_title",
            "reaction_display",
            "owner",
            "owner_name",
            "title",
            "objective",
            "reaction_smiles",
            "reaction_rxn",
            "equipment",
            "plate_format",
            "status",
            "notes",
            "variables",
            "responses",
            "run_count",
            "done_count",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["owner"]
        # A quick test needs nothing: no title (a default is given), no group (the user's
        # first group), no lab-book reaction (the campaign may carry its own, or none yet).
        extra_kwargs = {
            "group": {"required": False},
            "title": {"required": False, "allow_blank": True},
        }

    def _user(self):
        return self.context["request"].user

    def validate_group(self, group):
        user = self._user()
        if not user.is_staff and group.id not in contributor_group_ids(user):
            raise serializers.ValidationError("You are not a member of this group.")
        return group

    def get_reaction_display(self, obj) -> str:
        if obj.reaction_smiles:
            return obj.reaction_smiles
        return obj.source_experiment.reaction_smiles if obj.source_experiment_id else ""

    def validate_source_experiment(self, exp):
        """A screen is always of a reaction in a lab book: any entry the user can read."""
        if exp is None:
            return exp
        from apps.eln.permissions import can_read_experiment

        ok = can_read_experiment(self.context["request"].user, exp)
        if not ok:
            raise serializers.ValidationError("You cannot read this lab-book entry.")
        return exp

    def validate_title(self, value):
        return (value or "").strip()

    def _default_group(self, attrs):
        """The group of the screened lab-book entry (when the user may write in it), else the
        user's first group; staff without a group: the first research group."""
        from apps.orgs.models import CONTRIBUTORS, Membership, ResearchGroup

        user = self._user()
        source = attrs.get("source_experiment")
        mine = contributor_group_ids(user)
        if source is not None and (user.is_staff or source.group_id in mine):
            return source.group
        m = (
            Membership.objects.filter(user=user, role__in=list(CONTRIBUTORS))
            .select_related("group")
            .order_by("created_at")
            .first()
        )
        if m is not None:
            return m.group
        if user.is_staff:
            return ResearchGroup.objects.order_by("created_at").first()
        return None

    def validate(self, attrs):
        if self.instance is None:
            if not attrs.get("group"):
                attrs["group"] = self._default_group(attrs)
                if attrs["group"] is None:
                    raise serializers.ValidationError(
                        {"group": "Create a research group first: a campaign belongs to one."}
                    )
            if not attrs.get("title"):
                source = attrs.get("source_experiment")
                attrs["title"] = f"Screening of {source.code}" if source else "Untitled screening"
        elif "title" in attrs and not attrs["title"]:
            raise serializers.ValidationError({"title": "The title cannot be empty."})
        group = attrs.get("group") or getattr(self.instance, "group", None)
        project = attrs.get("project")
        has_project = (
            project is not None
            if "project" in attrs
            else bool(self.instance and self.instance.project_id)
        )
        if attrs.get("exploratory") and has_project:
            raise serializers.ValidationError(
                {"exploratory": "An exploratory screening has no project: remove the project."}
            )
        if "project" in attrs and project is not None and "exploratory" not in attrs:
            attrs["exploratory"] = False
        if project is not None and (not self.instance or project != self.instance.project):
            from apps.eln.permissions import check_project_link

            if why := check_project_link(self._user(), project, group):
                raise serializers.ValidationError({"project": why})
        return attrs

    def validate_plate_format(self, value):
        from .design import PLATE_SHAPES

        if value not in PLATE_SHAPES:
            raise serializers.ValidationError(f"Choose one of {sorted(PLATE_SHAPES)}.")
        return value


class GenerateSerializer(serializers.Serializer):
    design = serializers.ChoiceField(choices=list(GENERATORS))
    n = serializers.IntegerField(required=False, default=12, min_value=1)
    levels = serializers.IntegerField(required=False, default=3, min_value=2, max_value=11)
    seed = serializers.IntegerField(required=False, allow_null=True, default=None)
    replace = serializers.BooleanField(required=False, default=False)
    randomize_order = serializers.BooleanField(required=False, default=True)
