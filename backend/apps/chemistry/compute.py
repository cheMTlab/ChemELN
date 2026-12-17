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
import time
from pathlib import Path

from django.conf import settings
from django.db import close_old_connections, connection, transaction
from django.utils import timezone

SCF_RESCUE = ["--etemp", "2000", "--iterations", "1000"]
# xtb's own SCF and the tblite one (spin-polarised open shells) word the failure differently
SCF_FAILED = ("Self consistent charge iterator did not converge", "SCF not converged")
SCF_NOTE = "the SCF did not converge: run again with Fermi smearing"


# a job on the first excited singlet (options["state"] == "S1"): every xtb call of the job's thread
# runs as excited-state g-xTB ΔSCF instead (see excited_s1)
_S1 = threading.local()

# --- stopping a running calculation ---------------------------------------------------------
# A job is stopped by marking it failed with STOPPED (stop_jobs). The worker running it sees
# that while it waits for its program (each second in this process, every few seconds in the
# database for other workers), kills the program with its children, and ends the job without
# starting the next steps.
STOPPED = "Stopped by you."
_job = threading.local()  # the job this worker thread is running
_procs: dict[str, set] = {}
_procs_lock = threading.Lock()
_stopped: set[str] = set()
_REAL_RUN = subprocess.run  # replaced in tests that fake the programs


class JobStopped(Exception):  # noqa: N818 - a stop, not an error
    pass


def stop_requested(job_id) -> bool:
    from .models import ComputeJob

    if str(job_id) in _stopped:
        return True
    return ComputeJob.objects.filter(pk=job_id, status="failed", error=STOPPED).exists()


def _kill(p: subprocess.Popen) -> None:
    if p.poll() is not None:
        return
    try:
        if os.name == "nt":  # the whole tree: a .cmd launcher runs WSL, which runs the program
            subprocess.run(  # noqa: S603 - fixed argument list
                ["taskkill", "/T", "/F", "/PID", str(p.pid)],  # noqa: S607 - a Windows tool
                capture_output=True,
                check=False,
            )
        else:
            os.killpg(p.pid, 9)
    except (OSError, ProcessLookupError):
        pass
    if p.poll() is None:
        p.kill()


def stop_jobs(jobs) -> int:
    """Stop these jobs (queued, waiting or running): mark them stopped and kill what runs."""
    from .models import ComputeJob

    ids = [str(j.id) for j in jobs if j.status in ("queued", "waiting", "running")]
    if not ids:
        return 0
    ComputeJob.objects.filter(id__in=ids).update(
        status="failed", error=STOPPED, finished_at=timezone.now()
    )
    _stopped.update(ids)
    with _procs_lock:
        procs = [p for i in ids for p in _procs.get(i, ())]
    for p in procs:
        _kill(p)
    return len(ids)


def spawn(args, **kw) -> subprocess.CompletedProcess:
    """subprocess.run for a job's program, which a stop can end (see stop_jobs)."""
    job_id = getattr(_job, "id", None)
    if job_id is None or subprocess.run is not _REAL_RUN:
        return subprocess.run(args, **kw)  # noqa: S603 - callers pass fixed argument lists
    if stop_requested(job_id):
        raise JobStopped
    timeout = kw.pop("timeout", None)
    kw.pop("check", None)
    if kw.pop("capture_output", False):
        kw["stdout"] = kw["stderr"] = subprocess.PIPE
    feed = kw.pop("input", None)  # text for the program's stdin (OMNI-P3x gets its script so)
    if feed is not None:
        kw["stdin"] = subprocess.PIPE
    if os.name != "nt":
        kw.setdefault("start_new_session", True)
    p = subprocess.Popen(args, **kw)  # noqa: S603 - callers pass fixed argument lists
    with _procs_lock:
        _procs.setdefault(job_id, set()).add(p)
    deadline = time.monotonic() + timeout if timeout else None
    tick = 0
    try:
        while True:
            try:
                out, err = p.communicate(input=feed, timeout=1)
                break
            except subprocess.TimeoutExpired:
                feed = None  # written once: later calls only collect the output
                tick += 1
                if job_id in _stopped or (tick % 5 == 0 and stop_requested(job_id)):
                    _kill(p)
                    p.communicate()
                    raise JobStopped from None
                if deadline and time.monotonic() > deadline:
                    _kill(p)
                    p.communicate()
                    raise subprocess.TimeoutExpired(args, timeout) from None
    finally:
        with _procs_lock:
            _procs.get(job_id, set()).discard(p)
    if job_id in _stopped:
        raise JobStopped
    return subprocess.CompletedProcess(args, p.returncode, out, err)


def _run_low(args, **kw):
    """Run a calculation at reduced CPU priority, so the website stays responsive
    while xtb is busy (below-normal on Windows, nice 10 elsewhere).

    When xtb stops because its SCF did not converge (near-degenerate orbitals: singlet
    carbenes and nitrenes, diradicals, stretched bonds, diffuse anions), it is run once more
    with Fermi smearing (electronic temperature 2000 K) and more SCF iterations. With a normal
    HOMO–LUMO gap the smearing changes the energy negligibly; the log says it was used."""
    if getattr(_S1, "on", False) and args and Path(str(args[0])).stem.lower() == "xtb":
        from . import excited_s1

        return excited_s1.run(list(args), kw, getattr(_S1, "state", "S1"))
    if os.name == "nt":
        kw.setdefault("creationflags", 0x00004000)  # BELOW_NORMAL_PRIORITY_CLASS
    else:
        kw.setdefault("preexec_fn", lambda: os.nice(10))  # noqa: PLW1509
    proc = spawn(args, **kw)
    out = proc.stdout if isinstance(proc.stdout, str) else ""
    is_xtb = bool(args) and Path(str(args[0])).stem.lower() == "xtb"
    failed_scf = any(m in out for m in SCF_FAILED)
    if proc.returncode != 0 and is_xtb and failed_scf and "--etemp" not in args:
        again = spawn([*args, *SCF_RESCUE], **kw)
        note = f"\n--- {SCF_NOTE} ({' '.join(SCF_RESCUE)}) ---\n"
        if isinstance(again.stdout, str):
            again.stdout = out[-3000:] + note + again.stdout
        return again
    return proc


