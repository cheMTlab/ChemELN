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
    "xtb_freq": 60 * 60,
    "xtb_scan": 3 * 3600,
    "crest": 12 * 3600,
}
XTB_KINDS = ("xtb_sp", "xtb_opt", "xtb_hess", "xtb_freq", "xtb_scan")
METHODS = {  # option value -> (xtb flags, CREST flag)
    "gfn2": (["--gfn", "2"], "--gfn2"),
    "gfn1": (["--gfn", "1"], "--gfn1"),
    "gfn0": (["--gfn", "0"], "--gfn0"),
    "gfnff": (["--gfnff"], "--gfnff"),
}
METHOD_LABEL = {"gfn2": "GFN2-xTB", "gfn1": "GFN1-xTB", "gfn0": "GFN0-xTB", "gfnff": "GFN-FF"}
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
            "xtb_freq": ["--hess"],
            "xtb_scan": ["--opt", "normal", "--input", "scan.inp"],
        }[job.kind]
        return [
            binary("xtb"),
            "input.xyz",
            *task,
            *METHODS.get(o.get("method", "gfn2"), METHODS["gfn2"])[0],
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
        METHODS.get(o.get("method", "gfn2"), METHODS["gfn2"])[1],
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
    frames = [f for f in frames if f["energy_eh"] is not None]
    if not frames:
        return {}
    start = float(o.get("scan_start", -180))
    step = 360 / max(1, len(frames) - 1)
    dih = o.get("dihedral")
    # The angle of each frame is measured from its own coordinates, so it does not matter
    # how xtb spaces or orders the scan points.
    by_angle: dict[float, dict] = {}
    for i, f in enumerate(frames):
        ang = _frame_dihedral(f["xyz"], dih) if dih else None
        if ang is None:
            ang = start + i * step
        ang = round(((ang + 180) % 360) - 180)  # whole degrees in [-180, 180)
        if ang not in by_angle or f["energy_eh"] < by_angle[ang]["energy_eh"]:
            by_angle[ang] = f
    angles = sorted(by_angle)
    e0 = min(f["energy_eh"] for f in by_angle.values())
    points = [
        {"angle": a, "energy": round((by_angle[a]["energy_eh"] - e0) * EH_TO_KCAL, 3)}
        for a in angles
    ]
    points.append({"angle": angles[0] + 360, "energy": points[0]["energy"]})  # close the circle
    frames_by = {a: by_angle[a]["xyz"] for a in angles}
    res = summarise(
        points, method=METHOD_LABEL.get(o.get("method", "gfn2"), "GFN2-xTB"), frames=frames_by
    )
    # every scan point, in angle order, for export and as a start for further steps
    res["_frames"] = [
        {"energy_eh": by_angle[a]["energy_eh"], "xyz": by_angle[a]["xyz"], "angle": a}
        for a in angles
    ]
    return res


def _read_vibspectrum(path: Path) -> list[dict]:
    """xtb vibspectrum → real normal modes [{freq, ir}] (translations/rotations dropped)."""
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        m = re.match(r"\s*\d+\s+(\S+)\s+(-?\d+\.\d+)\s+(\d+\.\d+)\s+(YES|NO|-)", line)
        if m and m.group(1) not in ("-",) and not re.match(r"-?\d", m.group(1)):
            out.append({"freq": float(m.group(2)), "ir": float(m.group(3))})
    return out


def pick_geometry(job, rule: str) -> str:
    """The geometry a following step starts from."""
    rule = rule or "best"
    frames = job.ensemble or []
    if rule.startswith("frame:"):
        try:
            return frames[int(rule.split(":", 1)[1])]["xyz"]
        except (ValueError, IndexError, KeyError):
            return ""
    if rule == "max":
        if job.results.get("xyz_max"):
            return job.results["xyz_max"]
        withe = [f for f in frames if f.get("energy_eh") is not None]
        return max(withe, key=lambda f: f["energy_eh"])["xyz"] if withe else ""
    return job.result_xyz or (frames[0]["xyz"] if frames else "") or job.input_xyz


def advance(job) -> None:
    """Start the next workflow step(s) after a job finished, or fail them if it failed."""
    for child in job.children.filter(status="waiting"):
        if job.status != "done":
            _fail_chain(child, "An earlier step failed.")
            continue
        xyz = pick_geometry(job, child.start_from)
        if not xyz:
            _fail_chain(child, f"No geometry '{child.start_from}' in the previous step.")
            continue
        opts = dict(child.options or {})
        for k in ("charge", "multiplicity", "solvent", "method", "nprocs"):
            if k in (job.options or {}) and k not in opts:
                opts[k] = job.options[k]
        child.input_xyz, child.options, child.status = xyz, opts, "queued"
        child.smiles = child.smiles or job.smiles
        child.save(update_fields=["input_xyz", "options", "status", "smiles"])
        dispatch(child)


def _fail_chain(job, why: str) -> None:
    job.status, job.error, job.finished_at = "failed", why, timezone.now()
    job.save(update_fields=["status", "error", "finished_at"])
    for c in job.children.filter(status="waiting"):
        _fail_chain(c, "An earlier step failed.")


def _frame_dihedral(xyz: str, atoms) -> float | None:
    """Dihedral (degrees) of four atoms (0-based) in an XYZ block."""
    import math

    try:
        lines = xyz.strip().splitlines()[2:]
        p = [tuple(map(float, lines[int(i)].split()[1:4])) for i in atoms]
    except (IndexError, ValueError):
        return None

    def sub(a, b):
        return (a[0] - b[0], a[1] - b[1], a[2] - b[2])

    def cross(a, b):
        return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])

    def dot(a, b):
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

    b0, b1, b2 = sub(p[0], p[1]), sub(p[2], p[1]), sub(p[3], p[2])
    norm = math.sqrt(dot(b1, b1)) or 1.0
    b1 = tuple(x / norm for x in b1)
    # components perpendicular to the central bond
    v = sub(b0, tuple(dot(b0, b1) * x for x in b1))
    w = sub(b2, tuple(dot(b2, b1) * x for x in b1))
    return math.degrees(math.atan2(dot(cross(b1, v), w), dot(v, w)))


