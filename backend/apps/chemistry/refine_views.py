"""Refine with DFT (refine.py) and S₁/T₁ optimisations (excited-state g-xTB, ΔSCF)."""

from __future__ import annotations

from rest_framework import serializers
from rest_framework.decorators import api_view, parser_classes
from rest_framework.exceptions import ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from . import compute, excited_s1, gxtb, refine
from .models import ComputeJob, Mechanism
from .studio_views import LockedGeometry, _chain, _check_parity, _locked, _thermo_params

MAX_FILE = 300 * 1024 * 1024
METHOD_NAME = {"gfn2": "GFN2-xTB", "gfn1": "GFN1-xTB", "gfn0": "GFN0-xTB", "gfnff": "GFN-FF",
               "gxtb": "g-xTB", "omnip3x": "OMNI-P3x"}  # fmt: skip


def _recipe(request) -> refine.Recipe:
    wf, mech_id = request.query_params.get("workflow"), request.query_params.get("mechanism")
    try:
        if mech_id:
            mech = Mechanism.objects.filter(id=mech_id, user=request.user).first()
            if mech is None:
                raise ValidationError("No such energy profile.")
            ids = {str(t["job"]) for s in mech.data.get("species", []) for t in s.get("terms", [])}
            jobs = {str(j.id): j for j in ComputeJob.objects.filter(id__in=ids, user=request.user)}
            return refine.profile(mech, jobs)
        jobs = list(ComputeJob.objects.filter(workflow=wf, user=request.user).order_by("step"))
    except (ValueError, TypeError) as e:  # not a UUID
        raise ValidationError("Give a workflow or a mechanism.") from e
    if not jobs:
        raise ValidationError("No such calculation.")
    r = refine.recipe_for(jobs)
    if r is None:
        raise ValidationError("This calculation has no property to refine with DFT.")
    return r


def _ctx(request, recipe) -> dict:
    t, cutoff, conc = _thermo_params(request)
    for s in recipe.species:
        if s.conc != "1atm":
            s.conc = conc
    # the Studio's energy choice: ΔE, ΔE+ZPE, ΔH or ΔG, with or without the quasi-harmonic
    # (GoodVibes) corrections; both levels use the same one
    kind = request.query_params.get("energy", "g")
    if kind not in refine.KINDS:
        raise ValidationError({"energy": "One of e, zpe, h, g."})
    qh = request.query_params.get("qh", "1") not in ("0", "false")
    return {"T": t, "cutoff": cutoff, "conc": conc, "kind": kind, "qh": qh}


def _original(recipe: refine.Recipe) -> str:
    o = (recipe.species[0].job.options or {}) if recipe.species else {}
    if o.get("state") in ("S0", "S1", "T1"):
        return "excited-state g-xTB (ΔSCF)"
    m = o.get("method") or "gfn2"
    return METHOD_NAME.get(m, m)


@api_view(["GET", "POST"])
@parser_classes([MultiPartParser, FormParser, JSONParser])
def refine_dft(request):
    """GET: the species the property needs, with their geometries and the DFT job each needs,
    and the property's values at the original level. POST (files, all at once): the outputs
    matched to the species and the property recomputed from their energies."""
    recipe = _recipe(request)
    ctx = _ctx(request, recipe)
    base = {
        "property": recipe.key,
        "title": recipe.title,
        "note": recipe.note,
        "original": _original(recipe),
        "temperature": ctx["T"],
        "cutoff": ctx["cutoff"],
        "concentration": ctx["conc"],
        "energy": ctx["kind"],
        "qh": ctx["qh"],
        "species": [s.info(n) for n, s in enumerate(recipe.species, 1)],
    }
    if request.method == "GET":
        orig = refine.original_energies(recipe, ctx)
        return Response(
            {
                **base,
                "values": refine.values(recipe, orig, ctx, True),
                "energies": refine.used(recipe, orig, None, ctx),
                "energy_table": refine.energy_table(recipe, orig, {}, {}, []),
                "available": {"original": refine.availability(recipe, orig)},
            }
        )
    outputs = []
    for f in request.FILES.getlist("files"):
        if f.size > MAX_FILE:
            raise ValidationError({"files": f"{f.name} is larger than 300 MB."})
        outputs.append((f.name, f.read().decode("utf-8", errors="replace")))
    for o in request.data.get("outputs", []) if hasattr(request.data, "get") else []:
        if isinstance(o, dict) and o.get("text"):
            outputs.append((str(o.get("name", "output")), str(o["text"])))
    if not outputs:
        raise ValidationError({"files": "Drop the DFT output files (ORCA .out, Gaussian .log)."})
    return Response({**base, **refine.compare(recipe, outputs, ctx)})


# --- S₁ and T₁ minima ---------------------------------------------------------------------------