MAX_ATOMS = 200
TIMEOUT = {
    "xtb_sp": 10 * 60,
    "xtb_opt": 30 * 60,
    "xtb_hess": 60 * 60,
    "xtb_freq": 60 * 60,
    "xtb_ts": 3 * 3600,
    "xtb_fukui": 10 * 60,
    "xtb_ipea": 10 * 60,
    "xtb_scan": 3 * 3600,
    "crest": 12 * 3600,
    "uvvis": 30 * 60,
    "gxtb_st": 3 * 3600,
    "mlp": 30 * 60,
    "xtb_confs": 4 * 3600,
}
XTB_KINDS = (
    "xtb_confs",
    "xtb_sp",
    "xtb_opt",
    "xtb_hess",
    "xtb_freq",
    "xtb_scan",
    "xtb_ts",
    "xtb_fukui",
    "xtb_ipea",
)
METHODS = {  # option value -> (xtb flags, CREST flag)
    "gfn2": (["--gfn", "2"], "--gfn2"),
    "gfn1": (["--gfn", "1"], "--gfn1"),
    "gfn0": (["--gfn", "0"], "--gfn0"),
    "gfnff": (["--gfnff"], "--gfnff"),
}
METHOD_LABEL = {"gfn2": "GFN2-xTB", "gfn1": "GFN1-xTB", "gfn0": "GFN0-xTB", "gfnff": "GFN-FF"}
EH_TO_KCAL = 627.5095


PROGRAM_NAME = {"xtb": "xtb", "crest": "CREST", "stda": "sTDA-xTB", "mlp": "OMNI-P3x (MLatom)"}


def program(kind: str) -> str:
    if kind == "uvvis":
        return "stda"
    if kind == "mlp":
        return "mlp"  # CHEMTLAB_MLP: the Python of the MLatom environment
    return "xtb" if kind in XTB_KINDS else "crest"


def scan_atoms(o: dict) -> tuple[str, list[int]]:
    """(scan type, 0-based atoms) from the options; older jobs only have "dihedral"."""
    if o.get("atoms"):
        atoms = [int(x) for x in o["atoms"]]
        kind = {2: "distance", 3: "angle", 4: "dihedral"}[len(atoms)]
        return o.get("scan_type", kind), atoms
    return "dihedral", [int(x) for x in o.get("dihedral") or []]


def scan_pairs(o: dict) -> list[tuple[tuple[int, int], float, float]]:
    """All bonds of a distance scan as ((i, j), start, end): the main one, then "atoms2"
    (older jobs, same range unless scan_start2/scan_end2) or the general "pairs" list."""
    atoms = [int(x) for x in o.get("atoms") or []]
    if len(atoms) != 2:
        return []
    start, end = float(o["scan_start"]), float(o["scan_end"])
    out = [((atoms[0], atoms[1]), start, end)]
    pairs = o.get("pairs") or []
    if len(pairs) > 1:
        for pr in pairs[1:]:
            i, j = (int(x) for x in pr["atoms"])
            out.append(((i, j), float(pr["start"]), float(pr["end"])))
        return out
    second = [int(x) for x in o.get("atoms2") or []]
    if len(second) == 2:
        out.append(
            (
                (second[0], second[1]),
                float(o.get("scan_start2", start)),
                float(o.get("scan_end2", end)),
            )
        )
    return out


def scan_input(o: dict) -> str:
    """xtb detailed input for a relaxed scan of a bond, angle or dihedral (1-based atoms)."""
    kind, atoms = scan_atoms(o)
    nums = ",".join(str(a + 1) for a in atoms)
    steps = max(4, min(int(o.get("scan_steps", 37)), 101))
    if kind == "dihedral":
        start = float(o.get("scan_start", -180))
        end = start + 360 if o.get("scan_end") in (None, "") else float(o["scan_end"])
    else:
        start, end = float(o["scan_start"]), float(o["scan_end"])
    coords = scan_pairs(o) if kind == "distance" else []
    if len(coords) > 1:
        # concerted scan of several bonds (cycloadditions, SN2, E2, [3,3]): each bond goes from
        # its own start to its own end, all in the same number of steps
        cons = "".join(f" distance: {i + 1},{j + 1},{a:.4f}\n" for (i, j), a, _ in coords)
        scans = "".join(f" {k}: {a:.4f},{b:.4f},{steps}\n" for k, (_, a, b) in enumerate(coords, 1))
        return (
            f"$constrain\n force constant=1.0\n{cons}{held_lines(o)}"
            f"$scan\n mode=concerted\n{scans}$end\n"
        )
    # a pyramidal inversion (TS finder) is an improper dihedral, base1–base2–base3–top
    xkind = "dihedral" if kind == "inversion" else kind
    return (
        "$constrain\n force constant=1.0\n"
        f" {xkind}: {nums},{start:.4f}\n{held_lines(o)}"
        f"$scan\n 1: {start:.4f},{end:.4f},{steps}\n$end\n"
    )


def held_lines(o: dict) -> str:
    """Bonds held at their starting length through a scan (TS finder "hold these bonds": a
    side reaction the first search ran into), after the scanned ones so the scan keeps its
    numbers."""
    held = list(o.get("hold_bonds") or [])
    # bonds an earlier step made or broke (a next step from an intermediate) stay as they are
    picked = (
        {tuple(sorted(p)) for (p, _a, _b) in scan_pairs(o)}
        if o.get("scan_start") is not None
        else set()
    )
    for h in o.get("keep_bonds") or []:
        if tuple(sorted(h["atoms"])) not in picked | {tuple(sorted(x["atoms"])) for x in held}:
            held.append(h)
    return "".join(
        f" distance: {h['atoms'][0] + 1},{h['atoms'][1] + 1},{float(h['value']):.4f}\n"
        for h in held
    )


def constraint_input(constraints: list[dict]) -> str:
    """xtb input holding distances [{"atoms": [i, j], "value": Å}] or dihedrals
    [{"atoms": [i, j, k, l], "value": °}] (0-based atoms)."""
    names = {2: "distance", 3: "angle", 4: "dihedral"}
    rows = "".join(
        f" {names[len(c['atoms'])]}: {','.join(str(int(a) + 1) for a in c['atoms'])},"
        f"{float(c['value']):.4f}\n"
        for c in constraints
    )
    return f"$constrain\n force constant=1.0\n{rows}$end\n"


def grid_values(start: float, end: float, n: int) -> list[float]:
    return [round(start + (end - start) * k / (n - 1), 4) for k in range(n)]


