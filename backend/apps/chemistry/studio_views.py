"""Structure studio API: conversions, 3D, QM inputs, local xtb/CREST jobs."""

from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import compchem, compute, torsion
from .models import ComputeJob, Mechanism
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


def check_scan(o: dict, n_atoms: int | None = None) -> None:
    """A scan needs 2 (bond), 3 (angle) or 4 (dihedral) different atoms; bonds and angles
    also need start and end values."""
    atoms = o.get("atoms") or o.get("dihedral")
    if not (
        isinstance(atoms, list)
        and 2 <= len(atoms) <= 4
        and len({int(x) for x in atoms}) == len(atoms)
    ):
        raise ValidationError(
            {"options": "A scan needs 2 (bond), 3 (angle) or 4 (dihedral) atoms."}
        )
    if n_atoms is not None and any(not 0 <= int(x) < n_atoms for x in atoms):
        raise ValidationError({"options": "Scan atoms are outside the molecule."})
    if len(atoms) < 4:
        try:
            a, b = float(o["scan_start"]), float(o["scan_end"])
        except (KeyError, TypeError, ValueError) as e:
            raise ValidationError({"options": "Give the start and end of the scan."}) from e
        if len(atoms) == 2 and not (0.5 <= min(a, b) and max(a, b) <= 6):
            raise ValidationError({"options": "Bond scans run between 0.5 and 6 Å."})


def _job_thermo(job, temperature, cutoff, concentration):
    from . import thermo

    freqs = [m["freq"] for m in (job.results or {}).get("frequencies", [])]
    xyz = job.result_xyz or job.input_xyz
    if not freqs or job.energy_eh is None or not xyz:
        return None
    return thermo.thermo(
        xyz,
        freqs,
        job.energy_eh,
        temperature=temperature,
        cutoff=cutoff,
        multiplicity=int((job.options or {}).get("multiplicity", 1)),
        symmetry=int((job.options or {}).get("symmetry", 1)),
        concentration=concentration,
    )


def _thermo_params(request):
    try:
        t = min(max(float(request.query_params.get("T", 298.15)), 50.0), 2000.0)
        cutoff = min(max(float(request.query_params.get("cutoff", 100)), 0.0), 1000.0)
    except ValueError as e:
        raise ValidationError("T and cutoff must be numbers.") from e
    conc = request.query_params.get("conc", "1M")
    return t, cutoff, conc if conc in ("1M", "1atm") else "1M"


@api_view(["GET"])
def job_thermo(request, pk):
    """Thermochemistry of a frequency job at any temperature, with GoodVibes-style
    quasi-harmonic corrections (Grimme qRRHO entropy, Head-Gordon enthalpy)."""
    job = _own_job(request, pk)
    t, cutoff, conc = _thermo_params(request)
    res = _job_thermo(job, t, cutoff, conc)
    if res is None:
        raise ValidationError("This job has no frequencies.")
    return Response(res)


def _own_job(request, pk):
    from django.shortcuts import get_object_or_404

    qs = (
        ComputeJob.objects.all()
        if request.user.is_staff
        else ComputeJob.objects.filter(user=request.user)
    )
    return get_object_or_404(qs, pk=pk)


def _chain(user, specs, title, smiles, base_options, parent=None):
    """Jobs that run one after another (independent: each has its own geometry)."""
    import uuid

    wf, prev, jobs = uuid.uuid4(), parent, []
    for i, sp in enumerate(specs):
        job = ComputeJob.objects.create(
            user=user,
            kind=sp["kind"],
            title=title,
            smiles=smiles,
            input_xyz=sp.get("xyz", ""),
            options={**base_options, **sp.get("options", {})},
            status="queued" if i == 0 else "waiting",
            workflow=wf,
            step=i,
            parent=prev,
            start_from=sp.get("start_from", ""),
        )
        jobs.append(job)
        prev = job
    compute.dispatch(jobs[0])
    return wf, jobs


class StudySerializer(serializers.Serializer):
    gs = serializers.ListField(child=serializers.IntegerField(min_value=0), default=list)
    ts = serializers.ListField(child=serializers.IntegerField(min_value=0), default=list)


