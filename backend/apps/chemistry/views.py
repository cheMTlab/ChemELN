from django.db.models import Count
from django.http import HttpResponse
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import SAFE_METHODS, BasePermission, IsAuthenticated
from rest_framework.response import Response

from apps.orgs.permissions import IsContributorOrReadOnly, inventory_group_ids

from . import pubchem, rdkit_utils, search
from .models import Compound, SafetyDataSheet
from .serializers import CompoundSerializer, SafetyDataSheetSerializer

SEARCH_PARAMS = [
    OpenApiParameter("q", str, description="Name, synonym, CAS, formula or InChIKey"),
    OpenApiParameter("substructure", str, description="SMILES, SMARTS or molfile"),
    OpenApiParameter("similar", str, description="SMILES or molfile"),
    OpenApiParameter(
        "exact", str, description="SMILES or molfile: the same molecule (InChIKey or SMILES)"
    ),
    OpenApiParameter(
        "threshold",
        float,
        description="Similarity threshold 0-1 (default 0.5); see search.similarity_scores",
    ),
]


def apply_structure_search(qs, params, context: dict):
    """Shared by compound and container search. Returns a filtered Compound queryset."""
    try:
        if q := params.get("q"):
            qs = search.text_filter(qs, q)
        if sub := params.get("substructure"):
            qs = search.substructure_filter(qs, sub)
        if exact := params.get("exact"):
            qs = search.exact_filter(qs, exact)
        if sim := params.get("similar"):
            scores = search.similarity_scores(qs, sim, _threshold(params))
            context["similarity"] = scores
            qs = qs.filter(id__in=list(scores))
    except rdkit_utils.InvalidStructure as exc:
        raise ValidationError({"structure": str(exc)}) from exc
    return qs


def _available_compounds(user):
    """Compounds with a bottle the user can see that is on the shelf and usable (abspace
    `available=true` of the reagent search; ChemELN also counts almost finished and in use)."""
    from apps.inventory.models import ContainerStatus
    from apps.inventory.views import visible_containers

    usable = (
        ContainerStatus.AVAILABLE,
        ContainerStatus.ALMOST_FINISHED_AUTO,
        ContainerStatus.ALMOST_FINISHED,
        ContainerStatus.IN_USE,
    )
    return (
        visible_containers(user)
        .filter(trashed_at__isnull=True, status__in=usable)
        .values("compound_id")
    )


def _threshold(params) -> float:
    try:
        value = float(params.get("threshold", 0.5))
    except ValueError:
        value = -1
    if not 0 <= value <= 1:
        raise ValidationError({"threshold": "Must be a number between 0 and 1"})
    return value


