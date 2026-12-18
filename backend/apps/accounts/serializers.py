import re

from django.contrib.auth.password_validation import validate_password
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from apps.orgs.models import Membership

from .models import Capability, User


class UserSummarySerializer(serializers.ModelSerializer):
    display_name = serializers.CharField(read_only=True)

    class Meta:
        model = User
        fields = ["id", "email", "display_name", "orcid"]


class MyMembershipSerializer(serializers.ModelSerializer):
    group_id = serializers.UUIDField(source="group.id", read_only=True)
    group_name = serializers.CharField(source="group.name", read_only=True)

    class Meta:
        model = Membership
        fields = ["id", "group_id", "group_name", "role"]


def effective_capabilities(user) -> list[str]:
    """Staff have every capability except root (the distributor), which must be given."""
    own = [c for c in (user.capabilities or []) if c in Capability.values]
    if user.is_staff:
        return [c.value for c in Capability if c != Capability.ROOT or c in own]
    return own


class MeSerializer(serializers.ModelSerializer):
    display_name = serializers.CharField(read_only=True)
    memberships = MyMembershipSerializer(many=True, read_only=True)
    capabilities = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            "id",
            "email",
            "first_name",
            "last_name",
            "display_name",
            "initials",
            "job_title",
            "phone",
            "orcid",
            "is_staff",
            "capabilities",
            "memberships",
            "email_notifications",
            "daily_digest",
            "preferences",
        ]
        read_only_fields = ["id", "email", "is_staff", "memberships"]

    def get_capabilities(self, user) -> list[str]:
        return effective_capabilities(user)

    def validate_preferences(self, value):
        if not isinstance(value, dict) or len(str(value)) > 20000:
            raise serializers.ValidationError("A small JSON object.")
        if "home_quick" in value:
            # Home's quick functions: up to 12 places, each a function id or empty
            quick = value["home_quick"]
            if not isinstance(quick, list) or len(quick) > 12:
                raise serializers.ValidationError("home_quick: a list of at most 12 functions.")
            if any(q is not None and (not isinstance(q, str) or len(q) > 80) for q in quick):
                raise serializers.ValidationError("home_quick: each place is a function or empty.")
        if "section_colors" in value:
            # each section's colour, chosen by the person: section id -> #rrggbb
            colors = value["section_colors"]
            if not isinstance(colors, dict) or len(colors) > 20:
                raise serializers.ValidationError("section_colors: a section -> colour map.")
            if not all(_section_colour(k, v) for k, v in colors.items()):
                raise serializers.ValidationError("section_colors: each colour like #0071e3.")
        if "palette" in value and value["palette"] not in PALETTES:
            # the palette chosen with the section colours: its chart series, status tones and map
            # scale colour the whole site (frontend components/sectionColors.ts)
            raise serializers.ValidationError("palette: one of " + ", ".join(PALETTES))
        if "chart_shapes" in value and not isinstance(value["chart_shapes"], bool):
            raise serializers.ValidationError("chart_shapes: true or false.")
        # merged into what is stored: one setting at a time, others kept
        return {**(getattr(self.instance, "preferences", None) or {}), **value}


PALETTES = (
    "default", "vivid", "soft", "earth", "ocean", "classic",
    "okabe-ito", "tol-bright", "tol-muted", "red-green", "blue-yellow", "contrast",
)  # fmt: skip


def _section_colour(section, colour) -> bool:
    """One entry of section_colors: a section id and a colour like #0071e3."""
    ok_section = isinstance(section, str) and len(section) <= 40
    return ok_section and isinstance(colour, str) and bool(re.fullmatch(r"#[0-9a-fA-F]{6}", colour))


class UserAdminSerializer(serializers.ModelSerializer):
    """Full user record for user managers. Passwords are write-only and optional (SSO users)."""

    display_name = serializers.CharField(read_only=True)
    memberships = MyMembershipSerializer(many=True, read_only=True)
    password = serializers.CharField(write_only=True, required=False, allow_blank=True)
    capabilities = serializers.ListField(
        child=serializers.ChoiceField(choices=Capability.choices), required=False
    )

    class Meta:
        model = User
        fields = [
            "id",
            "email",
            "first_name",
            "last_name",
            "display_name",
            "initials",
            "job_title",
            "phone",
            "orcid",
            "is_active",
            "is_staff",
            "capabilities",
            "memberships",
            "last_login",
            "date_joined",
            "password",
        ]
        read_only_fields = ["id", "last_login", "date_joined", "memberships"]

    def validate_password(self, value):
        if value:
            validate_password(value)
        return value

    def validate_capabilities(self, value):
        request = self.context["request"]
        had = Capability.ROOT in (getattr(self.instance, "capabilities", None) or [])
        if (Capability.ROOT in value) != had and not request.user.is_root:
            raise serializers.ValidationError("Only root can give or take the root capability.")
        return value

    def validate_is_staff(self, value):
        request = self.context["request"]
        if value != getattr(self.instance, "is_staff", False) and not request.user.is_staff:
            raise serializers.ValidationError(
                "Only instance administrators can grant admin rights."
            )
        return value

    def validate(self, attrs):
        request = self.context["request"]
        target = self.instance
        # a user manager who is not an administrator must not take over an administrator's
        # or the distributor's account (new password or email, then sign in as them)
        if (
            target
            and target != request.user
            and (target.is_staff or Capability.ROOT in (target.capabilities or []))
            and not request.user.is_staff
        ):
            raise PermissionDenied(
                "Only instance administrators can change an administrator's or root's account."
            )
        if self.instance and self.instance == request.user and attrs.get("is_active") is False:
            raise serializers.ValidationError({"is_active": "You cannot deactivate yourself."})
        return attrs

    def create(self, validated):
        password = validated.pop("password", "") or None
        user = User.objects.create_user(**validated, password=password)
        if password is None:
            user.set_unusable_password()  # SSO or "set password" email later
            user.save(update_fields=["password"])
        return user

    def update(self, instance, validated):
        password = validated.pop("password", "")
        user = super().update(instance, validated)
        if password:
            user.set_password(password)
            user.save(update_fields=["password"])
        return user
