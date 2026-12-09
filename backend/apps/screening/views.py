import csv
import io
import random

from django.db import transaction
from django.db.models import Count, Max, Q
from django.http import HttpResponse
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response as R

from apps.inventory import booking
from apps.orgs.permissions import GroupScopedPermission, visible_group_ids, writable_group_ids

from . import analysis, design, relationships
from .models import Campaign, Response, Run, RunStatus, Variable
from .serializers import (
    CampaignSerializer,
    GenerateSerializer,
    ResponseSerializer,
    RunSerializer,
    VariableSerializer,
)


def _vars(campaign):
    return [
        {
            "id": str(v.id),
            "name": v.name,
            "kind": v.kind,
            "unit": v.unit,
            "low": v.low,
            "high": v.high,
            "levels": v.levels,
        }
        for v in campaign.variables.all()
    ]


def _resps(campaign):
    return [
        {
            "id": str(r.id),
            "name": r.name,
            "unit": r.unit,
            "goal": r.goal,
            "target": r.target,
            "weight": r.weight,
        }
        for r in campaign.responses.all()
    ]


def _runs(campaign):
    return [
        {
            "index": r.index,
            "factors": r.factors,
            "results": r.results,
            "status": r.status,
            "failure_reason": r.failure_reason,
        }
        for r in campaign.runs.all()
    ]


def _free_wells(campaign, n: int) -> list[tuple[int | None, str]]:
    """The next n empty wells of an HTE campaign (after the last used one); none otherwise."""
    if campaign.equipment != "hte_plate":
        return [(None, "")] * n
    names = design.well_names(campaign.plate_format)
    used = [  # position in the sequence plate 1 A1, A2 … plate 2 A1 …
        ((p or 1) - 1) * len(names) + names.index(w)
        for p, w in campaign.runs.exclude(well="").values_list("plate", "well")
        if w in names
    ]
    first = max(used) + 1 if used else 0
    return design.assign_wells(first + n, campaign.plate_format)[first:]


