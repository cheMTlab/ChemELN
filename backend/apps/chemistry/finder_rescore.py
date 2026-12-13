"""A downhill scan, looked at with g-xTB.

At GFN-xTB many additions run downhill all the way (anions to carbonyls, small radicals to
alkenes, the first bond of a triplet [2+2]); better methods often find a small barrier there.
When a search's scan has no barrier and g-xTB is installed, every scan point gets a g-xTB single
point (the same structures, a better energy). The search then says whether a barrier appears at
g-xTB, how high and where, so the user knows whether a better level is worth a search of its own.
The xTB result (no TS) stands: the structures are xTB's.
"""

from __future__ import annotations

import os
from pathlib import Path

from .models import ComputeJob

EH_TO_KCAL = 627.5095
MIN_BARRIER = 0.5  # kcal/mol: smaller bumps are noise along a relaxed scan


def wanted(scan: ComputeJob) -> bool:
    from . import gxtb

    o = scan.options or {}
    return (
        gxtb.available()
        and bool(scan.ensemble)
        and len(scan.ensemble) >= 3
        and not o.get("state")  # an S1 search is on g-xTB already
        and not o.get("grid")
    )


def start(scan: ComputeJob) -> ComputeJob | None:
    from .finder import _base, _chain

    if not wanted(scan):
        return None
    _wf, jobs = _chain(
        scan.user,
        [
            {
                "kind": "gxtb_st",
                "xyz": scan.ensemble[0]["xyz"],
                "options": {
                    "role": "scan_rescore",
                    "rescore_of": str(scan.id),
                    "independent": True,
                },
            }
        ],
        scan.title,
        _base(scan.options or {}),
    )
    return jobs[0]


def run(job: ComputeJob, work: Path) -> None:
    """g-xTB ground-state energies of every point of the scan (compute dispatch)."""
    from . import gxtb
    from .compute import _run_low

    o = job.options or {}
    scan = ComputeJob.objects.filter(id=o.get("rescore_of")).first()
    exe, prm = gxtb.binary(), gxtb.param()
    if scan is None or not scan.ensemble or not exe or not prm:
        job.status, job.error = "failed", "Nothing to re-score (no scan, or no g-xTB)."
        return
    eps = gxtb.EPSILON.get(str(o.get("solvent") or "").lower().replace(" ", ""))
    env = {**os.environ, "gxtbPARAM": prm, "OMP_NUM_THREADS": str(max(1, int(o.get("nprocs", 2))))}
    uhf = max(0, int(o.get("multiplicity", 1)) - 1)
    points, log = [], []
    for k, frame in enumerate(scan.ensemble):
        d = work / f"p{k:03d}"
        d.mkdir()
        (d / "struc.xyz").write_text(frame["xyz"], encoding="utf-8")
        args = [exe, "struc.xyz", "--gxtb", prm, "--chrg", str(int(o.get("charge", 0)))]
        args += ["--uhf", str(uhf)] + (["--spinpol"] if uhf else [])
        args += ["--cpcm", str(eps)] if eps else []
        proc = _run_low(  # noqa: S603 - fixed argument list
            args,
            cwd=d,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=600,
            env=env,
        )
        res = gxtb.parse((proc.stdout or "") + (proc.stderr or ""))
        e = None if proc.returncode or res.get("scf_failed") else res.get("energy_eh")
        points.append({"x": frame.get("x"), "energy_eh": e})
        log.append(f"point {k + 1}: {e if e is not None else 'failed'}")
    job.log = "\n".join(log)
    job.results = summary(points)
    job.status = "done" if job.results.get("points") else "failed"
    if job.status == "failed":
        job.error = "g-xTB failed on every scan point."


def summary(points: list[dict]) -> dict:
    """The g-xTB profile along the scan, relative to its first point, and its barrier."""
    good = [(k, p) for k, p in enumerate(points) if p.get("energy_eh") is not None]
    if len(good) < 3:
        return {"points": []}
    e0 = good[0][1]["energy_eh"]
    rel = [{"k": k, "x": p.get("x"), "rel_kcal": round((p["energy_eh"] - e0) * EH_TO_KCAL, 2)}
           for k, p in good]  # fmt: skip
    # the highest point before the lowest one past it (the product side)
    top = max(rel[:-1], key=lambda p: p["rel_kcal"])
    return {
        "points": rel,
        "barrier_kcal": top["rel_kcal"] if top["rel_kcal"] >= MIN_BARRIER else 0.0,
        "ts_index": top["k"],
        "ts_x": top["x"],
        "failed": len(points) - len(good),
    }


def after_rescore(job: ComputeJob) -> None:
    """Add the g-xTB verdict to the scan's note."""
    scan = ComputeJob.objects.filter(id=(job.options or {}).get("rescore_of")).first()
    if scan is None:
        return
    r = job.results or {}
    if job.status != "done" or not r.get("points"):
        note = " A g-xTB look at the same scan points failed."
    elif r.get("barrier_kcal", 0) >= MIN_BARRIER:
        where = f" at {r['ts_x']:.2f} Å" if isinstance(r.get("ts_x"), (int, float)) else ""
        note = (
            f" With g-xTB single points on the same structures the path has a barrier of "
            f"{r['barrier_kcal']:.1f} kcal/mol{where} (scan point {r['ts_index'] + 1}): a better "
            "level sees a TS that xTB misses. Optimise it at that level, or refine with DFT."
        )
    else:
        note = (
            " g-xTB single points on the same structures run downhill too: no barrier at "
            "g-xTB either."
        )
    sr = scan.results or {}
    scan.results = {**sr, "finder_note": (sr.get("finder_note") or "") + note, "gxtb_rescore": r}
    scan.save(update_fields=["results"])