@extend_schema(
    parameters=[
        *SEARCH_PARAMS,
        OpenApiParameter(
            "available", bool, description="Only compounds with a usable bottle (reagent search)"
        ),
    ]
)
class CompoundViewSet(viewsets.ModelViewSet):
    serializer_class = CompoundSerializer
    permission_classes = [IsContributorOrReadOnly]
    _search_context: dict

    def get_queryset(self):
        self._search_context = {}
        qs = Compound.objects.prefetch_related("sds").annotate(container_count=Count("containers"))
        if self.action == "list":
            qs = apply_structure_search(qs, self.request.query_params, self._search_context)
            if self.request.query_params.get("available") in ("1", "true"):
                qs = qs.filter(id__in=_available_compounds(self.request.user))
        return qs.order_by("name", "id")

    def list(self, request, *args, **kwargs):
        qs = self.filter_queryset(self.get_queryset())
        scores = self._search_context.get("similarity")
        if scores:  # best match first, unpaginated (already capped)
            items = sorted(qs, key=lambda c: -scores[c.id])
            data = self.get_serializer(items, many=True).data
            return Response({"count": len(data), "next": None, "previous": None, "results": data})
        return super().list(request, *args, **kwargs)

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        ctx.update(getattr(self, "_search_context", {}))
        return ctx

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    def perform_destroy(self, instance):
        if not self.request.user.is_staff:
            raise PermissionDenied("Only administrators can delete compounds.")
        if instance.containers.exists():
            raise ValidationError("This compound still has containers.")
        instance.delete()

    @extend_schema(responses={(200, "image/svg+xml"): str})
    @action(detail=True, methods=["get"])
    def depict(self, request, pk=None):
        compound = self.get_object()
        if not compound.smiles:
            return HttpResponse(status=204)
        try:
            svg = rdkit_utils.to_svg(compound.molfile or compound.smiles)
        except rdkit_utils.InvalidStructure:
            try:  # a stored molfile RDKit cannot read: draw from the SMILES
                svg = rdkit_utils.to_svg(compound.smiles)
            except rdkit_utils.InvalidStructure:
                return HttpResponse(status=204)
        res = HttpResponse(svg, content_type="image/svg+xml")
        res["Cache-Control"] = "private, max-age=3600"
        return res

    @extend_schema(
        parameters=[
            OpenApiParameter("q", str, required=True),
            OpenApiParameter("kind", str, enum=["auto", "name", "cas", "smiles"]),
        ]
    )
    @action(detail=False, methods=["get"])
    def lookup(self, request):
        """Pre-fill data from PubChem (only when the administrator enabled external lookups)."""
        q = request.query_params.get("q", "").strip()
        if not q:
            raise ValidationError({"q": "Required"})
        try:
            data = pubchem.lookup(q, request.query_params.get("kind", "auto"))
        except pubchem.LookupDisabled:
            return Response(
                {"detail": "External lookups are disabled on this instance."},
                status=status.HTTP_403_FORBIDDEN,
            )
        except pubchem.NotFound:
            return Response({"detail": "Not found in PubChem."}, status=404)
        except OSError:
            return Response({"detail": "PubChem could not be reached."}, status=502)
        existing = None
        if data.get("inchikey"):
            existing = Compound.objects.filter(inchikey=data["inchikey"]).first()
        data["existing_id"] = str(existing.id) if existing else None
        return Response(data)

    @action(
        detail=True, methods=["post"], url_path="find-sds", permission_classes=[IsAuthenticated]
    )
    def find_sds(self, request, pk=None):
        """Find the public safety summary (PubChem LCSS) by structure; only the structure (SMILES)
        is sent, and only when external lookups are on."""
        comp = self.get_object()
        if not comp.pubchem_cid:
            if not comp.smiles:
                raise ValidationError({"detail": "No structure to look up."})
            try:
                props = pubchem.properties_by_smiles(comp.smiles)
            except pubchem.LookupDisabled:
                raise ValidationError(
                    {"detail": "Looking up PubChem is switched off here: add the SDS link by hand."}
                ) from None
            except pubchem.NotFound:
                raise ValidationError(
                    {"detail": "PubChem has no record of this structure."}
                ) from None
            except OSError:
                raise ValidationError({"detail": "PubChem could not be reached."}) from None
            comp.pubchem_cid = props.get("CID")
            comp.save(update_fields=["pubchem_cid", "updated_at"])
        return Response(
            {"url": f"https://pubchem.ncbi.nlm.nih.gov/compound/{comp.pubchem_cid}#datasheet=LCSS"}
        )


class AnyoneAddsSds(BasePermission):
    """Everyone signed in may add an SDS (a link or a file); contributors change or remove."""

    def has_permission(self, request, view):
        if not request.user.is_authenticated:
            return False
        if request.method in SAFE_METHODS or request.method == "POST":
            return True
        return request.user.is_staff or bool(inventory_group_ids(request.user))


class SafetyDataSheetViewSet(viewsets.ModelViewSet):
    queryset = SafetyDataSheet.objects.all()
    serializer_class = SafetyDataSheetSerializer
    permission_classes = [AnyoneAddsSds]
    parser_classes = [JSONParser, MultiPartParser, FormParser]


class DepictInput(serializers.Serializer):
    smiles = serializers.ListField(child=serializers.CharField(allow_blank=True), max_length=40)
    bond_length = serializers.FloatField(default=26, min_value=10, max_value=60)


