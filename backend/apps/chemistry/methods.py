"""Method registry: every level of theory a calculation can use, built-in or added later.

Built-in: GFN2/GFN1/GFN0-xTB and GFN-FF (xtb), g-xTB (the Grimme group's binary, when
installed) and OMNI-P3x (MLatom, when installed). Added by an administrator, with no code
change: a ComputeMethod row, that is a program, an argument template and an output format,
offered in the pickers once a test run on water has passed.

Placeholders in a template: {xyz} (the input file, molecule.xyz), {charge}, {uhf} (unpaired
electrons), {mult}, {nprocs}, {opt} (the method's opt_flag when the job optimises, else
nothing) and {solvent} (its solvent_flag with {name} filled in, else nothing).

Which calculations a method can run follows from its capabilities: "energy" → single points;
"opt" → optimisations; xtb's own levels can do everything (frequencies, scans, TS searches).
"""

from __future__ import annotations

import math
import os
import re
import shlex
import tempfile
from pathlib import Path
from types import SimpleNamespace

# calculations run at the chosen level; the others (sTDA, OMNI-P3x singlets...) have their own
USES_METHOD = (
    "xtb_sp", "xtb_opt", "xtb_hess", "xtb_freq", "xtb_ts", "xtb_scan", "xtb_confs",
    "xtb_fukui", "xtb_ipea", "crest",
)  # fmt: skip
KINDS_FOR = {"energy": ("xtb_sp",), "opt": ("xtb_opt",)}
XTB_LEVELS = {
    "gfn2": ("GFN2-xTB", "gfn2"),
    "gfn1": ("GFN1-xTB", "gfn1"),
    "gfn0": ("GFN0-xTB", "gfn0"),
    "gfnff": ("GFN-FF (force field)", "gfnff"),
}
WATER = "3\nwater\nO 0.000 0.000 0.120\nH 0.000 0.780 -0.470\nH 0.000 -0.780 -0.470\n"


class MethodError(ValueError):
    pass


def _gxtb_spec() -> dict | None:
    """g-xTB through the same runner as an added method (its binary writes xtb-style files)."""
    from . import gxtb

    exe, prm = gxtb.binary(), gxtb.param()
    if not exe or not prm:
        return None
    return {
        "key": "gxtb",
        "name": "g-xTB",
        "executable": exe,
        "template": "{xyz} --gxtb " + prm + " --chrg {charge} --uhf {uhf} {opt}",
        "opt_flag": "--opt",
        "solvent_flag": "",
        "output_format": "xtb",
        "output_file": "",
        "capabilities": ["energy", "opt"],
        "reference": "Froitzheim, Müller, Hansen, Grimme, ChemRxiv 2025",
        "reference_url": "https://doi.org/10.26434/chemrxiv-2025-bjxvt",
    }


def _custom(key: str):
    from .models import ComputeMethod

    return ComputeMethod.objects.filter(key=key, enabled=True, validated=True).first()


def _spec_of(m) -> dict:
    return {
        f: getattr(m, f)
        for f in (
            "key", "name", "executable", "template", "opt_flag", "solvent_flag",
            "output_format", "output_file", "capabilities", "reference", "reference_url",
        )
    }  # fmt: skip


def external(key: str | None) -> dict | None:
    """The runner spec of a method run as an external program (g-xTB or an added one)."""
    if not key or key in XTB_LEVELS or key == "omnip3x":
        return None
    if key == "gxtb":
        return _gxtb_spec()
    m = _custom(key)
    return _spec_of(m) if m else None


def registry() -> list[dict]:
    """Everything a picker may offer, with what each method can run."""
    from . import compute, mlp
    from .models import ComputeMethod

    xtb = bool(compute.binary("xtb"))
    out = [
        {
            "key": k, "name": name, "builtin": True, "available": xtb,
            "capabilities": ["energy", "opt", "hessian", "solvent"], "kinds": "all",
            "reference": "", "reference_url": "", "ref_key": ref,
        }
        for k, (name, ref) in XTB_LEVELS.items()
    ]  # fmt: skip
    g = _gxtb_spec()
    out.append(
        {
            "key": "gxtb", "name": "g-xTB", "builtin": True, "available": bool(g),
            "capabilities": ["energy", "opt"], "kinds": ["xtb_sp", "xtb_opt"],
            "reference": "", "reference_url": "", "ref_key": "gxtb",
        }
    )  # fmt: skip
    out.append(
        {
            "key": "omnip3x", "name": "OMNI-P3x (ML potential, closed shell)", "builtin": True,
            "available": mlp.available(), "capabilities": ["energy", "opt"],
            "kinds": ["xtb_sp", "xtb_opt"], "reference": "", "reference_url": "",
            "ref_key": "omnip3x",
        }
    )  # fmt: skip
    for m in ComputeMethod.objects.filter(enabled=True):
        out.append(
            {
                "key": m.key, "name": m.name, "builtin": False, "id": str(m.id),
                "available": m.validated, "capabilities": list(m.capabilities or []),
                "kinds": kinds_of(m.capabilities), "reference": m.reference,
                "reference_url": m.reference_url, "ref_key": None,
            }
        )  # fmt: skip
    return out


