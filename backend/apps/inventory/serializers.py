from decimal import Decimal

from rest_framework import serializers

from apps.chemistry.serializers import CompoundSummarySerializer
from apps.locations.models import Location
from apps.orgs.permissions import writable_group_ids

from .models import Container, ContainerEvent, StatusOption
from .units import Unit


class ContainerSerializer(serializers.ModelSerializer):
    compound_detail = CompoundSummarySerializer(source="compound", read_only=True)
    location_path = serializers.CharField(source="location.path", read_only=True, default="")
    group_name = serializers.CharField(source="group.name", read_only=True)
    owner_name = serializers.CharField(source="owner.display_name", read_only=True, default="")
    is_expired = serializers.BooleanField(read_only=True)
    fraction_remaining = serializers.FloatField(read_only=True)
    storage_warning = serializers.CharField(read_only=True)
    status_label = serializers.SerializerMethodField()
    status_color = serializers.SerializerMethodField()
    status_by_name = serializers.CharField(
        source="status_by.display_name", read_only=True, default=""
    )
    in_use_by_name = serializers.CharField(
        source="in_use_by.display_name", read_only=True, default=""
    )
    sds_links = serializers.SerializerMethodField()

    class Meta:
        model = Container
        fields = [
            "id",
            "barcode",
            "compound",
            "compound_detail",
            "group",
            "group_name",
            "owner",
            "owner_name",
            "location",
            "location_path",
            "status",
            "status_label",
            "status_color",
            "auto_status",
            "auto_note",
            "status_note",
            "status_by_name",
            "status_at",
            "in_use_by_name",
            "trashed_at",
            "trash_reason",
            "label_code",
            "sds_links",
            "amount",
            "initial_amount",
            "unit",
            "purity",
            "concentration",
            "grade",
            "supplier",
            "catalog_number",
            "lot_number",
            "price",
            "currency",
            "received_date",
            "opened_date",
            "expiry_date",
            "notes",
            "tare_g",
            "compartment",
            "is_expired",
            "fraction_remaining",
            "storage_warning",
            "created_at",
            "updated_at",
        ]
        extra_kwargs = {
            "barcode": {"required": False},
            "initial_amount": {"required": False},
            "owner": {"required": False},
        }
        read_only_fields = [
            "status",
            "auto_status",
            "auto_note",
            "status_note",
            "status_at",
            "trashed_at",
            "trash_reason",
            "label_code",
        ]

    def _option(self, obj):
        opts = self.context.setdefault("_status_options", None)
        if opts is None:
            opts = {o.key: o for o in StatusOption.objects.all()}
            self.context["_status_options"] = opts
        return opts.get(obj.status)

    def get_status_label(self, obj) -> str:
        o = self._option(obj)
        label = o.label if o else obj.status
        if obj.status == "in_use" and obj.in_use_by_id:
            label = f"{label} {obj.in_use_by.display_name}"
        return label

    def get_status_color(self, obj) -> str:
        o = self._option(obj)
        return o.color if o else "gray"

    def get_sds_links(self, obj) -> list[dict]:
        """Safety data sheets: the ones people added, and PubChem's public safety summary."""
        out = [
            {
                "url": s.url or (s.file.url if s.file else ""),
                "label": s.supplier or "SDS",
                "added": True,
            }
            for s in obj.compound.sds.all()
            if s.url or s.file
        ]
        if obj.compound.pubchem_cid:
            out.append(
                {
                    "url": f"https://pubchem.ncbi.nlm.nih.gov/compound/{obj.compound.pubchem_cid}#datasheet=LCSS",
                    "label": "PubChem safety summary (LCSS)",
                    "added": False,
                }
            )
        return out

    def validate_amount(self, value):
        if value < 0:
            raise serializers.ValidationError("Amount cannot be negative.")
        return value

    def validate_group(self, group):
        if group.id not in writable_group_ids(self.context["request"].user):
            raise serializers.ValidationError("You are not a member of this group.")
        return group


class MoveSerializer(serializers.Serializer):
    location = serializers.PrimaryKeyRelatedField(queryset=Location.objects.all(), allow_null=True)
    note = serializers.CharField(required=False, allow_blank=True, max_length=500)


class UseSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=4, min_value=Decimal("0"))
    unit = serializers.ChoiceField(choices=Unit.choices)
    note = serializers.CharField(required=False, allow_blank=True, max_length=500)


class WeighSerializer(serializers.Serializer):
    gross_g = serializers.DecimalField(max_digits=14, decimal_places=4, min_value=0)
    tare_g = serializers.FloatField(required=False, min_value=0)


class AdjustSerializer(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=4, min_value=Decimal("0"))
    note = serializers.CharField(required=False, allow_blank=True, max_length=500)


class StatusSerializer(serializers.Serializer):
    status = serializers.CharField(max_length=40)
    note = serializers.CharField(required=False, allow_blank=True, max_length=500)


class BulkSerializer(serializers.Serializer):
    """Several bottles at once: a new status, a new place, or both."""

    ids = serializers.ListField(child=serializers.UUIDField(), min_length=1, max_length=500)
    status = serializers.CharField(max_length=40, required=False, allow_blank=True)
    location = serializers.PrimaryKeyRelatedField(
        queryset=Location.objects.all(), allow_null=True, required=False
    )
    note = serializers.CharField(required=False, allow_blank=True, max_length=500)

    def validate(self, data):
        if not data.get("status") and "location" not in data:
            raise serializers.ValidationError("Choose a status, a location or both.")
        return data


class ContainerEventSerializer(serializers.ModelSerializer):
    user_name = serializers.CharField(source="user.display_name", read_only=True, default="")
    from_path = serializers.CharField(source="from_location.path", read_only=True, default="")
    to_path = serializers.CharField(source="to_location.path", read_only=True, default="")

    class Meta:
        model = ContainerEvent
        fields = [
            "id",
            "kind",
            "user_name",
            "amount_change",
            "from_path",
            "to_path",
            "note",
            "created_at",
        ]


class StatusOptionSerializer(serializers.ModelSerializer):
    class Meta:
        model = StatusOption
        fields = [
            "id",
            "key",
            "label",
            "color",
            "position",
            "is_active",
            "is_system",
            "user_selectable",
            "counts_as_stock",
        ]
        read_only_fields = ["is_system"]


class PickSerializer(serializers.Serializer):
    """Pick-up round: what the scanner read from the bottle's label."""

    code = serializers.CharField(max_length=128)
    note = serializers.CharField(required=False, allow_blank=True, default="", max_length=200)


class ReleaseSerializer(serializers.Serializer):
    """Put bottles back (no longer in use by you)."""

    ids = serializers.ListField(child=serializers.UUIDField(), min_length=1, max_length=500)
    note = serializers.CharField(required=False, allow_blank=True, default="", max_length=200)