@extend_schema(request=DepictInput, responses=serializers.DictField())
@api_view(["POST"])
def depict_many(request):
    """Draw several structures at the same bond length (for reaction schemes)."""
    ser = DepictInput(data=request.data)
    ser.is_valid(raise_exception=True)
    items = []
    for smi in ser.validated_data["smiles"]:
        try:
            svg, w, h = rdkit_utils.to_svg_fixed(smi, ser.validated_data["bond_length"])
            items.append({"svg": svg, "width": w, "height": h})
        except (rdkit_utils.InvalidStructure, ValueError, RuntimeError):
            items.append({"svg": "", "width": 0, "height": 0})
    return Response({"items": items})


class StructureInput(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False)  # molfile headers are positional


@extend_schema(
    request=StructureInput,
    responses=serializers.DictField(),
    description="Calculate formula, MW, InChIKey and an SVG drawing (for live form previews).",
)
@api_view(["POST"])
def analyse_structure(request):
    ser = StructureInput(data=request.data)
    ser.is_valid(raise_exception=True)
    try:
        info = rdkit_utils.analyse(ser.validated_data["structure"])
    except rdkit_utils.InvalidStructure as exc:
        raise ValidationError({"structure": str(exc)}) from exc
    existing = Compound.objects.filter(inchikey=info.inchikey).first() if info.inchikey else None
    return Response(
        {
            "smiles": info.smiles,
            "inchikey": info.inchikey,
            "formula": info.formula,
            "mw": info.mw,
            "exact_mass": info.exact_mass,
            "svg": rdkit_utils.to_svg(info.molfile),
            "existing_id": str(existing.id) if existing else None,
        }
    )


class SpeciesInput(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False, help_text="SMILES or molfile")


@extend_schema(request=SpeciesInput, responses=serializers.DictField())
@api_view(["POST"])
def species(request):
    """One species of several parts (a salt, a complex with counter-ions, a hydrate): display,
    formula, molar mass, charge balance and its parts (see chemistry.species)."""
    from . import species as sp

    ser = SpeciesInput(data=request.data)
    ser.is_valid(raise_exception=True)
    try:
        return Response(sp.describe_species(ser.validated_data["structure"]))
    except rdkit_utils.InvalidStructure as exc:
        raise ValidationError({"structure": str(exc)}) from exc


class MetalsInput(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False, help_text="SMILES or molfile")
    oxidation_states = serializers.DictField(
        child=serializers.IntegerField(min_value=-4, max_value=9),
        required=False,
        help_text="metal atom index → oxidation state to set",
    )


@extend_schema(request=MetalsInput, responses=serializers.DictField())
@api_view(["POST"])
def metal_complex(request):
    """A drawing with metals read as a complex: each metal's oxidation state, d-electron count,
    coordination number and geometry, the charge and formula; optionally set oxidation states
    (the metal's charge follows). Returns the normalised molfile for the editor."""
    from rdkit import Chem
    from rdkit.Chem import Descriptors, rdMolDescriptors

    from . import metals
    from .stereo import editor_molblock

    ser = MetalsInput(data=request.data)
    ser.is_valid(raise_exception=True)
    try:
        reading = metals.prepare(rdkit_utils.unwrap(ser.validated_data["structure"]))
    except ValueError as exc:
        raise ValidationError({"structure": str(exc)}) from exc
    mol = reading.mol
    for key, value in (ser.validated_data.get("oxidation_states") or {}).items():
        try:
            mol = metals.set_oxidation_state(mol, int(key), value)
        except (ValueError, IndexError, RuntimeError) as exc:
            raise ValidationError({"oxidation_states": f"atom {key}: {exc}"}) from exc
    try:
        molfile = editor_molblock(mol)
    except Exception:  # noqa: BLE001 - a layout problem never blocks the answer
        molfile = Chem.MolToMolBlock(mol)
    return Response(
        {
            "smiles": Chem.MolToSmiles(mol),
            "molfile": molfile,
            "formula": rdMolDescriptors.CalcMolFormula(mol),
            "mw": round(Descriptors.MolWt(mol), 4),
            "charge": Chem.GetFormalCharge(mol),
            "metals": metals.describe(mol),
            "notes": reading.notes,
        }
    )