def _run_grid_scan(job, work: Path) -> None:
    """2D relaxed scan of two bonds: a grid of n × n constrained optimisations, row by row
    (bond 1 held at each value while bond 2 is scanned), each row starting from the first
    point of the previous one. The map shows whether the reaction is concerted, asynchronous or
    stepwise; its saddle points are the TS guesses."""
    import time

    from . import reactpath

    o = job.options or {}
    pairs = scan_pairs(o)[:2]
    if len(pairs) != 2:
        raise RuntimeError("A 2D scan needs two bonds.")
    n = max(4, min(int(o.get("grid", 8)), 15))
    (a1, b1), s1, e1 = pairs[0]
    (a2, b2), s2, e2 = pairs[1]
    d1, d2 = grid_values(s1, e1, n), grid_values(s2, e2, n)
    t0 = time.monotonic()
    geom = job.input_xyz
    rows: list[list[dict]] = []
    log = []
    for i in range(n):
        sub = work / f"row{i}"
        sub.mkdir()
        (sub / "input.xyz").write_text(geom, encoding="utf-8")
        (sub / "scan.inp").write_text(
            "$constrain\n force constant=1.0\n"
            f" distance: {a1 + 1},{b1 + 1},{d1[i]:.4f}\n"
            f" distance: {a2 + 1},{b2 + 1},{d2[0]:.4f}\n{held_lines(o)}"
            f"$scan\n 2: {d2[0]:.4f},{d2[-1]:.4f},{n}\n$end\n"
        )
        left = TIMEOUT["xtb_scan"] - (time.monotonic() - t0)
        if left <= 0:
            raise subprocess.TimeoutExpired("xtb", TIMEOUT["xtb_scan"])
        proc = _run_low(  # noqa: S603 - fixed argument list
            _args(job),
            cwd=sub,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=left,
            env={**os.environ, "OMP_STACKSIZE": "1G"},
        )
        log.append(
            f"--- row {i + 1}/{n}: bond 1 at {d1[i]:.3f} Å ---\n" + (proc.stdout or "")[-4000:]
        )
        frames = [f for f in _read_ensemble(sub / "xtbscan.log", 200) if f["energy_eh"] is not None]
        if proc.returncode != 0 or len(frames) < n:
            raise RuntimeError(f"Row {i + 1} of the 2D scan failed (bond 1 at {d1[i]:.2f} Å).")
        rows.append(frames[:n])
        geom = frames[0]["xyz"]
    e00 = rows[0][0]["energy_eh"]
    E = [
        [round((rows[i][j]["energy_eh"] - e00) * EH_TO_KCAL, 3) for j in range(n)] for i in range(n)
    ]
    ana = reactpath.analyse_grid(E, d1, d2)
    job.ensemble = [
        {"energy_eh": rows[i][j]["energy_eh"], "xyz": rows[i][j]["xyz"], "i": i, "j": j,
         "d1": d1[i], "d2": d2[j]}
        for i in range(n)
        for j in range(n)
    ]  # fmt: skip
    # no barrier along the lowest path: nothing to optimise (a cell can still be picked by hand)
    cands = [] if ana["kind"] == "barrierless" else [s["frame"] for s in ana["saddles"]][:4]
    job.results = {
        "method": METHOD_LABEL.get(o.get("method", "gfn2")),
        "scan_type": "grid2d",
        "unit": "Å",
        "grid": {"n": n, "d1": d1, "d2": d2, "energy": E, "bonds": [[a1, b1], [a2, b2]]},
        "grid_analysis": ana,
        "ts_candidates": cands,
        "candidate_bonds": [[[a1, b1], [a2, b2]][s["bond"] - 1] for s in ana["saddles"]][:4],
        "barrier_kcal": ana["barrier"],
        "reaction_kcal": E[-1][-1],
    }
    low = min(job.ensemble, key=lambda f: f["energy_eh"])
    job.result_xyz = low["xyz"]
    job.energy_eh = e00
    job.log = "\n".join(log)[-200_000:]
    job.status = "done"


def binary(name: str) -> str | None:
    env = os.environ.get(f"CHEMTLAB_{name.upper()}")
    if env and Path(env).exists():
        return env
    return shutil.which(name)


def _gxtb_available() -> bool:
    from . import gxtb

    return gxtb.available()


def availability() -> dict:
    return {
        "xtb": bool(binary("xtb")),
        "crest": bool(binary("crest")),
        "stda": bool(binary("stda") and binary("xtb4stda")),
        "gxtb": _gxtb_available(),
        "mlp": bool(binary("mlp")),
        "xtb_path": binary("xtb") or "",
        "crest_path": binary("crest") or "",
    }


