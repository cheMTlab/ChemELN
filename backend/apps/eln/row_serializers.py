"""Serializers of the abspace reaction tables: rows (ReactionComponentIn / ComponentUpdate), batch,
order, inventory links, solvents, conditions, the stoichiometry calculator; and the shapes of the
inventory links shown in a row (LinkedCompound, LinkedContainer, CompoundBottles)."""

from __future__ import annotations

import re

from rdkit import Chem
from rest_framework import serializers

from .chem import MAX_SMILES

ROW_ROLES = ["reactant", "product", "catalyst", "solvent"]
SCHEME_DISPLAYS = ["structure", "text"]
SCHEME_PLACES = ["side", "above", "below", "hidden"]
NOT_NULL = ("role", "is_substrate", "step", "name", "is_internal_standard", "is_overall_limiting")
AMOUNT_MAX = 9_999_999_999.9999


def checked_smiles(value):
    """abspace _checked_smiles: blank → None, too long or unreadable → error."""
    if value is None or not str(value).strip():
        return None
    value = str(value).strip()
    if len(value) > MAX_SMILES:
        raise serializers.ValidationError(f"SMILES longer than {MAX_SMILES} characters")
    if Chem.MolFromSmiles(value) is None:
        raise serializers.ValidationError("Invalid SMILES: RDKit cannot read the structure")
    return value


def _num(min_value=0.0, max_value=AMOUNT_MAX, positive=False, **kw):
    class _Field(serializers.FloatField):
        def to_internal_value(self, data):
            value = super().to_internal_value(data)
            if positive and value <= 0:
                raise serializers.ValidationError("Must be greater than 0.")
            return value

    return _Field(min_value=min_value, max_value=max_value, allow_null=True, required=False, **kw)


def _text(n, **kw):
    return serializers.CharField(
        max_length=n, allow_null=True, allow_blank=True, required=False, trim_whitespace=False, **kw
    )


class OutcomeSerializer(serializers.Serializer):
    label = serializers.CharField(min_length=1, max_length=24)
    value = serializers.CharField(min_length=1, max_length=40)


class ComponentUpdateSerializer(serializers.Serializer):
    """PATCH …/components/{cid}: only the fields sent; null clears the optional ones."""

    role = serializers.ChoiceField(choices=ROW_ROLES, required=False, allow_null=True)
    is_substrate = serializers.BooleanField(required=False, allow_null=True)
    step = serializers.IntegerField(min_value=1, max_value=32767, required=False, allow_null=True)
    name = serializers.CharField(max_length=300, required=False, allow_null=True)
    alternate_name = _text(300)
    smiles = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    molecular_weight = _num(max_value=99_999_999, positive=True)
    density = _num(max_value=999_999.9999, positive=True)
    purity_or_concentration = _text(64)
    equivalents = _num(max_value=999_999.9999)
    mmol_value = _num()
    mass_value = _num()
    mass_unit = _text(16)
    volume_value = _num()
    volume_unit = _text(16)
    concentration_solvent = _text(100)
    actual_mass_value = _num()
    actual_mass_unit = _text(16)
    yield_percent = _num(max_value=999_999)
    outcomes = OutcomeSerializer(many=True, required=False, allow_null=True)
    source_lot_number = _text(100)
    source_supplier = _text(200)
    scheme_display = serializers.ChoiceField(
        choices=SCHEME_DISPLAYS, required=False, allow_null=True
    )
    scheme_place = serializers.ChoiceField(choices=SCHEME_PLACES, required=False, allow_null=True)
    scheme_label = _text(200)
    is_internal_standard = serializers.BooleanField(required=False, allow_null=True)
    is_overall_limiting = serializers.BooleanField(required=False, allow_null=True)
    # ChemELN-only: characterisation of a product, what happened at the bench
    characterization = serializers.DictField(required=False, allow_null=True)
    notes = _text(255)
    addition = _text(200)
    used_mass_mg = _num()
    used_volume_ml = _num()
    product_purity = _num(max_value=100)

    def validate_smiles(self, value):
        return checked_smiles(value)

    def validate_outcomes(self, value):
        if value is not None and len(value) > 12:
            raise serializers.ValidationError("At most 12 results.")
        return value

    def validate_characterization(self, value):
        from .serializers import ComponentSerializer

        return {} if value is None else ComponentSerializer().validate_characterization(value)

    def validate(self, attrs):
        for f in NOT_NULL:
            if f in attrs and attrs[f] is None:
                raise serializers.ValidationError({f: f"{f} cannot be null"})
        if "name" in attrs and not attrs["name"].strip():
            raise serializers.ValidationError({"name": "The name cannot be empty"})
        return attrs


