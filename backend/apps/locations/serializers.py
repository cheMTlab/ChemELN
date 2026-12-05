from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers

from .models import Location


class LocationSerializer(serializers.ModelSerializer):
    container_count = serializers.IntegerField(read_only=True, required=False)
    child_count = serializers.IntegerField(read_only=True, required=False)
    can_edit = serializers.SerializerMethodField()
    placements = serializers.SerializerMethodField()

    class Meta:
        model = Location
        fields = [
            "id",
            "parent",
            "name",
            "kind",
            "barcode",
            "group",
            "allowed_storage_classes",
            "temperature",
            "notes",
            "path",
            "depth",
            "container_count",
            "child_count",
            "can_edit",
            "placements",
        ]
        read_only_fields = ["path", "depth"]

    def get_can_edit(self, obj) -> bool:
        from .views import can_manage

        request = self.context.get("request")
        return bool(request and can_manage(request.user, obj.group))

    def get_placements(self, obj) -> list:
        view = self.context.get("view")
        return view.placements().get(obj.id, []) if hasattr(view, "placements") else []

    def validate(self, attrs):
        instance = Location(**{**self._current(), **attrs})
        try:
            instance.clean()
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.message_dict) from exc
        return attrs

    def _current(self) -> dict:
        if not self.instance:
            return {}
        return {
            "id": self.instance.pk,
            "parent": self.instance.parent,
            "name": self.instance.name,
            "allowed_storage_classes": self.instance.allowed_storage_classes,
        }
