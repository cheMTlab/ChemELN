"""Barcode lookup across modules and stock-taking (scan a shelf, reconcile with the database)."""

from django.db import transaction
from django.db.models.functions import Upper
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.decorators import api_view
from rest_framework.response import Response

from apps.locations.models import Location
from apps.orgs.permissions import inventory_group_ids

from . import services
from .models import Container, ContainerStatus


@api_view(["GET"])
def lookup(request):
    """What is this barcode? Container, bio sample, plate, location or notebook code."""
    code = (request.query_params.get("code") or "").strip()
    if not code:
        return Response({"type": None})
    c = Container.objects.filter(barcode__iexact=code).select_related("compound").first()
    if c:
        return Response(
            {
                "type": "container",
                "id": str(c.id),
                "label": f"{c.compound.name} · {c.barcode}",
                "url": f"/containers/{c.id}",
            }
        )
    from apps.bio.models import BioSample, Plate
    from apps.eln.models import Experiment

    s = BioSample.objects.filter(barcode__iexact=code).first()
    if s:
        return Response(
            {"type": "bio_sample", "id": str(s.id), "label": s.name, "url": "/bio?tab=samples"}
        )
    p = Plate.objects.filter(barcode__iexact=code).first()
    if p:
        return Response(
            {"type": "plate", "id": str(p.id), "label": p.name, "url": f"/plates/{p.id}"}
        )
    loc = Location.objects.filter(barcode__iexact=code).first()
    if loc:
        return Response(
            {"type": "location", "id": str(loc.id), "label": loc.path, "url": "/locations"}
        )
    e = Experiment.objects.filter(code__iexact=code).first()
    if e:
        return Response(
            {"type": "experiment", "id": str(e.id), "label": e.title, "url": f"/eln/{e.id}"}
        )
    return Response({"type": None, "code": code})


class StocktakeSerializer(serializers.Serializer):
    location = serializers.UUIDField()
    barcodes = serializers.ListField(child=serializers.CharField(), allow_empty=True)
    include_sublocations = serializers.BooleanField(default=False)
    apply = serializers.BooleanField(default=False, help_text="Move misplaced here, mark missing")


def _row(c: Container) -> dict:
    return {
        "id": str(c.id),
        "barcode": c.barcode,
        "compound": c.compound.name,
        "location": c.location.path if c.location else "",
        "status": c.status,
    }


@api_view(["POST"])
def stocktake(request):
    """Reconcile what was scanned at a location with what the database expects there."""
    s = StocktakeSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    loc = get_object_or_404(Location, pk=d["location"])
    ids = loc.descendant_ids() if d["include_sublocations"] else [loc.id]
    expected = (
        Container.objects.filter(location__in=ids, trashed_at__isnull=True)
        .exclude(status__in=[ContainerStatus.DISPOSED, ContainerStatus.EMPTY])
        .select_related("compound", "location")
    )
    scanned = {b.strip().upper() for b in d["barcodes"] if b.strip()}
    # barcodes match whatever their case (imported codes may be lower case)
    found_qs = (
        Container.objects.annotate(code_upper=Upper("barcode"))
        .filter(code_upper__in=scanned)
        .select_related("compound", "location")
    )
    found_codes = {c.barcode.upper() for c in found_qs}
    present = [c for c in found_qs if c.location_id in ids]
    misplaced = [c for c in found_qs if c.location_id not in ids]
    missing = [c for c in expected if c.barcode.upper() not in scanned]
    unknown = sorted(scanned - found_codes)

    applied = {"moved": 0, "marked_missing": 0, "restored": 0}
    skipped: list[dict] = []
    if d["apply"]:
        writable = inventory_group_ids(request.user)
        staff = request.user.is_staff
        with transaction.atomic():
            for c in misplaced:
                if not staff and c.group_id not in writable:
                    # another group's bottle: leave it where it is recorded and say so
                    skipped.append({**_row(c), "reason": "belongs to another group"})
                    continue
                services.move(c, loc, request.user, note="Found during stock-take")
                applied["moved"] += 1
            for c in present + misplaced:  # anyone may set a status
                if c.status == ContainerStatus.MISSING:
                    services.set_status(
                        c, ContainerStatus.AVAILABLE, request.user, note="Found during stock-take"
                    )
                    applied["restored"] += 1
            for c in missing:
                if staff or c.group_id in writable:
                    services.set_status(
                        c,
                        ContainerStatus.MISSING,
                        request.user,
                        note=f"Not found at {loc.path} during stock-take",
                    )
                    applied["marked_missing"] += 1
    return Response(
        {
            "location": loc.path,
            "present": [_row(c) for c in present],
            "misplaced": [_row(c) for c in misplaced],
            "missing": [_row(c) for c in missing],
            "unknown": unknown,
            "applied": applied if d["apply"] else None,
            "skipped": skipped,
        }
    )