@api_view(["POST"])
def start_study(request, pk):
    """From a scan: re-optimise the frames labelled ground state (opt + freq) and transition
    state (P-RFO + freq), one after another; results compare them as ΔE‡, ΔH‡, ΔG‡."""
    scan = _own_job(request, pk)
    if scan.status != "done" or not scan.ensemble:
        raise ValidationError("Use a finished scan with its frames.")
    s = StudySerializer(data=request.data)
    s.is_valid(raise_exception=True)
    gs, ts = s.validated_data["gs"], s.validated_data["ts"]
    if not gs or not ts:
        raise ValidationError("Label at least one ground state and one transition state.")
    if len(gs) + len(ts) > 8:
        raise ValidationError("At most 8 points per study.")
    n = len(scan.ensemble)
    if any(i >= n for i in gs + ts):
        raise ValidationError("A labelled point is not in the scan.")
    _kind, atoms = compute.scan_atoms(scan.options or {})
    base = {
        k: v
        for k, v in (scan.options or {}).items()
        if k in ("charge", "multiplicity", "solvent", "method", "nprocs", "spinpol")
    }
    specs = [
        {
            "kind": "xtb_hess",
            "xyz": scan.ensemble[i]["xyz"],
            "options": {"role": "gs", "frame": i, "independent": True, "level": "tight"},
        }
        for i in gs
    ]
    specs += [
        {
            "kind": "xtb_ts",
            "xyz": scan.ensemble[i]["xyz"],
            "options": {"role": "ts", "frame": i, "independent": True, "ts_coordinate": atoms},
        }
        for i in ts
    ]
    wf, jobs = _chain(
        request.user, specs, f"{scan.title} · barrier study", scan.smiles, base, parent=None
    )
    for j in jobs:
        j.options = {**j.options, "study_of": str(scan.id)}
        j.save(update_fields=["options"])
    return Response({"workflow": str(wf), "jobs": [str(j.id) for j in jobs]}, status=201)


@api_view(["GET"])
def study_results(request, workflow):
    """ΔE‡, ΔH‡, ΔG‡ between the lowest ground state and the lowest transition state, plain
    RRHO and quasi-harmonic (GoodVibes defaults), at the requested temperature."""
    import math

    t, cutoff, conc = _thermo_params(request)
    jobs = list(ComputeJob.objects.filter(workflow=workflow, user=request.user).order_by("step"))
    if not jobs:
        raise ValidationError("No such study.")
    rows = []
    for j in jobs:
        th = _job_thermo(j, t, cutoff, conc) if j.status == "done" else None
        r = j.results or {}
        rows.append(
            {
                "id": str(j.id),
                "role": (j.options or {}).get("role", ""),
                "frame": (j.options or {}).get("frame"),
                "kind": j.kind,
                "status": j.status,
                "error": j.error,
                "imaginary": r.get("imaginary"),
                "imaginary_freqs": r.get("imaginary_freqs", []),
                "ts_converged": r.get("ts_converged"),
                "ts_note": r.get("ts_note", ""),
                "thermo": th,
                "xyz": j.result_xyz,
            }
        )
    done = [x for x in rows if x["thermo"]]
    gs = [x for x in done if x["role"] == "gs"]
    ts = [x for x in done if x["role"] == "ts"]
    out = {
        "temperature": t,
        "cutoff": cutoff,
        "concentration": conc,
        "rows": rows,
        "complete": all(x["status"] in ("done", "failed") for x in rows),
    }
    if gs and ts:

        def low(xs, key):
            return min(xs, key=lambda x: x["thermo"][key])

        k = 627.5094740631
        d = {}
        for key, name in (
            ("e_elec", "dE"),
            ("h", "dH"),
            ("g", "dG"),
            ("h_qh", "dH_qh"),
            ("g_qh", "dG_qh"),
        ):
            d[name] = round((low(ts, key)["thermo"][key] - low(gs, key)["thermo"][key]) * k, 2)
        out["delta"] = d
        g = d["dG_qh"]
        rate = 1.380649e-23 * t / 6.62607015e-34 * math.exp(-g / (1.987204e-3 * t))
        out["rate_s"] = rate
        out["half_life_s"] = math.log(2) / rate
        out["gs_id"], out["ts_id"] = low(gs, "g_qh")["id"], low(ts, "g_qh")["id"]
    return Response(out)


