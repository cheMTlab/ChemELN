"""Find a property: instant descriptors, logP (water vs octanol) and isodesmic pKa with xtb."""

from __future__ import annotations

from rest_framework import serializers
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import compchem, compute, descriptors
from .models import ComputeJob
from .rdkit_utils import InvalidStructure
from .studio_views import (
    LockedGeometry,
    _chain,
    _check_parity,
    _job_thermo,
    _locked,
    _thermo_params,
)


class DescriptorSerializer(serializers.Serializer):
    structure = serializers.CharField(trim_whitespace=False)


@api_view(["POST"])
def describe_properties(request):
    """Every instant descriptor of the structure, and its acidic and basic sites."""
    s = DescriptorSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    try:
        mol = compchem.read_any(s.validated_data["structure"])[0]
    except InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e
    return Response(descriptors.quick(mol))


class PropertyJobSerializer(LockedGeometry):
    structure = serializers.CharField(trim_whitespace=False)
    title = serializers.CharField(required=False, allow_blank=True, default="")
    charge = serializers.IntegerField(default=0)
    multiplicity = serializers.IntegerField(default=1, min_value=1)
    method = serializers.ChoiceField(choices=["gfn2", "gfn1"], default="gfn2")


def _needs_xtb():
    if not compute.binary("xtb"):
        raise ValidationError("xtb is not installed on this server.")


def _spin(mult: int) -> dict:
    return {"multiplicity": mult, **({"spinpol": True} if mult > 1 else {})}


@api_view(["POST"])
def start_logp(request):
    """The molecule optimised in water and in octanol (GFN2-xTB, ALPB)."""
    s = PropertyJobSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    _needs_xtb()
    xyz, smiles, keep = _locked(d)
    _check_parity(xyz, d["charge"], d["multiplicity"])
    base = {"method": d["method"], "nprocs": 4, "charge": d["charge"], **_spin(d["multiplicity"])}
    if keep:
        base["keep_conformations"] = keep
    specs = [
        {"kind": "xtb_opt", "xyz": xyz, "options": {"role": "logp_water", "solvent": "water"}},
        {
            "kind": "xtb_opt",
            "start_from": "step:0",
            "options": {"role": "logp_octanol", "solvent": "octanol"},
        },
    ]
    wf, jobs = _chain(request.user, specs, d["title"] or smiles or "logP", smiles, base)
    return Response({"workflow": str(wf), "jobs": [str(j.id) for j in jobs]}, status=201)


def _by_role(request, workflow) -> dict:
    jobs = {
        (j.options or {}).get("role"): j
        for j in ComputeJob.objects.filter(workflow=workflow, user=request.user)
    }
    if not jobs:
        raise ValidationError("No such calculation.")
    return jobs


def _status(jobs: dict) -> dict:
    return {
        "states": [{"role": r, "status": j.status, "error": j.error} for r, j in jobs.items()],
        "complete": all(j.status in ("done", "failed") for j in jobs.values()),
    }


@api_view(["GET"])
def logp_results(request, workflow):
    jobs = _by_role(request, workflow)
    out = _status(jobs)
    w, o = jobs.get("logp_water"), jobs.get("logp_octanol")
    if w and o and w.status == o.status == "done" and None not in (w.energy_eh, o.energy_eh):
        out["logp"] = round(descriptors.logp_from(w.energy_eh, o.energy_eh), 2)
        out["dg_transfer_kcal"] = round((o.energy_eh - w.energy_eh) * 627.5094740631, 2)
    return Response(out)


class PkaSerializer(PropertyJobSerializer):
    atom = serializers.IntegerField(min_value=0)
    kind = serializers.ChoiceField(choices=["acid", "base"])


def _xyz_of(smiles: str) -> tuple[str, int]:
    res = compchem.describe(smiles, outputs=("xyz",))
    return res["xyz"], res["charge"]


def _with_conformers(specs: list[dict], smiles: list[str]) -> list[dict]:
    """Each opt+freq preceded by a conformer search (RDKit + xtb) on that species; the opt+freq
    starts from its best conformer."""
    out = []
    for sp, smi in zip(specs, smiles, strict=True):
        role = sp["options"]["role"]
        out.append(
            {
                "kind": "xtb_confs", "xyz": sp["xyz"], "smiles": smi,
                "options": {**sp["options"], "role": f"{role}_confs", "n_confs": 10,
                            "keep_conformations": None},
            }
        )  # fmt: skip
        opts = {k: v for k, v in sp["options"].items() if k != "keep_conformations"}
        out.append(
            {"kind": sp["kind"], "options": opts, "smiles": smi,
             "start_from": f"step:{len(out) - 1}"}
        )  # fmt: skip
    return out