def kinds_of(capabilities) -> list[str]:
    return [k for c in capabilities or [] for k in KINDS_FOR.get(c, ())]


def check(kind: str, key: str | None, solvent: str | None = None, mult: int = 1) -> None:
    """Refuse a calculation the chosen method cannot run (before it is queued)."""
    if not key or key in XTB_LEVELS or kind not in USES_METHOD:
        return
    found = next((m for m in registry() if m["key"] == key), None)
    if found is None:
        raise MethodError(f"Unknown method '{key}'.")
    if not found["available"]:
        raise MethodError(f"{found['name']} is not installed (or not validated) on this server.")
    if found["kinds"] != "all" and kind not in found["kinds"]:
        raise MethodError(
            f"{found['name']} can run {', '.join(found['capabilities'])} only, "
            f"not this calculation."
        )
    if key == "omnip3x" and int(mult or 1) != 1:
        raise MethodError("OMNI-P3x covers closed-shell singlets only.")
    if solvent and "solvent" not in found["capabilities"]:
        raise MethodError(f"{found['name']} has no implicit solvent: choose the gas phase.")


# --- running an external method ---------------------------------------------------------


def _args(spec: dict, o: dict, opt: bool) -> list[str]:
    charge = int(o.get("charge", 0) or 0)
    mult = int(o.get("multiplicity", 1) or 1)
    solvent = o.get("solvent") or ""
    sflag = (spec.get("solvent_flag") or "").replace("{name}", str(solvent)) if solvent else ""
    text = spec["template"].format(
        xyz="molecule.xyz",
        charge=charge,
        uhf=max(0, mult - 1),
        mult=mult,
        nprocs=max(1, int(o.get("nprocs", 4) or 4)),
        opt=(spec.get("opt_flag") or "") if opt else "",
        solvent=sflag,
    )
    return [spec["executable"], *shlex.split(text, posix=True)]


def _read_last_frame(path: Path) -> tuple[str, str] | None:
    """(xyz block, comment) of the last frame of a (multi-)XYZ file."""
    if not path.exists():
        return None
    lines = path.read_text(encoding="utf-8", errors="replace").strip().splitlines()
    i, last = 0, None
    while i < len(lines):
        try:
            n = int(lines[i].split()[0])
        except (ValueError, IndexError):
            break
        block = lines[i : i + n + 2]
        if len(block) < n + 2:
            break
        last = block
        i += n + 2
    if not last:
        return None
    # extended XYZ: keep element and x y z only
    atoms = [" ".join(ln.split()[:4]) for ln in last[2:]]
    return "\n".join([last[0].strip(), last[1], *atoms]) + "\n", last[1]


def _energy(fmt: str, log: str, comment: str) -> float | None:
    if fmt == "xtb":
        m = re.findall(r"TOTAL ENERGY\s+(-?\d+\.\d+)\s+Eh", log, re.IGNORECASE)
        if m:
            return float(m[-1])
        m = re.search(r"energy:\s*(-?\d+\.\d+)", comment)
        return float(m.group(1)) if m else None
    if fmt == "orca":
        m = re.findall(r"FINAL SINGLE POINT ENERGY\s+(-?\d+\.\d+)", log)
        return float(m[-1]) if m else None
    m = re.search(r"\benergy\s*=\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)", comment, re.IGNORECASE)
    return float(m.group(1)) if m else None


def _geometry_file(spec: dict, opt: bool) -> str:
    if spec.get("output_file"):
        return spec["output_file"]
    return {"xtb": "xtbopt.xyz" if opt else "molecule.xyz", "extxyz": "output.xyz"}.get(
        spec["output_format"], "molecule.xyz"
    )