class PhotoredoxSerializer(serializers.Serializer):
    structure = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    input_xyz = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    title = serializers.CharField(required=False, allow_blank=True, default="")
    charge = serializers.IntegerField(default=0)
    multiplicity = serializers.IntegerField(default=1, min_value=1)
    solvent = serializers.CharField(required=False, allow_blank=True, default="acetonitrile")
    method = serializers.ChoiceField(choices=["gfn2", "gfn1"], default="gfn2")


@api_view(["POST"])
def start_photoredox(request):
    """Photocatalyst profile: the ground state, its radical cation, radical anion and lowest
    triplet, each optimised with frequencies in implicit solvent (ALPB); the open-shell states
    from the optimised ground state."""
    s = PhotoredoxSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    xyz, smiles = d.get("input_xyz", ""), ""
    if not xyz:
        if not d.get("structure"):
            raise ValidationError("Give a structure.")
        try:
            res = compchem.describe(d["structure"], outputs=("xyz",))
        except InvalidStructure as e:
            raise ValidationError({"structure": str(e)}) from e
        xyz, smiles = res["xyz"], res["molecules"][0]["smiles"]
    if not compute.binary("xtb"):
        raise ValidationError("xtb is not installed on this server.")
    q, m = d["charge"], d["multiplicity"]
    radical = lambda mult: 2 if mult == 1 else mult - 1  # noqa: E731
    base = {"method": d["method"], "solvent": d["solvent"] or None, "nprocs": 4}
    specs = [
        {
            "kind": "xtb_hess",
            "xyz": xyz,
            "options": {"role": "ground", "charge": q, "multiplicity": m},
        },
        {
            "kind": "xtb_hess",
            "start_from": "step:0",
            "options": {
                "role": "cation",
                "charge": q + 1,
                "multiplicity": radical(m),
                "spinpol": True,
            },
        },
        {
            "kind": "xtb_hess",
            "start_from": "step:0",
            "options": {
                "role": "anion",
                "charge": q - 1,
                "multiplicity": radical(m),
                "spinpol": True,
            },
        },
        {
            "kind": "xtb_hess",
            "start_from": "step:0",
            "options": {"role": "triplet", "charge": q, "multiplicity": 3, "spinpol": True},
        },
    ]
    wf, jobs = _chain(request.user, specs, d["title"] or smiles or "photocatalyst", smiles, base)
    return Response({"workflow": str(wf), "jobs": [str(j.id) for j in jobs]}, status=201)


SCE_ABS = 4.44 + 0.241  # absolute SHE potential (IUPAC) + SCE vs SHE, in V


@api_view(["GET"])
def photoredox_results(request, workflow):
    """Ground- and excited-state redox potentials (V vs SCE) and the triplet energy from
    adiabatic free-energy differences."""
    t, cutoff, conc = _thermo_params(request)
    jobs = {
        (j.options or {}).get("role"): j
        for j in ComputeJob.objects.filter(workflow=workflow, user=request.user)
    }
    if not jobs:
        raise ValidationError("No such study.")
    ev = 27.211386245988
    g = {}
    states = []
    for role in ("ground", "cation", "anion", "triplet"):
        j = jobs.get(role)
        th = _job_thermo(j, t, cutoff, conc) if j and j.status == "done" else None
        if th:
            g[role] = th["g_qh"]
        states.append(
            {
                "role": role,
                "id": str(j.id) if j else None,
                "status": j.status if j else "missing",
                "error": j.error if j else "",
                "imaginary": (j.results or {}).get("imaginary") if j else None,
                "g_eh": th["g_qh"] if th else None,
            }
        )
    out = {"states": states, "reference": "SCE", "complete": len(g) == 4}
    if "ground" in g:
        if "cation" in g:
            out["e_ox"] = round((g["cation"] - g["ground"]) * ev - SCE_ABS, 2)  # PC•+/PC
        if "anion" in g:
            out["e_red"] = round(-(g["anion"] - g["ground"]) * ev - SCE_ABS, 2)  # PC/PC•−
        if "triplet" in g:
            out["e_t"] = round((g["triplet"] - g["ground"]) * ev, 2)
            if "e_ox" in out:
                out["e_ox_excited"] = round(out["e_ox"] - out["e_t"], 2)  # PC•+/PC*
            if "e_red" in out:
                out["e_red_excited"] = round(out["e_red"] + out["e_t"], 2)  # PC*/PC•−
    return Response(out)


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
            if not (rule in ("best", "max") or rule.startswith(("frame:", "step:"))):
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
            check_scan(st["options"], n_atoms)
        rule = st["start_from"]
        if rule.startswith("step:") and not rule.split(":", 1)[1].isdigit():
            raise ValidationError({"steps": f"Unknown starting geometry '{rule}'."})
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
            check_scan(opts)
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


