"""Plot templates: a user's saved plot setups (the plotting itself runs in the browser)."""

import json

from rest_framework import serializers, viewsets

from .models import PlotTemplate

MAX_SETUP = 200_000  # characters of JSON: a setup, not data


class PlotTemplateSerializer(serializers.ModelSerializer):
    class Meta:
        model = PlotTemplate
        fields = ["id", "name", "setup", "created_at", "updated_at"]
        read_only_fields = ["id", "created_at", "updated_at"]

    def validate_setup(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("The setup is an object.")
        if len(json.dumps(value)) > MAX_SETUP:
            raise serializers.ValidationError("The setup is too large: a template keeps no data.")
        return value


class PlotTemplateViewSet(viewsets.ModelViewSet):
    """Your saved plot setups."""

    serializer_class = PlotTemplateSerializer

    def get_queryset(self):
        return PlotTemplate.objects.filter(user=self.request.user)

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)
