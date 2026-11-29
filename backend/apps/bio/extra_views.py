"""Enzymes, plasmid tracking, freezer box maps and the biology overview."""

import re
from collections import Counter

from django.db.models import Count
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.decorators import action, api_view
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from apps.orgs.permissions import visible_group_ids, writable_group_ids

from . import ec
from .models import BioSample, Enzyme, Oligo, Plasmid, PlasmidEvent, PlasmidEventKind, Plate, Strain
from .serializers import GroupWritable
from .views import _GroupViewSet, _visible


class EnzymeSerializer(GroupWritable):
    ec_info = serializers.SerializerMethodField()
    location_path = serializers.CharField(source="location.path", read_only=True, default="")
    plasmid_code = serializers.CharField(
        source="expression_plasmid.code", read_only=True, default=""
    )
    strain_code = serializers.CharField(source="expression_strain.code", read_only=True, default="")

    class Meta:
        model = Enzyme
        fields = [
            "id",
            "code",
            "group",
            "group_name",
            "name",
            "ec_number",
            "ec_class",
            "ec_info",
            "systematic_name",
            "organism",
            "uniprot_id",
            "variant",
            "form",
            "supplier",
            "catalog_number",
            "lot_number",
            "concentration",
            "concentration_unit",
            "activity",
            "activity_unit",
            "specific_activity",
            "amount",
            "amount_unit",
            "storage_temperature",
            "location",
            "location_path",
            "box_position",
            "buffer",
            "cofactors",
            "optimum_ph",
            "optimum_temperature",
            "expression_plasmid",
            "plasmid_code",
            "expression_strain",
            "strain_code",
            "prepared_on",
            "expiry_date",
            "is_available",
            "notes",
            "created_at",
        ]
        read_only_fields = ["ec_class"]

    def get_ec_info(self, e) -> dict:
        return ec.classify(e.ec_number)

    def validate_ec_number(self, v):
        if v and not ec.EC_RE.match(v.strip()):
            raise serializers.ValidationError(
                "EC numbers look like 3.1.1.3 (use - for unknown levels)."
            )
        return v.strip()


class EnzymeViewSet(_GroupViewSet):
    """Enzyme registry with EC classification and storage."""

    model = Enzyme
    serializer_class = EnzymeSerializer
    search_fields = ("code", "name", "ec_number", "organism", "uniprot_id", "variant", "supplier")
    biosafety = False

    def get_queryset(self):
        qs = (
            super()
            .get_queryset()
            .select_related("location", "expression_plasmid", "expression_strain")
        )
        p = self.request.query_params
        if c := p.get("ec_class"):
            qs = qs.filter(ec_class=c)
        if t := p.get("storage"):
            qs = qs.filter(storage_temperature=t)
        if p.get("available") in ("1", "true"):
            qs = qs.filter(is_available=True)
        return qs

    @action(detail=False, methods=["get"])
    def classification(self, request):
        """EC tree with counts of the user's enzymes, for the browser."""
        counts = Counter(self.get_queryset().values_list("ec_number", flat=True))
        by_class: dict = {}
        for number, n in counts.items():
            info = ec.classify(number)
            if not info["valid"]:
                key = ("?", "Unclassified")
                sub = ""
            else:
                key = (info["class"], info["class_name"])
                sub = info["subclass"]
            entry = by_class.setdefault(
                key, {"class": key[0], "name": key[1], "count": 0, "subclasses": {}}
            )
            entry["count"] += n
            if sub:
                s = entry["subclasses"].setdefault(
                    sub, {"subclass": sub, "name": ec.SUBCLASSES.get(sub, ""), "count": 0}
                )
                s["count"] += n
        tree = []
        for c, name in ec.CLASSES.items():
            e = by_class.get((c, name), {"class": c, "name": name, "count": 0, "subclasses": {}})
            e["subclasses"] = sorted(e["subclasses"].values(), key=lambda s: s["subclass"])
            tree.append(e)
        if ("?", "Unclassified") in by_class:
            tree.append({**by_class[("?", "Unclassified")], "subclasses": []})
        return Response({"tree": tree, "common": ec.COMMON})