def run_external(job, work: Path, spec: dict, timeout: int = 3600) -> None:
    """One single point or optimisation with an external method; fills the job like xtb's."""
    from .compute import _run_low

    o = job.options or {}
    opt = job.kind == "xtb_opt"
    (work / "molecule.xyz").write_text(job.input_xyz, encoding="utf-8")
    try:
        args = _args(spec, o, opt)
    except (KeyError, IndexError, ValueError) as e:
        job.status, job.error = "failed", f"{spec['name']}: bad argument template ({e})."
        return
    proc = _run_low(  # noqa: S603 - an administrator's validated program and template
        args,
        cwd=work,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        env={**os.environ, "OMP_STACKSIZE": "1G", "OMP_NUM_THREADS": str(o.get("nprocs", 4))},
    )
    log = (proc.stdout or "") + ("\n--- stderr ---\n" + proc.stderr if proc.stderr else "")
    job.log = log[-200_000:]
    if proc.returncode != 0:
        job.status, job.error = "failed", f"{spec['name']}: exit code {proc.returncode}"
        return
    frame = _read_last_frame(work / _geometry_file(spec, opt))
    xyz, comment = frame if frame else (job.input_xyz if not opt else "", "")
    energy = _energy(spec["output_format"], log, comment)
    if energy is None or not math.isfinite(energy):
        job.status, job.error = "failed", f"{spec['name']}: no energy found in its output."
        return
    if opt and not frame:
        job.status, job.error = "failed", f"{spec['name']}: no optimised geometry written."
        return
    n_in = int(job.input_xyz.strip().splitlines()[0].split()[0])
    if xyz and int(xyz.split()[0]) != n_in:
        job.status, job.error = "failed", f"{spec['name']}: the output has a different atom count."
        return
    job.energy_eh = energy
    job.result_xyz = xyz or job.input_xyz
    job.results = {"method": spec["name"]}
    if spec.get("reference"):
        job.results["method_reference"] = spec["reference"]
    traj = work / "xtbopt.log"
    job.files = (
        {"opt-trajectory.xyz": traj.read_text(encoding="utf-8", errors="replace")[-2_000_000:]}
        if opt and traj.exists()
        else {}
    )
    job.status = "done"


def validate(method) -> tuple[bool, str]:
    """A single point (and an optimisation, if offered) on water; the method is offered only
    when the energy is read back and the optimised O–H bonds are sensible."""
    from django.utils import timezone

    spec = _spec_of(method)
    notes, ok = [], True
    for kind in kinds_of(method.capabilities) or ["xtb_sp"]:
        job = SimpleNamespace(
            kind=kind, input_xyz=WATER, options={"charge": 0, "multiplicity": 1, "nprocs": 1},
            log="", status="", error="", energy_eh=None, result_xyz="", results={}, files={},
        )  # fmt: skip
        with tempfile.TemporaryDirectory(prefix="chemtlab-method-") as d:
            try:
                run_external(job, Path(d), spec, timeout=300)
            except Exception as e:  # noqa: BLE001 - a broken program must not break the page
                job.status, job.error = "failed", f"{type(e).__name__}: {e}"
        what = "optimisation" if kind == "xtb_opt" else "single point"
        if job.status != "done":
            ok = False
            notes.append(f"{what}: failed. {job.error}\n{job.log[-1500:]}")
            continue
        notes.append(f"{what}: energy {job.energy_eh:.6f} Eh")
        if kind == "xtb_opt":
            rows = [ln.split() for ln in job.result_xyz.strip().splitlines()[2:5]]
            p = [[float(x) for x in r[1:4]] for r in rows]
            d1, d2 = (math.dist(p[0], p[1]), math.dist(p[0], p[2]))
            if not (0.85 < d1 < 1.15 and 0.85 < d2 < 1.15):
                ok = False
                notes.append(f"optimised O–H {d1:.3f} / {d2:.3f} Å: not water. Check the output.")
            else:
                notes.append(f"optimised O–H {d1:.3f} / {d2:.3f} Å")
    method.validated = ok
    method.validation_log = "\n".join(notes)[-20000:]
    method.validated_at = timezone.now()
    method.save(update_fields=["validated", "validation_log", "validated_at", "updated_at"])
    return ok, method.validation_log