class ExcitedOptSerializer(LockedGeometry):
    structure = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    title = serializers.CharField(required=False, allow_blank=True, default="")
    charge = serializers.IntegerField(default=0)
    solvent = serializers.CharField(required=False, allow_blank=True, default="")
    states = serializers.MultipleChoiceField(choices=["S1", "T1"], default=["S1", "T1"])


@api_view(["POST"])
def start_excited_opt(request):
    """S₀, S₁ and T₁ each optimised at the same level, from one geometry (a finished conformer):
    excited-state g-xTB, S₁ by ΔSCF (HOMO→LUMO, maximum overlap), T₁ as the spin-polarised
    triplet. Without excited-state g-xTB, T₁ (and S₀) with GFN2-xTB and no S₁."""
    s = ExcitedOptSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    xyz, smiles, keep = _locked(d)
    if not compute.binary("xtb") and not gxtb.available():
        raise ValidationError("xtb is not installed on this server.")
    q = d["charge"]
    _check_parity(xyz, q, 1)
    states = set(d["states"])
    have = gxtb.available()
    if "S1" in states and not have:
        raise ValidationError(
            {
                "states": "Optimising S₁ needs excited-state g-xTB (xtb_ST-gxtb and its parameter "
                "file; CC BY-NC-SA, installed by an administrator: see docs/studio.md). T₁ alone "
                "runs with GFN2-xTB."
            }
        )
    base = {"nprocs": 4, "charge": q, "solvent": d["solvent"] or None, "independent": False}
    if keep:
        base["keep_conformations"] = keep
    if have:
        s0 = {"role": "es_s0", "state": "S0", "multiplicity": 1, "method": "gfn2"}
        s1 = {"role": "es_s1", "state": "S1", "multiplicity": 1, "method": "gfn2"}
        t1 = {"role": "es_t1", "state": "T1", "multiplicity": 3, "method": "gfn2"}
    else:  # GFN2-xTB: the triplet is its ground state at multiplicity 3
        s0 = {"role": "es_s0", "multiplicity": 1, "method": "gfn2"}
        s1 = None
        t1 = {"role": "es_t1", "multiplicity": 3, "spinpol": True, "method": "gfn2"}
    specs = [{"kind": "xtb_opt", "xyz": xyz, "options": {**s0, "level": "tight"}}]
    if "S1" in states and s1:
        specs.append(
            {"kind": "xtb_opt", "start_from": "step:0", "options": {**s1, "level": "tight"}}
        )
    if "T1" in states:
        specs.append(
            {"kind": "xtb_opt", "start_from": "step:0", "options": {**t1, "level": "tight"}}
        )
    title = d["title"] or smiles or "S1/T1 minima"
    wf, jobs = _chain(request.user, specs, title, smiles, base)
    return Response(
        {"workflow": str(wf), "jobs": [str(j.id) for j in jobs], "gxtb": have}, status=201
    )


@api_view(["GET"])
def excited_opt_results(request, workflow):
    jobs = {
        (j.options or {}).get("role"): j
        for j in ComputeJob.objects.filter(workflow=workflow, user=request.user)
    }
    if not jobs:
        raise ValidationError("No such calculation.")
    ev = refine.EV
    out: dict = {
        "complete": all(j.status in ("done", "failed") for j in jobs.values()),
        "gxtb": (jobs.get("es_s0").options or {}).get("state") == "S0"
        if "es_s0" in jobs
        else False,
        "gxtb_available": gxtb.available(),
        "states": [],
    }
    s0 = jobs.get("es_s0")
    e0 = s0.energy_eh if s0 and s0.status == "done" else None
    for role, name in (("es_s0", "S0"), ("es_s1", "S1"), ("es_t1", "T1")):
        j = jobs.get(role)
        if j is None:
            continue
        row = {
            "state": name,
            "id": str(j.id),
            "code": j.full_code,
            "status": j.status,
            "error": j.error,
            "energy_eh": j.energy_eh if j.status == "done" else None,
            "xyz": j.result_xyz if j.status == "done" else "",
        }
        if name != "S0" and j.status == "done" and j.energy_eh is not None:
            if e0 is not None:
                row["adiabatic_ev"] = round((j.energy_eh - e0) * ev, 2)
            m = excited_s1.VERTICAL.findall(j.log or "")
            if m:  # back down to S0 at this state's minimum: fluorescence / phosphorescence
                v = (j.energy_eh - float(m[-1][1])) * ev
                row["vertical_emission_ev"] = round(v, 2)
                row["vertical_emission_nm"] = round(1239.84 / v) if v > 0.1 else None
        out["states"].append(row)
    rows = {r["state"]: r for r in out["states"]}
    if (
        rows.get("S1", {}).get("adiabatic_ev") is not None
        and rows.get("T1", {}).get("adiabatic_ev") is not None
    ):
        out["delta_st_ev"] = round(rows["S1"]["adiabatic_ev"] - rows["T1"]["adiabatic_ev"], 2)
    return Response(out)