class CampaignViewSet(viewsets.ModelViewSet):
    """Optimization campaigns: variables, responses, designed runs, analysis, suggestions."""

    serializer_class = CampaignSerializer
    permission_classes = [GroupScopedPermission]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def get_queryset(self):
        qs = (
            Campaign.objects.select_related("group", "owner")
            .prefetch_related("variables", "responses")
            .annotate(
                run_count=Count("runs", distinct=True),
                done_count=Count("runs", filter=Q(runs__status=RunStatus.DONE), distinct=True),
            )
        )
        if not self.request.user.is_staff:
            qs = qs.filter(group__in=visible_group_ids(self.request.user))
        for f in ("group", "status", "project", "equipment", "notebook", "source_experiment"):
            if v := self.request.query_params.get(f):
                qs = qs.filter(**{f: v})
        return qs

    def perform_create(self, serializer):
        serializer.save(owner=self.request.user)

    def _writable(self):
        c = self.get_object()
        if c.group_id not in writable_group_ids(self.request.user):
            raise PermissionDenied("You cannot change this campaign.")
        return c

    @extend_schema(request=GenerateSerializer, responses=RunSerializer(many=True))
    @action(detail=True, methods=["post"])
    @transaction.atomic
    def generate(self, request, pk=None):
        """Create planned runs from a design (full factorial, LHS, random, centre, OFAT)."""
        campaign = self._writable()
        s = GenerateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        try:
            points = design.generate(d["design"], _vars(campaign), d["n"], d["levels"], d["seed"])
        except ValueError as e:
            raise ValidationError({"detail": str(e)}) from e
        if d["replace"]:
            for old in campaign.runs.filter(status=RunStatus.PLANNED):
                booking.release_run(old, request.user)  # their bottles come back
            campaign.runs.filter(status=RunStatus.PLANNED).delete()
        if d["randomize_order"]:
            random.Random(d["seed"]).shuffle(points)  # noqa: S311 - run order, not security
        start = (campaign.runs.aggregate(m=Max("index"))["m"] or 0) + 1
        wells = _free_wells(campaign, len(points))
        runs = []
        for i, f in enumerate(points):
            idx = start + i
            plate, well = wells[i]
            runs.append(
                Run(
                    campaign=campaign,
                    index=idx,
                    factors=f,
                    plate=plate,
                    well=well,
                    source=d["design"],
                )
            )
        Run.objects.bulk_create(runs)
        booking.sync_campaign(campaign, request.user)  # every run books its bottles
        if campaign.status == "design":
            campaign.status = "running"
            campaign.save(update_fields=["status", "updated_at"])
        return R(RunSerializer(campaign.runs.all(), many=True).data, status=201)

    @action(detail=True, methods=["get"])
    def analysis(self, request, pk=None):
        """Per-response model, main effects and plain-language findings."""
        c = self.get_object()
        variables, runs = _vars(c), _runs(c)
        return R(
            {
                "responses": [analysis.analyse(variables, resp, runs) for resp in _resps(c)],
                "counts": {s: sum(1 for r in runs if r["status"] == s) for s in RunStatus.values},
            }
        )

    @action(detail=True, methods=["get"], url_path="relationships")
    def relationships_view(self, request, pk=None):
        """Interactions between variables, design confounding and response trade-offs."""
        c = self.get_object()
        return R(relationships.relationships(_vars(c), _resps(c), _runs(c)))

    @action(detail=True, methods=["post"])
    def predict(self, request, pk=None):
        """Body: {"response": id, "factors": {var_id: value}}. Flags extrapolation."""
        c = self.get_object()
        resp = next((r for r in _resps(c) if r["id"] == str(request.data.get("response"))), None)
        if not resp:
            raise ValidationError({"response": "Unknown response."})
        factors = request.data.get("factors") or {}
        try:
            out = analysis.predict(_vars(c), resp, _runs(c), factors)
        except ValueError as e:
            raise ValidationError({"detail": str(e)}) from e
        vars_ = analysis.make_vars(_vars(c))  # predict() has checked every factor is given
        f = analysis.complete_factors(vars_, factors)
        out["near_failure"] = analysis.failed_runs_near(vars_, _runs(c), f)
        return R(out)

    @action(detail=True, methods=["post"])
    def suggest(self, request, pk=None):
        """Next runs to try.

        Body: {"k": 4, "method": "model"|"bayes", "explore": true, "add": false, "seed": 1}
        """
        c = self.get_object()
        try:
            k = max(1, min(24, int(request.data.get("k", 4))))
        except (TypeError, ValueError) as e:
            raise ValidationError({"k": "Number of runs must be a whole number."}) from e
        try:  # the same seed gives the same suggestions: "Add to runs" adds the ones shown
            seed = int(request.data["seed"]) if request.data.get("seed") is not None else None
        except (TypeError, ValueError) as e:
            raise ValidationError({"seed": "The seed must be a whole number."}) from e
        method = request.data.get("method", "model")
        try:
            if method == "bayes":
                from . import bayes

                out = bayes.suggest(_vars(c), _resps(c), _runs(c), k=k, seed=seed)
                for sug in out["suggestions"]:  # per-response estimates for display
                    sug["predicted"] = {}
                    for r in _resps(c):
                        try:
                            sug["predicted"][r["id"]] = analysis.predict(
                                _vars(c), r, _runs(c), sug["factors"]
                            )["prediction"]
                        except ValueError:
                            pass
            else:
                out = analysis.suggest(
                    _vars(c),
                    _resps(c),
                    _runs(c),
                    k=k,
                    explore=bool(request.data.get("explore", True)),
                    seed=seed,
                )
        except ValueError as e:
            raise ValidationError({"detail": str(e)}) from e
        vars_, runs = analysis.make_vars(_vars(c)), _runs(c)
        for sug in out["suggestions"]:  # the model already avoids failures; say when it is close
            f = analysis.complete_factors(vars_, sug["factors"])
            sug["near_failure"] = analysis.failed_runs_near(vars_, runs, f) if f else []
        if request.data.get("add"):
            if c.group_id not in writable_group_ids(request.user):
                raise PermissionDenied("You cannot change this campaign.")
            start = (c.runs.aggregate(m=Max("index"))["m"] or 0) + 1
            wells = _free_wells(c, len(out["suggestions"]))
            for i, sug in enumerate(out["suggestions"]):
                plate, well = wells[i]
                Run.objects.create(
                    campaign=c,
                    index=start + i,
                    plate=plate,
                    well=well,
                    factors=sug["factors"],
                    source="suggestion",
                    notes="; ".join(
                        (
                            ["Extrapolation: " + "; ".join(sug["warnings"])]
                            if sug["extrapolation"]
                            else [sug["purpose"]]
                        )
                        + [f"Note: {x}" for x in sug["near_failure"]]
                    )[:500],
                )
            booking.sync_campaign(c, request.user)
        return R(out)

    @extend_schema(request=serializers.Serializer)
    @action(detail=True, methods=["get"])
    def materials(self, request, pk=None):
        """Amounts every planned run needs, summed per substance, against available stock."""
        from .materials import campaign_materials

        c = self.get_object()
        try:
            scale = (
                float(request.query_params["scale"]) if request.query_params.get("scale") else None
            )
            margin = float(request.query_params.get("margin", 10)) / 100
        except ValueError as e:
            raise ValidationError({"detail": "scale and margin must be numbers"}) from e
        try:
            return R(campaign_materials(c, request.user, scale, max(0.0, min(margin, 1.0))))
        except ValueError as e:
            raise ValidationError({"detail": str(e)}) from e

    @action(detail=True, methods=["post"], url_path="robot")
    def robot(self, request, pk=None):
        """Liquid-handling plan: worklist CSV and an Opentrons protocol. See screening/robot.py."""
        from . import robot

        c = self.get_object()
        spec = request.data.get("spec") or {}
        try:
            p = robot.plan(c, spec)
        except (ValueError, KeyError, TypeError) as e:
            raise ValidationError({"detail": f"Check the stock definitions: {e}"}) from e
        o = request.data.get("opentrons") or {}
        return R(
            {
                **p,
                "worklist_csv": robot.worklist_csv(p),
                "opentrons": robot.opentrons_protocol(
                    c,
                    p,
                    rack=o.get("rack", "opentrons_24_tuberack_eppendorf_1.5ml_safelock_snapcap"),
                    plate_type=o.get("plate", "corning_96_wellplate_360ul_flat"),
                    small_pipette=o.get("small", "p20_single_gen2"),
                    large_pipette=o.get("large", "p300_single_gen2"),
                ),
            }
        )

    @action(detail=True, methods=["get"], url_path="export")
    def export_csv(self, request, pk=None):
        """Runs as CSV (one column per variable and response): for robots, Excel, Python."""
        c = self.get_object()
        variables, responses = list(c.variables.all()), list(c.responses.all())
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(
            ["run", "plate", "well", "status"]
            + [f"{v.name} ({v.unit})" if v.unit else v.name for v in variables]
            + [f"{r.name} ({r.unit})" if r.unit else r.name for r in responses]
            + ["failure reason", "notes"]
        )
        for run in c.runs.all():
            w.writerow(
                [run.index, run.plate or "", run.well, run.status]
                + [run.factors.get(str(v.id), "") for v in variables]
                + [run.results.get(str(r.id), "") for r in responses]
                + [run.failure_reason, run.notes]
            )
        resp = HttpResponse(buf.getvalue(), content_type="text/csv")
        resp["Content-Disposition"] = f'attachment; filename="campaign-{c.id}.csv"'
        return resp

    @extend_schema(request=serializers.Serializer)
    @action(detail=True, methods=["post"], url_path="import-results")
    @transaction.atomic
    def import_results(self, request, pk=None):
        """CSV with a 'run' (or 'well') column and one column per response name."""
        c = self._writable()
        f = request.FILES.get("file")
        text = f.read().decode("utf-8-sig") if f else request.data.get("csv", "")
        if not text.strip():
            raise ValidationError({"detail": "Empty file."})
        try:
            dialect = csv.Sniffer().sniff(text[:2000], delimiters=",;	")
        except csv.Error:
            dialect = csv.excel  # one column, or too irregular to guess: assume commas
        reader = csv.DictReader(io.StringIO(text), dialect=dialect)
        if not {(h or "").strip().lower() for h in reader.fieldnames or []} & {"run", "well"}:
            raise ValidationError({"detail": "The file needs a 'run' or a 'well' column."})
        resp_by_name = {}
        for r in c.responses.all():
            resp_by_name[r.name.lower()] = r
            if r.unit:
                resp_by_name[f"{r.name} ({r.unit})".lower()] = r
        runs_by_index = {str(r.index): r for r in c.runs.all()}
        runs_by_well = {f"{r.plate or 1}:{r.well}".upper(): r for r in c.runs.all() if r.well}
        updated, errors = 0, []
        for line, row in enumerate(reader, start=2):
            row = {(k or "").strip().lower(): (v or "").strip() for k, v in row.items()}
            run = runs_by_index.get(row.get("run", ""))
            if run is None and row.get("well"):
                run = runs_by_well.get(f"{row.get('plate') or 1}:{row['well']}".upper())
            if run is None:
                errors.append(f"Line {line}: no matching run")
                continue
            changed = False
            for col, val in row.items():
                if col in resp_by_name and val != "":
                    try:
                        run.results[str(resp_by_name[col].id)] = float(val.replace(",", "."))
                        changed = True
                    except ValueError:
                        errors.append(f"Line {line}: {col}={val!r} is not a number")
            if changed:
                run.status = RunStatus.DONE
                run.performed_at = run.performed_at or timezone.now()
                run.save()
                updated += 1
        return R({"updated": updated, "errors": errors})


