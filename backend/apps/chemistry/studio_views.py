"""Structure studio API: conversions, 3D, QM inputs, local xtb/CREST jobs."""

from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import compchem, compute
from .models import ComputeJob
from .rdkit_utils import InvalidStructure

OUTPUTS = {"ids", "xyz", "orca", "gaussian", "xtb", "crest"}


class StudioSerializer(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False)  # molfile headers are positional
    format = serializers.ChoiceField(
        choices=["auto", "smiles", "mol", "sdf", "cdxml", "inchi"], default="auto"
    )
    outputs = serializers.ListField(
        child=serializers.ChoiceField(choices=sorted(OUTPUTS)), default=["ids"]
    )
    options = serializers.DictField(required=False, default=dict)


@api_view(["POST"])
def studio(request):
    """Convert a structure (SMILES, molfile, ChemDraw CDXML, InChI) into identifiers, a 3D
    geometry (XYZ/SDF) and ready-to-run inputs for ORCA, Gaussian, xtb and CREST."""
    s = StudioSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    try:
        return Response(
            compchem.describe(
                d["structure"], d["format"], outputs=tuple(d["outputs"]), opts=d["options"]
            )
        )
    except InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e


@api_view(["GET"])
def compute_availability(request):
    """Which local programs are installed on the server."""
    info = compute.availability()
    if not request.user.is_staff:
        info.pop("xtb_path", None)
        info.pop("crest_path", None)
    return Response(info)


class ComputeJobSerializer(serializers.ModelSerializer):
    structure = serializers.CharField(write_only=True, required=False, trim_whitespace=False)

    class Meta:
        model = ComputeJob
        fields = [
            "id",
            "kind",
            "title",
            "smiles",
            "structure",
            "input_xyz",
            "options",
            "status",
            "error",
            "log",
            "result_xyz",
            "energy_eh",
            "ensemble",
            "experiment",
            "created_at",
            "started_at",
            "finished_at",
        ]
        read_only_fields = [
            "smiles",
            "status",
            "error",
            "log",
            "result_xyz",
            "energy_eh",
            "ensemble",
            "started_at",
            "finished_at",
        ]
        extra_kwargs = {"input_xyz": {"required": False}}

    def validate(self, attrs):
        kind = attrs["kind"]
        if not compute.binary("xtb" if kind == "xtb_opt" else "crest"):
            raise ValidationError(
                {
                    "kind": f"{'xtb' if kind == 'xtb_opt' else 'CREST'} is not installed "
                    "on this server."
                }
            )
        structure = attrs.pop("structure", "")
        opts = attrs.get("options") or {}
        if not attrs.get("input_xyz"):
            if not structure:
                raise ValidationError("Give a structure or an XYZ geometry.")
            try:
                res = compchem.describe(structure, outputs=("xyz",), opts=opts)
            except InvalidStructure as e:
                raise ValidationError({"structure": str(e)}) from e
            attrs["input_xyz"] = res["xyz"]
            attrs["smiles"] = res["molecules"][0]["smiles"]
            opts.setdefault("charge", res["charge"])
            opts.setdefault("multiplicity", res["multiplicity"])
            attrs["options"] = opts
        n_atoms = int(attrs["input_xyz"].strip().splitlines()[0])
        if n_atoms > compute.MAX_ATOMS:
            raise ValidationError(f"Too large for a local job (max {compute.MAX_ATOMS} atoms).")
        return attrs


class ComputeJobViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Your xtb/CREST jobs (each user sees their own; staff see all)."""

    serializer_class = ComputeJobSerializer

    def get_queryset(self):
        qs = ComputeJob.objects.all()
        return qs if self.request.user.is_staff else qs.filter(user=self.request.user)

    def perform_create(self, serializer):
        active = ComputeJob.objects.filter(
            user=self.request.user, status__in=["queued", "running"]
        ).count()
        if active >= 3:
            raise ValidationError("You already have 3 jobs waiting or running.")
        job = serializer.save(user=self.request.user)
        compute.dispatch(job)
