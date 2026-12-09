"""TS finder, rotation around a bond (a dihedral scan): a rotational barrier, not a reaction.

Nothing forms or breaks, so there is no reaction complex, product or IRC: the scan itself is the
result, as in the rotational-barrier tool. Nothing is optimised by itself: the user labels ground
states and transition states on the curve and those are optimised (a barrier study). The
dihedral is turned a full circle from the angle it has in the structure given: forwards (+step),
backwards (−step) or both, both sweeps starting from that same structure. Where the two curves
differ the relaxed scan followed different branches (hysteresis), and the lower of the two is the
better estimate.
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


def start_angle(xyz: str, atoms: list[int]) -> float:
    """The dihedral of the structure given (degrees, one decimal): where both sweeps start."""
    a = compute._frame_dihedral(xyz, atoms)
    return round(float(a), 1) if a is not None else -180.0


def scan_range(direction: str, start: float = -180.0) -> tuple[float, float]:
    """A full turn from `start`: up for forward (and both), down for reverse."""
    return (start, start - 360.0) if direction == "reverse" else (start, start + 360.0)


def back_spec(xyz: str, o: dict) -> dict:
    """The backward sweep of a "both ways" rotation: the same structure, turned the other way."""
    start = float(o.get("scan_start", -180.0))
    return {
        "kind": "xtb_scan",
        "xyz": xyz,
        "options": {
            "atoms": o.get("atoms"),
            "scan_start": start,
            "scan_end": start - 360.0,
            "scan_steps": o.get("scan_steps"),
            "direction": "reverse",
            "role": "scan_back",
            "independent": True,
            "bonds": [],
        },
    }


def _angle_of(frame: dict) -> float | None:
    a = frame.get("angle")
    return float(a) if a is not None else None


def start_back(scan: ComputeJob) -> ComputeJob | None:
    """With direction "both", if the search did not start it with the forward sweep (it does
    now): the backward sweep, from the structure the forward one started from."""
    from .finder import _base, _chain

    o = scan.options or {}
    if o.get("direction") != "both" or o.get("_back_started") or o.get("role") != "scan":
        return None
    spec = back_spec(scan.input_xyz, o)
    spec["options"]["back_of"] = str(scan.id)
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
    so = scan.options or {}
    bo = (back.options or {}) if back else {}
    out: dict = {
        "direction": so.get("direction") or "forward",
        # where each sweep started (older searches: −180° forwards, then +180° back)
        "start": float(so.get("scan_start", -180.0)),
        "back_start": float(bo.get("scan_start", 180.0)) if back else None,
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
