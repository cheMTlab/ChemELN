"""Structure studio API: conversions, 3D, QM inputs, local xtb/CREST jobs."""

from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import compchem, compute, finder_rotation, gxtb, mlp, reactpath, torsion
from .models import ComputeJob, Mechanism
from .rdkit_utils import InvalidStructure

OUTPUTS = {"ids", "xyz", "orca", "gaussian", "xtb", "crest"}
# bond scans: an intramolecular reaction drawn in an extended conformer can start ~8 Å apart
MAX_SCAN_DISTANCE = 10.0


def _valid_smiles(smiles: str) -> str:
    from rdkit import Chem

    smiles = (smiles or "").strip()
    return smiles if smiles and Chem.MolFromSmiles(smiles) is not None else ""


class LockedGeometry(serializers.Serializer):
    """Optional on every start endpoint: the studio's 3D geometry (stereo and drawn
    conformations already in it) used as is, instead of a new embedding."""

    input_xyz = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    smiles = serializers.CharField(required=False, allow_blank=True, default="")
    keep_conformations = serializers.ListField(required=False, default=list)


def _locked(d: dict, structure_key: str = "structure") -> tuple[str, str, list]:
    """(xyz, smiles, keep_conformations) from the locked geometry, else from the structure."""
    if d.get("input_xyz"):
        return d["input_xyz"], _valid_smiles(d.get("smiles", "")), d.get("keep_conformations") or []
    if not d.get(structure_key):
        raise ValidationError("Give a structure.")
    try:
        res = compchem.describe(d[structure_key], outputs=("xyz",))
    except InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e
    return res["xyz"], res["molecules"][0]["smiles"], res.get("keep_conformations") or []


class StudioSerializer(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False)  # molfile headers are positional
    format = serializers.ChoiceField(
        choices=["auto", "smiles", "mol", "sdf", "cdxml", "inchi", "xyz"], default="auto"
    )
    outputs = serializers.ListField(
        child=serializers.ChoiceField(choices=sorted(OUTPUTS)), default=["ids"]
    )
    options = serializers.DictField(required=False, default=dict)


@api_view(["POST"])
def studio(request):
    """Convert a structure (SMILES, molfile, ChemDraw CDXML, InChI, a CAS number or a name)
    into identifiers, a 3D geometry (XYZ/SDF) and ready-to-run inputs."""
    from .resolve import resolve

    s = StudioSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    try:
        found = resolve(d["structure"]) if d["format"] == "auto" else None
        text = found["structure"] if found else d["structure"]
        res = compchem.describe(text, d["format"], outputs=tuple(d["outputs"]), opts=d["options"])
    except InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e
    if found:
        res["resolved"] = {k: found[k] for k in ("name", "cas", "source")}
    return Response(res)


class EditSerializer(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False)
    radicals = serializers.DictField(
        child=serializers.IntegerField(min_value=0, max_value=3), required=False, default=dict
    )
    charges = serializers.DictField(
        child=serializers.IntegerField(min_value=-3, max_value=3), required=False, default=dict
    )
    set_atoms = serializers.DictField(
        child=serializers.ChoiceField(choices=["R", "S"]), required=False, default=dict
    )
    set_bonds = serializers.DictField(
        child=serializers.ChoiceField(choices=["E", "Z"]), required=False, default=dict
    )
    set_conformations = serializers.DictField(
        child=serializers.ChoiceField(choices=["s-cis", "s-trans", "Z", "E"]),
        required=False,
        default=dict,
    )


@api_view(["POST"])
def edit_structure(request):
    """Radicals, charges and configurations set by atom/bond number (as in the drawing):
    returns the new molfile for the editor with its stereo report and picture."""
    from . import stereo

    s = EditSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    try:
        mol = compchem.read_any(d["structure"])[0]
        if not mol.GetNumConformers():
            from rdkit.Chem import rdDepictor

            rdDepictor.Compute2DCoords(mol)
        n_at, n_b = mol.GetNumAtoms(), mol.GetNumBonds()

        def idx(m: dict, n: int) -> dict:
            out = {int(k): v for k, v in m.items()}
            if any(not 0 <= k < n for k in out):
                raise ValidationError("Atom or bond number out of range.")
            return out

        new = stereo.edit(
            mol,
            radicals=idx(d["radicals"], n_at),
            charges=idx(d["charges"], n_at),
            set_atoms=idx(d["set_atoms"], n_at),
            set_bonds=idx(d["set_bonds"], n_b),
            set_conformations=idx(d["set_conformations"], n_b),
        )
    except InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e
    except (ValueError, RuntimeError) as e:
        raise ValidationError(str(e)) from e
    from rdkit import Chem

    return Response(
        {
            "molfile": stereo.editor_molblock(new),
            "smiles": Chem.MolToSmiles(new),
            "charge": compchem.formal_charge(new),
            "multiplicity": compchem.multiplicity(new),
            "stereo": stereo.report(new),
            "stereo_svg": stereo.picture(new),
        }
    )


class ScanSerializer(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False)
    atoms = serializers.ListField(child=serializers.IntegerField(min_value=0), required=False)
    step = serializers.IntegerField(min_value=5, max_value=30, default=10)
    direction = serializers.ChoiceField(choices=list(torsion.DIRECTIONS), default="both")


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
        return Response(torsion.scan(d["structure"], d["atoms"], d["step"], d["direction"]))
    except InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e


WORKFLOW_KINDS = [k for k, _ in ComputeJob.KINDS]
# per user; the server queue runs a few at a time (CHEMTLAB_MAX_PARALLEL_JOBS)
MAX_ACTIVE = 10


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
        if len(atoms) == 2 and not (0.5 <= min(a, b) and max(a, b) <= MAX_SCAN_DISTANCE):
            raise ValidationError(
                {"options": f"Bond scans run between 0.5 and {MAX_SCAN_DISTANCE:.0f} Å."}
            )
    if len(atoms) == 2 and int(atoms[0]) == int(atoms[1]):
        raise ValidationError({"options": "A bond needs two different atoms."})
    second = o.get("atoms2")
    if second:
        if len(atoms) != 2 or not isinstance(second, list) or len(second) != 2:
            raise ValidationError({"options": "A concerted scan pairs two bonds (2 + 2 atoms)."})
        if n_atoms is not None and any(not 0 <= int(x) < n_atoms for x in second):
            raise ValidationError({"options": "Scan atoms are outside the molecule."})
    pairs = o.get("pairs") or []
    if pairs:
        _check_pairs([p.get("atoms") if isinstance(p, dict) else None for p in pairs], n_atoms)
        for p in pairs:
            try:
                a, b = float(p["start"]), float(p["end"])
            except (KeyError, TypeError, ValueError) as e:
                raise ValidationError({"options": "Each bond needs a start and an end."}) from e
            if not (0.5 <= min(a, b) and max(a, b) <= MAX_SCAN_DISTANCE):
                raise ValidationError(
                    {"options": f"Bond scans run between 0.5 and {MAX_SCAN_DISTANCE:.0f} Å."}
                )


def _check_pairs(pairs, n_atoms=None):
    """Bonds as atom pairs: two different atoms each, no bond twice. An atom may be in
    several bonds (a carbene in a [2+1], the carbon of an SN2, the H of a proton transfer)."""
    seen = set()
    for pr in pairs:
        if not isinstance(pr, list | tuple) or len(pr) != 2:
            raise ValidationError({"options": "Each bond is a pair of atoms."})
        i, j = int(pr[0]), int(pr[1])
        if i == j:
            raise ValidationError({"options": "A bond needs two different atoms."})
        if n_atoms is not None and not (0 <= i < n_atoms and 0 <= j < n_atoms):
            raise ValidationError({"options": "Scan atoms are outside the molecule."})
        key = (min(i, j), max(i, j))
        if key in seen:
            raise ValidationError({"options": "The same bond is picked twice."})
        seen.add(key)


def _job_thermo(job, temperature, cutoff, concentration):
    from . import thermo

    freqs = [m["freq"] for m in (job.results or {}).get("frequencies", [])]
    xyz = job.result_xyz or job.input_xyz
    single_atom = bool(xyz) and xyz.strip().splitlines()[0].strip() == "1"
    if (not freqs and not single_atom) or job.energy_eh is None or not xyz:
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
            smiles=sp.get("smiles") or smiles,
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