class ComponentInSerializer(ComponentUpdateSerializer):
    """POST …/components (abspace ReactionComponentIn)."""

    role = serializers.ChoiceField(choices=ROW_ROLES, default="reactant")
    is_substrate = serializers.BooleanField(default=False)
    step = serializers.IntegerField(min_value=1, max_value=32767, default=1)
    name = serializers.CharField(max_length=300)
    compound_id = serializers.UUIDField(required=False, allow_null=True)
    container_id = serializers.UUIDField(required=False, allow_null=True)
    source_component_id = serializers.UUIDField(required=False, allow_null=True)
    is_internal_standard = serializers.BooleanField(default=False)
    is_overall_limiting = serializers.BooleanField(default=False)

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if attrs.get("role") == "catalyst" and attrs.get("is_internal_standard"):
            raise serializers.ValidationError(
                {"detail": "A row is a catalyst or an internal standard, not both"}
            )
        if attrs.get("role") == "product" and attrs.get("is_overall_limiting"):
            raise serializers.ValidationError(
                {"detail": "A product cannot be the limiting reactant of the reaction"}
            )
        return attrs


class BatchItemSerializer(serializers.Serializer):
    component_id = serializers.UUIDField()
    equivalents = _num(max_value=999_999.9999)
    mmol_value = _num()
    mass_value = _num()
    volume_value = _num()
    yield_percent = _num(max_value=999_999)
    is_substrate = serializers.BooleanField(required=False)


class OrderSerializer(serializers.Serializer):
    ids = serializers.ListField(child=serializers.CharField(), min_length=1, max_length=500)


class LinkSerializer(serializers.Serializer):
    compound_id = serializers.UUIDField(required=False, allow_null=True)
    container_id = serializers.UUIDField(required=False, allow_null=True)


_LETTER = re.compile(r"^[A-Z]{1,2}$")


def _letter(value):
    if value is None:
        return None
    if not _LETTER.match(value):
        raise serializers.ValidationError("A variant letter: A to Z, then AA…")
    return value


class SolventUpdateSerializer(serializers.Serializer):
    step = serializers.IntegerField(min_value=1, max_value=32767, required=False)
    name = serializers.CharField(max_length=200, required=False)
    scheme_display = serializers.ChoiceField(
        choices=SCHEME_DISPLAYS, required=False, allow_null=True
    )
    scheme_place = serializers.ChoiceField(choices=SCHEME_PLACES, required=False, allow_null=True)
    volume_text = _text(64)
    volume_value = _num()
    volume_unit = _text(16)
    ratio = _text(32)
    concentration = _text(64)
    concentration_value = _num()
    concentration_unit = serializers.ChoiceField(
        choices=["M", "mM"], required=False, allow_null=True
    )
    screening = serializers.CharField(
        max_length=2, required=False, allow_null=True, allow_blank=True
    )

    def validate_screening(self, value):
        return _letter(value)


class SolventCreateSerializer(SolventUpdateSerializer):
    name = serializers.CharField(max_length=200, required=False, allow_blank=True)
    compound_id = serializers.UUIDField(required=False, allow_null=True)
    container_id = serializers.UUIDField(required=False, allow_null=True)

    def validate(self, attrs):
        if not (attrs.get("name") or "").strip() and not attrs.get("compound_id"):
            raise serializers.ValidationError({"name": "Write the name of the solvent"})
        return attrs


class ConditionSerializer(serializers.Serializer):
    step = serializers.IntegerField(min_value=1, max_value=32767, required=False)
    event = _text(100)
    temperature = _text(100)
    duration = _text(100)
    heat_cooling_source = _text(100)
    info = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    screening = serializers.CharField(
        max_length=2, required=False, allow_null=True, allow_blank=True
    )
    scheme_display = serializers.ChoiceField(choices=["text"], required=False, allow_null=True)
    scheme_place = serializers.ChoiceField(choices=SCHEME_PLACES, required=False, allow_null=True)

    def validate_screening(self, value):
        return _letter(value)


class AnalysisSerializer(serializers.Serializer):
    """An analysis block (abspace AnalysisCreate / AnalysisUpdate): parameters as
    "Key: value, Key: value"; null clears the optional fields; the name cannot be empty."""

    name = serializers.CharField(max_length=200)
    document_type = _text(64)
    parameters = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    result_type = _text(100)
    result_value = serializers.CharField(required=False, allow_null=True, allow_blank=True)
    component_id = serializers.UUIDField(required=False, allow_null=True)