def _args(job) -> list[str]:
    o = job.options or {}
    chrg, uhf = str(int(o.get("charge", 0))), str(max(0, int(o.get("multiplicity", 1)) - 1))
    solv = ["--alpb", str(o["solvent"])] if o.get("solvent") else []
    nprocs = str(max(1, min(int(o.get("nprocs", 4)), (os.cpu_count() or 4) // MAX_PARALLEL)))
    spin = ["--tblite", "--spinpol"] if o.get("spinpol") else []
    # Fermi smearing (K): an open-shell singlet (a biradical, an S0/T1 crossing) as a closed
    # shell with fractional occupations, so its SCF does not oscillate
    etemp = ["--etemp", str(int(o["etemp"]))] if o.get("etemp") else []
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
            "xtb_ts": ["--hess"],  # the final frequencies; the optimisation runs before
            "xtb_fukui": ["--vfukui"],
            "xtb_ipea": ["--vipea"],
        }[job.kind]
        if o.get("constraints") and job.kind in ("xtb_opt", "xtb_hess"):
            task = [*task, "--input", "fix.inp"]  # distances held (a complex kept apart)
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
            *spin,
            *etemp,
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
    # "| TOTAL ENERGY ... Eh |" (xtb) or ":: total energy ... Eh ::" (tblite)
    m = re.findall(r"TOTAL ENERGY\s+(-?\d+\.\d+)\s+Eh", text, re.IGNORECASE)
    return float(m[-1]) if m else None


def _parse_fukui(text: str, xyz: str) -> list[dict]:
    rows = []
    if "Fukui functions" not in text:
        return rows
    block = text.split("Fukui functions", 1)[1].splitlines()[2:]
    for line in block:
        m = re.match(r"\s*(\d+)([A-Za-z]{1,2})\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)", line)
        if not m:
            break
        rows.append(
            {
                "atom": int(m.group(1)) - 1,
                "symbol": m.group(2).capitalize(),
                "f_plus": float(m.group(3)),
                "f_minus": float(m.group(4)),
                "f_zero": float(m.group(5)),
            }
        )
    return rows


def _parse_ipea(text: str) -> dict:
    out = {}
    if m := re.findall(r"delta SCC IP \(eV\):\s+(-?\d+\.\d+)", text):
        out["ip_ev"] = float(m[-1])
    if m := re.findall(r"delta SCC EA \(eV\):\s+(-?\d+\.\d+)", text):
        out["ea_ev"] = float(m[-1])
    if m := re.findall(r"Global electrophilicity index \(eV\):\s+(-?\d+\.\d+)", text):
        out["electrophilicity_ev"] = float(m[-1])
    return out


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
    kind, atoms = scan_atoms(o)
    if kind != "dihedral":
        return _read_linear_scan(frames, kind, atoms, o)
    start = float(o.get("scan_start", -180))
    step = 360 / max(1, len(frames) - 1)
    dih = atoms
    # The angle of each frame is measured from its own coordinates, so it does not matter
    # how xtb spaces or orders the scan points.
    by_angle: dict[float, dict] = {}
    sweep = []  # every point in the order the scan ran (forwards or backwards: hysteresis)
    for i, f in enumerate(frames):
        ang = _frame_dihedral(f["xyz"], dih) if dih else None
        if ang is None:
            ang = start + i * step
        sweep.append({"angle": round(ang, 1), "energy_eh": f["energy_eh"]})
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
    res["sweep"] = sweep
    res["sweep_end_xyz"] = frames[-1]["xyz"]
    # every scan point, in angle order, for export and as a start for further steps
    res["_frames"] = [
        {"energy_eh": by_angle[a]["energy_eh"], "xyz": by_angle[a]["xyz"], "angle": a}
        for a in angles
    ]
    return res


def _coordinate(xyz: str, atoms: list[int]) -> float | None:
    """Distance (Å), angle or (four atoms, a pyramidal inversion) improper dihedral (degrees)
    of an XYZ frame."""
    import math

    if len(atoms) == 4:
        return _frame_dihedral(xyz, atoms)
    try:
        lines = xyz.strip().splitlines()[2:]
        p = [tuple(map(float, lines[int(i)].split()[1:4])) for i in atoms]
    except (IndexError, ValueError):
        return None
    if len(p) == 2:
        return math.dist(p[0], p[1])
    a = [p[0][k] - p[1][k] for k in range(3)]
    b = [p[2][k] - p[1][k] for k in range(3)]
    cos = sum(x * y for x, y in zip(a, b, strict=True)) / (math.hypot(*a) * math.hypot(*b))
    return math.degrees(math.acos(max(-1.0, min(1.0, cos))))


def ts_candidates(energies: list[float]) -> list[int]:
    """Scan points worth a TS search, best first.

    The bond really forms or breaks where the energy falls most steeply; the TS is the last
    local maximum before that drop. A higher maximum earlier in the scan is usually a
    conformational change (a chain folding over), so it only comes later in the list.
    """
    n = len(energies)
    if n < 3:
        return list(range(n))
    maxima = [
        i
        for i in range(1, n - 1)
        if energies[i] >= energies[i - 1] and energies[i] >= energies[i + 1]
    ]
    drops = [(energies[i] - energies[i + 1], i) for i in range(n - 1)]
    steep = max(drops)[1]  # the step with the largest energy decrease
    before = [i for i in maxima if i <= steep]
    first = max(before) if before else (max(range(n), key=lambda i: energies[i]))
    rest = sorted((i for i in maxima if i != first), key=lambda i: -energies[i])
    out = [first, *rest]
    glob = max(range(n), key=lambda i: energies[i])
    if glob not in out:
        out.append(glob)
    return out[:4]


BARRIER_MIN = 1.0  # kcal/mol: a bump smaller than this on a relaxed scan is noise, not a barrier


def linear_barrier(energies: list[float]) -> float:
    """The largest barrier along a 1D scan (kcal/mol): how far a point rises above the lowest
    point on each side of it (the smaller of the two), at its highest. A maximum at either end
    is no barrier inside the range."""
    n = len(energies)
    best = 0.0
    for i in range(1, n - 1):
        best = max(best, min(energies[i] - min(energies[:i]), energies[i] - min(energies[i + 1 :])))
    return best


def is_barrierless(energies: list[float]) -> bool:
    """The scan runs downhill from start to end with no barrier worth the name on the way (a
    radical adding to an alkene, an ion pair collapsing, at this level of theory): there is no
    TS to optimise, only bumps of a fraction of a kcal/mol that end in a floppy complex."""
    if len(energies) < 4:
        return False
    return energies[-1] < energies[0] - BARRIER_MIN and linear_barrier(energies) < BARRIER_MIN


def squeezed_from(energies: list[float]) -> int | None:
    """A forming-bond scan run past the bond length: the energy falls to a minimum (the bond
    formed) and then only climbs as the bond is crushed (C–I scanned to 1.4 Å: +128 kcal/mol).
    The index of that minimum, or None. The climb is a wall, not a barrier, and must never give
    the TS guess."""
    n = len(energies)
    if n < 4:
        return None
    i = min(range(n), key=lambda k: energies[k])
    if i in (0, n - 1) or energies[i] > energies[0] - BARRIER_MIN:
        return None
    tail = energies[i:]
    rises = all(b >= a - 0.1 for a, b in zip(tail, tail[1:], strict=False))
    return i if rises and tail[-1] - tail[0] > BARRIER_MIN else None


IMPLAUSIBLE_KCAL = 400.0  # a scan point this far from the scan's median energy is broken


def plausible_frames(frames: list[dict]) -> list[dict]:
    """Drop scan points whose energy cannot be real: when xtb's SCF does not converge it can go
    on with an energy hundreds of kcal/mol off, and such a point must not become a TS guess."""
    es = sorted(f["energy_eh"] for f in frames if f.get("energy_eh") is not None)
    if len(es) < 3:
        return frames
    mid = es[len(es) // 2]
    return [
        f
        for f in frames
        if f.get("energy_eh") is not None
        and abs(f["energy_eh"] - mid) * EH_TO_KCAL <= IMPLAUSIBLE_KCAL
    ]


def _read_linear_scan(frames: list[dict], kind: str, atoms: list[int], o: dict) -> dict:
    """A bond or angle scan from reactant towards product: barrier from the start, reaction
    energy to the end, and the highest point as the TS guess."""
    n_read = len(frames)
    frames = plausible_frames(frames) or frames
    dropped = n_read - len(frames)
    e0 = frames[0]["energy_eh"]
    pts = []
    for i, f in enumerate(frames):
        value = _coordinate(f["xyz"], atoms)
        pts.append(
            {
                "x": round(value, 4) if value is not None else i,
                "energy": round((f["energy_eh"] - e0) * EH_TO_KCAL, 3),
            }
        )
    energies = [p["energy"] for p in pts]
    # a forming bond scanned past its length: only the part up to the bond counts
    forming = kind == "distance" and float(o.get("scan_end", 0)) < float(o.get("scan_start", 0))
    cut = squeezed_from(energies) if forming else None
    use = energies[: cut + 1] if cut is not None else energies
    i_max = max(range(len(use)), key=lambda i: use[i])
    i_min = min(range(len(pts)), key=lambda i: pts[i]["energy"])
    candidates = ts_candidates(use)
    if cut is not None:
        # no maximum before the bond formed: nothing at the wall is a TS either
        candidates = [c for c in candidates if 0 < c < cut]
    flat = kind == "distance" and (is_barrierless(use) or (cut is not None and not candidates))
    method = METHOD_LABEL.get(o.get("method", "gfn2"), "GFN2-xTB")
    return {
        "ts_candidates": [] if flat else candidates,
        "barrier_height": round(linear_barrier(use), 2),
        **({"barrierless": True} if flat else {}),
        "product_index": cut if cut is not None else len(pts) - 1,
        **(
            {
                "squeezed": {
                    "index": cut,
                    "x": pts[cut]["x"],
                    "rise_kcal": round(energies[-1] - energies[cut], 1),
                }
            }
            if cut is not None
            else {}
        ),
        "scan_type": kind,
        "unit": "Å" if kind == "distance" else "°",
        "method": method,
        "linear_points": pts,
        "barrier_kcal": round(pts[i_max]["energy"], 2),
        "reaction_kcal": round(pts[-1]["energy"], 2),
        "ts_index": candidates[0] if candidates else i_max,
        "ts_value": pts[candidates[0] if candidates else i_max]["x"],
        "highest_index": i_max,
        "min_index": i_min,
        "xyz_max": frames[i_max]["xyz"],
        "xyz_min": frames[i_min]["xyz"],
        **({"dropped_frames": dropped} if dropped else {}),
        "_frames": [
            {"energy_eh": f["energy_eh"], "xyz": f["xyz"], "x": p["x"]}
            for f, p in zip(frames, pts, strict=True)
        ],
    }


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
    if rule.startswith("step:"):  # branch from an earlier step of the same workflow
        from .models import ComputeJob

        try:
            src = ComputeJob.objects.get(workflow=job.workflow, step=int(rule.split(":", 1)[1]))
        except (ComputeJob.DoesNotExist, ValueError):
            return ""
        return pick_geometry(src, "best") if src.status == "done" else ""
    if rule == "max":
        if job.results.get("xyz_max"):
            return job.results["xyz_max"]
        withe = [f for f in frames if f.get("energy_eh") is not None]
        return max(withe, key=lambda f: f["energy_eh"])["xyz"] if withe else ""
    return job.result_xyz or (frames[0]["xyz"] if frames else "") or job.input_xyz


def _run_confsearch(job, work: Path) -> None:
    """RDKit sampling + MMFF pre-screen + xtb optimisation of each candidate (see confsearch)."""
    import time
    from types import SimpleNamespace

    from . import confsearch as cs

    o = job.options or {}
    keep = max(3, min(int(o.get("n_confs", 20)), 60))
    ewin = float(o.get("ewin", 6.0))
    mol = cs.molecule_for(job.input_xyz, job.smiles, int(o.get("charge", 0)))
    candidates, n_sampled = cs.sample(mol, n=max(30, 3 * keep), keep=keep)
    opt = SimpleNamespace(kind="xtb_opt", options={**o, "level": o.get("level", "normal")})
    t0, found, log = time.monotonic(), [], []
    for k, xyz in enumerate(candidates):
        if time.monotonic() - t0 > TIMEOUT["xtb_confs"] - 120:
            log.append("time limit: stopped early")
            break
        d = work / f"c{k:02d}"
        d.mkdir()
        (d / "input.xyz").write_text(xyz, encoding="utf-8")
        if o.get("constraints"):  # e.g. a centre held planar (the TS of a pyramid's inversion)
            (d / "fix.inp").write_text(constraint_input(o["constraints"]))
        proc = _run_low(  # noqa: S603 - fixed argument list
            _args(opt),
            cwd=d,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=TIMEOUT["xtb_opt"],
            env={**os.environ, "OMP_STACKSIZE": "1G"},
        )
        e = _parse_energy(proc.stdout or "")
        if proc.returncode == 0 and e is not None and (d / "xtbopt.xyz").exists():
            found.append(
                {
                    "energy_eh": e,
                    "xyz": (d / "xtbopt.xyz").read_text(encoding="utf-8", errors="replace"),
                    "start": "input" if k == 0 else f"ETKDG {k}",
                }
            )
        log.append(f"candidate {k}: " + (f"E = {e:.6f} Eh" if e is not None else "failed"))
    # drop any conformer whose configuration changed (an inverted centre is another molecule)
    if job.smiles and not o.get("constraints"):
        from . import stereo

        ok = []
        for f in found:
            chk = stereo.check_geometry(f["xyz"], job.smiles, int(o.get("charge", 0)))
            if chk is None or chk["ok"]:
                ok.append(f)
        found = ok
    ens = cs.boltzmann(cs.unique(mol, found), ewin)
    job.log = "\n".join(log)[-200_000:]
    if not ens:
        job.status, job.error = "failed", "no conformer optimised"
        return
    job.ensemble = [
        {
            "energy_eh": c["energy_eh"],
            "xyz": c["xyz"],
            "rel_kcal": c["rel_kcal"],
            "population": c["population"],
        }
        for c in ens
    ]
    job.result_xyz, job.energy_eh = ens[0]["xyz"], ens[0]["energy_eh"]
    job.results = {
        "method": METHOD_LABEL.get(o.get("method", "gfn2")),
        "n_sampled": n_sampled,
        "n_optimised": len(found),
        "n_unique": len(ens),
        "ewin": ewin,
        "note": (
            f"{n_sampled} ETKDG conformers (configuration kept) → "
            f"{len(candidates)} candidates (MMFF94 "
            f"lowest + the starting geometry) "
            f"→ {len(found)} optimised with {METHOD_LABEL.get(o.get('method', 'gfn2'))} → "
            f"{len(ens)} unique within {ewin:g} kcal/mol. Faster and less exhaustive than CREST."
        ),
    }
    job.status = "done"
    _stereo_check(job)


def _run_stda(job, work: Path) -> None:
    """sTDA-xTB: xtb4stda writes the wavefunction, stda the excitations (up to `ev_max` eV)."""
    from .properties import parse_stda

    o = job.options or {}
    chrg, uhf = str(int(o.get("charge", 0))), str(max(0, int(o.get("multiplicity", 1)) - 1))
    env = {**os.environ, "OMP_STACKSIZE": "1G"}
    run = dict(
        cwd=work,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=TIMEOUT["uvvis"],
        env=env,
    )
    # xtb4stda has GBSA parameters for these solvents (water is called h2o)
    gbsa = {
        "water": "h2o",
        "h2o": "h2o",
        "acetone": "acetone",
        "acetonitrile": "acetonitrile",
        "benzene": "benzene",
        "ch2cl2": "ch2cl2",
        "chcl3": "chcl3",
        "cs2": "cs2",
        "dmso": "dmso",
        "ether": "ether",
        "methanol": "methanol",
        "thf": "thf",
        "toluene": "toluene",
    }.get(str(o.get("solvent") or "").lower())
    solv = ["-gbsa", gbsa] if gbsa else []
    try:
        # fixed argument lists, no shell
        wfn_args = [binary("xtb4stda"), "input.xyz", "-chrg", chrg, "-uhf", uhf, *solv]
        a = _run_low(wfn_args, **run)  # noqa: S603
        b = None
        if a.returncode == 0:
            stda_args = [binary("stda"), "-xtb", "-e", str(float(o.get("ev_max", 10.0)))]
            b = _run_low(stda_args, **run)  # noqa: S603
        log = (a.stdout or "") + "\n--- stda ---\n" + ((b.stdout or "") if b else "")
        job.log = log[-200_000:]
        if b is None or b.returncode != 0:
            job.status, job.error = "failed", "sTDA-xTB failed (see the log)."
        else:
            exc = parse_stda(b.stdout)
            job.status = "done"
            job.results = {"excitations": exc[:60], "method": "sTDA-xTB"}
            job.result_xyz = job.input_xyz
            if exc:
                bright = max([e for e in exc if e["nm"] >= 200] or exc, key=lambda e: e["f"])
                job.results.update(
                    {
                        "s1_ev": exc[0]["ev"],
                        "s1_nm": exc[0]["nm"],
                        "lambda_max_nm": bright["nm"],
                        "f_max": bright["f"],
                    }
                )
    except subprocess.TimeoutExpired:
        job.status, job.error = "failed", "time limit reached"
    finally:
        job.finished_at = timezone.now()
        job.save()
        shutil.rmtree(work, ignore_errors=True)
        try:
            advance(job)
        except Exception:  # noqa: BLE001, S110
            pass


VERIFY_BUDGET = 600  # seconds of extra attempts to reach a true minimum / first-order saddle


def parse_g98_modes(text: str) -> list[dict]:
    """Normal modes from xtb's g98.out: [{freq, vectors: [(dx, dy, dz) per atom]}]."""
    lines = text.splitlines()
    modes, i = [], 0
    while i < len(lines):
        if "Frequencies --" not in lines[i]:
            i += 1
            continue
        freqs = [float(x) for x in lines[i].split("--")[1].split()]
        block = [{"freq": f, "vectors": []} for f in freqs]
        j = i + 1
        while j < len(lines) and not re.match(r"\s*Atom\s+AN", lines[j]):
            j += 1
        j += 1
        while j < len(lines):
            p = lines[j].split()
            if len(p) < 5 or not p[0].isdigit():
                break
            nums = [float(x) for x in p[2:]]
            for k, m in enumerate(block):
                m["vectors"].append(tuple(nums[3 * k : 3 * k + 3]))
            j += 1
        modes.extend(block)
        i = j
    return modes


def displace(xyz: str, vectors: list[tuple], amplitude: float) -> str:
    """Move the atoms along a normal mode; the largest atomic displacement is `amplitude` Å."""
    lines = xyz.strip().splitlines()
    n = int(lines[0])
    biggest = max((sum(c * c for c in v) ** 0.5 for v in vectors), default=0) or 1.0
    out = [lines[0], "displaced along a normal mode"]
    for k, line in enumerate(lines[2 : 2 + n]):
        el, x, y, z = line.split()[:4]
        dx, dy, dz = (c * amplitude / biggest for c in vectors[k])
        out.append(f"{el} {float(x) + dx:.6f} {float(y) + dy:.6f} {float(z) + dz:.6f}")
    return "\n".join(out) + "\n"


def _attempt(job, xyz: str, sub: Path) -> dict | None:
    """Re-run opt+freq (minimum) or P-RFO+freq (TS) from a displaced geometry."""
    sub.mkdir(parents=True, exist_ok=True)
    (sub / "input.xyz").write_text(xyz, encoding="utf-8")
    env = {**os.environ, "OMP_STACKSIZE": "1G"}
    geom = xyz
    if job.kind == "xtb_ts":
        from . import tsopt

        base = [a for a in _args(job)[2:] if a != "--hess"]

        def run_xtb(extra):
            r = _run_low(  # noqa: S603 - fixed argument list
                [binary("xtb"), "geom.xyz", *extra, *base],
                cwd=sub,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=VERIFY_BUDGET,
                env=env,
            )
            if r.returncode:
                raise RuntimeError("xtb failed")
            return r.stdout

        coord = [int(a) for a in (job.options or {}).get("ts_coordinate") or []] or None
        focus = [int(a) for a in (job.options or {}).get("follow_atoms") or []] or None
        res = tsopt.optimise_ts(xyz, run_xtb, sub, coordinate=coord, focus=focus, max_iter=80)
        geom = res["xyz"]
        (sub / "input.xyz").write_text(geom, encoding="utf-8")
    proc = _run_low(  # noqa: S603 - fixed argument list
        _args(job),
        cwd=sub,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=VERIFY_BUDGET,
        env=env,
    )
    if proc.returncode:
        return None
    modes = _read_vibspectrum(sub / "vibspectrum")
    if not modes:
        return None
    if job.kind == "xtb_hess" and (sub / "xtbopt.xyz").exists():
        geom = (sub / "xtbopt.xyz").read_text(encoding="utf-8", errors="replace")
    g98 = (
        (sub / "g98.out").read_text(encoding="utf-8", errors="replace")
        if (sub / "g98.out").exists()
        else ""
    )
    imag = [m["freq"] for m in modes if m["freq"] < -10]
    return {
        "log": proc.stdout,
        "energy": _parse_energy(proc.stdout),
        "modes": modes,
        "imag": imag,
        "xyz": geom,
        "g98": g98,
        "extra": _parse_extra(proc.stdout),
    }


def _verify_stationary(job, work: Path) -> None:
    """A minimum needs no imaginary mode, a TS exactly one. Otherwise displace along the
    offending modes (both directions) and re-optimise, for up to VERIFY_BUDGET seconds."""
    import time

    want = 0 if job.kind == "xtb_hess" else 1
    r = job.results or {}
    n_imag = r.get("imaginary")
    attempts = []
    if n_imag is None or n_imag == want:
        job.results["verified"] = n_imag == want
        return
    if want == 1 and n_imag == 0:
        job.results["verified"] = False
        job.results["verify_note"] = (
            "No imaginary mode: the TS search ended in a minimum. "
            "Start from a point closer to the barrier top."
        )
        return
    t0, k = time.monotonic(), 0
    cur_xyz = job.result_xyz or job.input_xyz
    cur_g98 = job.files.get("normal-modes.g98.out", "")
    best = None
    while time.monotonic() - t0 < VERIFY_BUDGET and k < 12:
        modes = [m for m in parse_g98_modes(cur_g98) if m["freq"] < -10]
        if want == 1 and modes:
            main = min(modes, key=lambda m: m["freq"])  # the strongest one is the reaction mode
            modes = [m for m in modes if m is not main]
        if not modes:
            break
        improved = False
        for sign in (1, -1):
            k += 1
            moved = cur_xyz
            for m in modes:
                moved = displace(moved, m["vectors"], 0.3 * sign)
            res = _attempt(job, moved, work / f"verify-{k}")
            if res is None:
                attempts.append({"attempt": k, "result": "failed"})
                continue
            attempts.append(
                {"attempt": k, "imaginary": len(res["imag"]), "energy_eh": res["energy"]}
            )
            if len(res["imag"]) == want and (best is None or res["energy"] < best["energy"]):
                best = res
            if len(res["imag"]) < len(modes) + want:
                cur_xyz, cur_g98, improved = res["xyz"], res["g98"], True
            if best is not None:
                break
            if time.monotonic() - t0 > VERIFY_BUDGET:
                break
        if best is not None or not improved:
            break
    job.results["verify_attempts"] = attempts
    if best is None:
        job.results["verified"] = False
        job.results["verify_note"] = (
            f"Still {n_imag} imaginary mode(s) after {len(attempts)} displaced re-optimisations"
            + (": inspect the mode in 3D." if attempts else ".")
        )
        return
    job.energy_eh = best["energy"]
    job.result_xyz = best["xyz"]
    if job.kind == "xtb_ts":
        job.input_xyz = best["xyz"]
    keep = {k2: v for k2, v in job.results.items() if k2.startswith("ts_")}
    job.results = {
        **best["extra"],
        **keep,
        "method": job.results.get("method"),
        "frequencies": best["modes"],
        "imaginary": len(best["imag"]),
        "imaginary_freqs": best["imag"],
        "lowest_freq": min(m["freq"] for m in best["modes"]),
        "verified": True,
        "verify_attempts": attempts,
        "verify_note": f"Fixed after {len(attempts)} displaced re-optimisation(s).",
    }
    if best["g98"]:
        job.files = {**job.files, "normal-modes.g98.out": best["g98"][-2_000_000:]}
    job.log = (job.log + "\n--- verification ---\n" + best["log"])[-200_000:]


def _run_ts_optimisation(job, work: Path) -> None:
    """P-RFO with xtb gradients/Hessians; leaves the optimised TS in input.xyz so the normal
    xtb --hess run that follows gives its frequencies and thermochemistry."""
    from . import tsopt

    base = [a for a in _args(job)[2:] if a != "--hess"]  # method, charge, spin, solvent...
    # once one step needed the SCF rescue, the next ones (nearby geometries, same trouble) start
    # with it: no failed SCF per step, and every energy of the optimisation on one surface
    gentle: list[str] = []

    def run_xtb(extra: list[str]) -> str:
        proc = _run_low(  # noqa: S603 - fixed argument list
            [binary("xtb"), "geom.xyz", *extra, *base, *gentle],
            cwd=work,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=TIMEOUT["xtb_ts"],
            env={**os.environ, "OMP_STACKSIZE": "1G"},
        )
        if proc.returncode != 0:
            raise RuntimeError(f"xtb failed during the TS search: {proc.stdout[-300:]}")
        if not gentle and SCF_NOTE in proc.stdout and "--etemp" not in base:
            gentle.extend(SCF_RESCUE)
        return proc.stdout

    o = job.options or {}
    coordinate = [int(a) for a in o.get("ts_coordinate") or []] or None
    focus = [int(a) for a in o.get("follow_atoms") or []] or None
    kw = {"max_iter": int(o["ts_max_iter"])} if o.get("ts_max_iter") else {}
    if o.get("state") == "S1":
        # an S1 Hessian is numerical (6N gradients): exact once, Bofill updates after
        kw["recalc"] = 10**6
    res = tsopt.optimise_ts(job.input_xyz, run_xtb, work, coordinate=coordinate, focus=focus, **kw)
    job.input_xyz = res["xyz"]
    (work / "input.xyz").write_text(res["xyz"], encoding="utf-8")
    job.options = {
        **o,
        "_ts": {
            "ts_converged": res["converged"],
            "ts_iterations": res["iterations"],
            "ts_note": res["note"],
            "ts_trace": res["trace"][-200:],
            "ts_log": res["log"][-20000:],
        },
        "_ts_traj": res["trajectory"][-2_000_000:],
    }


def advance(job, cascade: bool = False) -> None:
    """Start the next workflow step(s) after a job finished, or fail them if it failed.

    A step that starts from "step:N" branches from step N, not from the step just before it:
    a failed triplet must not stop the UV-Vis at the S0 geometry, nor a failed radical cation
    the radical anion. `cascade` (a step failed because an earlier one did) also fails the
    steps that carry their own geometry, as before; only such branches still run."""
    from .models import ComputeJob

    for child in job.children.filter(status="waiting"):
        src = job
        n = (child.start_from or "").removeprefix("step:")
        branch = n != (child.start_from or "") and n.isdigit() and bool(job.workflow)
        if branch:
            src = ComputeJob.objects.filter(workflow=job.workflow, step=int(n)).first() or job
        independent = bool((child.options or {}).get("independent")) and child.input_xyz
        if (cascade and not branch) or (src.status != "done" and not independent):
            _fail_chain(child, "An earlier step failed.")
            continue
        # steps of a study already have their geometry; they only wait their turn
        xyz = (
            child.input_xyz
            if independent
            else pick_geometry(src, "best" if branch else child.start_from)
        )
        if not xyz:
            _fail_chain(child, f"No geometry '{child.start_from}' in the previous step.")
            continue
        opts = dict(child.options or {})
        for k in ("charge", "multiplicity", "solvent", "method", "nprocs"):
            if k in (src.options or {}) and k not in opts:
                opts[k] = src.options[k]
        child.input_xyz, child.options, child.status = xyz, opts, "queued"
        child.smiles = child.smiles or job.smiles
        child.save(update_fields=["input_xyz", "options", "status", "smiles"])
        dispatch(child)


def _fail_chain(job, why: str) -> None:
    job.status, job.error, job.finished_at = "failed", why, timezone.now()
    job.save(update_fields=["status", "error", "finished_at"])
    advance(job, cascade=True)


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


STEREO_ROLES_SKIPPED = {
    "ts", "ts_rejected", "scan", "irc_plus", "irc_minus", "complex", "pc", "rc", "mecp",
}  # fmt: skip


def _stereo_check(job) -> None:
    """Minima only: did the optimisation keep the intended R/S and E/Z?  (A TS, a complex or a
    product legitimately differs from the drawn reactant.)"""
    if job.kind not in ("xtb_opt", "xtb_hess", "crest", "xtb_confs") or not job.smiles:
        return
    if not job.result_xyz:
        return
    o = job.options or {}
    if o.get("role") in STEREO_ROLES_SKIPPED or o.get("species") in STEREO_ROLES_SKIPPED:
        return
    from . import stereo

    # drawn conformations (s-cis/s-trans, amide Z/E) are checked on the first optimisation of
    # the drawing only: a conformer search, and anything after it, is meant to change them
    first = getattr(job, "step", 0) == 0
    keep = o.get("keep_conformations") if job.kind in ("xtb_opt", "xtb_hess") and first else None
    try:
        res = stereo.check_geometry(job.result_xyz, job.smiles, int(o.get("charge", 0)), keep)
    except Exception:  # noqa: BLE001 - never fail a finished calculation over a check
        res = None
    if res is not None:
        job.results["stereo_check"] = res


def _fresh_connections() -> None:
    """Drop stale database connections in a worker or thread. Not inside a transaction: there
    (tests running jobs inline) closing would end the transaction itself, and PostgreSQL then
    reports "the connection is closed"."""
    if not connection.in_atomic_block:
        close_old_connections()


def _run_registered(job, work: Path) -> bool:
    """A single point or optimisation with a method from the registry rather than xtb's own
    levels: OMNI-P3x, g-xTB, or one an administrator added (methods.py). True if it ran."""
    from . import methods

    key = (job.options or {}).get("method")
    if key == "omnip3x":
        from . import mlp

        job.options = {**job.options, "task": "opt" if job.kind == "xtb_opt" else "sp"}
        mlp.run(job, work, ground_only=True)
    else:
        spec = methods.external(key)
        if spec is None:
            return False
        methods.run_external(job, work, spec, timeout=TIMEOUT[job.kind])
    if job.status == "done":
        _stereo_check(job)
    return True


def run_job(job_id) -> None:
    from .models import ComputeJob

    _fresh_connections()
    job = ComputeJob.objects.get(pk=job_id)
    if job.status != "queued":
        return
    job.status, job.started_at = "running", timezone.now()
    job.save(update_fields=["status", "started_at"])
    # "S1"; "T1" and "S0" at the same level give adiabatic energies (excited_opt)
    _S1.state = (job.options or {}).get("state") or ""
    _S1.on = _S1.state in ("S1", "T1", "S0")
    _job.id = str(job.id)
    work = Path(tempfile.mkdtemp(prefix=f"chemtlab-{job.kind}-"))
    try:
        (work / "input.xyz").write_text(job.input_xyz, encoding="utf-8")
        if job.kind == "xtb_opt" and (job.options or {}).get("mecp"):
            from . import mecp  # the S0/T1 crossing, with xtb gradients on both surfaces

            mecp.run(job, work)
            return
        if job.kind in ("xtb_sp", "xtb_opt") and _run_registered(job, work):
            return
        if job.kind == "xtb_ts":
            _run_ts_optimisation(job, work)
        if job.kind == "uvvis":
            _run_stda(job, work)
            return
        if job.kind == "gxtb_st":
            from . import gxtb

            if (job.options or {}).get("rescore_of"):
                from . import finder_rescore

                finder_rescore.run(job, work)
            else:
                gxtb.run(job, work)
            return
        if job.kind == "mlp":
            from . import mlp

            mlp.run(job, work)
            return
        if job.kind == "xtb_confs":
            _run_confsearch(job, work)
            return
        if job.kind == "xtb_scan" and (job.options or {}).get("grid"):
            _run_grid_scan(job, work)
            return
        if job.kind == "xtb_scan":
            (work / "scan.inp").write_text(scan_input(job.options or {}))
        if (job.options or {}).get("constraints") and job.kind in ("xtb_opt", "xtb_hess"):
            (work / "fix.inp").write_text(constraint_input(job.options["constraints"]))
        proc = _run_low(  # noqa: S603 - args are a fixed list built above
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
            if job.kind == "xtb_fukui":
                job.results["fukui"] = _parse_fukui(log, job.input_xyz)
                job.result_xyz = job.input_xyz
            if job.kind == "xtb_ipea":
                job.results.update(_parse_ipea(log))
                job.result_xyz = job.input_xyz
            if job.kind == "xtb_ts":
                job.results.update(job.options.get("_ts", {}))
                job.result_xyz = job.input_xyz
                files["ts-optimisation.xyz"] = job.options.pop("_ts_traj", "")
                job.options.pop("_ts", None)
            if job.kind in ("xtb_hess", "xtb_freq", "xtb_ts"):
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
                if job.kind in ("xtb_freq", "xtb_ts"):
                    job.result_xyz = job.input_xyz
            if job.kind == "xtb_scan":
                scan = _read_scan(work / "xtbscan.log", job.options or {})
                job.ensemble = scan.pop("_frames", [])  # every point, for export and studies
                job.results.update(scan)
                job.result_xyz = job.results.get("xyz_min", "")
            if job.kind == "xtb_sp":
                job.result_xyz = job.input_xyz
            job.files = files
            if job.kind in ("xtb_hess", "xtb_ts") and (job.options or {}).get("verify", True):
                _verify_stationary(job, work)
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
            _stereo_check(job)
    except JobStopped:
        pass
    except subprocess.TimeoutExpired:
        job.status, job.error = "failed", "time limit reached"
    except Exception as e:  # noqa: BLE001
        job.status, job.error = "failed", str(e)[:500]
    finally:
        _S1.on = False
        _job.id = None
        stopped = stop_requested(job.id)
        _stopped.discard(str(job.id))
        _procs.pop(str(job.id), None)
        if stopped:  # whatever the program left, the job ends as stopped
            job.status, job.error = "failed", STOPPED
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
            if stopped:  # the steps waiting for it stop too
                for child in job.children.filter(status="waiting"):
                    _fail_chain(child, STOPPED)
            else:
                advance(job)
        except Exception:  # noqa: BLE001, S110 - a broken chain must not kill the worker
            pass
        try:
            from .finder import on_finished

            if not stopped:  # no retry, no next stage after a stop
                on_finished(job)
        except Exception:  # noqa: BLE001, S110 - a finder step must not kill the worker
            pass
        if not stopped and job.kind == "xtb_scan" and (job.options or {}).get("auto_profile"):
            try:
                from .studio_views import continue_profile

                continue_profile(job)
            except Exception:  # noqa: BLE001, S110
                pass
        _fresh_connections()


MAX_PARALLEL = int(os.environ.get("CHEMTLAB_MAX_PARALLEL_JOBS", "2"))
_slots = threading.Semaphore(MAX_PARALLEL)


def _queued(job_id) -> None:
    with _slots:
        run_job(job_id)


def dispatch(job) -> None:
    """Queue the job: Celery if a broker is configured and reachable, else a thread."""

    def start():
        mode = getattr(settings, "CHEMTLAB_COMPUTE", "thread")
        if mode == "inline":  # tests
            run_job(job.id)
        elif mode == "celery":
            from .tasks import run_compute_job

            run_compute_job.delay(str(job.id))
        else:  # development without a broker: a small queue, at most MAX_PARALLEL at once
            threading.Thread(target=_queued, args=(job.id,), daemon=True).start()

    transaction.on_commit(start)
