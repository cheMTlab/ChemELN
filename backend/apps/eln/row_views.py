"""Endpoints of the reaction tables, the scheme and the screening variants of an experiment
(abspace /api/eln/experiments/{id}/components|solvents|conditions|variants|scheme…), mixed into
ExperimentViewSet."""

from __future__ import annotations

from django.http import HttpResponse
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import serializers
from rest_framework.decorators import action
from rest_framework.negotiation import BaseContentNegotiation
from rest_framework.response import Response

from . import labbook, rows, scheme, screening
from .models import AnalyticalData, ReactionComponent, ReactionCondition, ReactionSolvent
from .row_serializers import (
    AnalysisOutSerializer,
    AnalysisSerializer,
    BatchItemSerializer,
    ComponentInSerializer,
    ComponentUpdateSerializer,
    ConditionOutSerializer,
    ConditionSerializer,
    LinkSerializer,
    OrderSerializer,
    SolventCreateSerializer,
    SolventSerializer,
    SolventUpdateSerializer,
)
from .serializers import ComponentSerializer, ExperimentSerializer, ScreeningVariantSerializer


class FileNegotiation(BaseContentNegotiation):
    """`?format=` names the file format of these downloads, not a DRF renderer."""

    def select_parser(self, request, parsers):
        return parsers[0] if parsers else None

    def select_renderer(self, request, renderers, format_suffix=None):
        return renderers[0], renderers[0].media_type


UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"


class SchemeMoleculeSerializer(serializers.Serializer):
    index = serializers.IntegerField()
    role = serializers.ChoiceField(choices=["reactant", "agent", "product"])
    smiles = serializers.CharField()
    valid = serializers.BooleanField()
    inchikey = serializers.CharField(allow_null=True)
    formula = serializers.CharField(allow_null=True)
    molecular_weight = serializers.FloatField(allow_null=True)
    component_id = serializers.UUIDField(allow_null=True)
    component_name = serializers.CharField(allow_null=True)
    compound = serializers.DictField(allow_null=True)
    source = serializers.DictField(allow_null=True)


class SchemeSerializer(serializers.Serializer):
    reaction_smiles = serializers.CharField(allow_null=True)
    molecules = SchemeMoleculeSerializer(many=True)
    missing = serializers.IntegerField()


class ProductResultSerializer(serializers.Serializer):
    yield_percent = serializers.FloatField(
        min_value=0, max_value=999, allow_null=True, required=False
    )
    result = serializers.CharField(
        max_length=100, allow_null=True, allow_blank=True, required=False
    )


class VariantUpdateSerializer(serializers.Serializer):
    parameters = serializers.DictField(
        child=serializers.CharField(allow_null=True, allow_blank=True, max_length=10_000),
        required=False,
        allow_null=True,
    )
    yield_percent = serializers.FloatField(
        min_value=0, max_value=999, allow_null=True, required=False
    )
    result = serializers.CharField(
        max_length=100, allow_null=True, allow_blank=True, required=False
    )
    reagents = serializers.DictField(
        child=serializers.DictField(allow_null=True), required=False, allow_null=True
    )
    product_results = serializers.DictField(
        child=ProductResultSerializer(allow_null=True), required=False, allow_null=True
    )
    is_best = serializers.BooleanField(required=False, allow_null=True)


class ChartSeriesSerializer(serializers.Serializer):
    label = serializers.CharField(max_length=120, allow_blank=True)
    values = serializers.ListField(
        child=serializers.FloatField(allow_null=True), max_length=500, allow_empty=True
    )


class ChartSerializer(serializers.Serializer):
    title = serializers.CharField(max_length=200, allow_blank=True, required=False, default="")
    x_label = serializers.CharField(max_length=120, allow_blank=True, required=False, default="")
    y_label = serializers.CharField(max_length=120, allow_blank=True, required=False, default="")
    kind = serializers.ChoiceField(choices=["line", "scatter", "bar"], default="line")
    x = serializers.ListField(child=serializers.JSONField(), max_length=500)
    series = ChartSeriesSerializer(many=True)

    def validate_x(self, value):
        for v in value:
            if v is not None and (isinstance(v, bool) or not isinstance(v, str | int | float)):
                raise serializers.ValidationError("x values are texts, numbers or null.")
        return value

    def validate_series(self, value):
        if not 1 <= len(value) <= 8:
            raise serializers.ValidationError("From 1 to 8 series.")
        return value