class _ChildViewSet(viewsets.ModelViewSet):
    permission_classes = [GroupScopedPermission]
    model = None

    def object_group_id(self, obj):
        return obj.campaign.group_id

    def get_queryset(self):
        qs = self.model.objects.select_related("campaign")
        if not self.request.user.is_staff:
            qs = qs.filter(campaign__group__in=visible_group_ids(self.request.user))
        if c := self.request.query_params.get("campaign"):
            qs = qs.filter(campaign=c)
        return qs

    def _check(self, campaign):
        if campaign.group_id not in writable_group_ids(self.request.user):
            raise PermissionDenied("You cannot change this campaign.")

    def perform_create(self, serializer):
        self._check(serializer.validated_data["campaign"])
        obj = serializer.save()
        self._rebook(obj.campaign)

    def perform_update(self, serializer):
        self._check(serializer.instance.campaign)
        obj = serializer.save()
        self._rebook(obj.campaign)

    def perform_destroy(self, instance):
        self._check(instance.campaign)
        campaign = instance.campaign
        instance.delete()
        self._rebook(campaign)

    def _rebook(self, campaign):
        """Variables decide which bottle and how much each run takes: re-book the runs."""
        if self.model is Variable:
            booking.sync_campaign(campaign, self.request.user)


class VariableViewSet(_ChildViewSet):
    serializer_class = VariableSerializer
    model = Variable