@api_view(["POST"])
def start_pka(request):
    """Isodesmic pKa: the molecule, its other protonation state and a matched reference acid
    and base, each optimised with frequencies in water (GFN2-xTB, ALPB)."""
    s = PkaSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    _needs_xtb()
    try:
        mol = compchem.read_any(d["structure"])[0]
    except InvalidStructure as e:
        raise ValidationError({"structure": str(e)}) from e
    site = next(
        (x for x in descriptors.sites(mol) if x["atom"] == d["atom"] and x["kind"] == d["kind"]),
        None,
    )
    if site is None:
        raise ValidationError({"atom": "No acidic proton or basic atom of a known kind there."})
    if site.get("ch") and not site.get("reliable"):
        raise ValidationError({"atom": site["note"]})
    xyz, smiles, keep = _locked(d)
    q, mult = d["charge"], d["multiplicity"]
    _check_parity(xyz, q, mult)
    other_xyz, _ = _xyz_of(site["other_form"])
    ref_hx, ref_hx_q = _xyz_of(site["ref_acid"])
    ref_x, ref_x_q = _xyz_of(site["ref_base"])
    acid = site["kind"] == "acid"  # the drawn molecule is the acid form (HA) or the base (B)
    me = {"kind": "xtb_hess", "xyz": xyz, "options": {"charge": q, **_spin(mult)}}
    other = {
        "kind": "xtb_hess",
        "xyz": other_xyz,
        "options": {"charge": q - 1 if acid else q + 1, **_spin(mult)},
    }
    if keep:
        me["options"]["keep_conformations"] = keep
    me["options"]["role"], other["options"]["role"] = (
        ("pka_hx", "pka_x") if acid else ("pka_x", "pka_hx")
    )
    other["options"]["label"] = site["other_form"]
    specs = [
        me,
        other,
        {"kind": "xtb_hess", "xyz": ref_hx, "options": {"role": "ref_hx", "charge": ref_hx_q,
                                                         "label": site["ref_acid"]}},
        {"kind": "xtb_hess", "xyz": ref_x, "options": {"role": "ref_x", "charge": ref_x_q,
                                                        "label": site["ref_base"]}},
    ]  # fmt: skip
    if site.get("ch"):  # carbon acids: DMSO scale, a conformer search on every species first
        from rdkit import Chem

        me_smiles = smiles or Chem.MolToSmiles(Chem.RemoveHs(mol))
        specs = _with_conformers(specs, [me_smiles, site["other_form"], site["ref_acid"],
                                         site["ref_base"]])  # fmt: skip
    base = {"method": d["method"], "nprocs": 4, "solvent": site.get("solvent", "water"),
            "independent": True, "multiplicity": 1, "pka_site": site}  # fmt: skip
    wf, jobs = _chain(request.user, specs, d["title"] or smiles or "pKa", smiles, base)
    return Response({"workflow": str(wf), "jobs": [str(j.id) for j in jobs]}, status=201)


@api_view(["GET"])
def pka_results(request, workflow):
    jobs = _by_role(request, workflow)
    out = _status(jobs)
    site = next(iter(jobs.values())).options.get("pka_site") or {}
    out["site"] = site
    t, cutoff, conc = _thermo_params(request)
    g = {}
    for role in ("hx", "x", "ref_hx", "ref_x"):
        j = jobs.get(role if role.startswith("ref") else f"pka_{role}")
        th = _job_thermo(j, t, cutoff, conc) if j and j.status == "done" else None
        if th:
            g[role] = th["g_qh"]
    if len(g) == 4 and site.get("ref_pka") is not None:
        out["pka"] = round(descriptors.pka_from(g, site["ref_pka"]), 1)
        me = jobs.get("pka_hx" if site.get("kind") == "acid" else "pka_x")
        try:
            mol = compchem.read_any(me.smiles)[0] if me and me.smiles else None
        except InvalidStructure:
            mol = None
        if mol is not None:
            out["warning"] = descriptors.pka_warning(
                mol, out["pka"], site["ref_pka"], ch=bool(site.get("ch"))
            )
        out["dg_kcal"] = round((g["x"] + g["ref_hx"] - g["hx"] - g["ref_x"]) * 627.5094740631, 2)
    return Response(out)


class StericSerializer(serializers.Serializer):
    xyz = serializers.CharField(trim_whitespace=False)
    sterimol = serializers.ListField(
        child=serializers.IntegerField(min_value=0), min_length=2, max_length=2, required=False
    )
    center = serializers.IntegerField(min_value=0, required=False)
    radius = serializers.FloatField(min_value=2.0, max_value=6.0, default=3.5)
    include_h = serializers.BooleanField(default=False)


@api_view(["POST"])
def steric_properties(request):
    """Surface area and volume of a 3D geometry; Sterimol of a substituent (atom it hangs on,
    its first atom); percent buried volume around one atom. Atoms are 0-based."""
    from . import sterics

    s = StericSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    try:
        out = sterics.surface(d["xyz"])
        if d.get("sterimol"):
            out["sterimol"] = sterics.sterimol(d["xyz"], *d["sterimol"])
        if d.get("center") is not None:
            out["buried"] = sterics.buried_volume(
                d["xyz"], d["center"], d["radius"], d["include_h"]
            )
    except sterics.StericError as e:
        raise ValidationError({"atoms": str(e)}) from e
    return Response(out)