def _valid(serializer_class, data, **kw):
    s = serializer_class(data=data, **kw)
    s.is_valid(raise_exception=True)
    return s.validated_data


class RowsMixin:
    """Mixed into ExperimentViewSet (pk = the experiment)."""

    def _row_out(self, comp):
        comp = ReactionComponent.objects.select_related(
            "compound",
            "container__location",
            "container__in_use_by",
            "source_component__experiment",
        ).get(pk=comp.pk)
        return ComponentSerializer(comp, context={"request": self.request}).data

    # --- scheme ---------------------------------------------------------------------------------

    @extend_schema(responses=SchemeSerializer)
    @action(detail=True, methods=["get"], url_path="scheme")
    def scheme_molecules(self, request, pk=None):
        """The molecules of the saved scheme, each with the row that matches it by structure."""
        exp = labbook.visible_experiment(request.user, pk)
        return Response(scheme.experiment_scheme(exp, request.user))

    @extend_schema(
        parameters=[
            OpenApiParameter("format", str, enum=["svg", "png", "pdf", "rxn"]),
            OpenApiParameter("width", int),
            OpenApiParameter("height", int),
        ],
        responses={(200, "image/svg+xml"): bytes},
    )
    @action(
        detail=True,
        methods=["get"],
        url_path="scheme.svg",
        content_negotiation_class=FileNegotiation,
    )
    def scheme_image(self, request, pk=None):
        """The scheme as an image (RDKit), with the texts of the board under and over the arrow."""
        from .scheme_image import FORMATS, render

        exp = labbook.visible_experiment(request.user, pk)
        if not exp.reaction_smiles:
            raise labbook.LabBookError(404, "The experiment has no reaction scheme")
        texts = scheme.board_texts(exp)
        version = scheme.scheme_version(exp, texts)
        if request.headers.get("If-None-Match") == f'"{version}"':
            return HttpResponse(status=304)
        fmt = request.query_params.get("format", "svg")
        if fmt not in FORMATS:
            raise labbook.LabBookError(400, "The format is svg, png, pdf or rxn")

        def size(name, default, low, high):
            try:
                return min(max(int(request.query_params.get(name, default)), low), high)
            except ValueError:
                return default

        body, content_type = render(
            exp.reaction_smiles, fmt, size("width", 720, 100, 1600), size("height", 220, 80, 800)
        )
        response = HttpResponse(body, content_type=content_type)
        response["ETag"] = f'"{version}"'
        response["Cache-Control"] = "private, no-cache"
        return response

    # --- components -----------------------------------------------------------------------------

    @extend_schema(request=ComponentInSerializer, responses={201: ComponentSerializer})
    @action(detail=True, methods=["post"], url_path="components")
    def add_component(self, request, pk=None):
        """Add a row (abspace ReactionComponentIn); it enters the scheme when it has a
        structure. A link (compound, bottle, product of another experiment) = link_rule manual."""
        data = _valid(ComponentInSerializer, request.data)
        comp = rows.add_component(request.user, pk, data)
        return Response(self._row_out(comp), status=201)

    @extend_schema(request=ComponentUpdateSerializer, responses=ComponentSerializer)
    @action(detail=True, methods=["patch"], url_path=rf"components/(?P<cid>{UUID})")
    def update_component(self, request, pk=None, cid=None):
        """Only the fields sent change; null clears the optional ones."""
        data = _valid(ComponentUpdateSerializer, request.data, partial=True)
        return Response(self._row_out(rows.update_component(request.user, pk, cid, data)))

    @extend_schema(request=None, responses={204: None})
    @update_component.mapping.delete
    def delete_component(self, request, pk=None, cid=None):
        rows.delete_component(request.user, pk, cid)
        return Response(status=204)

    @extend_schema(request=LinkSerializer, responses=ComponentSerializer)
    @action(detail=True, methods=["put"], url_path=rf"components/(?P<cid>{UUID})/inventory-link")
    def component_link(self, request, pk=None, cid=None):
        """Link (or with {} unlink) a row to an inventory compound / bottle by hand."""
        d = _valid(LinkSerializer, request.data)
        comp = rows.set_component_link(
            request.user, pk, cid, d.get("compound_id"), d.get("container_id")
        )
        return Response(self._row_out(comp))

    @extend_schema(request=BatchItemSerializer(many=True), responses=ComponentSerializer(many=True))
    @action(detail=True, methods=["patch"], url_path="components/batch")
    def components_batch(self, request, pk=None):
        """Amounts of several rows at once, all or nothing."""
        items = _valid(BatchItemSerializer, request.data, many=True)
        if not items:
            return Response([])
        out = rows.update_batch(request.user, pk, items)
        return Response([self._row_out(c) for c in out])

    @extend_schema(request=OrderSerializer, responses=ExperimentSerializer)
    @action(detail=True, methods=["put"], url_path="components/order")
    def components_order(self, request, pk=None):
        """The rows in the order dragged: positions 0, 1, 2…, the others after."""
        from .views import _detail

        d = _valid(OrderSerializer, request.data)
        exp = rows.reorder_components(request.user, pk, d["ids"])
        return Response(_detail(exp, request))

    # --- solvents and conditions ---------------------------------------------------------

    def _solvent_out(self, solvent):
        solvent = ReactionSolvent.objects.select_related("compound", "container__location").get(
            pk=solvent.pk
        )
        return SolventSerializer(solvent).data

    @extend_schema(request=SolventCreateSerializer, responses={201: SolventSerializer})
    @action(detail=True, methods=["post"], url_path="solvents")
    def add_solvent(self, request, pk=None):
        data = _valid(SolventCreateSerializer, request.data)
        return Response(self._solvent_out(rows.add_solvent(request.user, pk, data)), status=201)

    @extend_schema(request=SolventUpdateSerializer, responses=SolventSerializer)
    @action(detail=True, methods=["patch"], url_path=rf"solvents/(?P<sid>{UUID})")
    def update_solvent(self, request, pk=None, sid=None):
        data = _valid(SolventUpdateSerializer, request.data, partial=True)
        return Response(self._solvent_out(rows.update_solvent(request.user, pk, sid, data)))

    @extend_schema(request=None, responses={204: None})
    @update_solvent.mapping.delete
    def delete_solvent(self, request, pk=None, sid=None):
        rows.delete_solvent(request.user, pk, sid)
        return Response(status=204)

    @extend_schema(request=LinkSerializer, responses=SolventSerializer)
    @action(detail=True, methods=["put"], url_path=rf"solvents/(?P<sid>{UUID})/inventory-link")
    def solvent_link(self, request, pk=None, sid=None):
        d = _valid(LinkSerializer, request.data)
        solvent = rows.set_solvent_link(
            request.user, pk, sid, d.get("compound_id"), d.get("container_id")
        )
        return Response(self._solvent_out(solvent))

    @extend_schema(request=ConditionSerializer, responses={201: ConditionOutSerializer})
    @action(detail=True, methods=["post"], url_path="conditions")
    def add_condition(self, request, pk=None):
        data = _valid(ConditionSerializer, request.data)
        cond = rows.add_condition(request.user, pk, data)
        return Response(ConditionOutSerializer(cond).data, status=201)

    @extend_schema(request=ConditionSerializer, responses=ConditionOutSerializer)
    @action(detail=True, methods=["patch"], url_path=rf"conditions/(?P<cid>{UUID})")
    def update_condition(self, request, pk=None, cid=None):
        data = _valid(ConditionSerializer, request.data, partial=True)
        cond = rows.update_condition(request.user, pk, cid, data)
        return Response(ConditionOutSerializer(ReactionCondition.objects.get(pk=cond.pk)).data)

    @extend_schema(request=None, responses={204: None})
    @update_condition.mapping.delete
    def delete_condition(self, request, pk=None, cid=None):
        rows.delete_condition(request.user, pk, cid)
        return Response(status=204)

    # --- analyses ------------------------------------------------------------------------------

    @extend_schema(request=AnalysisSerializer, responses={201: AnalysisOutSerializer})
    @action(detail=True, methods=["post"], url_path="analyses")
    def add_analysis(self, request, pk=None):
        data = _valid(AnalysisSerializer, request.data)
        analysis = rows.add_analysis(request.user, pk, data)
        return Response(AnalysisOutSerializer(analysis).data, status=201)

    @extend_schema(request=AnalysisSerializer, responses=AnalysisOutSerializer)
    @action(detail=True, methods=["patch"], url_path=rf"analyses/(?P<aid>{UUID})")
    def update_analysis(self, request, pk=None, aid=None):
        data = _valid(AnalysisSerializer, request.data, partial=True)
        analysis = rows.update_analysis(request.user, pk, aid, data)
        return Response(AnalysisOutSerializer(AnalyticalData.objects.get(pk=analysis.pk)).data)

    @extend_schema(request=None, responses={204: None})
    @update_analysis.mapping.delete
    def delete_analysis(self, request, pk=None, aid=None):
        rows.delete_analysis(request.user, pk, aid)
        return Response(status=204)

    # --- screening variants -----------------------------------------------------------------------

    @extend_schema(request=None, responses={201: ScreeningVariantSerializer})
    @action(detail=True, methods=["post"], url_path="variants")
    def add_variant(self, request, pk=None):
        """The next variant (next letter) with the parameters of the last one (+ increments)."""
        v = screening.add_variant(request.user, pk)
        return Response(ScreeningVariantSerializer(v).data, status=201)

    @extend_schema(request=VariantUpdateSerializer, responses=ScreeningVariantSerializer)
    @action(detail=True, methods=["patch"], url_path=rf"variants/(?P<vid>{UUID})")
    def update_variant(self, request, pk=None, vid=None):
        s = VariantUpdateSerializer(data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        data = dict(s.validated_data)
        if data.get("product_results") is not None:
            data["product_results"] = {
                k: (dict(v) if v is not None else None) for k, v in data["product_results"].items()
            }
        if data.get("reagents") is not None:
            data["reagents"] = {
                k: (dict(v) if v is not None else None) for k, v in data["reagents"].items()
            }
        v = screening.update_variant(request.user, pk, vid, data)
        return Response(ScreeningVariantSerializer(v).data)

    @extend_schema(request=None, responses={204: None})
    @update_variant.mapping.delete
    def delete_variant(self, request, pk=None, vid=None):
        screening.delete_variant(request.user, pk, vid)
        return Response(status=204)

    @extend_schema(
        parameters=[OpenApiParameter("format", str, enum=["xlsx", "docx", "pdf"])],
        responses={(200, "application/octet-stream"): bytes},
    )
    @action(
        detail=True,
        methods=["get"],
        url_path="screening-export",
        content_negotiation_class=FileNegotiation,
    )
    def screening_export(self, request, pk=None):
        """The reaction and the variants table as Excel (default), Word or PDF."""
        from .permissions import can_export

        fmt = request.query_params.get("format", "xlsx")
        if fmt not in screening.FORMATS:
            raise labbook.LabBookError(400, "The format is xlsx, docx or pdf")
        if not can_export(request.user):
            raise labbook.LabBookError(403, "Your role does not allow exports")
        exp = screening.screening_for_export(request.user, pk)
        response = HttpResponse(screening.build(exp, fmt), content_type=screening.FORMATS[fmt])
        response["Content-Disposition"] = f'attachment; filename="{exp.code}_screening.{fmt}"'
        return response

    @extend_schema(
        request=ChartSerializer,
        responses={
            (200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"): bytes
        },
    )
    @action(detail=True, methods=["post"], url_path="screening-chart.xlsx")
    def screening_chart(self, request, pk=None):
        """The chart's data (and the variants) as Excel."""
        from .permissions import can_export

        spec = _valid(ChartSerializer, request.data)
        if not can_export(request.user):
            raise labbook.LabBookError(403, "Your role does not allow exports")
        exp = screening.screening_for_export(request.user, pk)
        response = HttpResponse(
            screening.build_chart_xlsx(exp, spec), content_type=screening.FORMATS["xlsx"]
        )
        response["Content-Disposition"] = f'attachment; filename="{exp.code}_chart.xlsx"'
        return response