class ResponseViewSet(_ChildViewSet):
    serializer_class = ResponseSerializer
    model = Response


class RunViewSet(_ChildViewSet):
    @action(detail=True, methods=["post"], url_path="to-experiment")
    def to_experiment(self, request, pk=None):
        """Create the lab-book entry for this run (source reaction with the run's settings)."""
        from apps.eln.cloning import CloneError, run_to_experiment

        run = self.get_object()
        self._check(run.campaign)
        try:
            exp = run_to_experiment(run, request.user)
        except CloneError as e:
            raise ValidationError({"detail": str(e)}) from e
        run.refresh_from_db()
        booking.sync_campaign(run.campaign, request.user)  # the entry now books it, not the run
        return R({"id": str(exp.id), "code": exp.code}, status=201)

    """Runs of a campaign (unpaginated: campaigns are a few hundred runs at most)."""

    serializer_class = RunSerializer
    model = Run
    pagination_class = None

    def perform_create(self, serializer):
        campaign = serializer.validated_data["campaign"]
        self._check(campaign)
        idx = serializer.validated_data.get("index") or (
            (campaign.runs.aggregate(m=Max("index"))["m"] or 0) + 1
        )
        run = serializer.save(index=idx, source=serializer.validated_data.get("source", "manual"))
        booking.sync_campaign(run.campaign, self.request.user)

    def perform_update(self, serializer):
        self._check(serializer.instance.campaign)
        run = serializer.save()
        if run.results and run.status in (RunStatus.PLANNED, RunStatus.RUNNING):
            run.status = RunStatus.DONE
        if run.status == RunStatus.DONE and not run.performed_at:
            run.performed_at = timezone.now()
        run.save()
        booking.sync_campaign(run.campaign, self.request.user)

    def perform_destroy(self, instance):
        self._check(instance.campaign)
        booking.release_run(instance, self.request.user)
        instance.delete()