def make_study(user, scan, gs: list[int], ts: list[int]):
    """Opt+freq on the ground-state frames and P-RFO+freq on the TS frames of a scan."""
    _kind, atoms = compute.scan_atoms(scan.options or {})
    base = {
        k: v
        for k, v in (scan.options or {}).items()
        if k
        in (
            "charge",
            "multiplicity",
            "solvent",
            "method",
            "nprocs",
            "spinpol",
            "reaction",
            "reaction_title",
        )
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
    wf, jobs = _chain(user, specs, f"{scan.title} · barrier study", scan.smiles, base)
    for j in jobs:
        j.options = {**j.options, "study_of": str(scan.id)}
        j.save(update_fields=["options"])
    return wf, jobs


def continue_profile(scan) -> None:
    """After the scan of a reaction profile: optimise the reactant complex, the TS and the
    product complex, and assemble the profile in a Mechanism."""
    ap = (scan.options or {}).get("auto_profile")
    if not ap or scan.status != "done" or not scan.ensemble or ap.get("started"):
        return
    n = len(scan.ensemble)
    ts_i = int((scan.results or {}).get("ts_index", n // 2))
    ts_i = min(max(ts_i, 1), n - 2) if n > 2 else ts_i
    wf, jobs = make_study(scan.user, scan, [0, n - 1], [ts_i])
    rc, pc, ts = jobs[0], jobs[1], jobs[2]
    species = [
        {
            "id": "r",
            "label": ap.get("reactants_label", "A + B"),
            "kind": "int",
            "terms": [{"job": ap["a_job"], "coef": 1}, {"job": ap["b_job"], "coef": 1}],
        },
        {"id": "rc", "label": "RC", "kind": "int", "terms": [{"job": str(rc.id), "coef": 1}]},
        {"id": "ts", "label": "TS", "kind": "ts", "terms": [{"job": str(ts.id), "coef": 1}]},
        {"id": "pc", "label": "PC", "kind": "int", "terms": [{"job": str(pc.id), "coef": 1}]},
    ]
    if ap.get("reverse"):  # the scan ran from the product side: RC is the last frame
        species[1]["terms"], species[3]["terms"] = species[3]["terms"], species[1]["terms"]
        rc, pc = pc, rc
    for j, sp in ((rc, "rc"), (ts, "ts"), (pc, "pc")):
        j.options = {**j.options, "species": sp}
        j.save(update_fields=["options"])
    mech = Mechanism.objects.create(
        user=scan.user,
        title=ap.get("title") or scan.title,
        data={"species": species, "cycle": False},
    )
    scan.options = {**scan.options, "auto_profile": {**ap, "started": True}}
    scan.results = {
        **(scan.results or {}),
        "profile_mechanism": str(mech.id),
        "profile_study": str(wf),
    }
    scan.save(update_fields=["options", "results"])


class ProfileSerializer(serializers.Serializer):
    title = serializers.CharField(required=False, allow_blank=True, default="")
    a_xyz = serializers.CharField(trim_whitespace=False)
    b_xyz = serializers.CharField(trim_whitespace=False)
    complex_xyz = serializers.CharField(trim_whitespace=False)
    a_charge = serializers.IntegerField(default=0)
    b_charge = serializers.IntegerField(default=0)
    a_multiplicity = serializers.IntegerField(default=1, min_value=1)
    b_multiplicity = serializers.IntegerField(default=1, min_value=1)
    bond = serializers.ListField(
        child=serializers.IntegerField(min_value=0), min_length=2, max_length=2
    )
    bond2 = serializers.ListField(
        child=serializers.IntegerField(min_value=0), required=False, default=list
    )
    d_start = serializers.FloatField(min_value=0.8, max_value=6)
    d_end = serializers.FloatField(min_value=0.8, max_value=6)
    steps = serializers.IntegerField(min_value=8, max_value=40, default=18)
    solvent = serializers.CharField(required=False, allow_blank=True, default="")
    method = serializers.ChoiceField(choices=["gfn2", "gfn1"], default="gfn2")
    spinpol = serializers.BooleanField(default=False)


@api_view(["POST"])
def start_reaction_profile(request):
    """A + B: optimise both reactants, scan the forming bond(s) from the reactant complex, then
    (automatically) optimise RC, TS and PC and build the energy profile."""
    s = ProfileSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    if not compute.binary("xtb"):
        raise ValidationError("xtb is not installed on this server.")
    n = int(d["complex_xyz"].strip().splitlines()[0])
    if any(not 0 <= i < n for i in d["bond"] + d["bond2"]):
        raise ValidationError({"bond": "Atoms outside the complex."})
    q = d["a_charge"] + d["b_charge"]
    from . import spin

    base = {
        "method": d["method"],
        "solvent": d["solvent"] or None,
        "nprocs": 4,
        "spinpol": d["spinpol"] or None,
    }
    scan_opts = {
        "atoms": d["bond"],
        "scan_start": d["d_start"],
        "scan_end": d["d_end"],
        "scan_steps": d["steps"],
        "charge": q,
        # the lowest total spin the two allow: two radicals pair up as the bond forms, a
        # triplet meeting a closed-shell molecule stays a triplet
        "multiplicity": spin.lowest_multiplicity([d["a_multiplicity"], d["b_multiplicity"]]),
        "independent": True,
    }
    if len(d["bond2"]) == 2:
        scan_opts["atoms2"] = d["bond2"]
    check_scan(scan_opts, n)
    specs = [
        {
            "kind": "xtb_hess",
            "xyz": d["a_xyz"],
            "options": {
                "role": "reactant",
                "charge": d["a_charge"],
                "multiplicity": d["a_multiplicity"],
                "independent": True,
            },
        },
        {
            "kind": "xtb_hess",
            "xyz": d["b_xyz"],
            "options": {
                "role": "reactant",
                "charge": d["b_charge"],
                "multiplicity": d["b_multiplicity"],
                "independent": True,
            },
        },
        {"kind": "xtb_scan", "xyz": d["complex_xyz"], "options": scan_opts},
    ]
    title = d["title"] or "Reaction profile"
    import uuid

    base["reaction"], base["reaction_title"] = str(uuid.uuid4()), title
    wf, jobs = _chain(request.user, specs, title, "", base)
    for j, name in zip(jobs, ("reactant A", "reactant B", "scan"), strict=True):
        j.title = f"{title}: {name}"
        j.save(update_fields=["title"])
    scan = jobs[2]
    scan.options = {
        **scan.options,
        "auto_profile": {
            "title": title,
            "a_job": str(jobs[0].id),
            "b_job": str(jobs[1].id),
            "reverse": d["d_start"] < d["d_end"],
        },
    }
    scan.save(update_fields=["options"])
    return Response({"workflow": str(wf), "jobs": [str(j.id) for j in jobs]}, status=201)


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
    wf, jobs = make_study(request.user, scan, gs, ts)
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
    smiles = serializers.CharField(required=False, allow_blank=True, default="")
    keep_conformations = serializers.ListField(required=False, default=list)
    title = serializers.CharField(required=False, allow_blank=True, default="")
    charge = serializers.IntegerField(default=0)
    multiplicity = serializers.IntegerField(default=1, min_value=1)
    solvent = serializers.CharField(required=False, allow_blank=True, default="acetonitrile")
    # GFN2 only: its IP/EA shift is the one xtb publishes (see IPEA_SHIFT)
    method = serializers.ChoiceField(choices=["gfn2"], default="gfn2")


@api_view(["POST"])
def start_photoredox(request):
    """Photocatalyst profile: the ground state, its radical cation, radical anion and lowest
    triplet, each optimised with frequencies in implicit solvent (ALPB); the open-shell states
    from the optimised ground state."""
    s = PhotoredoxSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    xyz, smiles, keep = _locked(d)
    if not compute.binary("xtb"):
        raise ValidationError("xtb is not installed on this server.")
    q, m = d["charge"], d["multiplicity"]
    _check_parity(xyz, q, m)
    radical = lambda mult: 2 if mult == 1 else mult - 1  # noqa: E731
    base = {"method": d["method"], "solvent": d["solvent"] or None, "nprocs": 4}
    if keep:
        base["keep_conformations"] = keep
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
            # the next higher spin state: T1 of a closed shell, the quartet of a doublet
            "options": {"role": "triplet", "charge": q, "multiplicity": m + 2, "spinpol": True},
        },
    ]
    wf, jobs = _chain(request.user, specs, d["title"] or smiles or "photocatalyst", smiles, base)
    return Response({"workflow": str(wf), "jobs": [str(j.id) for j in jobs]}, status=201)


class BdeSerializer(LockedGeometry):
    structure = serializers.CharField(trim_whitespace=False)
    bonds = serializers.ListField(
        child=serializers.ListField(
            child=serializers.IntegerField(min_value=0), min_length=2, max_length=2
        ),
        min_length=1,
        max_length=6,
    )
    title = serializers.CharField(required=False, allow_blank=True, default="")
    solvent = serializers.CharField(required=False, allow_blank=True, default="")
    method = serializers.ChoiceField(choices=["gfn2", "gfn1"], default="gfn2")


@api_view(["POST"])
def start_bde(request):
    """Homolytic bond dissociation energies: the parent and both radicals of every chosen bond,
    each optimised with frequencies (identical fragments are computed once)."""
    from . import properties

    s = BdeSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    if not compute.binary("xtb"):
        raise ValidationError("xtb is not installed on this server.")
    cuts, frags = [], {}
    try:
        for a, b in d["bonds"]:
            cut = properties.fragments_for_bond(d["structure"], (a, b))
            cuts.append(cut)
            for f in cut["fragments"]:
                frags.setdefault(f["key"], f)
    except (ValueError, InvalidStructure) as e:
        raise ValidationError({"bonds": str(e)}) from e
    base = {"method": d["method"], "solvent": d["solvent"] or None, "nprocs": 4}
    # the parent from the locked geometry when given (same atom order as the drawing)
    parent_xyz = d.get("input_xyz") or cuts[0]["parent_xyz"]
    parent_opts = {
        "role": "parent",
        "independent": True,
        "charge": cuts[0]["parent_charge"],
        "multiplicity": cuts[0]["parent_multiplicity"],
    }
    if parent_opts["multiplicity"] > 1:
        parent_opts["spinpol"] = True
    if d.get("keep_conformations"):
        parent_opts["keep_conformations"] = d["keep_conformations"]
    specs = [{"kind": "xtb_hess", "xyz": parent_xyz, "options": parent_opts}]
    for key, f in frags.items():
        kind = "xtb_sp" if f["atoms"] == 1 else "xtb_hess"
        specs.append(
            {
                "kind": kind,
                "xyz": f["xyz"],
                "options": {
                    "role": "fragment",
                    "fragment": key,
                    "label": f["smiles"],
                    "independent": True,
                    "multiplicity": f["multiplicity"],
                    "charge": f["charge"],
                    "spinpol": f["multiplicity"] > 1,
                },
            }
        )
    wf, jobs = _chain(request.user, specs, d["title"] or "BDE", "", base)
    # only the parent is the drawn molecule: its configuration is checked after optimisation
    jobs[0].smiles = _valid_smiles(d.get("smiles", "")) or cuts[0].get("parent_smiles", "")
    jobs[0].options = {
        **jobs[0].options,
        "bonds": [
            {
                "label": c["label"],
                "fragments": [f["key"] for f in c["fragments"]],
                "names": [f["smiles"] for f in c["fragments"]],
            }
            for c in cuts
        ],
    }
    jobs[0].save(update_fields=["options", "smiles"])
    return Response({"workflow": str(wf), "jobs": [str(j.id) for j in jobs]}, status=201)


@api_view(["GET"])
def bde_results(request, workflow):
    t, cutoff, conc = _thermo_params(request)
    jobs = list(ComputeJob.objects.filter(workflow=workflow, user=request.user).order_by("step"))
    if not jobs:
        raise ValidationError("No such calculation.")
    k = 627.5094740631
    parent = next((j for j in jobs if (j.options or {}).get("role") == "parent"), None)
    by_key = {
        (j.options or {}).get("fragment"): j
        for j in jobs
        if (j.options or {}).get("role") == "fragment"
    }
    # gas-phase enthalpies at 1 atm, the usual reference state for BDEs
    th = {j.id: _job_thermo(j, t, cutoff, "1atm") for j in jobs if j.status == "done"}
    out = []
    for b in (parent.options or {}).get("bonds", []) if parent else []:
        fs = [by_key.get(key) for key in b["fragments"]]
        mine = [x for x in [parent, *fs] if x]
        if all(fs) and all(th.get(x.id) for x in mine):
            status = "done"
        elif any(x.status == "failed" for x in mine) or not all(fs):
            status = "failed"  # a failed radical (or parent) gives no BDE: say so, not "running"
        else:
            status = "running"
        row = {"bond": b["label"], "fragments": b["names"], "status": status}
        if row["status"] == "done":
            tp = th[parent.id]
            tf = [th[f.id] for f in fs]
            for key, name in (
                ("e_elec", "dE"),
                ("h", "dH"),
                ("g", "dG"),
                ("h_qh", "dH_qh"),
                ("g_qh", "dG_qh"),
            ):
                row[name] = round((sum(x[key] for x in tf) - tp[key]) * k, 1)
        out.append(row)
    failed = [j.error for j in jobs if j.status == "failed"]
    return Response(
        {
            "temperature": t,
            "bonds": out,
            "failed": failed,
            "complete": all(j.status in ("done", "failed") for j in jobs),
        }
    )


def _electrons(xyz: str, charge: int) -> int:
    from rdkit import Chem

    pt = Chem.GetPeriodicTable()
    lines = xyz.strip().splitlines()[2:]
    return (
        sum(pt.GetAtomicNumber(ln.split()[0].capitalize()) for ln in lines if ln.split()) - charge
    )


def _check_parity(xyz: str, charge: int, multiplicity: int) -> None:
    """An even number of electrons has an odd multiplicity (singlet, triplet), and vice versa."""
    if (_electrons(xyz, charge) + multiplicity) % 2 == 0:
        raise ValidationError(
            {
                "multiplicity": f"Charge {charge} and multiplicity {multiplicity} do not fit this "
                "structure: an even number of electrons needs multiplicity 1 or 3, an odd number "
                "2 or 4."
            }
        )


class ExcitedSerializer(LockedGeometry):
    structure = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    title = serializers.CharField(required=False, allow_blank=True, default="")
    charge = serializers.IntegerField(default=0)
    multiplicity = serializers.IntegerField(default=1, min_value=1)
    solvent = serializers.CharField(required=False, allow_blank=True, default="")
    method = serializers.ChoiceField(choices=["gfn2", "gfn1"], default="gfn2")


@api_view(["POST"])
def start_excited(request):
    """S0 and T1 optimised with frequencies, the cross single points for vertical gaps, and,
    when sTDA-xTB is installed, the singlet spectrum at both geometries."""
    s = ExcitedSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    xyz, smiles, keep = _locked(d)
    if not compute.binary("xtb"):
        raise ValidationError("xtb is not installed on this server.")
    q = d["charge"]
    _check_parity(xyz, q, d["multiplicity"])
    if d["multiplicity"] != 1:
        # S0, T1, S1 and the S–T gap belong to a closed-shell molecule
        raise ValidationError(
            {
                "multiplicity": "Excited states here start from a closed-shell (singlet) ground "
                "state. For a radical or a triplet, use the redox potentials or a workflow."
            }
        )
    base = {"method": d["method"], "solvent": d["solvent"] or None, "nprocs": 4, "charge": q}
    if keep:
        base["keep_conformations"] = keep
    t1 = {"multiplicity": 3, "spinpol": True}
    specs = [
        {"kind": "xtb_hess", "xyz": xyz, "options": {"role": "s0", "multiplicity": 1}},
        {"kind": "xtb_hess", "start_from": "step:0", "options": {"role": "t1", **t1}},
        {
            "kind": "xtb_sp",
            "start_from": "step:1",
            "options": {"role": "s0_at_t1", "multiplicity": 1},
        },
        {"kind": "xtb_sp", "start_from": "step:0", "options": {"role": "t1_at_s0", **t1}},
    ]
    if compute.binary("stda") and compute.binary("xtb4stda"):
        specs += [
            {
                "kind": "uvvis",
                "start_from": "step:0",
                "options": {"role": "uv_s0", "multiplicity": 1},
            },
            {
                "kind": "uvvis",
                "start_from": "step:1",
                "options": {"role": "uv_t1", "multiplicity": 1},
            },
        ]
    stda = len(specs) > 4
    if gxtb.available():
        # S1, T1 and the gap by ΔSCF at the S0 geometry (OLED emitters: TADF, inverted gaps)
        specs.append({"kind": "gxtb_st", "start_from": "step:0", "options": {"role": "gxtb"}})
    if mlp.available():
        # the singlets again from OMNI-P3x (ML potential at TDA-ωB97X-D quality), same geometry
        specs.append(
            {
                "kind": "mlp",
                "start_from": "step:0",
                "options": {"role": "omnip3x", "multiplicity": 1, "nstates": 10},
            }
        )
    wf, jobs = _chain(request.user, specs, d["title"] or smiles or "excited states", smiles, base)
    return Response(
        {"workflow": str(wf), "jobs": [str(j.id) for j in jobs], "stda": stda}, status=201
    )


@api_view(["GET"])
def excited_results(request, workflow):
    ev = 27.211386245988
    jobs = {
        (j.options or {}).get("role"): j
        for j in ComputeJob.objects.filter(workflow=workflow, user=request.user)
    }
    if not jobs:
        raise ValidationError("No such calculation.")

    def e(role):
        j = jobs.get(role)
        return j.energy_eh if j and j.status == "done" else None

    out = {
        "states": [{"role": r, "status": j.status, "error": j.error} for r, j in jobs.items()],
        "complete": all(j.status in ("done", "failed") for j in jobs.values()),
    }
    t, cutoff, conc = _thermo_params(request)
    g0 = (
        _job_thermo(jobs["s0"], t, cutoff, conc)
        if "s0" in jobs and jobs["s0"].status == "done"
        else None
    )
    g1 = (
        _job_thermo(jobs["t1"], t, cutoff, conc)
        if "t1" in jobs and jobs["t1"].status == "done"
        else None
    )
    if e("s0") is not None and e("t1") is not None:
        out["e_t_adiabatic_ev"] = round((e("t1") - e("s0")) * ev, 2)
    if g0 and g1:
        out["e_t_free_ev"] = round((g1["g_qh"] - g0["g_qh"]) * ev, 2)
        out["e_00_ev"] = round(((g1["e_elec"] + g1["zpe"]) - (g0["e_elec"] + g0["zpe"])) * ev, 2)
    if e("t1_at_s0") is not None and e("s0") is not None:
        out["vertical_s0_t1_ev"] = round((e("t1_at_s0") - e("s0")) * ev, 2)
    if e("t1") is not None and e("s0_at_t1") is not None:
        v = (e("t1") - e("s0_at_t1")) * ev
        out["phosphorescence_ev"] = round(v, 2)
        out["phosphorescence_nm"] = round(1239.84 / v) if v > 0.1 else None
    for role, key in (("uv_s0", "absorption"), ("uv_t1", "emission")):
        j = jobs.get(role)
        if j and j.status == "done":
            out[key] = (j.results or {}).get("excitations", [])
    if out.get("emission"):
        s1 = out["emission"][0]
        out["fluorescence_ev"], out["fluorescence_nm"] = s1["ev"], s1["nm"]
    if out.get("absorption"):
        # the measurable UV-Vis window (spectrometers start around 200 nm)
        window = [x for x in out["absorption"] if x["nm"] >= 200] or out["absorption"]
        out["lambda_max_nm"] = max(window, key=lambda x: x["f"])["nm"]
    out["stda_available"] = bool(compute.binary("stda") and compute.binary("xtb4stda"))
    out["gxtb_available"] = gxtb.available()
    out["mlp_available"] = mlp.available()
    if (j := jobs.get("omnip3x")) and j.status == "done":
        out["omnip3x"] = {k: v for k, v in (j.results or {}).items() if k != "s0_eh"}
    if (j := jobs.get("gxtb")) and j.status == "done":
        out["gxtb"] = {k: v for k, v in (j.results or {}).items() if k != "s0_eh"}
    # S1: the first singlet excitation (vertical, sTDA at the S0 geometry) and the singlet-
    # triplet gap; which orbitals make S1 and T1, and their character
    if out.get("absorption"):
        out["s1_vertical_ev"] = out["absorption"][0]["ev"]
        out["s1_vertical_nm"] = out["absorption"][0]["nm"]
        out["s1_f"] = out["absorption"][0]["f"]
        if out.get("vertical_s0_t1_ev") is not None:
            out["delta_est_ev"] = round(out["s1_vertical_ev"] - out["vertical_s0_t1_ev"], 2)
    out.update(_excited_analysis(jobs))
    out["t1_job"] = str(jobs["t1"].id) if "t1" in jobs and jobs["t1"].status == "done" else None
    out["s0_job"] = str(jobs["s0"].id) if "s0" in jobs and jobs["s0"].status == "done" else None
    return Response(out)


def _excited_analysis(jobs: dict) -> dict:
    """S1 orbitals and character (sTDA amplitudes + S0 orbitals) and T1 character (triplet
    orbitals); worked out once and kept in the jobs' results."""
    from . import excited

    out: dict = {}
    uv, s0, t1 = jobs.get("uv_s0"), jobs.get("s0"), jobs.get("t1")
    if uv and uv.status == "done" and s0 and s0.status == "done":
        cached = (uv.results or {}).get("s1_analysis")
        if cached is None:
            amps = excited.parse_amplitudes(uv.log or "")
            nel = excited.parse_electrons(uv.log or "")
            homo = excited.parse_active_occupied(uv.log or "") or (nel // 2 if nel else None)
            cached = {}
            if amps.get(1) and nel and homo:
                try:
                    mol = molden_for(s0) if compute.binary("xtb") else None
                except ValidationError:
                    mol = None
                cached = excited.state_character(amps[1], homo, mol, offset=nel // 2 - homo)
            uv.results = {**(uv.results or {}), "s1_analysis": cached}
            uv.save(update_fields=["results"])
        out["s1_analysis"] = cached
    if t1 and t1.status == "done":
        cached = (t1.results or {}).get("t1_analysis")
        if cached is None:
            try:
                cached = excited.triplet_character(molden_for(t1)) if compute.binary("xtb") else {}
            except ValidationError:
                cached = {}
            t1.results = {**(t1.results or {}), "t1_analysis": cached}
            t1.save(update_fields=["results"])
        out["t1_analysis"] = cached
    return out


SCE_ABS = 4.44 + 0.241  # absolute SHE potential (IUPAC) + SCE vs SHE, in V
# Plain GFN2-xTB puts ionisation potentials and electron affinities ~4.8 eV too high (its
# energies of charged species carry no absolute reference); xtb's own --vipea subtracts this
# empirical shift from both (Ásgeirsson et al. 2017). Naphthalene E(ox) +6.4 V -> +1.5 V vs SCE
# (experiment +1.6). GFN1-xTB has no published shift: its potentials are not given.
IPEA_SHIFT = {"gfn2": 4.8455}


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
    # complete once every state finished, done or failed: a failed anion must not keep the
    # page polling (and saying "Running") for ever
    complete = all(j.status in ("done", "failed") for j in jobs.values())
    ground = jobs.get("ground")
    mult = int((ground.options or {}).get("multiplicity", 1)) if ground else 1
    out = {"states": states, "reference": "SCE", "complete": complete, "multiplicity": mult}
    method = ((ground.options or {}).get("method") if ground else None) or "gfn2"
    shift = IPEA_SHIFT.get(method)
    if shift is None:
        out["uncalibrated"] = (
            f"{method.upper()}-xTB has no IP/EA calibration: redox potentials need GFN2-xTB."
        )
    if "ground" in g and shift is not None:
        out["ipea_shift_ev"] = shift
        if "cation" in g:  # PC•+/PC
            out["e_ox"] = round((g["cation"] - g["ground"]) * ev - shift - SCE_ABS, 2)
        if "anion" in g:  # PC/PC•−
            out["e_red"] = round(-(g["anion"] - g["ground"]) * ev - shift - SCE_ABS, 2)
    if "ground" in g:
        if "triplet" in g:
            out["e_t"] = round((g["triplet"] - g["ground"]) * ev, 2)
            if "e_ox" in out:
                out["e_ox_excited"] = round(out["e_ox"] - out["e_t"], 2)  # PC•+/PC*
            if "e_red" in out:
                out["e_red_excited"] = round(out["e_red"] + out["e_t"], 2)  # PC*/PC•−
    return Response(out)


def _check_method(kind: str, opts: dict) -> None:
    """The chosen level of theory can run this calculation (methods.py's registry)."""
    from . import methods

    try:
        methods.check(kind, opts.get("method"), opts.get("solvent"), opts.get("multiplicity", 1))
    except methods.MethodError as e:
        raise ValidationError({"method": str(e)}) from e


STATE_KINDS = ("xtb_opt", "xtb_sp", "xtb_hess")


def _excited_step(kind: str, st: dict, opts: dict) -> None:
    """A step on S1 or T1 ("state" in its options), set up in place: S1 needs excited-state
    g-xTB (ΔSCF); T1 runs with it too when installed (same level as S1), else with GFN2-xTB as
    the spin-polarised triplet."""
    state = st.get("state")
    if not state:
        return
    if state not in ("S1", "T1") or kind not in STATE_KINDS:
        raise ValidationError(
            {"steps": "An excited state (S₁ or T₁) applies to optimisations, single points and "
             "opt + freq."}
        )  # fmt: skip
    if int(opts.get("multiplicity", 1) or 1) != 1 and "multiplicity" not in st:
        raise ValidationError({"steps": "S₁ and T₁ start from a closed-shell (singlet) molecule."})
    if gxtb.available():
        st.update(method="gfn2", multiplicity=1 if state == "S1" else 3)
        return
    if state == "S1":
        raise ValidationError(
            {"steps": "S₁ needs excited-state g-xTB (xtb_ST-gxtb), which is not installed on "
             "this server."}
        )  # fmt: skip
    st.pop("state")
    st.update(method="gfn2", multiplicity=3, spinpol=True)


class StepSerializer(serializers.Serializer):
    kind = serializers.ChoiceField(choices=WORKFLOW_KINDS)
    options = serializers.DictField(required=False, default=dict)
    start_from = serializers.CharField(required=False, default="best", max_length=20)


class WorkflowSerializer(serializers.Serializer):
    title = serializers.CharField(required=False, allow_blank=True, default="", max_length=200)
    structure = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    input_xyz = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    smiles = serializers.CharField(required=False, allow_blank=True, default="")
    options = serializers.DictField(required=False, default=dict)
    steps = StepSerializer(many=True)

    def validate_steps(self, steps):
        if not 1 <= len(steps) <= 6:
            raise serializers.ValidationError("A workflow has 1 to 6 steps.")
        for st in steps:
            if not compute.binary(compute.program(st["kind"])):
                name = compute.PROGRAM_NAME.get(compute.program(st["kind"]), "CREST")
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
    # the studio's locked geometry: this exact XYZ, checked against this (isomeric) SMILES
    xyz, smiles = (
        d.get("input_xyz", ""),
        _valid_smiles(d.get("smiles", "")) if d.get("input_xyz") else "",
    )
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
        if res.get("keep_conformations"):
            opts.setdefault("keep_conformations", res["keep_conformations"])
    try:
        n_atoms = int(xyz.strip().splitlines()[0])
    except (ValueError, IndexError) as e:
        raise ValidationError({"input_xyz": "Not an XYZ geometry."}) from e
    if n_atoms > compute.MAX_ATOMS:
        raise ValidationError(f"Too large for a local job (max {compute.MAX_ATOMS} atoms).")
    for st in d["steps"]:
        if st["kind"] == "xtb_scan":
            check_scan(st["options"], n_atoms)
        _excited_step(st["kind"], st["options"], opts)
        _check_method(st["kind"], {**opts, **st["options"]})
        rule = st["start_from"]
        if rule.startswith("step:") and not rule.split(":", 1)[1].isdigit():
            raise ValidationError({"steps": f"Unknown starting geometry '{rule}'."})
    active = ComputeJob.objects.filter(user=request.user, status__in=["queued", "running"]).count()
    if active >= MAX_ACTIVE:
        raise ValidationError(f"You already have {MAX_ACTIVE} calculations waiting or running.")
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
    experiment_code = serializers.CharField(source="experiment.code", read_only=True, default=None)
    experiment_title = serializers.CharField(
        source="experiment.title", read_only=True, default=None
    )
    # what it is, formula, atoms, charge, date: to tell geometries apart in every picker
    label = serializers.SerializerMethodField()
    # the code everywhere it is shown, with the owner's initials (NM-3-TS1); short_code is the
    # stored one without them (3-TS1)
    code = serializers.CharField(source="full_code", read_only=True)
    short_code = serializers.CharField(source="code", read_only=True)

    class Meta:
        model = ComputeJob
        fields = [
            "id",
            "label",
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
            "experiment_code",
            "experiment_title",
            "created_at",
            "started_at",
            "finished_at",
            "deleted_at",
            "calc_no",
            "code",
            "short_code",
            "initials",
        ]
        read_only_fields = [
            "initials",
            "deleted_at",
            "calc_no",
            "code",
            "experiment",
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

    def get_label(self, obj) -> str:
        from .labels import job_label

        return job_label(obj)

    def validate(self, attrs):
        kind = attrs["kind"]
        prog = compute.program(kind)
        if not compute.binary(prog):
            raise ValidationError(
                {"kind": f"{compute.PROGRAM_NAME.get(prog, prog)} is not installed on this server."}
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
            if res.get("keep_conformations"):
                opts.setdefault("keep_conformations", res["keep_conformations"])
            attrs["options"] = opts
        n_atoms = int(attrs["input_xyz"].strip().splitlines()[0])
        if n_atoms > compute.MAX_ATOMS:
            raise ValidationError(f"Too large for a local job (max {compute.MAX_ATOMS} atoms).")
        _check_method(kind, opts)
        return attrs


HEAVY = ("log", "files", "ensemble")


class ComputeJobListSerializer(ComputeJobSerializer):
    """The list polled by the studio: everything except logs, files and scan/conformer frames
    (megabytes per job); the detail view has them."""

    n_frames = serializers.SerializerMethodField()

    class Meta(ComputeJobSerializer.Meta):
        fields = [f for f in ComputeJobSerializer.Meta.fields if f not in HEAVY] + ["n_frames"]

    def get_n_frames(self, obj) -> int:
        return len(obj.ensemble or [])

    def to_representation(self, obj):
        data = super().to_representation(obj)
        data["results"] = {
            k: v for k, v in (data.get("results") or {}).items() if k not in HEAVY_RESULTS
        }
        return data


HEAVY_RESULTS = {"ts_trace", "ts_log", "frequencies", "xyz_max", "xyz_min", "profile", "frames"}


def _can_read_experiment(user, exp_id) -> bool:
    from apps.eln.models import Experiment
    from apps.eln.permissions import readable_experiments

    qs = readable_experiments(Experiment.objects.filter(pk=exp_id), user)
    try:
        return qs.exists()
    except (ValueError, DjangoValidationError):  # not a UUID
        return False


BIN_HOURS = 48
AUTOCLEAN_DAYS = 7  # finished calculations untouched this long go to the bin...
AUTOCLEAN_BIN_DAYS = 7  # ...and stay there this long (deleted by hand: 48 hours)


def purge_bin() -> int:
    """Calculations deleted more than 48 hours ago (auto-cleaned: 7 days) are removed for good."""
    from datetime import timedelta

    from django.db.models import Q
    from django.utils import timezone

    now = timezone.now()
    old = ComputeJob.objects.filter(
        Q(deleted_at__lt=now - timedelta(hours=BIN_HOURS), options__autocleaned__isnull=True)
        | Q(deleted_at__lt=now - timedelta(days=AUTOCLEAN_BIN_DAYS))
    )
    n = old.count()
    if n:
        old.delete()
    return n


def autoclean(now=None) -> int:
    """Weekly tidy-up of Your calculations: a workflow (or a reaction) whose calculations all
    finished more than 7 days ago goes to the bin, unless it is linked to a lab book, marked
    "keep", or its owner turned auto-clean off. Returns the number of calculations moved."""
    from collections import defaultdict
    from datetime import timedelta

    from django.utils import timezone

    now = now or timezone.now()
    cutoff = now - timedelta(days=AUTOCLEAN_DAYS)
    live = ComputeJob.objects.filter(deleted_at__isnull=True).select_related("user")
    groups: dict = defaultdict(list)
    for j in live.only(
        "id", "user", "workflow", "options", "status", "created_at", "finished_at", "experiment"
    ):
        o = j.options or {}
        groups[(j.user_id, o.get("reaction") or j.workflow or j.id)].append(j)
    from .models import Mechanism

    in_mechanisms = {
        str(t.get("job"))
        for m in Mechanism.objects.only("data")
        for sp in (m.data or {}).get("species", [])
        for t in sp.get("terms", [])
    }
    moved = 0
    for jobs in groups.values():
        owner = jobs[0].user
        if any(str(j.id) in in_mechanisms for j in jobs):
            continue
        if owner.pref("compute_autoclean", True) is False:
            continue
        if any(
            j.status not in ("done", "failed")
            or j.experiment_id
            or (j.options or {}).get("keep")
            or (j.finished_at or j.created_at) > cutoff
            for j in jobs
        ):
            continue
        for j in jobs:
            j.options = {**(j.options or {}), "autocleaned": True}
            j.deleted_at = now
            j.save(update_fields=["options", "deleted_at", "updated_at"])
        moved += len(jobs)
    return moved


class ComputeJobViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Your xtb/CREST jobs (each user sees their own; staff see all)."""

    serializer_class = ComputeJobSerializer

    def get_serializer_class(self):
        if self.action == "list" and self.request.query_params.get("full") not in ("1", "true"):
            return ComputeJobListSerializer
        return ComputeJobSerializer

    def get_queryset(self):
        purge_bin()
        qs = ComputeJob.objects.select_related("experiment")
        in_bin = self.request.query_params.get("bin") in ("1", "true")
        if self.action == "list":
            qs = qs.filter(deleted_at__isnull=not in_bin)
        if self.action == "list" and self.request.query_params.get("full") not in ("1", "true"):
            qs = qs.defer("log", "files")  # ensemble is still read for n_frames
        exp = self.request.query_params.get("experiment")
        code = self.request.query_params.get("code")
        if code and self.action == "list":
            # a calculation by its code, with the initials (NM-3-TS1) or without (3-TS1)
            from .numbering import lookup

            qs = lookup(qs, code)
        if self.action == "list" and self.request.query_params.get("geometry") in ("1", "true"):
            # every finished calculation with a structure to start from (pickers): not only
            # the newest page, and no scans or property-only jobs
            from .labels import GEOMETRY_KINDS

            qs = qs.filter(status="done", kind__in=GEOMETRY_KINDS).exclude(result_xyz="")
        if exp and self.action == "list":
            # everyone who can read the experiment sees the calculations linked to it
            if not _can_read_experiment(self.request.user, exp):
                return qs.none()
            return qs.filter(experiment=exp).order_by("created_at")
        return qs if self.request.user.is_staff else qs.filter(user=self.request.user)

    def perform_destroy(self, instance):
        """Into the bin (with the rest of its workflow); gone for good after 48 hours."""
        from django.utils import timezone

        if instance.status in ("running", "queued"):
            raise ValidationError("Wait until it finishes (or fails) before deleting it.")
        group = ComputeJob.objects.filter(pk=instance.pk)
        if instance.workflow:
            group = ComputeJob.objects.filter(workflow=instance.workflow, user=instance.user)
        group.exclude(status__in=["running", "queued"]).update(deleted_at=timezone.now())

    @action(detail=False, methods=["post"], url_path="bin")
    def to_bin(self, request):
        """Several calculations into the bin at once (each with the rest of its TS search or
        workflow): {"ids": [...]} or {"all": true}. Running ones stay where they are; with
        "all", so do the ones pinned with Keep (ticked ones go, pinned or not)."""
        from django.utils import timezone

        mine = ComputeJob.objects.filter(user=request.user, deleted_at__isnull=True)
        if request.data.get("all") is True:
            picked = mine
        else:
            ids = request.data.get("ids")
            if not isinstance(ids, list) or not ids:
                raise ValidationError({"ids": "Pick the calculations to delete."})
            picked = mine.filter(id__in=[str(i) for i in ids][:5000])
        workflows = {j.workflow for j in picked if j.workflow}
        reactions = {(j.options or {}).get("reaction") for j in picked} - {None, ""}
        group = picked
        if workflows:
            group = group | mine.filter(workflow__in=workflows)
        for r in reactions:
            group = group | mine.filter(options__reaction=r)
        group = group.distinct()
        # a calculation still running stays whole (its finished steps too)
        busy = list(group.filter(status__in=["running", "queued", "waiting"]))
        kept = list(group.filter(options__keep=True)) if request.data.get("all") is True else []
        busy += kept
        busy_wf = [j.workflow for j in busy if j.workflow]
        busy_rx = [r for j in busy if (r := (j.options or {}).get("reaction"))]
        keep = group.filter(pk__in=[j.pk for j in busy])
        if busy_wf:
            keep = keep | group.filter(workflow__in=busy_wf)
        if busy_rx:
            keep = keep | group.filter(options__reaction__in=busy_rx)
        n = group.exclude(pk__in=keep.values("pk")).update(deleted_at=timezone.now())
        return Response(
            {"binned": n, "kept_running": len(busy) - len(kept), "kept_pinned": len(kept)}
        )

    @action(detail=True, methods=["post"])
    def restore(self, request, pk=None):
        """Out of the bin (with its workflow)."""
        job = self.get_object()
        group = ComputeJob.objects.filter(pk=job.pk)
        if job.workflow:
            group = ComputeJob.objects.filter(workflow=job.workflow, user=job.user)
        reaction = (job.options or {}).get("reaction")
        if reaction:
            group = group | ComputeJob.objects.filter(options__reaction=reaction, user=job.user)
        n = 0
        for j in group:
            o = {k: v for k, v in (j.options or {}).items() if k != "autocleaned"}
            ComputeJob.objects.filter(pk=j.pk).update(deleted_at=None, options=o)
            n += 1
        return Response({"restored": n})

    @action(detail=True, methods=["post"])
    def stop(self, request, pk=None):
        """Stop a queued or running calculation, and the later steps of its workflow that
        wait for it."""
        job = self.get_object()
        if job.status not in ("queued", "waiting", "running"):
            raise ValidationError("This calculation is not running.")
        jobs = [job]
        if job.workflow:
            jobs += list(
                ComputeJob.objects.filter(
                    user=job.user, workflow=job.workflow, step__gt=job.step, status="waiting"
                )
            )
        return Response({"stopped": compute.stop_jobs(jobs)})

    @action(detail=True, methods=["post"])
    def keep(self, request, pk=None):
        """Keep (or stop keeping, {"keep": false}) a workflow or reaction out of the weekly
        auto-clean."""
        job = self.get_object()
        on = request.data.get("keep", True) not in (False, "false", 0, "0")
        group = ComputeJob.objects.filter(user=job.user)
        reaction = (job.options or {}).get("reaction")
        group = (
            group.filter(options__reaction=reaction)
            if reaction
            else group.filter(workflow=job.workflow)
            if job.workflow
            else group.filter(pk=job.pk)
        )
        for j in group:
            o = dict(j.options or {})
            if on:
                o["keep"] = True
            else:
                o.pop("keep", None)
            ComputeJob.objects.filter(pk=j.pk).update(options=o)
        return Response({"keep": on, "jobs": group.count()})

    @action(detail=True, methods=["post"])
    def link(self, request, pk=None):
        """Link this calculation to a lab-book experiment (or unlink with experiment=null).
        With whole=true (default) the rest of its workflow and of its reaction come along."""
        from apps.eln.models import Experiment
        from apps.eln.permissions import can_write_experiment

        job = self.get_object()
        if job.user_id != request.user.id and not request.user.is_staff:
            raise ValidationError("Only the owner of a calculation can link it.")
        exp_id = request.data.get("experiment")
        exp = None
        if exp_id:
            exp = Experiment.objects.filter(pk=exp_id).first()
            if exp is None or not can_write_experiment(request.user, exp):
                raise ValidationError({"experiment": "You cannot add to this experiment."})
            if exp.is_locked:
                raise ValidationError({"experiment": "Signed experiments cannot be changed."})
        jobs = ComputeJob.objects.filter(pk=job.pk)
        if request.data.get("whole", True):
            from django.db.models import Q

            q = Q(pk=job.pk)
            if job.workflow:
                q |= Q(workflow=job.workflow)
            if rxn := (job.options or {}).get("reaction") or (job.options or {}).get("finder"):
                q |= Q(options__reaction=rxn) | Q(options__finder=rxn)
            jobs = ComputeJob.objects.filter(q, user=job.user)
        n = jobs.update(experiment=exp)
        return Response(
            {
                "linked": n,
                "experiment": str(exp.id) if exp else None,
                "experiment_code": exp.code if exp else None,
            }
        )

    def perform_create(self, serializer):
        active = ComputeJob.objects.filter(
            user=self.request.user, status__in=["queued", "running"]
        ).count()
        if active >= MAX_ACTIVE:
            raise ValidationError(f"You already have {MAX_ACTIVE} calculations waiting or running.")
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

    @action(detail=True, methods=["post"])
    def view(self, request, pk=None):
        """How the profile is shown: points hidden, and species summed into one level.
        {"hidden": [species id, ...], "groups": [{"label", "members": [species id, ...]}]};
        an empty body resets it. Only data["view"] changes: the species stay as they are."""
        mech = self.get_object()
        ids = {s.get("id") for s in mech.data.get("species", [])}
        hidden = request.data.get("hidden") or []
        groups = request.data.get("groups") or []
        if not isinstance(hidden, list) or not isinstance(groups, list) or len(groups) > 20:
            raise ValidationError("hidden and groups are lists.")
        hidden = [h for h in hidden if h in ids]
        clean, used = [], set()
        for g in groups:
            members = [m for m in (g.get("members") or []) if m in ids and m not in used]
            if len(members) < 2:
                continue
            used.update(members)
            label = str(g.get("label") or "")[:80] or " + ".join(members)
            clean.append({"label": label, "members": members})
        data = dict(mech.data)
        if hidden or clean:
            data["view"] = {"hidden": hidden, "groups": clean}
        else:
            data.pop("view", None)
        mech.data = data
        mech.save(update_fields=["data", "updated_at"])
        return Response(data.get("view") or {"hidden": [], "groups": []})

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
            g = h = e = g_rrho = h_rrho = e_zpe = 0.0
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
                    for_all = coef * j.energy_eh
                    g += for_all
                    h += for_all
                    g_rrho += for_all
                    h_rrho += for_all
                    e_zpe += for_all
                else:
                    g += coef * th["g_qh"]
                    h += coef * th["h_qh"]
                    g_rrho += coef * th["g"]
                    h_rrho += coef * th["h"]
                    e_zpe += coef * (j.energy_eh + th["zpe"])
                e += coef * j.energy_eh
            out.append(
                {
                    "id": s.get("id"),
                    "label": s.get("label", ""),
                    # the calculations behind this level, by their codes (NM-3-TS1)
                    "codes": [
                        jobs[str(tm["job"])].full_code
                        for tm in s.get("terms", [])
                        if str(tm["job"]) in jobs and jobs[str(tm["job"])].code
                    ],
                    "kind": s.get("kind"),
                    "ok": ok and bool(s.get("terms")),
                    "electronic_only": electronic_only,
                    "missing": missing,
                    "g_eh": g,
                    "h_eh": h,
                    "e_eh": e,
                    "g_rrho_eh": g_rrho,
                    "h_rrho_eh": h_rrho,
                    "e_zpe_eh": e_zpe,
                }
            )
        k = 627.5094740631
        ref = next((x for x in out if x["ok"]), None)
        for x in out:
            for key, rel in (
                ("g_eh", "g"),
                ("h_eh", "h"),
                ("e_eh", "e"),
                ("g_rrho_eh", "g_rrho"),
                ("h_rrho_eh", "h_rrho"),
                ("e_zpe_eh", "e_zpe"),
            ):
                x[rel] = round((x[key] - ref[key]) * k, 2) if ref and x["ok"] else None
        view = mech.data.get("view") or {"hidden": [], "groups": []}
        return Response(
            {
                "temperature": t,
                "cutoff": cutoff,
                "concentration": conc,
                "species": out,
                "view": view,
            }
        )


def molden_for(job) -> dict:
    """Orbitals (parsed Molden) of a finished job's geometry: a quick xtb single point with the
    job's charge, spin, method and solvent; the Molden text is cached for an hour."""
    import subprocess  # noqa: S404 - fixed argument list
    import tempfile
    from pathlib import Path

    from django.core.cache import cache

    from . import cubes

    key = f"molden:{job.id}"
    text = cache.get(key)
    if text is None:
        xyz = job.result_xyz or job.input_xyz
        o = job.options or {}
        method = o.get("method", "gfn2") if o.get("method") in ("gfn1", "gfn2") else "gfn2"
        args = [
            compute.binary("xtb"),
            "m.xyz",
            "--gfn",
            method[-1],
            "--chrg",
            str(int(o.get("charge", 0))),
            "--uhf",
            str(max(0, int(o.get("multiplicity", 1)) - 1)),
            "--molden",
        ]
        if o.get("solvent"):
            args += ["--alpb", str(o["solvent"])]
        work = Path(tempfile.mkdtemp(prefix="chemtlab-molden-"))
        (work / "m.xyz").write_text(xyz, encoding="utf-8")
        proc = subprocess.run(  # noqa: S603 - fixed argument list
            args,
            cwd=work,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=300,
        )
        f = work / "molden.input"
        if proc.returncode or not f.exists():
            raise ValidationError("xtb could not compute the orbitals for this geometry.")
        text = f.read_text(encoding="utf-8", errors="replace")
        cache.set(key, text, 3600)
    return cubes.parse_molden(text)


@api_view(["GET"])
def job_cube(request, pk):
    """An orbital or density of a finished job's geometry as a Gaussian cube, for isosurfaces.

    what = homo | lumo | homo-N | lumo+N | mo:<index> | density | spin | fod
    A quick xtb single point (same charge, spin, method and solvent) writes the orbitals; the
    grid is evaluated here. FOD (fractional occupation density, diradical character) comes
    from xtb's own cube.
    """
    import re
    import shutil
    import subprocess  # noqa: S404 - fixed argument lists
    import tempfile
    from pathlib import Path

    from django.core.cache import cache

    from . import cubes

    job = _own_job(request, pk)
    what = request.query_params.get("what", "homo").lower()
    if not re.fullmatch(r"homo(-\d+)?|lumo(\+\d+)?|mo:\d+|density|spin|fod", what):
        raise ValidationError("Unknown cube.")
    xyz = job.result_xyz or job.input_xyz
    if not xyz or job.status != "done":
        raise ValidationError("Needs a finished calculation with a geometry.")
    if int(xyz.strip().splitlines()[0]) > 120:
        raise ValidationError("Too large for an on-the-fly cube (max 120 atoms).")
    key = f"cube:{job.id}:{what}"
    if hit := cache.get(key):
        return Response(hit)
    if not compute.binary("xtb"):
        raise ValidationError("xtb is not installed on this server.")
    o = job.options or {}
    method = o.get("method", "gfn2") if o.get("method") in ("gfn1", "gfn2") else "gfn2"
    args = [
        compute.binary("xtb"),
        "m.xyz",
        "--gfn",
        method[-1],
        "--chrg",
        str(int(o.get("charge", 0))),
        "--uhf",
        str(max(0, int(o.get("multiplicity", 1)) - 1)),
    ]
    if o.get("solvent"):
        args += ["--alpb", str(o["solvent"])]
    args += ["--fod"] if what == "fod" else ["--molden"]
    work = Path(tempfile.mkdtemp(prefix="chemtlab-cube-"))
    try:
        (work / "m.xyz").write_text(xyz, encoding="utf-8")
        proc = subprocess.run(  # noqa: S603 - fixed argument list
            args,
            cwd=work,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=300,
        )
        if proc.returncode:
            raise ValidationError("xtb could not compute the orbitals for this geometry.")
        if what == "fod":
            cube_file = work / "fod.cub"
            if not cube_file.exists():
                raise ValidationError("xtb did not write the FOD cube.")
            nfod = re.findall(r"NFOD\s*:\s*(-?\d+\.\d+)", proc.stdout)
            out = {
                "cube": cube_file.read_text(encoding="utf-8", errors="replace"),
                "label": "Fractional occupation density (FOD)",
                "signed": False,
                "nfod": float(nfod[-1]) if nfod else None,
            }
        else:
            mol = cubes.parse_molden(
                (work / "molden.input").read_text(encoding="utf-8", errors="replace")
            )
            fr = cubes.frontier(mol)
            if what in ("density", "spin"):
                field = what
                label = "Electron density (valence)" if what == "density" else "Spin density"
            else:
                if what.startswith("mo:"):
                    idx = int(what[3:])
                else:
                    base = fr["homo"] if what.startswith("homo") else fr["lumo"]
                    shift = int(what[4:] or 0)
                    alpha = sorted(
                        (i for i, m in enumerate(mol["mos"]) if not m["spin"].startswith("beta")),
                        key=lambda i: mol["mos"][i]["energy"],
                    )
                    pos = alpha.index(base) + shift
                    if base is None or not 0 <= pos < len(alpha):
                        raise ValidationError("No such orbital.")
                    idx = alpha[pos]
                field = f"mo:{idx}"
                ev = mol["mos"][idx]["energy"] * 27.211386245988
                label = f"{what.upper()} (orbital {idx + 1}, {ev:.2f} eV)"
            values, grid = cubes.field(mol, field)
            out = {
                "cube": cubes.to_cube(mol, values, grid, label),
                "label": label,
                "signed": field.startswith("mo:") or field == "spin",
                "frontier": fr,
            }
        cache.set(key, out, 3600)
        return Response(out)
    except subprocess.TimeoutExpired as e:
        raise ValidationError("The orbital calculation took too long.") from e
    finally:
        shutil.rmtree(work, ignore_errors=True)


class FinderSerializer(serializers.Serializer):
    title = serializers.CharField(required=False, allow_blank=True, default="")
    complex_xyz = serializers.CharField(trim_whitespace=False)
    reactants = serializers.ListField(
        child=serializers.DictField(), required=False, default=list, max_length=3
    )
    # inversion: a pyramid turned inside out (three base atoms, then the top)
    # mecp: no bonds, the S0/T1 crossing of a triplet molecule (T1 minimum → MECP → S0)
    approach = serializers.ChoiceField(
        choices=["bond", "concerted", "dihedral", "inversion", "direct", "mecp"]
    )
    # a TS guess with four atoms: followed as a rotation (default) or a pyramid's inversion
    coordinate_kind = serializers.ChoiceField(
        choices=["rotation", "inversion"], required=False, default="rotation"
    )
    atoms = serializers.ListField(
        child=serializers.IntegerField(min_value=0), required=False, default=list, max_length=4
    )
    atoms2 = serializers.ListField(
        child=serializers.IntegerField(min_value=0), required=False, default=list, max_length=2
    )
    # every bond that changes, with its own range (concerted, up to 4): {atoms, start, end}
    pairs = serializers.ListField(
        child=serializers.DictField(), required=False, default=list, max_length=4
    )
    # bonds to watch when optimising a TS guess directly
    bonds = serializers.ListField(
        child=serializers.ListField(child=serializers.IntegerField(min_value=0)),
        required=False,
        default=list,
        max_length=4,
    )
    scan_start = serializers.FloatField(required=False)
    scan_end = serializers.FloatField(required=False)
    steps = serializers.IntegerField(min_value=8, max_value=73, default=20)  # 73: 5° steps
    charge = serializers.IntegerField(default=0)
    multiplicity = serializers.IntegerField(default=1, min_value=1)
    solvent = serializers.CharField(required=False, allow_blank=True, default="")
    method = serializers.ChoiceField(choices=["gfn2", "gfn1"], default="gfn2")
    # the electronic state searched: the ground state of the multiplicity given (S0, D0, T1…),
    # or the first excited singlet (excited-state g-xTB, ΔSCF)
    state = serializers.ChoiceField(choices=["", "S1"], required=False, default="")
    # atoms the imaginary mode should move: the TS optimiser follows the mode that moves them most
    follow_atoms = serializers.ListField(
        child=serializers.IntegerField(min_value=0), required=False, default=list, max_length=60
    )
    # a rotation, a full turn from the angle drawn: up (forward), down (reverse), or both ways
    # from the same structure (hysteresis)
    direction = serializers.ChoiceField(
        choices=["forward", "reverse", "both"], required=False, default="forward"
    )
    # re-run of an earlier search: reuse its finished reactant calculations
    reuse_from = serializers.UUIDField(required=False, allow_null=True)
    # the calculation the structure was taken from: an optimisation with frequencies at the same
    # level is the starting structure as it is (not optimised again)
    start_job = serializers.UUIDField(required=False, allow_null=True)
    # a TS guess taken from an earlier search (a scan point, its TS): that search's scan,
    # complex and product go on being used
    rerun_of = serializers.UUIDField(required=False, allow_null=True)
    # two bonds mapped on an n × n grid (2D scan) instead of moving them together
    grid = serializers.IntegerField(required=False, allow_null=True, min_value=5, max_value=15)
    # TS guess: the structure before the reaction, to tell the complex from the product
    reference_xyz = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    # quick: one TS attempt from a coarser scan, no rescue; thorough: every candidate, rescues
    depth = serializers.ChoiceField(choices=["quick", "thorough"], default="thorough")
    # a reaction complex that formed a picked bond: flag it (ask) or re-optimise it at once (auto)
    on_bonded = serializers.ChoiceField(choices=["ask", "auto"], default="ask")
    # bonds held at their starting length through the scan: a side reaction a first search ran
    # into (another bond formed or broke), kept from happening this time
    hold_bonds = serializers.ListField(
        child=serializers.ListField(child=serializers.IntegerField(min_value=0), min_length=2,
                                    max_length=2),
        required=False, default=list, max_length=12,
    )  # fmt: skip
    # bonds an earlier step made or broke (the next step from an intermediate): held through
    # the scan, and held in the ends if a free optimisation would undo them
    keep_bonds = serializers.ListField(
        child=serializers.ListField(child=serializers.IntegerField(min_value=0), min_length=2,
                                    max_length=2),
        required=False, default=list, max_length=12,
    )  # fmt: skip
    # Fermi smearing (K) for every calculation of the search: a singlet biradical (after an
    # S0/T1 crossing) as a closed shell with fractional occupations; for "mecp", the S0 surface's
    etemp = serializers.IntegerField(required=False, allow_null=True, min_value=300,
                                     max_value=5000)  # fmt: skip


def held_bonds(xyz: str, pairs: list[list[int]]) -> list[dict]:
    """Each pair with its length in the starting structure (where the scan holds it)."""
    import math

    from . import reactpath

    _sym, pos = reactpath.parse_xyz(xyz)
    out = []
    for a, b in pairs:
        if a == b:
            raise ValidationError({"hold_bonds": "A held bond needs two different atoms."})
        out.append({"atoms": [int(a), int(b)], "value": round(math.dist(pos[a], pos[b]), 3)})
    return out


def _picked(pair, d) -> bool:
    """A bond the search scans (a kept bond the user picks again is not held)."""
    picked = [list(p.get("atoms") or []) for p in d["pairs"]] + [d["atoms"], d["atoms2"]]
    picked += [list(b) for b in d["bonds"]]
    return sorted(pair) in [sorted(p) for p in picked if len(p) == 2]


def _start_mecp_search(request, d, xyz: str, n: int, held_atoms) -> Response:
    """The S0/T1 crossing of a triplet molecule: its T1 minimum (opt + freq), the MECP from
    there (xtb gradients on both surfaces), and the S0 structure it relaxes to (opt + freq)."""
    import uuid

    if d["multiplicity"] != 3:
        raise ValidationError(
            {"multiplicity": "The S0/T1 crossing starts from the triplet: multiplicity 3."}
        )
    if d["reactants"]:
        raise ValidationError({"approach": "The crossing is searched for one molecule."})
    if d["state"]:
        raise ValidationError({"state": "The crossing is between S0 and T1."})
    finder = str(uuid.uuid4())
    etemp = int(d.get("etemp") or 300)
    base = {
        "method": d["method"],
        "solvent": d["solvent"] or None,
        "nprocs": 4,
        "charge": d["charge"],
        "multiplicity": 3,
        "spinpol": True,
        "finder": finder,
        "reaction": finder,
        "reaction_title": d["title"] or "S0/T1 crossing",
        "depth": d["depth"],
    }
    specs = []
    copied = None
    if d.get("start_job"):
        from . import finder_ends

        copied, _why = finder_ends.reuse_start(
            d["start_job"], xyz, {**base, "bonds": []}, request.user, extra={"end_of": ""}
        )
    if copied is None:
        specs.append(
            {
                "kind": "xtb_hess",
                "xyz": xyz,
                "options": {"role": "rc_opt", "end_of": "", "independent": True, "bonds": []},
            }
        )
    specs += mecp_specs(
        xyz if copied is None else copied.result_xyz, etemp, first=copied is not None
    )
    title = d["title"] or "S0/T1 crossing"
    _wf, jobs = _chain(request.user, specs, title, "", base)
    return Response({"finder": finder, "jobs": [str(j.id) for j in jobs], "note": ""}, status=201)


def mecp_specs(xyz: str, etemp: int, first: bool = True) -> list[dict]:
    """The crossing (from xyz when it comes first, else from the step before) and the S0
    structure it relaxes to."""
    head = {
        "kind": "xtb_opt",
        "options": {
            "role": "mecp",
            "mecp": True,
            "etemp": etemp,
            "multiplicity": 3,
            "spinpol": True,
        },  # fmt: skip
    }
    if first:
        head["xyz"] = xyz
        head["options"]["independent"] = True
    s0 = {
        "kind": "xtb_hess",
        "options": {
            "role": "mecp_s0",
            "multiplicity": 1,
            "spinpol": None,
            "etemp": etemp if etemp != 300 else None,
            "level": "tight",
        },
    }
    return [head, s0]


QUICK_STEPS = 12  # scan points of a quick search (a thorough one uses what the user set, 20)


@api_view(["POST"])
def start_finder(request):
    """Find the TS and the minima it connects: scan (or a TS guess) → P-RFO TS, verified →
    quasi-IRC to the reaction complex and the product → energy profile."""
    import uuid

    s = FinderSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    if not compute.binary("xtb"):
        raise ValidationError("xtb is not installed on this server.")
    xyz = d["complex_xyz"]
    try:
        n = int(xyz.strip().splitlines()[0])
    except (ValueError, IndexError) as e:
        raise ValidationError({"complex_xyz": "Not an XYZ geometry."}) from e
    atoms, approach = d["atoms"], d["approach"]
    if d["state"] == "S1":
        from . import excited_s1

        if not excited_s1.available():
            raise ValidationError(
                {"state": "S1 needs excited-state g-xTB (xtb_ST-gxtb), not installed here."}
            )
        if d["multiplicity"] != 1:
            raise ValidationError(
                {"state": "S1 is the excited singlet of a closed-shell molecule: multiplicity 1."}
            )
        if d["reactants"]:
            raise ValidationError(
                {"state": "S1 searches start from one molecule or complex, not two reactants."}
            )
    # spin is conserved: molecules that meet keep at least the lowest total spin they allow (a
    # triplet partner keeps the search on the triplet surface); the electron count fits too
    from . import spin

    partner_mults = [
        int(r.get("multiplicity", 1)) for r in d["reactants"] if str(r.get("xyz", "")).strip()
    ]
    # (a singlet after an intersystem crossing comes with smeared occupations, etemp: deliberate)
    why = spin.below_conserved(partner_mults, d["multiplicity"]) if len(partner_mults) > 1 else ""
    if why and not (d.get("etemp") or 0) > 300:
        raise ValidationError({"multiplicity": why})
    _check_parity(xyz, d["charge"], d["multiplicity"])
    held_atoms = [i for p in d["hold_bonds"] + d["keep_bonds"] for i in p]
    if approach == "mecp":
        return _start_mecp_search(request, d, xyz, n, held_atoms)
    if any(not 0 <= i < n for i in atoms + d["atoms2"] + d["follow_atoms"] + held_atoms):
        raise ValidationError({"atoms": "Atoms outside the structure."})
    need = {"bond": 2, "concerted": 2, "dihedral": 4, "inversion": 4}
    if approach in need and len(atoms) != need[approach]:
        raise ValidationError({"atoms": f"This approach needs {need[approach]} atoms."})
    if approach == "concerted" and len(d["atoms2"]) != 2 and len(d["pairs"]) < 2:
        raise ValidationError({"atoms2": "Pick the second forming bond (2 atoms)."})
    # a TS guess followed along a dihedral: a rotational TS (no bonds, no IRC), or the planar TS
    # of a pyramid's inversion (no bonds, the IRC to both pyramids)
    inversion_guess = (
        approach == "direct" and len(atoms) == 4 and d["coordinate_kind"] == "inversion"
    )
    rotation_guess = approach == "direct" and len(atoms) == 4 and not inversion_guess
    inversion = approach == "inversion" or inversion_guess
    no_bonds = approach == "dihedral" or rotation_guess or inversion
    pair_list = [p.get("atoms") for p in d["pairs"]] or (
        [atoms] + ([d["atoms2"]] if d["atoms2"] else []) if not no_bonds else []
    )
    if approach == "inversion":
        from . import finder_inversion

        try:
            inversion_scan = finder_inversion.scan_options(xyz, atoms, d["steps"])
        except ValueError as e:
            raise ValidationError({"atoms": str(e)}) from e
    if not no_bonds and (pair_list or d["bonds"]):
        try:
            if approach == "direct":
                # the bond followed is usually one of the bonds watched: each list on its own
                _check_pairs(list(d["bonds"]) or pair_list, n)
                if len(atoms) == 2:
                    _check_pairs([atoms], n)
            else:
                _check_pairs(pair_list, n)
        except ValidationError as e:
            raise ValidationError({"atoms": e.detail["options"]}) from e
    finder = str(uuid.uuid4())
    base = {
        "method": d["method"],
        "solvent": d["solvent"] or None,
        "nprocs": 4,
        "charge": d["charge"],
        "multiplicity": d["multiplicity"],
        "spinpol": d["multiplicity"] > 1 or None,
        "finder": finder,
        "reaction": finder,
        "reaction_title": d["title"] or "Reaction",
        "depth": d["depth"],
        "on_bonded": d["on_bonded"],
        **({"follow_atoms": sorted(set(d["follow_atoms"]))} if d["follow_atoms"] else {}),
        **({"hold_bonds": held_bonds(xyz, d["hold_bonds"])} if d["hold_bonds"] else {}),
        **(
            {"keep_bonds": held_bonds(xyz, [p for p in d["keep_bonds"] if not _picked(p, d)])}
            if [p for p in d["keep_bonds"] if not _picked(p, d)]
            else {}
        ),
        **({"etemp": d["etemp"]} if d.get("etemp") and d["etemp"] != 300 else {}),
        **({"inversion": True} if inversion else {}),
        **({"state": "S1"} if d["state"] == "S1" else {}),
    }
    if d["depth"] == "quick" and approach != "dihedral":  # a rotation keeps the step it was given
        d["steps"] = min(d["steps"], QUICK_STEPS)
    bonds = []
    if approach in ("bond", "concerted"):
        bonds = [list(map(int, pr)) for pr in pair_list]
    if approach == "direct":
        bonds = [list(map(int, b)) for b in d["bonds"]] or ([atoms] if len(atoms) == 2 else [])
    specs = []
    from .finder import clone_reactants

    reused = (
        clone_reactants(str(d["reuse_from"]), base, request.user) if d.get("reuse_from") else []
    )
    start_note = ""
    if d.get("start_job") and not d["reactants"] and not d.get("rerun_of"):
        from . import finder_ends

        copied, why = finder_ends.reuse_start(
            d["start_job"], xyz, {**base, "bonds": pair_list}, request.user
        )
        start_note = (
            "Starting structure: your optimisation, used as it is."
            if copied
            else f"Your calculation is optimised again here: {why}."
        )
    for k, r in enumerate([] if reused else d["reactants"]):
        rx = str(r.get("xyz", ""))
        if not rx.strip():
            continue
        specs.append(
            {
                "kind": "xtb_hess",
                "xyz": rx,
                "options": {
                    "role": "reactant",
                    "independent": True,
                    "charge": int(r.get("charge", 0)),
                    "multiplicity": int(r.get("multiplicity", 1)),
                    "spinpol": int(r.get("multiplicity", 1)) > 1 or None,
                    **(
                        {"keep_conformations": r["keep_conformations"]}
                        if isinstance(r.get("keep_conformations"), list) and r["keep_conformations"]
                        else {}
                    ),
                },
            }
        )
        specs[-1]["title"] = r.get("label") or f"reactant {k + 1}"
        specs[-1]["smiles"] = _valid_smiles(str(r.get("smiles", "")))
    title = d["title"] or "Reaction"
    if approach == "direct":
        specs.append(
            {
                "kind": "xtb_ts",
                "xyz": xyz,
                "options": {
                    "role": "ts",
                    "auto_irc": True,
                    "independent": True,
                    "ts_coordinate": atoms or None,
                    "bonds": [] if rotation_guess or inversion_guess else bonds,
                    **({"reference_xyz": d["reference_xyz"]} if d.get("reference_xyz") else {}),
                    **({"rotation": True} if rotation_guess else {}),
                    **({"rerun_of": str(d["rerun_of"])} if d.get("rerun_of") else {}),
                },
            }
        )
    else:
        if approach == "inversion":
            # from the pyramid drawn, through planar, to its mirror image
            scan = {**inversion_scan, "scan_steps": d["steps"]}
        elif approach == "dihedral":
            # a full turn from the angle the structure has, both sweeps from that structure
            start, end = finder_rotation.scan_range(
                d["direction"], finder_rotation.start_angle(xyz, atoms)
            )
            scan = {
                "atoms": atoms,
                "scan_steps": d["steps"],
                "scan_start": start,
                "scan_end": end,
                "direction": d["direction"],
            }
        else:
            if d.get("scan_start") is None or d.get("scan_end") is None:
                raise ValidationError("Give the start and end distances of the scan.")
            scan = {
                "atoms": atoms,
                "scan_start": d["scan_start"],
                "scan_end": d["scan_end"],
                "scan_steps": d["steps"],
            }
            if approach == "concerted":
                if len(d["pairs"]) > 1:
                    scan["pairs"] = [
                        {
                            "atoms": [int(x) for x in p["atoms"]],
                            "start": p["start"],
                            "end": p["end"],
                        }
                        for p in d["pairs"]
                    ]
                    scan["atoms2"] = [int(x) for x in d["pairs"][1]["atoms"]]
                else:
                    scan["atoms2"] = d["atoms2"]
        if d.get("grid"):
            if approach not in ("bond", "concerted") or len(pair_list) != 2:
                raise ValidationError({"grid": "A 2D scan maps exactly two bonds."})
            scan["grid"] = d["grid"]
            if len(scan.get("pairs") or []) < 2:
                scan["pairs"] = [
                    {"atoms": [int(x) for x in pr], "start": None, "end": None} for pr in pair_list
                ]
                scan["pairs"][0].update(start=d["scan_start"], end=d["scan_end"])
                if d.get("pairs"):
                    for k, p in enumerate(d["pairs"][:2]):
                        scan["pairs"][k].update(start=p["start"], end=p["end"])
                if scan["pairs"][1]["start"] is None:
                    raise ValidationError({"grid": "Give the start and end of both bonds."})
        check_scan(scan, n)
        back = approach == "dihedral" and d["direction"] == "both"
        specs.append(
            {
                "kind": "xtb_scan",
                "xyz": xyz,
                "options": {
                    **scan,
                    "role": "scan",
                    "auto_ts": True,
                    "independent": True,
                    "bonds": bonds,
                    **({"_back_started": True} if back else {}),
                },
            }
        )
        if back:
            specs.append(finder_rotation.back_spec(xyz, scan))
    wf, jobs = _chain(request.user, specs, title, "", base)
    for sp, j in zip(specs, jobs, strict=True):
        if sp.get("title"):
            j.title = f"{title}: {sp['title']}"
            j.smiles = sp.get("smiles", "")  # the reactant's configuration is checked
            j.save(update_fields=["title", "smiles"])
    return Response(
        {"finder": finder, "jobs": [str(j.id) for j in [*reused, *jobs]], "note": start_note},
        status=201,
    )


@api_view(["GET"])
def finder_status(request, finder):
    from . import finder as f

    return Response(f.status(str(finder), request.user))


@api_view(["POST"])
def finder_stop(request, finder):
    """Stop a TS search: every calculation of it still queued, waiting or running."""
    jobs = ComputeJob.objects.filter(
        options__finder=str(finder),
        user=request.user,
        status__in=["queued", "waiting", "running"],
    )
    return Response({"stopped": compute.stop_jobs(list(jobs))})


@api_view(["POST"])
def finder_keep_complex(request, finder):
    """The reaction complex of a search formed a bond it should not have: re-optimise it with
    that bond held apart, then released (kept held if it bonds again)."""
    from . import finder as f

    ts = (
        ComputeJob.objects.filter(
            options__finder=str(finder), options__role="ts", user=request.user, status="done"
        )
        .order_by("-created_at")
        .first()
    )
    if ts is None or not (ts.results or {}).get("irc_rc"):
        raise ValidationError("This search has no reaction complex yet.")
    if ((ts.results or {}).get("rc_fix") or {}).get("status") == "running":
        raise ValidationError("Already re-optimising the complex.")
    job = f.start_keep_complex(ts)
    if job is None:
        raise ValidationError("The reaction complex has no bond to hold apart.")
    return Response({"job": str(job.id)}, status=201)


@api_view(["POST"])
def finder_mecp(request, finder):
    """The S0/T1 crossing from the triplet product (or start) of a search: the MECP, then the S0
    structure it relaxes to; both join the search's profile."""
    from . import finder as f
    from . import finder_ends

    which = request.data.get("which", "pc")
    try:
        etemp = int(request.data.get("etemp") or 300)
    except (TypeError, ValueError) as e:
        raise ValidationError({"etemp": "A temperature in K."}) from e
    if not 300 <= etemp <= 5000:
        raise ValidationError({"etemp": "Between 300 and 5000 K."})
    e = finder_ends.ends(str(finder), request.user)
    src = finder_ends.complex_job(e) if which == "rc" else finder_ends.product_job(e)
    if src is None:
        raise ValidationError("This search has no optimised structure to start from.")
    o = src.options or {}
    if int(o.get("multiplicity", 1)) != 3:
        raise ValidationError("The S0/T1 crossing starts from a triplet (multiplicity 3).")
    if ComputeJob.objects.filter(
        options__finder=str(finder), options__role__in=["mecp", "mecp_s0"], user=request.user,
        status__in=["queued", "waiting", "running"],
    ).exists():  # fmt: skip
        raise ValidationError("The crossing is being searched already.")
    base = {**f._base(o), "finder": str(finder), "mecp_from": which}
    _wf, jobs = _chain(
        request.user, mecp_specs(src.result_xyz or src.input_xyz, etemp), src.title, "", base
    )
    return Response({"job": str(jobs[0].id)}, status=201)


@api_view(["POST"])
def finder_choose_ts(request, finder):
    """Several TS attempts: the one the profile uses (its IRC check runs if it has none)."""
    from . import finder as f

    job = ComputeJob.objects.filter(
        id=request.data.get("job"), options__finder=str(finder), user=request.user, kind="xtb_ts"
    ).first()
    if job is None or job.status != "done":
        raise ValidationError({"job": "Not a finished TS attempt of this search."})
    if (job.results or {}).get("imaginary") != 1:
        raise ValidationError({"job": "Only an attempt with one imaginary mode can be the TS."})
    f.choose_ts(job)
    return Response({"job": str(job.id)})


class ReoptimiseSerializer(serializers.Serializer):
    which = serializers.ChoiceField(choices=["rc", "pc"])
    # an edited geometry, or one of your calculations to put in its place
    xyz = serializers.CharField(required=False, allow_blank=True, default="")
    job = serializers.UUIDField(required=False, allow_null=True)


@api_view(["POST"])
def finder_reoptimise(request, finder):
    """Optimise the reaction complex or the product complex again from a geometry the user
    edited, or replace it with one of the user's calculations (an opt + freq at the same level
    is used as it is, anything else is optimised first); the profile follows (the product's
    molecules are optimised again too)."""
    from . import finder as f
    from . import finder_ends

    s = ReoptimiseSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    e = finder_ends.ends(str(finder), request.user)
    old = e["rc"] if d["which"] == "rc" else e["pc"]
    if old is None:
        raise ValidationError("This search has no optimised ends to start from.")
    ends_jobs = [j for j in (e["rc"], e["rc_held"], e["pc"], *e["frags"]) if j]
    if any(j.status not in ("done", "failed") for j in ends_jobs):
        raise ValidationError("The complex or the product is still being optimised.")
    src = None
    if d.get("job"):
        src = ComputeJob.objects.filter(id=d["job"], user=request.user).first()
        if src is None or not (src.result_xyz or src.input_xyz):
            raise ValidationError({"job": "No such calculation with a structure."})
        d["xyz"] = src.result_xyz or src.input_xyz
    if not d["xyz"].strip():
        raise ValidationError({"xyz": "Give an edited structure or pick a calculation."})
    try:
        sym, _pos = reactpath.parse_xyz(d["xyz"])
        sym_old, _p = reactpath.parse_xyz(old.result_xyz or old.input_xyz)
    except (ValueError, IndexError) as exc:
        raise ValidationError({"xyz": "Not an XYZ structure."}) from exc
    if len(sym) != len(sym_old):
        raise ValidationError({"xyz": "The structure has another number of atoms."})
    if src is not None and sym != sym_old:
        raise ValidationError(
            {
                "job": "That calculation has the same atoms in another order: the bonds of the "
                "search would point at other atoms."
            }  # fmt: skip
        )
    o = old.options or {}
    base = {**f._base(o), "finder": str(finder)}
    role = "rc_opt" if d["which"] == "rc" else "pc_opt"
    if src is not None:
        copy, why = finder_ends.reuse_start(
            src.id,
            d["xyz"],
            {**base, "bonds": o.get("bonds") or []},
            request.user,
            role=role,
            extra={"end_of": o.get("end_of", ""), "edited": True, "title_from": src.title},
        )
        if copy is not None:
            copy.title = old.title
            copy.save(update_fields=["title"])
            f.on_finished(copy)  # as if it had just been optimised: the profile follows
            return Response(
                {"job": str(copy.id), "note": "Your calculation, used as it is."}, status=201
            )
        note = f"Optimising your calculation first: {why}."
    else:
        note = ""
    job = finder_ends.start_end(
        request.user,
        old.title,
        base,
        "rc_opt" if d["which"] == "rc" else "pc_opt",
        d["xyz"],
        o.get("bonds") or [],
        o.get("end_of", ""),
        edited=True,
    )
    return Response({"job": str(job.id), "note": note}, status=201)


@api_view(["GET", "POST"])
def structure_search(request):
    """Search a structure everywhere you may look: inventory, lab books, screening, plates
    and your calculations. `structure` (SMILES, molfile, CAS resolved by the client),
    `mode` exact | similar | substructure, `threshold` (similar, default 0.6), `areas`."""
    from . import global_search, rdkit_utils

    p = request.data if request.method == "POST" else request.query_params
    structure = str(p.get("structure", "")).strip()
    mode = str(p.get("mode", "similar"))
    if mode not in ("exact", "similar", "substructure"):
        raise ValidationError({"mode": "exact, similar or substructure"})
    try:
        threshold = min(1.0, max(0.2, float(p.get("threshold", 0.6))))
    except (TypeError, ValueError):
        threshold = 0.6
    areas = [a for a in str(p.get("areas", "")).split(",") if a] or None
    if not structure:
        raise ValidationError({"structure": "Draw or paste a structure."})
    from .resolve import resolve

    try:
        named = resolve(structure)  # a CAS number or a name → its structure
        if named:
            structure = named["structure"]
        out = global_search.search(structure, mode, request.user, threshold, areas)
        out["resolved"] = (
            {"name": named.get("name", ""), "cas": named.get("cas", "")} if named else None
        )
        return Response(out)
    except rdkit_utils.InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e
