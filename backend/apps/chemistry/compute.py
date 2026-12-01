"""Local semi-empirical jobs with xtb (geometry optimisation) and CREST (conformer search).

Both are free programs by the Grimme group. They run on the CheMTlab server (or its worker)
only if the binaries are installed and on PATH (or set via CHEMTLAB_XTB / CHEMTLAB_CREST).
Jobs run in the Celery worker; without a broker (development) a background thread is used.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess  # noqa: S404 - fixed argument lists, no shell
import tempfile
import threading
from pathlib import Path

from django.conf import settings
from django.db import close_old_connections, transaction
from django.utils import timezone

MAX_ATOMS = 200
TIMEOUT = {
    "xtb_sp": 10 * 60,
    "xtb_opt": 30 * 60,
    "xtb_hess": 60 * 60,
    "xtb_scan": 3 * 3600,
    "crest": 12 * 3600,
}
XTB_KINDS = ("xtb_sp", "xtb_opt", "xtb_hess", "xtb_scan")
EH_TO_KCAL = 627.5095


def program(kind: str) -> str:
    return "xtb" if kind in XTB_KINDS else "crest"


def scan_input(o: dict) -> str:
    """xtb detailed input for a relaxed dihedral scan (atom numbers 1-based)."""
    a, b, c, d = (int(x) + 1 for x in o["dihedral"])
    start = float(o.get("scan_start", -180))
    steps = max(4, min(int(o.get("scan_steps", 37)), 73))
    end = start + 360
    return (
        "$constrain\n force constant=1.0\n"
        f" dihedral: {a},{b},{c},{d},{start:.1f}\n"
        f"$scan\n 1: {start:.1f},{end:.1f},{steps}\n$end\n"
    )


def binary(name: str) -> str | None:
    env = os.environ.get(f"CHEMTLAB_{name.upper()}")
    if env and Path(env).exists():
        return env
    return shutil.which(name)


def availability() -> dict:
    return {
        "xtb": bool(binary("xtb")),
        "crest": bool(binary("crest")),
        "xtb_path": binary("xtb") or "",
        "crest_path": binary("crest") or "",
    }


def _args(job) -> list[str]:
    o = job.options or {}
    chrg, uhf = str(int(o.get("charge", 0))), str(max(0, int(o.get("multiplicity", 1)) - 1))
    solv = ["--alpb", str(o["solvent"])] if o.get("solvent") else []
    nprocs = str(max(1, min(int(o.get("nprocs", 4)), os.cpu_count() or 4)))
    if job.kind in XTB_KINDS:
        level = o.get("level", "tight")
        if level not in ("crude", "sloppy", "loose", "normal", "tight", "vtight", "extreme"):
            level = "tight"
        task = {
            "xtb_sp": ["--scc"],
            "xtb_opt": ["--opt", level],
            "xtb_hess": ["--ohess", level],
            "xtb_scan": ["--opt", "normal", "--input", "scan.inp"],
        }[job.kind]
        return [
            binary("xtb"),
            "input.xyz",
            *task,
            "--gfn",
            "2",
            "--chrg",
            chrg,
            "--uhf",
            uhf,
            "-P",
            nprocs,
            *solv,
        ]
    ewin = str(float(o.get("ewin", 6.0)))
    return [
        binary("crest"),
        "input.xyz",
        "--gfn2",
        "--chrg",
        chrg,
        "--uhf",
        uhf,
        "--ewin",
        ewin,
        "-T",
        nprocs,
        *solv,
    ]


def _parse_energy(text: str) -> float | None:
    m = re.findall(r"TOTAL ENERGY\s+(-?\d+\.\d+)\s+Eh", text)
    return float(m[-1]) if m else None


def _parse_extra(text: str) -> dict:
    """HOMO-LUMO gap and, after --ohess, the thermochemistry at 298.15 K."""
    out: dict = {}
    if m := re.findall(r"HOMO-LUMO GAP\s+(-?\d+\.\d+)\s+eV", text):
        out["gap_ev"] = float(m[-1])
    if m := re.findall(r"TOTAL FREE ENERGY\s+(-?\d+\.\d+)\s+Eh", text):
        out["free_energy_eh"] = float(m[-1])
    if m := re.findall(r"TOTAL ENTHALPY\s+(-?\d+\.\d+)\s+Eh", text):
        out["enthalpy_eh"] = float(m[-1])
    if m := re.findall(r"zero point energy\s+(-?\d+\.\d+)\s+Eh", text):
        out["zpe_eh"] = float(m[-1])
    if "projected vibrational frequencies" in text or "vibrational frequencies" in text:
        block = text.split("vibrational frequencies")[-1].split("reduced masses")[0]
        freqs = [float(x) for x in re.findall(r"-?\d+\.\d+", block)]
        out["imaginary"] = sum(1 for f in freqs if f < -20)
        real = [f for f in freqs if f > 1]
        if real:
            out["lowest_freq"] = min(real)
    return out


def _read_scan(path: Path, o: dict) -> dict:
    """xtbscan.log → summary with the barrier (kcal/mol), as for the MMFF scan."""
    from .torsion import summarise

    frames = _read_ensemble(path, limit=200)
    if not frames:
        return {}
    start = float(o.get("scan_start", -180))
    n = len(frames)
    step = 360 / max(1, n - 1)
    es = [f["energy_eh"] for f in frames]
    e0 = min(e for e in es if e is not None)
    points = [
        {"angle": round(start + i * step, 1), "energy": round((e - e0) * EH_TO_KCAL, 3)}
        for i, e in enumerate(es)
        if e is not None
    ]
    res = summarise(points, method="GFN2-xTB")
    i_min = min(range(len(points)), key=lambda i: points[i]["energy"])
    i_max = max(range(len(points) - 1), key=lambda i: points[i]["energy"])
    res["xyz_min"], res["xyz_max"] = frames[i_min]["xyz"], frames[i_max]["xyz"]
    return res


def _read_ensemble(path: Path, limit: int = 50) -> list[dict]:
    """crest_conformers.xyz → [{energy_eh, xyz}]"""
    if not path.exists():
        return []
    lines = path.read_text(errors="replace").splitlines()
    out, i = [], 0
    while i < len(lines):
        try:
            n = int(lines[i].strip())
        except ValueError:
            break
        comment = lines[i + 1] if i + 1 < len(lines) else ""
        block = "\n".join(lines[i : i + 2 + n]) + "\n"
        e = re.search(r"-?\d+\.\d+", comment)
        out.append({"energy_eh": float(e.group(0)) if e else None, "xyz": block})
        i += 2 + n
    return out[:limit]


def run_job(job_id) -> None:
    from .models import ComputeJob

    close_old_connections()
    job = ComputeJob.objects.get(pk=job_id)
    if job.status != "queued":
        return
    job.status, job.started_at = "running", timezone.now()
    job.save(update_fields=["status", "started_at"])
    work = Path(tempfile.mkdtemp(prefix=f"chemtlab-{job.kind}-"))
    try:
        (work / "input.xyz").write_text(job.input_xyz)
        if job.kind == "xtb_scan":
            (work / "scan.inp").write_text(scan_input(job.options or {}))
        proc = subprocess.run(  # noqa: S603 - args are a fixed list built above
            _args(job),
            cwd=work,
            capture_output=True,
            text=True,
            timeout=TIMEOUT[job.kind],
            env={**os.environ, "OMP_STACKSIZE": "1G"},
        )
        log = (proc.stdout or "") + ("\n--- stderr ---\n" + proc.stderr if proc.stderr else "")
        job.log = log[-200_000:]
        if proc.returncode != 0:
            job.status, job.error = "failed", f"exit code {proc.returncode}"
        else:
            job.status = "done"
            job.energy_eh = _parse_energy(log)
            job.results = _parse_extra(log)
            if job.kind in ("xtb_opt", "xtb_hess") and (work / "xtbopt.xyz").exists():
                job.result_xyz = (work / "xtbopt.xyz").read_text()
            if job.kind == "xtb_scan":
                job.results.update(_read_scan(work / "xtbscan.log", job.options or {}))
                job.result_xyz = job.results.get("xyz_min", "")
            if job.kind == "crest":
                ens = _read_ensemble(work / "crest_conformers.xyz")
                job.ensemble = ens
                best = work / "crest_best.xyz"
                job.result_xyz = (
                    best.read_text() if best.exists() else (ens[0]["xyz"] if ens else "")
                )
                if ens and ens[0]["energy_eh"] is not None:
                    job.energy_eh = ens[0]["energy_eh"]
    except subprocess.TimeoutExpired:
        job.status, job.error = "failed", "time limit reached"
    except Exception as e:  # noqa: BLE001
        job.status, job.error = "failed", str(e)[:500]
    finally:
        job.finished_at = timezone.now()
        job.save()
        try:
            from apps.notifications.services import notify

            what = dict(type(job).KINDS).get(job.kind, job.kind)
            notify(
                job.user,
                "compute_done",
                f"{what} {job.status}: {job.title or job.smiles}",
                job.error or (f"E = {job.energy_eh:.6f} Eh" if job.energy_eh is not None else ""),
                "/studio",
                email=job.kind == "crest",
            )
        except Exception:  # noqa: BLE001, S110
            pass
        shutil.rmtree(work, ignore_errors=True)
        close_old_connections()


def dispatch(job) -> None:
    """Queue the job: Celery if a broker is configured and reachable, else a thread."""

    def start():
        mode = getattr(settings, "CHEMTLAB_COMPUTE", "thread")
        if mode == "inline":  # tests
            run_job(job.id)
        elif mode == "celery":
            from .tasks import run_compute_job

            run_compute_job.delay(str(job.id))
        else:  # development without a broker
            threading.Thread(target=run_job, args=(job.id,), daemon=True).start()

    transaction.on_commit(start)
