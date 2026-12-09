"""TS finder, rotation around a bond (a dihedral scan): a rotational barrier, not a reaction.

Nothing forms or breaks, so there is no reaction complex, product or IRC: the scan itself is the
result (as in the rotational-barrier tool), the TS is optimised from its barrier point. The
dihedral can be turned forwards (−180° → +180°), backwards (+180° → −180°) or both ways, the
backward sweep starting where the forward one ended: where the two curves differ the relaxed
scan followed different branches (hysteresis), and the lower of the two is the better estimate.
"""

from __future__ import annotations

from . import compute
from .models import ComputeJob

EH_TO_KCAL = 627.509474
DIRECTIONS = ("forward", "reverse", "both")


def is_rotation(o: dict) -> bool:
    try:
        kind, atoms = compute.scan_atoms(o or {})
    except (KeyError, ValueError, TypeError):
        return False
    return kind == "dihedral" and len(atoms) == 4 and not (o or {}).get("grid")


def scan_range(direction: str) -> tuple[float, float]:
    return (180.0, -180.0) if direction == "reverse" else (-180.0, 180.0)


def _angle_of(frame: dict) -> float | None:
    a = frame.get("angle")
    return float(a) if a is not None else None


def candidates(scan: ComputeJob) -> list[int]:
    """Ensemble frames to start the TS from: the barrier of the easier way round, then the
    other maxima, highest first."""
    r = scan.results or {}
    frames = scan.ensemble or []
    if not frames:
        return []

    def nearest(angle) -> int:
        def gap(k):
            a = _angle_of(frames[k])
            if a is None:
                return 1e9
            d = abs(a - float(angle)) % 360
            return min(d, 360 - d)

        return min(range(len(frames)), key=gap)

    out: list[int] = []
    if r.get("ts_angle") is not None:
        out.append(nearest(r["ts_angle"]))
    for a in sorted(
        r.get("maxima") or [],
        key=lambda a: -frames[nearest(a)]["energy_eh"],
    ):
        k = nearest(a)
        if k not in out:
            out.append(k)
    if not out:
        out = [max(range(len(frames)), key=lambda k: frames[k]["energy_eh"])]
    return out


def start_back(scan: ComputeJob) -> ComputeJob | None:
    """With direction "both": the backward sweep, from the last point of the forward one."""
    from .finder import _base, _chain

    o = scan.options or {}
    if o.get("direction") != "both" or o.get("_back_started") or o.get("role") != "scan":
        return None
    xyz = (scan.results or {}).get("sweep_end_xyz") or scan.result_xyz or scan.input_xyz
    opts = {
        "atoms": o.get("atoms"),
        "scan_start": 180.0,
        "scan_end": -180.0,
        "scan_steps": o.get("scan_steps"),
        "direction": "reverse",
        "role": "scan_back",
        "back_of": str(scan.id),
        "independent": True,
        "bonds": [],
    }
    spec = {"kind": "xtb_scan", "xyz": xyz, "options": opts}
    _wf, jobs = _chain(scan.user, [spec], scan.title, _base(o))
    scan.options = {**o, "_back_started": True}
    scan.save(update_fields=["options"])
    return jobs[0]


def _sweep(job: ComputeJob | None) -> list[dict]:
    if not job or job.status != "done":
        return []
    # scans from before the sweep was recorded: their points in angle order
    points = (job.results or {}).get("sweep") or sorted(
        (f for f in job.ensemble or [] if f.get("angle") is not None),
        key=lambda f: float(f["angle"]),
    )
    return [
        {"angle": p["angle"], "energy_eh": p["energy_eh"]}
        for p in points
        if p.get("angle") is not None and p.get("energy_eh") is not None
    ]


def summary(scan: ComputeJob | None, back: ComputeJob | None, ts: ComputeJob | None) -> dict | None:
    """The rotational profile of the search: both sweeps (Eh, in the order they ran), the
    barrier from the lower of the two at each angle, and the optimised TS above the minimum."""
    from .torsion import summarise

    if not scan or scan.status != "done":
        return None
    fwd, bwd = _sweep(scan), _sweep(back)
    best: dict[int, float] = {}
    for p in fwd + bwd:
        a = round(((p["angle"] + 180) % 360) - 180)
        best[a] = min(best.get(a, p["energy_eh"]), p["energy_eh"])
    out: dict = {
        "direction": (scan.options or {}).get("direction") or "forward",
        "forward": fwd,
        "back": bwd,
        "back_status": back.status if back else None,
        "scan_id": str(scan.id),
        "back_id": str(back.id) if back and back.status == "done" else None,
        "studies": studies(scan, back),
    }
    if len(best) >= 4:
        e0 = min(best.values())
        angles = sorted(best)
        points = [{"angle": a, "energy": round((best[a] - e0) * EH_TO_KCAL, 3)} for a in angles]
        points.append({"angle": angles[0] + 360, "energy": points[0]["energy"]})
        method = (scan.results or {}).get("method") or "GFN2-xTB"
        out["summary"] = summarise(points, method=method)
        out["min_eh"] = e0
        if fwd and bwd:
            gaps = {}
            for sw in (fwd, bwd):
                for p in sw:
                    a = round(((p["angle"] + 180) % 360) - 180)
                    gaps.setdefault(a, []).append(p["energy_eh"])
            spread = [max(v) - min(v) for v in gaps.values() if len(v) > 1]
            out["hysteresis_kcal"] = round(max(spread) * EH_TO_KCAL, 2) if spread else 0.0
        if ts and ts.status == "done" and ts.energy_eh is not None:
            r = ts.results or {}
            if r.get("imaginary") == 1 and not r.get("finder_note"):
                out["ts_barrier_kcal"] = round((ts.energy_eh - e0) * EH_TO_KCAL, 2)
    return out


def studies(scan: ComputeJob, back: ComputeJob | None) -> list[dict]:
    """Barrier studies started from the sweeps (several ground states and TSs picked on the
    curve, as in the rotational-barrier tool), newest first."""
    ids = {str(scan.id): "forward"}
    if back is not None:
        ids[str(back.id)] = "back"
    out: dict[str, dict] = {}
    for j in ComputeJob.objects.filter(user=scan.user, options__study_of__in=list(ids)).order_by(
        "-created_at"
    ):
        wf = str(j.workflow)
        row = out.setdefault(
            wf,
            {"workflow": wf, "sweep": ids[j.options["study_of"]], "gs": 0, "ts": 0, "done": True},
        )
        row["gs" if (j.options or {}).get("role") == "gs" else "ts"] += 1
        row["done"] = row["done"] and j.status in ("done", "failed")
    return list(out.values())