@api_view(["GET"])
def ec_lookup(request):
    return Response(ec.classify(request.query_params.get("ec", "")))


def _plasmid_node(p: Plasmid) -> dict:
    return {
        "id": str(p.id),
        "code": p.code,
        "name": p.name,
        "verified": p.verified,
        "size_bp": p.size_bp,
        "resistance": p.resistance,
    }


def plasmid_tracking(request, plasmid: Plasmid) -> dict:
    """Lineage (ancestors → descendants), event timeline, stocks and strains."""
    ancestors = []
    cur = plasmid.parent
    seen = {plasmid.id}
    while cur is not None and cur.id not in seen and len(ancestors) < 20:
        seen.add(cur.id)
        ancestors.append(_plasmid_node(cur))
        cur = cur.parent
    visible = visible_group_ids(request.user)

    def children(p, depth=0):
        if depth > 6:
            return []
        out = []
        for c in p.derivatives.all():
            if request.user.is_staff or c.group_id in visible:
                out.append({**_plasmid_node(c), "children": children(c, depth + 1)})
        return out

    samples = list(plasmid.samples.select_related("location").order_by("-created_at"))
    events = [
        {
            "id": str(e.id),
            "kind": e.kind,
            "label": e.get_kind_display(),
            "date": e.date,
            "note": e.note,
            "user": e.user.display_name if e.user else "",
            "created_at": e.created_at,
        }
        for e in plasmid.events.select_related("user")
    ]
    return {
        "plasmid": _plasmid_node(plasmid),
        "ancestors": list(reversed(ancestors)),
        "descendants": children(plasmid),
        "events": events,
        "stocks": [
            {
                "id": str(s.id),
                "barcode": s.barcode,
                "name": s.name,
                "kind": s.get_kind_display(),
                "location": s.location.path if s.location else "",
                "box_position": s.box_position,
                "concentration": s.concentration,
                "concentration_unit": s.concentration_unit,
                "volume_ul": s.volume_ul,
                "available": s.is_available,
                "prepared_on": s.prepared_on,
            }
            for s in samples
        ],
        "strains": [
            {"id": str(s.id), "code": s.code, "name": s.name, "organism": s.organism}
            for s in plasmid.strains.all()
        ],
        "enzymes": [
            {"id": str(e.id), "code": e.code, "name": e.name} for e in plasmid.enzymes.all()
        ],
        "summary": {
            "stocks_available": sum(1 for s in samples if s.is_available),
            "stocks_total": len(samples),
            "verified": plasmid.verified,
            "last_event": events[0]["label"] if events else "",
        },
    }


class PlasmidEventSerializer(serializers.ModelSerializer):
    class Meta:
        model = PlasmidEvent
        fields = ["id", "plasmid", "kind", "date", "note", "sample", "strain"]


def add_plasmid_actions(viewset_cls):
    """Attach tracking endpoints to the PlasmidViewSet."""

    @action(detail=True, methods=["get"])
    def tracking(self, request, pk=None):
        return Response(plasmid_tracking(request, self.get_object()))

    @action(detail=True, methods=["post"], url_path="log-event")
    def log_event(self, request, pk=None):
        p = self.get_object()
        if p.group_id not in writable_group_ids(request.user):
            raise PermissionDenied("You cannot change this plasmid.")
        s = PlasmidEventSerializer(data={**request.data, "plasmid": str(p.id)})
        s.is_valid(raise_exception=True)
        if s.validated_data["kind"] not in PlasmidEventKind.values:
            raise PermissionDenied()
        s.save(user=request.user)
        return Response(s.data, status=201)

    viewset_cls.tracking = tracking
    viewset_cls.log_event = log_event
    return viewset_cls


