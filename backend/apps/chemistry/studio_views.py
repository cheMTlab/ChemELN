"""Structure studio API: conversions, 3D, QM inputs, local xtb/CREST jobs."""

from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import compchem, compute, torsion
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


class ScanSerializer(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False)
    atoms = serializers.ListField(child=serializers.IntegerField(min_value=0), required=False)
    step = serializers.IntegerField(min_value=5, max_value=30, default=10)


@api_view(["POST"])
def dihedral_scan(request):
    """Without atoms: the rotatable bonds to choose from. With four atoms: a relaxed MMFF94 scan
    over 360° with the barrier, the Eyring half-life at 25 °C and the atropisomer class."""
    s = ScanSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    try:
        if not d.get("atoms"):
            return Response(torsion.dihedrals(d["structure"]))
        mol = compchem.read_any(d["structure"])[0]
        if mol.GetNumAtoms() > 80:
            raise ValidationError("Too large for a quick scan (max 80 heavy atoms).")
        return Response(torsion.scan(d["structure"], d["atoms"], d["step"]))
    except InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e


WORKFLOW_KINDS = [k for k, _ in ComputeJob.KINDS]


class StepSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=WORKFLOW_KINDS)
    options = serializers.DictField(required=False, default=dict)
    start_from = serializers.CharField(required=False, default="best", max_length=20)


class WorkflowSerializer(serializers.Serializer):
    title = serializers.CharField(required=False, allow_blank=True, default="", max_length=200)
    structure = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    input_xyz = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    options = serializers.DictField(required=False, default=dict)
    steps = StepSerializer(many=True)

    def validate_steps(self, steps):
        if not 1 <= len(steps) <= 6:
            raise serializers.ValidationError("A workflow has 1 to 6 steps.")
        for st in steps:
            if not compute.binary(compute.program(st["kind"])):
                name = "xtb" if compute.program(st["kind"]) == "xtb" else "CREST"
                raise serializers.ValidationError(f"{name} is not installed on this server.")
            rule = st["start_from"]
            if not (rule in ("best", "max") or rule.startswith("frame:")):
                raise serializers.ValidationError(f"Unknown starting geometry '{rule}'.")
        return steps


@api_view(["POST"])
def create_workflow(request):
    """A chain of xtb/CREST steps; each starts from the previous step's result (its best
    structure, its highest-energy frame such as a scan maximum, or a chosen frame)."""
    import uuid

    s = WorkflowSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    opts = d["options"]
    xyz, smiles = d.get("input_xyz", ""), ""
    if not xyz:
        if not d.get("structure"):
            raise ValidationError("Give a structure or an XYZ geometry.")
        try:
            res = compchem.describe(d["structure"], outputs=("xyz",), opts=opts)
        except InvalidStructure as e:
            raise ValidationError({"structure": str(e)}) from e
        xyz, smiles = res["xyz"], res["molecules"][0]["smiles"]
        opts.setdefault("charge", res["charge"])
        opts.setdefault("multiplicity", res["multiplicity"])
    try:
        n_atoms = int(xyz.strip().splitlines()[0])
    except (ValueError, IndexError) as e:
        raise ValidationError({"input_xyz": "Not an XYZ geometry."}) from e
    if n_atoms > compute.MAX_ATOMS:
        raise ValidationError(f"Too large for a local job (max {compute.MAX_ATOMS} atoms).")
    for st in d["steps"]:
        if st["kind"] == "xtb_scan":
            dih = st["options"].get("dihedral")
            if not (isinstance(dih, list) and len(dih) == 4 and len({int(x) for x in dih}) == 4):
                raise ValidationError({"steps": "A scan step needs four dihedral atoms."})
            if any(not 0 <= int(x) < n_atoms for x in dih):
                raise ValidationError({"steps": "Dihedral atoms are outside the molecule."})
    active = ComputeJob.objects.filter(user=request.user, status__in=["queued", "running"]).count()
    if active >= 3:
        raise ValidationError("You already have 3 jobs waiting or running.")
    wf, parent, jobs = uuid.uuid4(), None, []
    for i, st in enumerate(d["steps"]):
        job = ComputeJob.objects.create(
            user=request.user,
            kind=st["kind"],
            title=d["title"] or smiles or "workflow",
            smiles=smiles,
            input_xyz=xyz if i == 0 else "",
            options={**opts, **st["options"]},
            status="queued" if i == 0 else "waiting",
            workflow=wf,
            step=i,
            parent=parent,
            start_from=st["start_from"] if i else "",
        )
        jobs.append(job)
        parent = job
    compute.dispatch(jobs[0])
    return Response(
        ComputeJobSerializer(jobs, many=True, context={"request": request}).data, status=201
    )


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
            "results",
            "files",
            "workflow",
            "step",
            "parent",
            "start_from",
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
            "results",
            "files",
            "workflow",
            "step",
            "parent",
            "started_at",
            "finished_at",
        ]
        extra_kwargs = {"input_xyz": {"required": False}}

    def validate(self, attrs):
        kind = attrs["kind"]
        prog = compute.program(kind)
        if not compute.binary(prog):
            raise ValidationError(
                {"kind": f"{'xtb' if prog == 'xtb' else 'CREST'} is not installed on this server."}
            )
        structure = attrs.pop("structure", "")
        opts = attrs.get("options") or {}
        if kind == "xtb_scan":
            dih = opts.get("dihedral")
            if not (isinstance(dih, list) and len(dih) == 4 and len({int(x) for x in dih}) == 4):
                raise ValidationError({"options": "A scan needs four dihedral atoms."})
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
