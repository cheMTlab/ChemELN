"""Machine-learning potentials: OMNI-P3x (Dral group, MLatom; Martyka et al., arXiv 2611.32133).

One network ensemble for the ground state and the singlet excited states of neutral and
charged closed-shell organic molecules (H, B, C, N, O, F, Si, P, S, Cl, Br, I): S0 energies at
the ωB97M-D3(BJ)/def2-TZVPP level, vertical singlets with oscillator strengths at the
TDA-ωB97X-D/def2-SVP level, in seconds on a CPU. MLatom is MIT-licensed; it runs on Linux only.

CheMTlab never imports it (PyTorch is large): an administrator installs MLatom in its own Python
and points CheMTlab at that interpreter:

    CHEMTLAB_MLP=/opt/mlp/bin/python
    (Windows: a .cmd launcher that runs the Python of a WSL environment, like CREST's)

The job's folder gets input.json; mlp_runner.py is fed to that Python on stdin and writes
output.json (no path has to be translated between Windows and WSL).
"""

from __future__ import annotations

import json
import os
from pathlib import Path

RUN_TIMEOUT = 30 * 60
SPREAD_EV = 0.3  # ensemble members disagree by more than this: outside the training data
RUNNER = Path(__file__).with_name("mlp_runner.py")


def binary() -> str | None:
    env = os.environ.get("CHEMTLAB_MLP")
    return env if env and Path(env).exists() else None


def available() -> bool:
    return bool(binary())


def run(job, work: Path, ground_only: bool = False) -> None:
    """S0 (optionally optimised) and the lowest singlets at that geometry."""
    from .compute import _run_low

    o = job.options or {}
    exe = binary()
    if not exe:
        job.status, job.error = "failed", "OMNI-P3x (MLatom) is not installed on this server."
        return
    task = "opt" if o.get("task") == "opt" else "sp"
    inp = {
        "xyz": job.input_xyz,
        "charge": int(o.get("charge", 0)),
        "nstates": int(o.get("nstates", 10)) + 1,  # S0 and n singlets
        "task": task,
        "nthreads": max(1, int(o.get("nprocs", 4))),
        "ground_only": ground_only,  # an optimisation or single point: no excited states
    }
    (work / "input.json").write_text(json.dumps(inp), encoding="utf-8")
    proc = _run_low(  # noqa: S603 - fixed argument list, the script comes on stdin
        [exe, "-I", "-"],
        cwd=work,
        input=RUNNER.read_text(encoding="utf-8"),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=RUN_TIMEOUT,
    )
    job.log = ((proc.stdout or "") + (proc.stderr or ""))[-20000:]
    try:
        out = json.loads((work / "output.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        job.status, job.error = "failed", "OMNI-P3x did not finish (see the log)."
        return
    if out.get("error"):
        job.status, job.error = "failed", out["error"]
        job.log = (job.log + "\n" + out.get("trace", ""))[-20000:]
        return
    job.results = summarise(out)
    if ground_only:
        job.results = {
            "method": "OMNI-P3x (ωB97M-D3(BJ)/def2-TZVPP level)",
            **(
                {"dipole_debye": out["dipole_debye"]} if out.get("dipole_debye") is not None else {}
            ),
            **({"opt_steps": out["opt_steps"]} if out.get("opt_steps") else {}),
        }
    job.energy_eh = out.get("s0_eh")
    job.result_xyz = out.get("xyz") or job.input_xyz
    job.status = "done"


def summarise(out: dict) -> dict:
    """The runner's output in the studio's shape (as sTDA-xTB's "excitations")."""
    exc = out.get("excitations") or []
    std = out.get("std_ev") or []
    for k, x in enumerate(exc):
        if k < len(std):
            x["spread_ev"] = std[k]
    res = {
        "method": out.get("level") or "OMNI-P3x",
        "excitations": exc,
        "s0_eh": out.get("s0_eh"),
    }
    if out.get("dipole_debye") is not None:
        res["dipole_debye"] = out["dipole_debye"]
    if exc:
        res["s1_ev"], res["s1_nm"], res["s1_f"] = exc[0]["ev"], exc[0]["nm"], exc[0]["f"]
        window = [x for x in exc if (x.get("nm") or 0) >= 200] or exc
        res["lambda_max_nm"] = max(window, key=lambda x: x["f"])["nm"]
        res["uncertain"] = any(x.get("spread_ev", 0) > SPREAD_EV for x in exc[:3])
    if out.get("opt_steps") is not None:
        res["opt_steps"] = out["opt_steps"]
    return res