def _read_ensemble(path: Path, limit: int = 50) -> list[dict]:
    """crest_conformers.xyz → [{energy_eh, xyz}]"""
    if not path.exists():
        return []
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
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
            encoding="utf-8",
            errors="replace",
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
            job.results["method"] = METHOD_LABEL.get((job.options or {}).get("method", "gfn2"))
            files = {}
            if job.kind in ("xtb_opt", "xtb_hess") and (work / "xtbopt.xyz").exists():
                job.result_xyz = (work / "xtbopt.xyz").read_text(encoding="utf-8", errors="replace")
            if (work / "xtbopt.log").exists():  # optimisation trajectory (multi-XYZ)
                files["opt-trajectory.xyz"] = (work / "xtbopt.log").read_text(
                    encoding="utf-8", errors="replace"
                )[-2_000_000:]
            if job.kind in ("xtb_hess", "xtb_freq"):
                modes = _read_vibspectrum(work / "vibspectrum")
                if modes:
                    job.results["frequencies"] = modes
                    imag = [m["freq"] for m in modes if m["freq"] < -10]
                    job.results["imaginary"] = len(imag)
                    job.results["imaginary_freqs"] = imag
                    job.results["lowest_freq"] = min(m["freq"] for m in modes)
                if (work / "g98.out").exists():  # normal modes for GaussView/Avogadro/Chemcraft
                    files["normal-modes.g98.out"] = (work / "g98.out").read_text(
                        encoding="utf-8", errors="replace"
                    )[-2_000_000:]
                if job.kind == "xtb_freq":
                    job.result_xyz = job.input_xyz
            if job.kind == "xtb_scan":
                scan = _read_scan(work / "xtbscan.log", job.options or {})
                job.ensemble = scan.pop("_frames", [])
                job.results.update(scan)
                job.result_xyz = job.results.get("xyz_min", "")
            if job.kind == "xtb_sp":
                job.result_xyz = job.input_xyz
            job.files = files
            if job.kind == "crest":
                ens = _read_ensemble(work / "crest_conformers.xyz")
                job.ensemble = ens
                best = work / "crest_best.xyz"
                job.result_xyz = (
                    best.read_text(encoding="utf-8", errors="replace")
                    if best.exists()
                    else (ens[0]["xyz"] if ens else "")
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
        try:
            advance(job)
        except Exception:  # noqa: BLE001, S110 - a broken chain must not kill the worker
            pass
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
