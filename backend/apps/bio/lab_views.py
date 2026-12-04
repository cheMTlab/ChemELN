"""Antibodies, purified proteins, buffer and media recipes, and cell-culture passages."""

from rest_framework import serializers

from .models import Antibody, Passage, Protein, Recipe
from .serializers import GroupWritable
from .views import _GroupViewSet


class AntibodySerializer(GroupWritable):
    location_path = serializers.CharField(source="location.path", read_only=True, default="")

    class Meta:
        model = Antibody
        exclude = ["updated_at"] if hasattr(Antibody, "updated_at") else []
        read_only_fields = ["code", "created_by"]


class ProteinSerializer(GroupWritable):
    location_path = serializers.CharField(source="location.path", read_only=True, default="")
    plasmid_code = serializers.CharField(
        source="expression_plasmid.code", read_only=True, default=""
    )
    strain_code = serializers.CharField(source="expression_strain.code", read_only=True, default="")

    class Meta:
        model = Protein
        exclude = ["updated_at"] if hasattr(Protein, "updated_at") else []
        read_only_fields = ["code", "created_by"]


class RecipeSerializer(GroupWritable):
    class Meta:
        model = Recipe
        exclude = ["updated_at"] if hasattr(Recipe, "updated_at") else []
        read_only_fields = ["created_by"]

    def validate_components(self, v):
        if not isinstance(v, list) or not all(isinstance(c, dict) and c.get("name") for c in v):
            raise serializers.ValidationError("Each component needs at least a name.")
        return v


class PassageSerializer(GroupWritable):
    strain_code = serializers.CharField(source="strain.code", read_only=True)
    by_name = serializers.CharField(source="by.display_name", read_only=True, default="")

    class Meta:
        model = Passage
        exclude = ["updated_at"] if hasattr(Passage, "updated_at") else []
        read_only_fields = ["by"]

    def validate(self, data):
        strain = data.get("strain") or getattr(self.instance, "strain", None)
        group = data.get("group") or getattr(self.instance, "group", None)
        if strain and group and strain.group_id != group.id:
            raise serializers.ValidationError("The cell line belongs to another group.")
        return data


class AntibodyViewSet(_GroupViewSet):
    model = Antibody
    serializer_class = AntibodySerializer
    search_fields = (
        "code",
        "target",
        "host",
        "clone",
        "conjugate",
        "supplier",
        "catalog_number",
        "rrid",
    )
    biosafety = False


class ProteinViewSet(_GroupViewSet):
    model = Protein
    serializer_class = ProteinSerializer
    search_fields = ("code", "name", "construct", "uniprot_id", "buffer")
    biosafety = False


class RecipeViewSet(_GroupViewSet):
    model = Recipe
    serializer_class = RecipeSerializer
    search_fields = ("name", "kind", "instructions")
    biosafety = False


class PassageViewSet(_GroupViewSet):
    model = Passage
    serializer_class = PassageSerializer
    search_fields = ("strain__code", "strain__name", "medium", "notes")
    biosafety = False

    def get_queryset(self):
        qs = super().get_queryset().select_related("strain", "by")
        if s := self.request.query_params.get("strain"):
            qs = qs.filter(strain=s)
        return qs

    def perform_create(self, serializer):
        serializer.save(by=self.request.user)