class StoichiometrySerializer(serializers.Serializer):
    limiting_mmol = serializers.FloatField(required=False, allow_null=True, min_value=0)
    limiting_mass_mg = serializers.FloatField(required=False, allow_null=True, min_value=0)
    limiting_mw = serializers.FloatField(required=False, allow_null=True, min_value=0)
    limiting_equivalents = serializers.FloatField(default=1.0)
    target_mw = serializers.FloatField()
    equivalents = serializers.FloatField(default=1.0)
    density = serializers.FloatField(required=False, allow_null=True)
    molarity = serializers.FloatField(required=False, allow_null=True)
    purity_percent = serializers.FloatField(default=100.0)

    def validate(self, d):
        for f in ("limiting_equivalents", "target_mw", "equivalents"):
            if d.get(f) is not None and d[f] <= 0:
                raise serializers.ValidationError({f: "Must be greater than 0."})
        for f in ("density", "molarity", "limiting_mw"):
            if d.get(f) is not None and d[f] <= 0:
                raise serializers.ValidationError({f: "Must be greater than 0."})
        if not 0 < d["purity_percent"] <= 100:
            raise serializers.ValidationError({"purity_percent": "Between 0 and 100."})
        mass = d.get("limiting_mass_mg") is not None
        if (d.get("limiting_mmol") is not None) == mass:
            raise serializers.ValidationError(
                "give either limiting_mmol or limiting_mass_mg with limiting_mw, not both"
            )
        if mass and d.get("limiting_mw") is None:
            raise serializers.ValidationError("limiting_mw is also required with limiting_mass_mg")
        if d.get("density") is not None and d.get("molarity") is not None:
            raise serializers.ValidationError(
                "give either density (pure liquid) or molarity (solution), not both"
            )
        return d


class StoichiometryResultSerializer(serializers.Serializer):
    mmol = serializers.FloatField()
    mass_mg = serializers.FloatField()
    volume_uL = serializers.FloatField(allow_null=True)
    volume_mL = serializers.FloatField(allow_null=True)


# --- shapes of the inventory links ---------------------------------------------------------------


def special_hazards(codes) -> list[dict]:
    """abspace chemistry/hazards.special_hazards: CMR and very toxic H codes."""
    table = (
        ("H350", "Carcinogenic", True),
        ("H340", "Mutagenic", True),
        ("H360", "Toxic to reproduction", True),
        ("H300", "Fatal if swallowed", True),
        ("H310", "Fatal in contact with skin", True),
        ("H330", "Fatal if inhaled", True),
        ("H370", "Causes damage to organs", True),
        ("H351", "Suspected carcinogen", False),
        ("H341", "Suspected mutagen", False),
        ("H361", "Suspected reproductive toxicant", False),
        ("H362", "May harm breast-fed children", False),
    )
    found = set()
    for item in codes or []:
        for part in str(item).split("+"):
            if m := re.match(r"H\d{3}", part.strip().upper()):
                found.add(m.group(0))
    return [{"code": c, "label": label, "severe": s} for c, label, s in table if c in found]


def compound_out(compound, container=None) -> dict | None:
    from .scheme import internal_code

    if compound is None:
        return None
    return {
        "id": str(compound.id),
        "internal_code": internal_code(compound, container),
        "name": compound.name,
        "smiles": compound.smiles or None,
        "molecular_weight": compound.mw,
        "density": compound.density,
        "ghs_pictograms": list(compound.ghs_pictograms or []),
        "signal_word": compound.signal_word or None,
        "hazard_codes": list(compound.h_statements or []),
        "special_hazards": special_hazards(compound.h_statements),
    }


def _holder(container) -> str | None:
    return container.in_use_by.display_name if container.in_use_by_id else None


def container_out(container) -> dict | None:
    if container is None:
        return None
    return {
        "id": str(container.id),
        "barcode": container.barcode,
        "location_code": container.location.name if container.location_id else None,
        "quantity": f"{container.amount.normalize():f} {container.unit}",
        "held_by": _holder(container),
        "held_since": container.status_at if container.in_use_by_id else None,
    }


def compound_bottles(compound, container) -> dict | None:
    """Linked to a compound and not to a bottle: its available bottles (count, location when they
    all share one, holder when there is one bottle)."""
    if compound is None or container is not None:
        return None
    from apps.inventory.models import Container

    usable = list(
        Container.objects.filter(
            compound=compound, status="available", trashed_at__isnull=True
        ).select_related("location", "in_use_by")
    )
    if not usable:
        return None
    locations = {c.location.name if c.location_id else None for c in usable}
    return {
        "count": len(usable),
        "location_code": next(iter(locations)) if len(locations) == 1 else None,
        "held_by": _holder(usable[0]) if len(usable) == 1 else None,
    }


def _ro(field_class, **kw):
    return field_class(read_only=True, allow_null=True, **kw)


class LinkedCompoundSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    internal_code = _ro(serializers.CharField)
    name = serializers.CharField()
    smiles = _ro(serializers.CharField)
    molecular_weight = _ro(serializers.FloatField)
    density = _ro(serializers.FloatField)
    ghs_pictograms = serializers.ListField(child=serializers.CharField())
    signal_word = _ro(serializers.CharField)
    hazard_codes = serializers.ListField(child=serializers.CharField())
    special_hazards = serializers.ListField(child=serializers.DictField())


class LinkedContainerSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    barcode = serializers.CharField()
    location_code = _ro(serializers.CharField)
    quantity = serializers.CharField()
    held_by = _ro(serializers.CharField)
    held_since = _ro(serializers.DateTimeField)


class CompoundBottlesSerializer(serializers.Serializer):
    count = serializers.IntegerField()
    location_code = _ro(serializers.CharField)
    held_by = _ro(serializers.CharField)


class SolventSerializer(serializers.Serializer):
    """A solvent row as the page reads it (abspace ReactionSolventOut)."""

    id = serializers.UUIDField(read_only=True)
    experiment_id = serializers.UUIDField(read_only=True)
    step = serializers.IntegerField(read_only=True)
    name = serializers.CharField(read_only=True)
    volume_text = _ro(serializers.CharField)
    volume_value = _ro(serializers.FloatField)
    volume_unit = _ro(serializers.CharField)
    ratio = _ro(serializers.CharField)
    concentration = _ro(serializers.CharField)
    concentration_value = _ro(serializers.FloatField)
    concentration_unit = _ro(serializers.CharField)
    screening = _ro(serializers.CharField)
    compound_id = _ro(serializers.UUIDField)
    container_id = _ro(serializers.UUIDField)
    compound = LinkedCompoundSerializer(read_only=True, allow_null=True)
    container = LinkedContainerSerializer(read_only=True, allow_null=True)
    compound_bottles = CompoundBottlesSerializer(read_only=True, allow_null=True)
    scheme_display = _ro(serializers.CharField)
    scheme_place = _ro(serializers.CharField)
    smiles = _ro(serializers.CharField)

    def to_representation(self, s):
        from .scheme_sync import solvent_smiles

        def blank(v):
            return v or None

        return {
            "id": str(s.id),
            "experiment_id": str(s.experiment_id),
            "step": s.step,
            "name": s.name,
            "volume_text": blank(s.volume_text),
            "volume_value": float(s.volume_value) if s.volume_value is not None else None,
            "volume_unit": blank(s.volume_unit),
            "ratio": blank(s.ratio),
            "concentration": blank(s.concentration),
            "concentration_value": float(s.concentration_value)
            if s.concentration_value is not None
            else None,
            "concentration_unit": blank(s.concentration_unit),
            "screening": blank(s.screening),
            "compound_id": str(s.compound_id) if s.compound_id else None,
            "container_id": str(s.container_id) if s.container_id else None,
            "compound": compound_out(s.compound, s.container),
            "container": container_out(s.container),
            "compound_bottles": compound_bottles(s.compound, s.container),
            "scheme_display": blank(s.scheme_display),
            "scheme_place": blank(s.scheme_place),
            "smiles": (s.compound.smiles if s.compound_id else None) or solvent_smiles(s.name),
        }


class ConditionOutSerializer(serializers.Serializer):
    id = serializers.UUIDField(read_only=True)
    experiment_id = serializers.UUIDField(read_only=True)
    step = serializers.IntegerField(read_only=True)
    event = _ro(serializers.CharField)
    temperature = _ro(serializers.CharField)
    duration = _ro(serializers.CharField)
    heat_cooling_source = _ro(serializers.CharField)
    info = _ro(serializers.CharField)
    screening = _ro(serializers.CharField)
    scheme_display = _ro(serializers.CharField)
    scheme_place = _ro(serializers.CharField)

    def to_representation(self, c):
        return {
            "id": str(c.id),
            "experiment_id": str(c.experiment_id),
            "step": c.step,
            "event": c.event or None,
            "temperature": c.temperature or None,
            "duration": c.duration or None,
            "heat_cooling_source": c.heat_cooling_source or None,
            "info": c.info or None,
            "screening": c.screening or None,
            "scheme_display": c.scheme_display or None,
            "scheme_place": c.scheme_place or None,
        }


class AnalysisOutSerializer(serializers.Serializer):
    id = serializers.UUIDField(read_only=True)
    experiment_id = serializers.UUIDField(read_only=True)
    name = serializers.CharField(read_only=True)
    document_type = _ro(serializers.CharField)
    parameters = _ro(serializers.CharField)
    result_type = _ro(serializers.CharField)
    result_value = _ro(serializers.CharField)
    component_id = _ro(serializers.UUIDField)

    def to_representation(self, a):
        return {
            "id": str(a.id),
            "experiment_id": str(a.experiment_id),
            "name": a.name,
            "document_type": a.document_type or None,
            "parameters": a.parameters or None,
            "result_type": a.result_type or None,
            "result_value": a.result_value or None,
            "component_id": str(a.component_id) if a.component_id else None,
        }