class MechanismSerializer(serializers.ModelSerializer):
    class Meta:
        model = Mechanism
        fields = [
            "id",
            "title",
            "notes",
            "data",
            "temperature",
            "cutoff",
            "concentration",
            "experiment",
            "created_at",
            "updated_at",
        ]

    def validate_data(self, data):
        species = data.get("species", [])
        if not isinstance(species, list) or len(species) > 60:
            raise serializers.ValidationError("Up to 60 species.")
        for s in species:
            if s.get("kind") not in ("int", "ts"):
                raise serializers.ValidationError("Each species is an intermediate or a TS.")
            for t in s.get("terms", []):
                float(t.get("coef", 1))
        return data


class MechanismViewSet(viewsets.ModelViewSet):
    """Your free-energy profiles."""

    serializer_class = MechanismSerializer

    def get_queryset(self):
        return Mechanism.objects.filter(user=self.request.user)

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    @action(detail=True, methods=["get"])
    def energies(self, request, pk=None):
        """Free energy of every species (sum of its terms), relative to the first, kcal/mol;
        quasi-harmonic G (GoodVibes defaults) where frequencies exist, else the electronic
        energy, flagged."""
        mech = self.get_object()
        t = float(request.query_params.get("T", mech.temperature))
        cutoff = float(request.query_params.get("cutoff", mech.cutoff))
        conc = request.query_params.get("conc", mech.concentration)
        ids = {tm["job"] for s in mech.data.get("species", []) for tm in s.get("terms", [])}
        jobs = {str(j.id): j for j in ComputeJob.objects.filter(id__in=ids, user=request.user)}
        cache, out = {}, []
        for s in mech.data.get("species", []):
            g = h = e = 0.0
            ok, electronic_only, missing = True, False, []
            for tm in s.get("terms", []):
                j = jobs.get(str(tm["job"]))
                coef = float(tm.get("coef", 1))
                if j is None or j.status != "done" or j.energy_eh is None:
                    ok = False
                    missing.append(str(tm["job"]))
                    continue
                if j.id not in cache:
                    cache[j.id] = _job_thermo(
                        j, t, cutoff, conc if conc in ("1M", "1atm") else "1M"
                    )
                th = cache[j.id]
                if th is None:
                    electronic_only = True
                    g += coef * j.energy_eh
                    h += coef * j.energy_eh
                else:
                    g += coef * th["g_qh"]
                    h += coef * th["h_qh"]
                e += coef * j.energy_eh
            out.append(
                {
                    "id": s.get("id"),
                    "label": s.get("label", ""),
                    "kind": s.get("kind"),
                    "ok": ok and bool(s.get("terms")),
                    "electronic_only": electronic_only,
                    "missing": missing,
                    "g_eh": g,
                    "h_eh": h,
                    "e_eh": e,
                }
            )
        k = 627.5094740631
        ref = next((x for x in out if x["ok"]), None)
        for x in out:
            for key, rel in (("g_eh", "g"), ("h_eh", "h"), ("e_eh", "e")):
                x[rel] = round((x[key] - ref[key]) * k, 2) if ref and x["ok"] else None
        return Response({"temperature": t, "cutoff": cutoff, "concentration": conc, "species": out})