@api_view(["GET"])
def box_map(request):
    """Freezer box view: samples and enzymes of one location with their box positions."""
    from apps.locations.models import Location

    loc = get_object_or_404(Location, pk=request.query_params.get("location"))
    groups = None if request.user.is_staff else visible_group_ids(request.user)
    items = []
    for s in BioSample.objects.filter(location=loc).select_related("plasmid", "strain"):
        if groups is not None and s.group_id not in groups:
            continue
        items.append(
            {
                "type": "sample",
                "id": str(s.id),
                "position": s.box_position,
                "label": s.name,
                "code": s.barcode,
                "kind": s.kind,
                "available": s.is_available,
                "detail": s.plasmid.code if s.plasmid else (s.strain.code if s.strain else ""),
            }
        )
    for e in Enzyme.objects.filter(location=loc):
        if groups is not None and e.group_id not in groups:
            continue
        items.append(
            {
                "type": "enzyme",
                "id": str(e.id),
                "position": e.box_position,
                "label": e.name,
                "code": e.code,
                "kind": "enzyme",
                "available": e.is_available,
                "detail": e.ec_number,
            }
        )
    rows, cols = 9, 9
    for it in items:
        m = re.fullmatch(r"([A-Za-z])(\d{1,2})", it["position"] or "")
        if m:
            rows = max(rows, ord(m.group(1).upper()) - 64)
            cols = max(cols, int(m.group(2)))
    return Response(
        {"location": loc.path, "rows": min(rows, 26), "cols": min(cols, 26), "items": items}
    )


@api_view(["GET"])
def bio_overview(request):
    """Counts and distributions for the biology dashboard."""
    u = request.user
    plasmids = _visible(Plasmid.objects.all(), u, True)
    strains = _visible(Strain.objects.all(), u, True)
    samples = _visible(BioSample.objects.all(), u, False)
    enzymes = _visible(Enzyme.objects.all(), u, False)
    oligos = _visible(Oligo.objects.all(), u, False)
    plates = _visible(Plate.objects.all(), u, False)
    resist = Counter(
        r for lst in plasmids.values_list("resistance", flat=True) for r in (lst or [])
    )
    return Response(
        {
            "counts": {
                "plasmids": plasmids.count(),
                "verified_plasmids": plasmids.filter(verified=True).count(),
                "strains": strains.count(),
                "samples": samples.count(),
                "samples_available": samples.filter(is_available=True).count(),
                "enzymes": enzymes.count(),
                "oligos": oligos.count(),
                "plates": plates.count(),
            },
            "vector_types": [
                {"name": k or "Unspecified", "value": v}
                for k, v in Counter(plasmids.values_list("vector_type", flat=True)).most_common(8)
            ],
            "resistance": [{"name": k, "value": v} for k, v in resist.most_common(8)],
            "strain_kinds": [
                {"name": k, "value": v}
                for k, v in Counter(strains.values_list("kind", flat=True)).most_common()
            ],
            "biosafety": [
                {"name": f"BSL-{k}", "value": v}
                for k, v in sorted(
                    Counter(strains.values_list("biosafety_level", flat=True)).items()
                )
            ],
            "sample_kinds": [
                {"name": k, "value": v}
                for k, v in Counter(samples.values_list("kind", flat=True)).most_common()
            ],
            "enzyme_classes": [
                {"name": ec.CLASSES.get(k, "Unclassified"), "value": v}
                for k, v in sorted(Counter(enzymes.values_list("ec_class", flat=True)).items())
            ],
            "storage": [
                {"name": k, "value": v}
                for k, v in Counter(
                    enzymes.values_list("storage_temperature", flat=True)
                ).most_common()
            ],
            "freezers": [
                {"name": r["location__path"] or "No location", "value": r["n"]}
                for r in samples.values("location__path").annotate(n=Count("id")).order_by("-n")[:8]
            ],
            "recent_events": [
                {
                    "plasmid": e.plasmid.code,
                    "plasmid_id": str(e.plasmid_id),
                    "label": e.get_kind_display(),
                    "note": e.note,
                    "date": e.date,
                }
                for e in PlasmidEvent.objects.filter(plasmid__in=plasmids).select_related(
                    "plasmid"
                )[:10]
            ],
            "lineage_roots": plasmids.filter(parent__isnull=True)
            .annotate(n=Count("derivatives"))
            .filter(n__gt=0)
            .count(),
        }
    )
