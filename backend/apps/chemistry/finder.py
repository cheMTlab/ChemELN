"""TS finder: from a reaction complex (or reactants, or a TS guess) to the verified transition
state, and from the TS down to the reaction complex and the product (quasi-IRC).

Pipeline (each step starts automatically when the previous one has finished):
1. optional: the separated reactants, opt + freq (reference for the profile);
2. a relaxed scan of the reaction coordinate (bond, two bonds together, dihedral), unless a TS
   guess is given;
3. P-RFO TS optimisation from the scan maximum, following that coordinate, verified to have
   exactly one imaginary mode;
4. quasi-IRC: the TS displaced along its imaginary mode in both directions and optimised with
   frequencies; these are the minima the TS really connects;
5. the side with the longer forming bond(s) is the reaction complex, the other the product;
   the energy profile is saved as a Mechanism.

If the search fails (a scan or TS optimisation crashes, no candidate point gives a clean
saddle, or the saddle is a conformational one), a rescue round starts once: new attempts with
other settings or slightly moved geometries, up to RESCUE_BUDGET seconds of calculations. A
rescue never starts another rescue round.

Settings of a search (in every job's options): depth "quick" (one TS attempt from a coarser
scan, no rescue) or "thorough" (default); on_bonded "ask" (default: a reaction complex that
formed a picked bond is flagged and the user decides) or "auto" (it is re-optimised as a complex
straight away). A thorough search with a thread worker also starts the second candidate point
as a spare, alongside the first: when the first is rejected, the spare is already running.
"""

from __future__ import annotations

import math
import threading

from django.conf import settings

from . import compute, finder_ends, finder_inversion, finder_rescore, finder_rotation, reactpath
from .models import ComputeJob, Mechanism

IRC_STEP = 0.6  # Å, largest atomic displacement along the imaginary mode
RESCUE_BUDGET = 600  # seconds of extra calculations when the normal search fails


def _chain(user, specs, title, base):
    from .studio_views import _chain as chain

    return chain(user, specs, title, "", base)


def _base(o: dict) -> dict:
    return {k: v for k, v in o.items() if k in BASE_KEYS}


BASE_KEYS = (
    "charge",
    "multiplicity",
    "solvent",
    "method",
    "nprocs",
    "spinpol",
    "finder",
    "reaction",
    "reaction_title",
    "depth",
    "on_bonded",
    "hold_bonds",  # bonds held at their starting length through the scan (a side reaction)
    "follow_atoms",  # atoms the user wants the TS's imaginary mode to move (every TS attempt)
    "inversion",  # a pyramidal inversion: no bonds; the IRC sides are told apart by the pyramid
    "state",  # "S1": every calculation on the first excited singlet (excited-state g-xTB)
    "etemp",  # Fermi smearing (K) for every calculation: a singlet biradical after a crossing
    # bonds made or broken by an earlier step: held if a free optimisation undoes them
    "keep_bonds",
)


def _distance(xyz: str, atoms: list[int]) -> float:
    lines = xyz.strip().splitlines()[2:]
    p = [tuple(map(float, lines[i].split()[1:4])) for i in atoms]
    return math.dist(p[0], p[1])


def _parse(xyz: str) -> tuple[list[str], list[list[float]]]:
    lines = xyz.strip().splitlines()
    n = int(lines[0])
    sym, pos = [], []
    for ln in lines[2 : 2 + n]:
        p = ln.split()
        sym.append(p[0])
        pos.append([float(x) for x in p[1:4]])
    return sym, pos


def _write(sym, pos, comment="") -> str:
    body = "\n".join(f"{e} {x:.6f} {y:.6f} {z:.6f}" for e, (x, y, z) in zip(sym, pos, strict=True))
    return f"{len(sym)}\n{comment}\n{body}\n"


def jitter(xyz: str, amplitude: float = 0.06, seed: int = 1) -> str:
    """Every atom moved by up to `amplitude` Å, reproducibly: breaks a symmetry or a flat spot
    that trapped the optimiser."""
    import random

    rnd = random.Random(seed)  # noqa: S311 - not for security
    sym, pos = _parse(xyz)
    pos = [[c + rnd.uniform(-amplitude, amplitude) for c in p] for p in pos]
    return _write(sym, pos, "moved slightly")


def bond_directions(o: dict, bonds: list[list[int]]) -> list[int]:
    """For each bond: -1 when the scan shortens it (it forms), +1 when it lengthens it (it
    breaks), as the user set it (a bond can be switched either way); -1 when not scanned."""
    ranges = {}
    for (a, b), start, end in compute.scan_pairs(o) if o.get("scan_start") is not None else []:
        ranges[tuple(sorted((a, b)))] = 1 if end > start else -1
    return [ranges.get(tuple(sorted(p)), -1) for p in bonds]


def nudge_bonds(
    xyz: str, bonds: list[list[int]], delta: float, dirs: list[int] | None = None
) -> str:
    """Move each bond's two atoms apart or together symmetrically: a guess a little further
    along the reaction (delta < 0: a later TS, the forming bonds shorter and the breaking ones
    longer), or a little earlier (delta > 0)."""
    sym, pos = _parse(xyz)
    dirs = dirs or [-1] * len(bonds)
    for (a, b), d in zip(bonds, dirs, strict=False):
        delta_k = delta if d < 0 else -delta
        v = [pos[b][k] - pos[a][k] for k in range(3)]
        n = math.sqrt(sum(c * c for c in v)) or 1.0
        for k in range(3):
            pos[a][k] -= v[k] / n * delta_k / 2
            pos[b][k] += v[k] / n * delta_k / 2
    return _write(sym, pos, "bonds nudged")


def interpolate(x1: str, x2: str, t: float = 0.5) -> str:
    s1, p1 = _parse(x1)
    _s2, p2 = _parse(x2)
    return _write(
        s1,
        [[a + t * (b - a) for a, b in zip(u, v, strict=True)] for u, v in zip(p1, p2, strict=True)],
        "between two scan points",
    )


def rescue_seconds(finder: str) -> float:
    total = 0.0
    for j in ComputeJob.objects.filter(options__finder=finder, options__rescue__isnull=False):
        if j.started_at:
            from django.utils import timezone

            total += ((j.finished_at or timezone.now()) - j.started_at).total_seconds()
    return total


def _strategies(o: dict, scan: ComputeJob | None, best_xyz: str) -> list[tuple[str, str, dict]]:
    """(what, geometry, extra options) for each rescue attempt, in order."""
    bonds = o.get("bonds") or []
    dirs = bond_directions((scan.options or {}) if scan else {}, bonds)
    out: list[tuple[str, str, dict]] = [
        (
            "the best point moved slightly, following the lowest mode instead of the bond",
            jitter(best_xyz, 0.06, 1),
            {"ts_coordinate": None, "ts_max_iter": 150},
        )
    ]
    if bonds:
        out.append(
            (
                "forming bonds shortened (breaking ones stretched) by 0.1 Å (a later TS)",
                nudge_bonds(best_xyz, bonds, -0.1, dirs),
                {"ts_max_iter": 150},
            )
        )
        out.append(
            (
                "forming bonds lengthened (breaking ones shortened) by 0.1 Å (an earlier TS)",
                nudge_bonds(best_xyz, bonds, 0.1, dirs),
                {"ts_max_iter": 150},
            )
        )
    if scan and scan.ensemble and len(scan.ensemble) > 2 and not (scan.options or {}).get("grid"):
        energies = [f["energy_eh"] for f in scan.ensemble]
        k = max(range(1, len(energies) - 1), key=lambda i: energies[i])
        side = k + 1 if energies[k + 1] >= energies[k - 1] else k - 1
        out.append(
            (
                "a point between the two highest points of the scan, moved slightly",
                jitter(interpolate(scan.ensemble[k]["xyz"], scan.ensemble[side]["xyz"]), 0.03, 2),
                {},
            )
        )
    return out


def rescue(job: ComputeJob, why: str) -> bool:
    """Start the next rescue attempt of a failed search; False when none is left (rescue
    already used up, budget spent, or nothing to try)."""
    o = job.options or {}
    finder = o.get("finder")
    if not finder or o.get("depth") == "quick":
        return False
    used = int(o.get("rescue") or 0)
    if (
        not used
        and ComputeJob.objects.filter(
            options__finder=finder, options__rescue__isnull=False
        ).exists()
    ):
        return False  # a rescue round already ran for this search
    if rescue_seconds(finder) >= RESCUE_BUDGET:
        return False
    scan = None
    if job.kind == "xtb_scan":
        scan = job
    elif o.get("scan_id"):
        scan = ComputeJob.objects.filter(id=o["scan_id"]).first()
    if scan and scan.status == "done" and scan.ensemble and (scan.options or {}).get("grid"):
        cands = (scan.results or {}).get("ts_candidates") or []
        best_xyz = scan.ensemble[cands[0]]["xyz"] if cands else job.input_xyz
    elif scan and scan.status == "done" and scan.ensemble:
        energies = [f["energy_eh"] for f in scan.ensemble]
        best_xyz = scan.ensemble[max(range(len(energies)), key=lambda i: energies[i])]["xyz"]
    else:
        scan = None
        best_xyz = o.get("rescue_from") or job.input_xyz
    if job.kind == "xtb_scan" and job.status != "done":
        # the scan itself failed: run it again from a slightly moved start, in fewer steps
        if used:
            return False
        opts = {
            **{k: v for k, v in o.items() if not k.startswith("_")},
            "rescue": 1,
            "rescue_note": "the scan again from a slightly moved start, in fewer steps",
            "scan_steps": max(8, int(o.get("scan_steps", 20)) * 2 // 3),
        }
        _chain(
            job.user,
            [{"kind": "xtb_scan", "xyz": jitter(job.input_xyz, 0.05, 3), "options": opts}],
            job.title,
            _base(o),
        )
        return True
    bonds = o.get("bonds") or ((scan.options or {}).get("bonds") if scan else None) or []
    plans = _strategies({**o, "bonds": bonds}, scan, best_xyz)
    if used >= len(plans):
        return False
    what, xyz, extra = plans[used]
    opts = {
        "role": "ts",
        "auto_irc": True,
        "independent": True,
        "ts_coordinate": o.get("rescue_coordinate", o.get("ts_coordinate")),
        "rescue_coordinate": o.get("rescue_coordinate", o.get("ts_coordinate")),
        "bonds": bonds,
        "scan_id": str(scan.id) if scan else o.get("scan_id"),
        "candidates": [],
        "attempt": 0,
        # the structure before any bond changed: the two sides are judged against it
        **({"reference_xyz": o["reference_xyz"]} if o.get("reference_xyz") else {}),
        **extra,
        **({"rotation": True} if o.get("rotation") else {}),
        "rescue": used + 1,
        "rescue_from": best_xyz,
        "rescue_note": what,
    }
    _start_ts(job.user, job.title, _base(o), xyz, opts)
    job.results = {**(job.results or {}), "finder_note": f"{why} Retrying: {what}."}
    job.save(update_fields=["results"])
    return True


def _start_ts(user, title, base: dict, xyz: str, opts: dict) -> None:
    _chain(user, [{"kind": "xtb_ts", "xyz": xyz, "options": opts}], title, base)


def after_planar(job: ComputeJob) -> None:
    """The planar conformer search of an inversion has ended: the TS from its lowest conformer
    (from the top of the scan if the search failed)."""
    o = job.options or {}
    if job.status not in ("done", "failed") or o.get("_ts_started"):
        return
    opts = dict(o.get("ts_opts") or {})
    xyz = job.result_xyz if job.status == "done" and job.result_xyz else job.input_xyz
    opts["planar_from"] = "conformers" if xyz == job.result_xyz else "scan"
    _start_ts(job.user, job.title, _base(o), xyz, opts)
    job.options = {**o, "_ts_started": True}
    job.save(update_fields=["options"])


def after_scan(scan: ComputeJob) -> None:
    o = scan.options or {}
    if o.get("_ts_started"):
        return
    if scan.status == "failed" or (scan.status == "done" and not scan.ensemble):
        scan.options = {**o, "_ts_started": True}
        scan.save(update_fields=["options"])
        rescue(scan, "The scan failed.")
        return
    if scan.status != "done":
        return
    rotation = finder_rotation.is_rotation(o)
    if rotation:
        # a rotation: the scan is the result. Nothing is optimised by itself: the user labels
        # the ground states and TSs on the curve (a barrier study)
        finder_rotation.start_back(scan)  # older searches: the backward sweep, if not started
        scan.options = {**(scan.options or {}), "_ts_started": True}
        scan.save(update_fields=["options"])
        return
    else:
        # the scan's two ends, optimised: the reaction complex and the product (whatever the TS)
        finder_ends.start_ends(scan)
    o = scan.options or {}
    n = len(scan.ensemble)
    r = scan.results or {}
    _kind, atoms = compute.scan_atoms(o)
    coords: list = []
    if o.get("grid"):
        # 2D scan: the saddle points of the map, each following the bond that changes most there
        cands = [int(c) for c in r.get("ts_candidates") or []]
        coords = r.get("candidate_bonds") or []
        if not cands:
            scan.options = {**o, "_ts_started": True}
            scan.results = {
                **r,
                "finder_note": "The 2D scan shows no barrier between the start and the end: "
                "no TS to look for at this level (or try other ranges).",
            }
            scan.save(update_fields=["options", "results"])
            return
        atoms = coords[0] if coords else atoms
    elif r.get("barrierless"):
        # downhill all the way: every "TS" from a sub-kcal bump ends in a floppy complex whose
        # two sides are the same structure, never the product
        scan.options = {**o, "_ts_started": True}
        scan.results = {
            **r,
            "finder_note": "The scan runs downhill all the way: the bond forms with no barrier "
            f"at this level ({r.get('method') or 'xTB'}; the largest bump is "
            f"{r.get('barrier_height', 0):.1f} kcal/mol), so there is no TS to look for. The end "
            "of the scan is the product. For a small barrier, try a better level (DFT) on the "
            "scan points, or a solvent."
            + (
                f" The scan went on past the bond (to {o.get('scan_end')} Å): beyond "
                f"{r['squeezed']['x']:.2f} Å it only squeezed the new bond "
                f"(+{r['squeezed']['rise_kcal']:.0f} kcal/mol), which is not a barrier; the "
                "product is taken at the bond."
                if r.get("squeezed")
                else ""
            ),
        }
        scan.save(update_fields=["options", "results"])
        finder_rescore.start(scan)  # does g-xTB see a barrier there?
        return
    else:
        default = max(range(n), key=lambda k: scan.ensemble[k]["energy_eh"])
        cands = r.get("ts_candidates") or [int(r.get("ts_index", default))]
        cands = [min(max(int(c), 1), n - 2) if n > 2 else int(c) for c in cands]
    if o.get("depth") == "quick":
        cands, coords = cands[:1], coords[:1]
    planar_first = bool(o.get("inversion")) and o.get("depth") != "quick" and len(atoms) == 4
    opts = {
        "role": "ts",
        "auto_irc": True,
        "ts_coordinate": atoms,
        "frame": cands[0],
        "independent": True,
        "bonds": o.get("bonds", []),
        "scan_id": str(scan.id),
        "candidates": cands,
        "candidate_coords": coords,
        "attempt": 0,
        **({"rotation": True} if rotation else {}),
    }
    if planar_first:
        # an inversion: the lowest planar conformer first, the TS from there
        _chain(
            scan.user,
            [
                {
                    "kind": "xtb_confs",
                    "xyz": scan.ensemble[cands[0]]["xyz"],
                    "options": {
                        "role": "planar_confs",
                        "independent": True,
                        "constraints": finder_inversion.planar_constraint(atoms),
                        "n_confs": 12,
                        "ewin": 3.0,
                        "ts_opts": opts,
                    },
                }
            ],
            scan.title,
            _base(o),
        )
        scan.options = {**o, "_ts_started": True}
        scan.save(update_fields=["options"])
        return
    _start_ts(scan.user, scan.title, _base(o), scan.ensemble[cands[0]]["xyz"], opts)
    if len(cands) > 1 and spares_allowed(o):
        spare = {**opts, "role": "ts_spare", "frame": cands[1], "attempt": 1}
        if len(coords) > 1:
            spare["ts_coordinate"] = coords[1]
        _start_ts(scan.user, scan.title, _base(o), scan.ensemble[cands[1]]["xyz"], spare)
    scan.options = {**o, "_ts_started": True}
    scan.save(update_fields=["options"])


# --- the spare: the next candidate point, optimised alongside the first -------------------
# Rejected TS attempts took 38% of the compute of the 115-reaction benchmark, each tried only
# after the previous one had failed. With a free worker the second candidate runs at the same
# time; it is used only if the first is rejected. The worker saves a whole job when it ends, so
# a running spare is never written to: the rejected TS carries the hand-over ("spare_takes_over")
# and the lock keeps the hand-over and the spare's end from passing each other.

_spare_lock = threading.Lock()


def spares_allowed(o: dict) -> bool:
    return (
        o.get("depth", "thorough") == "thorough"
        and getattr(settings, "CHEMTLAB_COMPUTE", "thread") == "thread"
        and compute.MAX_PARALLEL >= 2
    )


def _promote(spare: ComputeJob) -> None:
    spare.options = {**(spare.options or {}), "role": "ts"}
    spare.save(update_fields=["options"])


def _hand_to_spare(ts: ComputeJob, attempt: int) -> bool:
    """The rejected TS hands over to the spare of this attempt, if one was started. True when
    the spare takes over (now, if it has finished; when it finishes, otherwise)."""
    o = ts.options or {}
    with _spare_lock:
        spare = ComputeJob.objects.filter(
            options__finder=o.get("finder"),
            options__role="ts_spare",
            options__scan_id=o.get("scan_id"),
            options__attempt=attempt,
        ).first()
        if spare is None:
            return False
        ts.options = {**(ts.options or {}), "spare_takes_over": str(spare.id)}
        ts.save(update_fields=["options"])
        finished = spare.status in ("done", "failed")
        if finished:
            _promote(spare)
    if finished:
        after_ts(spare)
    return True


def _spare_finished(job: ComputeJob) -> None:
    with _spare_lock:
        spare = ComputeJob.objects.filter(id=job.id).first()
        if spare is None or (spare.options or {}).get("role") != "ts_spare":
            return  # already handed over
        waiting = ComputeJob.objects.filter(options__spare_takes_over=str(job.id)).exists()
        if waiting:
            _promote(spare)
    if waiting:
        after_ts(spare)


def mode_moves_bonds(xyz: str, vectors: list[tuple], bonds: list[list[int]]) -> float:
    """How much an imaginary mode stretches the forming/breaking bond(s): the relative motion
    of the two atoms along their bond, as a fraction of the whole mode (0 … ~1)."""
    lines = xyz.strip().splitlines()[2:]
    pos = [tuple(map(float, ln.split()[1:4])) for ln in lines]
    total = math.sqrt(sum(c * c for v in vectors for c in v)) or 1.0
    best = 0.0
    for a, b in bonds:
        axis = [pos[b][k] - pos[a][k] for k in range(3)]
        n = math.sqrt(sum(c * c for c in axis)) or 1.0
        rel = [vectors[b][k] - vectors[a][k] for k in range(3)]
        best = max(best, abs(sum(rel[k] * axis[k] for k in range(3))) / n / total)
    return best


def conformational_mode(freq: float, share: float, converged: bool | None) -> bool:
    """The imaginary mode is not the reaction: it barely moves the picked bonds, or it is soft
    (a rotor, a loose complex breathing) and moves them only partly, or the optimiser never
    found negative curvature and stopped in a minimum with a tiny leftover mode."""
    if share < 0.15:
        return True
    if freq < SOFT_MODE and (share < 0.5 or converged is False):
        return True
    return False


def _retry_ts(ts: ComputeJob, why: str) -> bool:
    """Reject this TS and try the next candidate point of the scan, if any."""
    o = ts.options or {}
    cands = o.get("candidates") or []
    attempt = int(o.get("attempt", 0)) + 1
    scan = ComputeJob.objects.filter(id=o.get("scan_id")).first() if o.get("scan_id") else None
    ts.options = {**o, "role": "ts_rejected", "_irc_started": True}
    ts.results = {**(ts.results or {}), "finder_note": why}
    ts.save(update_fields=["options", "results"])
    if not scan or attempt >= len(cands):
        return rescue(ts, why.split(" Trying")[0])
    if _hand_to_spare(ts, attempt):
        return True
    nxt = cands[attempt]
    opts = {
        **{k: v for k, v in o.items() if not k.startswith("_")},
        "role": "ts",
        "frame": nxt,
        "attempt": attempt,
    }
    coords = o.get("candidate_coords") or []
    if attempt < len(coords):
        opts["ts_coordinate"] = coords[attempt]
    _start_ts(ts.user, ts.title, _base(o), scan.ensemble[nxt]["xyz"], opts)
    return True


ABOVE_SCAN = 15.0  # kcal/mol: a TS this far above the scan's top is not the scanned reaction's


def above_scan(ts: ComputeJob) -> float | None:
    """How far (kcal/mol) the TS lies above the highest point of its relaxed scan (on a 2D map:
    above the saddle it started from). The scan's top is close to an upper bound of the barrier
    along that path; a TS far above it is another saddle point (vinylidene's 1,2-H shift
    optimised onto an H loss 60 kcal/mol higher, in the benchmark)."""
    o = ts.options or {}
    scan = ComputeJob.objects.filter(id=o.get("scan_id")).first() if o.get("scan_id") else None
    if ts.energy_eh is None or scan is None or not scan.ensemble:
        return None
    energies = [f.get("energy_eh") for f in scan.ensemble if f.get("energy_eh") is not None]
    if not energies:
        return None
    frame = o.get("frame")
    if (scan.options or {}).get("grid") and frame is not None and frame < len(scan.ensemble):
        top = scan.ensemble[int(frame)].get("energy_eh") or max(energies)
    else:
        top = max(energies)
    return (ts.energy_eh - top) * 627.509


def after_ts(ts: ComputeJob) -> None:
    o = ts.options or {}
    r = ts.results or {}
    if o.get("role") == "ts_spare":
        _spare_finished(ts)
        return
    if o.get("_irc_started"):
        return
    if ts.status == "failed":
        if not _retry_ts(
            ts, "The TS optimisation failed. Trying the next candidate point of the scan."
        ):
            ts.options = {**(ts.options or {}), "role": "ts"}
            ts.results = {
                **(ts.results or {}),
                "finder_note": "The TS optimisation failed and the retries ran out: "
                "try another scan range or approach.",
            }
            ts.save(update_fields=["options", "results"])
        return
    if ts.status != "done":
        return
    if r.get("imaginary") != 1:
        why = f"No clean first-order saddle point here ({r.get('imaginary', '?')} imaginary modes)."
        if not _retry_ts(ts, why + " Trying the next candidate point of the scan."):
            ts.options = {**(ts.options or {}), "role": "ts"}
            ts.results = {
                **(ts.results or {}),
                "finder_note": why + " No more candidates: try another scan range or approach.",
            }
            ts.save(update_fields=["options", "results"])
        return
    above = above_scan(ts)
    if above is not None and above > ABOVE_SCAN:
        ts.results = {**r, "above_scan_kcal": round(above, 1)}
        ts.save(update_fields=["results"])
        why = (
            f"The optimised TS lies {above:.0f} kcal/mol above the highest point of the scan: "
            "the optimiser went to another, higher saddle point."
        )
        if _retry_ts(ts, why + " Trying the next candidate point of the scan."):
            return
        ts.options = {**(ts.options or {}), "role": "ts"}
        ts.results = {**(ts.results or {}), "finder_note": why + " No more candidates."}
        ts.save(update_fields=["options", "results"])
        return
    g98 = (ts.files or {}).get("normal-modes.g98.out", "")
    modes = [m for m in compute.parse_g98_modes(g98) if m["freq"] < -10]
    if not modes:
        return
    mode = min(modes, key=lambda m: m["freq"])
    geom = ts.result_xyz or ts.input_xyz
    bonds = o.get("bonds") or []
    if bonds:
        share = mode_moves_bonds(geom, mode["vectors"], bonds)
        ts.results = {**r, "mode_on_bond": round(share, 3)}
        ts.save(update_fields=["results"])
        if conformational_mode(abs(mode["freq"]), share, r.get("ts_converged")):
            why = (
                f"The imaginary mode ({abs(mode['freq']):.0f}i cm⁻¹) barely moves the forming "
                "bond: a conformational saddle point, not the reaction's TS."
            )
            if _retry_ts(ts, why + " Trying the next candidate point of the scan."):
                # set aside, not thrown away: one imaginary mode, so it can still be chosen;
                # its IRC runs as a check
                start_irc(ComputeJob.objects.get(id=ts.id))
                return
            # no more candidates: kept as the TS, with a warning (its energy is used)
            ts.options = {**(ts.options or {}), "role": "ts"}
            kept = {k: v for k, v in (ts.results or {}).items() if k != "finder_note"}
            ts.results = {**kept, "set_aside": why}
            ts.save(update_fields=["options", "results"])
    if o.get("rotation"):
        return  # a rotation has two rotamers, no complex or product: no IRC
    start_irc(ts, mode)


def start_irc(ts: ComputeJob, mode: dict | None = None) -> bool:
    """The quasi-IRC of a TS (or of an attempt set aside, as a check): its imaginary mode
    followed both ways and optimised. False when it has no imaginary mode to follow or its IRC
    has started already."""
    o = ts.options or {}
    if o.get("_irc_running") or ComputeJob.objects.filter(options__irc_of=str(ts.id)).exists():
        return False
    if mode is None:
        g98 = (ts.files or {}).get("normal-modes.g98.out", "")
        modes = [m for m in compute.parse_g98_modes(g98) if m["freq"] < -10]
        if not modes:
            return False
        mode = min(modes, key=lambda m: m["freq"])
    geom = ts.result_xyz or ts.input_xyz
    bonds = o.get("bonds") or []
    # marked first: in inline mode (tests, benchmarks) the IRC runs inside _chain
    ts.options = {**o, "_irc_started": True, "_irc_running": True}
    ts.save(update_fields=["options"])
    specs = []
    for sign, role in ((1, "irc_plus"), (-1, "irc_minus")):
        specs.append(
            {
                "kind": "xtb_hess",
                "xyz": compute.displace(geom, mode["vectors"], sign * IRC_STEP),
                "options": {
                    "role": role,
                    "irc_of": str(ts.id),
                    "independent": True,
                    "bonds": bonds,
                    "level": "tight",
                },
            }
        )
    _chain(ts.user, specs, ts.title, _base(o))
    return True


_sides_lock = threading.Lock()


def after_irc(job: ComputeJob) -> None:
    o = job.options or {}
    ts_id = o.get("irc_of")
    if not ts_id:
        return
    sides = list(ComputeJob.objects.filter(options__irc_of=ts_id))
    if len(sides) < 2 or any(s.status not in ("done", "failed") for s in sides):
        return
    with _sides_lock:
        # both sides end close together (in inline mode the second runs inside the first's
        # chain): only the first caller goes on, or the TS would be judged (and retried) twice
        ts = ComputeJob.objects.filter(id=ts_id).first()
        if ts is None or (ts.options or {}).get("_sides_judged"):
            return
        ts.options = {**(ts.options or {}), "_sides_judged": True}
        ts.save(update_fields=["options"])
    done = [s for s in sides if s.status == "done"]
    if (ts.options or {}).get("role") != "ts":
        # an attempt set aside (or a spare): its IRC is only a check, recorded for the page
        _record_check(ts, done, o.get("bonds") or [])
        if (ts.options or {}).get("chosen_ts"):
            apply_choice(ts)
        return
    bonds = o.get("bonds") or []
    rc = pc = None
    check = None
    # with a scan behind the search, the complex and the product come from its two ends and the
    # IRC is only a check of them: it never throws the TS away
    finder = o.get("finder")
    scan_backed = bool(finder) and bool((e := finder_ends.ends(finder, ts.user))["rc"] or e["pc"])
    if len(done) == 2:
        ref = reference_geometry(ts)
        if (ts.options or {}).get("inversion"):
            # a pyramidal inversion: the two sides are the pyramid and its mirror image
            rc, pc, check = finder_inversion.irc_sides(ts, done, ref)
        elif bonds and ref:
            # told apart by their bonds: the complex keeps the picked pairs as at the start
            a, b = done
            check = reactpath.classify_sides(
                ref, a.result_xyz or a.input_xyz, b.result_xyz or b.input_xyz, bonds
            )
            rc, pc = (a, b) if check["rc"] == "a" else (b, a)
            freq = abs(((ts.results or {}).get("imaginary_freqs") or [0])[0])
            unchanged = not any(q["change"] for q in check.get("rc_pairs", []))
            if not scan_backed and same_sides(check) and (freq < SOFT_MODE or unchanged):
                # e.g. a rotor in a loose complex: both minimisations run on to the same side
                why = (
                    f"Both sides of this saddle point ({freq:.0f}i cm⁻¹) end in the same structure "
                    "by the bonds you picked"
                    + (
                        " (no picked bond changed): a conformational change, not the reaction's TS."
                        if unchanged
                        else ": a soft conformational mode, not the reaction's TS."
                    )
                )
                if _retry_ts(ts, why + " Trying the next candidate point of the scan."):
                    return
                ts.options = {**(ts.options or {}), "role": "ts"}
                ts.results = {
                    **(ts.results or {}),
                    "finder_note": why + " No more candidates: the reaction may have no barrier "
                    "at this level (it runs downhill from the complex).",
                }
                ts.save(update_fields=["options", "results"])
                # both minima are the same complex: no product, and no profile through a TS
                # that is not one
                return
        elif bonds:

            def stretch(j):
                return sum(_distance(j.result_xyz or j.input_xyz, b) for b in bonds)

            rc, pc = sorted(done, key=stretch, reverse=True)
        else:
            rc, pc = sorted(done, key=lambda j: j.energy_eh or 0, reverse=True)
        for j, sp in ((rc, "rc"), (pc, "pc")):
            j.options = {**(j.options or {}), "species": sp}
            j.save(update_fields=["options"])
    if check is not None and not check.get("inversion"):
        check["same_sides"] = same_sides(check)
    if scan_backed:
        ts.results = {
            **(ts.results or {}),
            "irc_rc": str(rc.id) if rc else None,
            "irc_pc": str(pc.id) if pc else None,
            **({"irc_check": check} if check else {}),
        }
        ts.save(update_fields=["results"])
        return  # the profile is built from the scan's ends once everything has finished
    reactants = (
        list(
            ComputeJob.objects.filter(
                options__finder=finder, options__role="reactant", status="done"
            )
        )
        if finder
        else []
    )
    species = []
    if reactants:
        species.append(
            {
                "id": "r",
                "label": " + ".join(j.title.split(": ")[-1] for j in reactants) or "reactants",
                "kind": "int",
                "terms": [{"job": str(j.id), "coef": 1} for j in reactants],
            }
        )
    inversion = bool((ts.options or {}).get("inversion"))
    if rc:
        species.append(
            {
                "id": "rc",
                "label": finder_ends.rc_label(rc, inversion),
                "kind": "int",
                "terms": [{"job": str(rc.id), "coef": 1}],
            }
        )
    species.append(
        {"id": "ts", "label": "TS", "kind": "ts", "terms": [{"job": str(ts.id), "coef": 1}]}
    )
    if pc:
        species.append(
            {
                "id": "pc",
                "label": "inverted pyramid"
                if inversion
                else ("intermediate" if check and check.get("pc_unchanged") else "product"),
                "kind": "int",
                "terms": [{"job": str(pc.id), "coef": 1}],
            }
        )
    mech = Mechanism.objects.create(
        user=ts.user, title=ts.title or "Reaction", data={"species": species, "cycle": False}
    )
    ts.results = {
        **(ts.results or {}),
        "profile_mechanism": str(mech.id),
        "irc_rc": str(rc.id) if rc else None,
        "irc_pc": str(pc.id) if pc else None,
        **({"irc_check": check} if check else {}),
    }
    ts.save(update_fields=["results"])
    if check and check.get("rc_changed") and o.get("on_bonded") == "auto":
        # the user chose not to be asked: re-optimise the complex with the bonds held apart
        start_keep_complex(ts, auto=True)


SOFT_MODE = 100.0  # cm⁻¹: below this a saddle whose two sides agree is a soft mode, not the TS


def _record_check(ts: ComputeJob, done: list[ComputeJob], bonds: list) -> None:
    """The IRC of an attempt set aside: which side is which, by the picked bonds (no retry, no
    profile of its own)."""
    rc = pc = None
    check = None
    ref = reference_geometry(ts)
    if len(done) == 2 and bonds and ref:
        a, b = done
        check = reactpath.classify_sides(
            ref, a.result_xyz or a.input_xyz, b.result_xyz or b.input_xyz, bonds
        )
        rc, pc = (a, b) if check["rc"] == "a" else (b, a)
        check["same_sides"] = same_sides(check)
    elif len(done) == 2:
        rc, pc = sorted(done, key=lambda j: j.energy_eh or 0, reverse=True)
    ts.results = {
        **(ts.results or {}),
        "irc_rc": str(rc.id) if rc else None,
        "irc_pc": str(pc.id) if pc else None,
        **({"irc_check": check} if check else {}),
    }
    ts.save(update_fields=["results"])


# --- several TS attempts: the one the profile uses --------------------------------------------


def ts_attempts(jobs: list[ComputeJob]) -> list[ComputeJob]:
    """Every finished TS optimisation of a search with exactly one imaginary mode: the TS, the
    attempts set aside and the spares, in the order they ran."""
    return [
        j
        for j in jobs
        if j.kind == "xtb_ts"
        and j.status == "done"
        and (j.options or {}).get("role") in ("ts", "ts_rejected", "ts_spare")
        and (j.results or {}).get("imaginary") == 1
    ]


def chosen_ts(jobs: list[ComputeJob]) -> ComputeJob | None:
    """The TS the profile uses: the user's choice; else the accepted TS; else, when every
    attempt was set aside, the best of those with one imaginary mode (the one that moves the
    picked bonds most), used with a warning. None when no attempt has one imaginary mode."""
    attempts = ts_attempts(jobs)
    picked = next((j for j in attempts if (j.options or {}).get("chosen_ts")), None)
    if picked is not None:
        return picked
    accepted = finder_ends.accepted_ts(jobs)
    if accepted is not None:
        return accepted
    usable = [j for j in attempts if not (j.results or {}).get("above_scan_kcal")]
    if not usable:
        return None
    return max(
        usable,
        key=lambda j: (
            float((j.results or {}).get("mode_on_bond") or 0),
            abs(((j.results or {}).get("imaginary_freqs") or [0])[0]),
        ),
    )


def ts_warning(ts: ComputeJob | None, jobs: list[ComputeJob]) -> str:
    """What to keep in mind about the TS used: a soft mode, or an attempt the search set aside."""
    if ts is None:
        return ""
    r = ts.results or {}
    freq = abs((r.get("imaginary_freqs") or [0])[0])
    if freq and freq < SOFT_MODE:
        return (
            f"Only a soft imaginary mode was found ({freq:.0f}i cm⁻¹). This may be a low-barrier "
            "TS or a conformational saddle point: use it with care."
        )
    accepted = finder_ends.accepted_ts(jobs)
    if accepted is None or accepted.id != ts.id:
        why = r.get("set_aside") or r.get("finder_note") or ""
        why = why.split(" Trying")[0].split(" Retrying")[0].split(" No more")[0]
        return (
            "The search set this attempt aside"
            + (f" ({why.rstrip('.')})" if why else "")
            + ": its energy is used, but check its imaginary mode before trusting it."
        )
    return ""


def choose_ts(job: ComputeJob) -> None:
    """The user's pick among the TS attempts of a search: the profile follows, and the IRC
    check runs for it if it has none yet."""
    finder = (job.options or {}).get("finder")
    for j in ComputeJob.objects.filter(options__finder=finder, user=job.user, kind="xtb_ts"):
        want = j.id == job.id
        if bool((j.options or {}).get("chosen_ts")) != want:
            o = {k: v for k, v in (j.options or {}).items() if k != "chosen_ts"}
            j.options = {**o, "chosen_ts": True} if want else o
            j.save(update_fields=["options"])
    job.refresh_from_db()
    if not (job.results or {}).get("irc_check") and not (job.results or {}).get("irc_rc"):
        start_irc(job)
        job.refresh_from_db()
    apply_choice(job)


def apply_choice(ts: ComputeJob) -> None:
    """Put the chosen TS in the search's profile (and, for a search with no scan behind it, the
    two minima its IRC reached)."""
    o = ts.options or {}
    finder = o.get("finder")
    if not finder:
        return
    if finder_ends.build_profile(finder, ts.user) is not None:
        return
    jobs = list(ComputeJob.objects.filter(options__finder=finder, user=ts.user))
    holder = next((j for j in jobs if (j.results or {}).get("profile_mechanism")), None)
    mech = (
        Mechanism.objects.filter(id=holder.results["profile_mechanism"]).first() if holder else None
    )
    if mech is None:
        return
    r = ts.results or {}
    data = dict(mech.data or {})
    for sp in data.get("species", []):
        if sp.get("id") == "ts":
            sp["terms"] = [{"job": str(ts.id), "coef": 1}]
        elif sp.get("id") in ("rc", "pc") and r.get(f"irc_{sp['id']}"):
            sp["terms"] = [{"job": r[f"irc_{sp['id']}"], "coef": 1}]
    mech.data = data
    mech.save(update_fields=["data", "updated_at"])


def same_sides(check: dict) -> bool:
    """Both sides of the TS made the same changes to the picked bonds."""
    a = [p["change"] for p in check.get("rc_pairs", [])]
    return bool(a) and a == [p["change"] for p in check.get("pc_pairs", [])]


def reference_geometry(ts: ComputeJob) -> str:
    """The structure the search started from (before any bond changed): the scan's start, or
    the reference given with a TS guess."""
    o = ts.options or {}
    if o.get("reference_xyz"):
        return o["reference_xyz"]
    if o.get("finder"):
        given = (
            ComputeJob.objects.filter(
                options__finder=o["finder"], options__reference_xyz__isnull=False
            )
            .order_by("created_at")
            .first()
        )
        if given and (given.options or {}).get("reference_xyz"):
            return given.options["reference_xyz"]
    if o.get("scan_id"):
        scan = ComputeJob.objects.filter(id=o["scan_id"]).first()
        if scan:
            return scan.input_xyz
    finder = o.get("finder")
    if finder:
        first = (
            ComputeJob.objects.filter(options__finder=finder, options__role="scan")
            .order_by("created_at")
            .first()
        )
        if first:
            return first.input_xyz
    return ""


# --- keeping a reaction complex a complex -------------------------------------------------

HOLD_MARGIN = 0.5  # Å beyond the TS for a forming bond that closed on the complex side


def hold_constraints(ts: ComputeJob, rc: ComputeJob) -> list[dict]:
    """Distances that keep the complex from bonding: each picked bond that the complex formed
    is held HOLD_MARGIN Å longer than in the TS (at least past bonding distance); each picked
    bond it broke is held at its length in the starting structure."""
    check = (ts.results or {}).get("irc_check") or {}
    ref = reference_geometry(ts)
    sym_t, pos_t = reactpath.parse_xyz(ts.result_xyz or ts.input_xyz)
    sym_r, pos_r = reactpath.parse_xyz(ref) if ref else (sym_t, pos_t)
    out = []
    for p in check.get("rc_changed", []):
        a, b = p["atoms"]
        if p["change"] == "formed":
            bond_len = reactpath.RADII.get(sym_t[a], 0.8) + reactpath.RADII.get(sym_t[b], 0.8)
            value = max(math.dist(pos_t[a], pos_t[b]) + HOLD_MARGIN, 1.4 * bond_len)
        else:
            value = math.dist(pos_r[a], pos_r[b])
        out.append({"atoms": [a, b], "value": round(value, 3)})
    return out


def start_keep_complex(ts: ComputeJob, auto: bool = False) -> ComputeJob | None:
    """Re-optimise the reaction complex with the bonds it wrongly formed held apart: first held
    (xtb_opt with constraints), then released; if it bonds again, the held structure is kept."""
    r = ts.results or {}
    rc = ComputeJob.objects.filter(id=r.get("irc_rc")).first()
    cons = hold_constraints(ts, rc) if rc else []
    if not rc or not cons:
        return None
    # saved first: in inline mode (tests, benchmarks) the whole chain runs inside _chain
    ts.results = {**r, "rc_fix": {"status": "running", "constraints": cons, "auto": auto}}
    ts.save(update_fields=["results"])
    # held from the structure the search started from: the bonds are near their held lengths
    # there already, so the optimiser need not pull a bonded product apart (which can derail
    # the SCF); the collapsed complex only if there is no such structure
    ref = reference_geometry(ts)
    start = (
        ref
        if ref
        and len(reactpath.parse_xyz(ref)[0])
        == len(reactpath.parse_xyz(rc.result_xyz or rc.input_xyz)[0])
        else ""
    )
    _wf, jobs = _chain(
        ts.user,
        [
            {
                "kind": "xtb_opt",
                "xyz": start or rc.result_xyz or rc.input_xyz,
                "options": {
                    "role": "rc_hold",
                    "fix_of": str(ts.id),
                    "independent": True,
                    "constraints": cons,
                    "level": "normal",
                    "bonds": (ts.options or {}).get("bonds") or [],
                },
            }
        ],
        ts.title,
        _base(ts.options or {}),
    )
    return jobs[0]


def _rc_still_bonded(ts: ComputeJob, xyz: str) -> list[dict]:
    ref = reference_geometry(ts)
    bonds = (ts.options or {}).get("bonds") or []
    if not ref or not bonds:
        return []
    return [p for p in reactpath.pair_states(ref, xyz, bonds) if p["change"]]


def after_keep_complex(job: ComputeJob) -> None:
    o = job.options or {}
    ts = ComputeJob.objects.filter(id=o.get("fix_of")).first()
    if ts is None:
        return
    role = o.get("role")
    base = _base(o)
    fix = dict((ts.results or {}).get("rc_fix") or {})
    if job.status != "done":
        fix.update(status="failed", note=f"The re-optimisation failed: {job.error}")
        ts.results = {**(ts.results or {}), "rc_fix": fix}
        ts.save(update_fields=["results"])
        return
    geom = job.result_xyz or job.input_xyz
    if role == "rc_hold":
        # released: a free optimisation + frequencies from the held structure
        _chain(
            job.user,
            [{"kind": "xtb_hess", "xyz": geom, "options": {**_fix_opts(o), "role": "rc_free"}}],
            job.title,
            base,
        )
    elif role == "rc_free":
        if _rc_still_bonded(ts, geom):
            # no complex minimum at this level: keep the held structure (frequencies with the
            # distances still held)
            held = ComputeJob.objects.filter(
                options__fix_of=str(ts.id), options__role="rc_hold"
            ).first()
            _chain(
                job.user,
                [
                    {
                        "kind": "xtb_hess",
                        "xyz": held.result_xyz if held else job.input_xyz,
                        "options": {
                            **_fix_opts(o),
                            "role": "rc_held",
                            "constraints": held.options.get("constraints") if held else [],
                            "verify": False,
                        },
                    }
                ],
                job.title,
                base,
            )
        else:
            _adopt_complex(ts, job, "Re-optimised as a complex: it stays unbonded without help.")
    elif role == "rc_held":
        cons = o.get("constraints") or []
        held = ", ".join(
            f"{c['atoms'][0] + 1}···{c['atoms'][1] + 1} at {c['value']:.2f} Å" for c in cons
        )
        _adopt_complex(
            ts,
            job,
            "No complex minimum at this level: released, it bonds again. Kept with "
            f"{held} held (its frequencies include the held distances).",
        )


def _fix_opts(o: dict) -> dict:
    return {
        "fix_of": o.get("fix_of"),
        "independent": True,
        "level": "tight",
        "bonds": o.get("bonds") or [],
    }


def _adopt_complex(ts: ComputeJob, job: ComputeJob, note: str) -> None:
    """Use this structure as the reaction complex of the search (profile included)."""
    r = dict(ts.results or {})
    old = ComputeJob.objects.filter(id=r.get("irc_rc")).first()
    if old:
        old.options = {**(old.options or {}), "species": "rc_replaced"}
        old.save(update_fields=["options"])
    job.options = {**(job.options or {}), "species": "rc"}
    job.save(update_fields=["options"])
    if (
        job.energy_eh is not None
        and ts.energy_eh is not None
        and job.options.get("constraints")
        and job.energy_eh > ts.energy_eh
    ):
        note += (
            " The held complex lies above the TS: at this level the reaction has no barrier "
            "from the complex (it runs downhill once the partners meet)."
        )
    check = dict(r.get("irc_check") or {})
    check["rc_changed_before"] = check.get("rc_changed", [])
    check["rc_changed"] = []
    r.update(
        irc_rc=str(job.id),
        irc_check=check,
        rc_fix={**(r.get("rc_fix") or {}), "status": "done", "note": note, "job": str(job.id)},
    )
    ts.results = r
    ts.save(update_fields=["results"])
    mech = Mechanism.objects.filter(id=r.get("profile_mechanism")).first()
    if mech:
        data = dict(mech.data or {})
        for sp in data.get("species", []):
            if sp.get("id") == "rc":
                sp["terms"] = [{"job": str(job.id), "coef": 1}]
                sp["label"] = finder_ends.rc_label(job)
        mech.data = data
        mech.save(update_fields=["data"])


def on_finished(job: ComputeJob) -> None:
    """Called after every job: moves a TS-finder run to its next stage."""
    o = job.options or {}
    if not o.get("finder"):
        return
    if job.kind == "xtb_scan" and o.get("auto_ts"):
        after_scan(job)
    elif job.kind == "xtb_ts" and o.get("auto_irc"):
        after_ts(job)
    elif job.kind == "xtb_confs" and o.get("role") == "planar_confs":
        after_planar(job)
    elif job.kind == "xtb_hess" and o.get("irc_of"):
        after_irc(job)
    elif o.get("fix_of"):
        after_keep_complex(job)
    elif job.kind == "xtb_hess" and o.get("product_of"):
        after_product(job)
    elif job.kind == "xtb_hess" and o.get("end_of") is not None:
        finder_ends.after_end(job)
    elif job.kind == "gxtb_st" and o.get("rescore_of"):
        finder_rescore.after_rescore(job)
    # the profile, once nothing of the search runs any more
    finder_ends.build_profile(o["finder"], job.user)


def after_product(job: ComputeJob) -> None:
    """The product of a barrierless scan: say so if the picked bond did not survive."""
    if job.status != "done" or not job.result_xyz:
        return
    pairs = [p for p in (job.options or {}).get("bonds") or [] if len(p) == 2]
    syms, _ = _parse(job.result_xyz)
    broken = [
        p for p in pairs if _distance(job.result_xyz, p) > 1.3 * bond_length(syms[p[0]], syms[p[1]])
    ]
    if broken:
        job.results = {
            **(job.results or {}),
            "finder_note": "Optimised freely, the end of the scan comes apart again: the picked "
            "bond does not hold on its own at this charge and multiplicity. For two radicals "
            "coupling, the product is a singlet (multiplicity 1).",
        }
        job.save(update_fields=["results"])


COVALENT = {"H": 0.31, "B": 0.84, "C": 0.76, "N": 0.71, "O": 0.66, "F": 0.57, "Si": 1.11,
            "P": 1.07, "S": 1.05, "Cl": 1.02, "Br": 1.20, "I": 1.39}  # fmt: skip


def bond_length(a: str, b: str) -> float:
    return COVALENT.get(a, 1.2) + COVALENT.get(b, 1.2)


def original_request(jobs: list) -> dict | None:
    """The finder's settings, rebuilt from its first scan (or TS guess) and its reactants, in
    the shape POST /api/chem/ts-finder/ takes, so a finished search can be edited and re-run."""
    first = [j for j in jobs if not (j.options or {}).get("rescue")]
    scan = next((j for j in first if (j.options or {}).get("role") == "scan"), None)
    guess = next(
        (
            j
            for j in first
            if j.kind == "xtb_ts" and (j.options or {}).get("role") in ("ts", "ts_rejected")
        ),
        None,
    )
    head = scan or guess
    if head is None:
        return None
    o = head.options or {}
    req: dict = {
        "title": o.get("reaction_title") or "Reaction",
        "complex_xyz": head.input_xyz,
        "charge": int(o.get("charge", 0)),
        "multiplicity": int(o.get("multiplicity", 1)),
        "solvent": o.get("solvent") or "",
        "method": o.get("method") or "gfn2",
        "state": o.get("state") or "",
        "bonds": o.get("bonds") or [],
        "depth": o.get("depth") or "thorough",
        "on_bonded": o.get("on_bonded") or "ask",
        "follow_atoms": o.get("follow_atoms") or [],
        "hold_bonds": [h["atoms"] for h in o.get("hold_bonds") or []],
        "keep_bonds": [h["atoms"] for h in o.get("keep_bonds") or []],
        "etemp": o.get("etemp") or None,
        "reactants": [
            {
                "xyz": j.input_xyz,
                "charge": int((j.options or {}).get("charge", 0)),
                "multiplicity": int((j.options or {}).get("multiplicity", 1)),
                "label": j.title.split(": ")[-1],
                "smiles": j.smiles,
                "status": j.status,
            }
            for j in first
            if (j.options or {}).get("role") == "reactant"
        ],
    }
    if scan is None:
        coord = [int(x) for x in o.get("ts_coordinate") or []]
        if o.get("rotation") and len(coord) == 4:
            # a rotational TS guess (a rotation's scan point or TS): edited as a rotation, with
            # the step and direction of the scan it came from
            par = next(
                (
                    j
                    for _f, pool in finder_ends.ancestors(o.get("finder") or "", head.user, jobs)
                    for j in pool
                    if (j.options or {}).get("role") == "scan"
                ),
                None,
            )
            po = (par.options or {}) if par else {}
            req.update(
                approach="dihedral",
                atoms=coord,
                pairs=[],
                steps=int(po.get("scan_steps", 37)),
                direction=po.get("direction") or "forward",
                grid=None,
            )
            return req
        if o.get("inversion") and len(coord) == 4:
            # a pyramid's TS guess (a scan point of an inversion): edited as an inversion
            req.update(approach="inversion", atoms=coord, pairs=[], steps=20, grid=None)
            return req
        req.update(approach="direct", atoms=o.get("ts_coordinate") or [])
        return req
    atoms = [int(x) for x in o.get("atoms") or []]
    pairs = o.get("pairs") or []
    if o.get("inversion") or o.get("scan_type") == "inversion":
        approach = "inversion"
    elif len(atoms) == 4:
        approach = "dihedral"
    elif len(pairs) > 1 or o.get("atoms2"):
        approach = "concerted"
    else:
        approach = "bond"
    if approach == "concerted" and not pairs:
        pairs = [
            {"atoms": atoms, "start": o.get("scan_start"), "end": o.get("scan_end")},
            {
                "atoms": o.get("atoms2"),
                "start": o.get("scan_start2", o.get("scan_start")),
                "end": o.get("scan_end2", o.get("scan_end")),
            },
        ]
    req.update(
        approach=approach,
        atoms=atoms,
        pairs=pairs if approach == "concerted" else [],
        **({} if approach == "inversion" else {"scan_start": o.get("scan_start")}),
        **({} if approach == "inversion" else {"scan_end": o.get("scan_end")}),
        steps=int(o.get("scan_steps", 20)),
        grid=o.get("grid") or None,
        **({"direction": o.get("direction") or "forward"} if approach == "dihedral" else {}),
    )
    return req


def clone_reactants(old_finder: str, new_options: dict, user) -> list:
    """Copies of a finder's finished reactant calculations for a re-run (nothing recomputed)."""
    import uuid

    out = []
    for j in ComputeJob.objects.filter(
        options__finder=old_finder, options__role="reactant", status="done", user=user
    ):
        j.pk = None
        j.id = uuid.uuid4()
        j.calc_no, j.code = None, ""  # numbered with the new search
        j.workflow = uuid.uuid4()
        j.parent = None
        j.step = 0
        j.options = {
            **(j.options or {}),
            "finder": new_options["finder"],
            "reaction": new_options["reaction"],
            "reaction_title": new_options["reaction_title"],
            "reused_from": old_finder,
        }
        j.save(force_insert=True)
        out.append(j)
    return out


def _inversion_caution(jobs: list) -> str:
    """For a pyramid's inversion at the xtb level: a word on how far to trust the barrier."""
    for j in jobs:
        o = j.options or {}
        if o.get("inversion") and len(o.get("ts_coordinate") or o.get("atoms") or []) == 4:
            atoms = [int(a) for a in (o.get("ts_coordinate") or o.get("atoms"))]
            return finder_inversion.level_caution(j.input_xyz, atoms, o.get("method"))
    return ""


def status(finder: str, user) -> dict:
    jobs = list(ComputeJob.objects.filter(options__finder=finder, user=user).order_by("created_at"))
    by_role: dict[str, list] = {}
    for j in jobs:
        by_role.setdefault((j.options or {}).get("role") or j.kind, []).append(j)

    def brief(j):
        r = j.results or {}
        return {
            "id": str(j.id),
            "kind": j.kind,
            "status": j.status,
            "error": j.error,
            "imaginary": r.get("imaginary"),
            "imaginary_freqs": r.get("imaginary_freqs", []),
            "verified": r.get("verified"),
            "note": r.get("finder_note") or r.get("verify_note", ""),
            "energy_eh": j.energy_eh,
        }

    # the TS shown and used: the user's pick among the attempts, the accepted one, or the best
    # attempt set aside; else the last attempt (to show what went wrong)
    chosen = chosen_ts(jobs)
    ts = chosen or (by_role.get("ts") or [None])[-1]
    holder = next((j for j in reversed(jobs) if (j.results or {}).get("profile_mechanism")), None)
    mech = holder.results["profile_mechanism"] if holder else None
    stages = {k: [brief(j) for j in v] for k, v in by_role.items()}
    geoms: dict = {}
    if ts and ts.status == "done":
        geoms["ts"] = ts.result_xyz or ts.input_xyz
    irc_ids = {k: (ts.results or {}).get(f"irc_{k}") if ts else None for k in ("rc", "pc")}
    irc_jobs = {k: next((x for x in jobs if str(x.id) == v), None) for k, v in irc_ids.items()}
    # a re-run from a scan point has no scan of its own: the search it came from has (or that
    # search's own source, for a re-run of a re-run); a rotation's backward sweep too
    if not by_role.get("scan"):
        for _parent, pool in finder_ends.ancestors(finder, user, jobs):
            borrowed = [
                j for j in pool if (j.options or {}).get("role") == "scan" and j.status == "done"
            ]
            if borrowed:
                for role in ("scan", "scan_back"):
                    got = [
                        j
                        for j in pool
                        if (j.options or {}).get("role") == role and j.status == "done"
                    ]
                    if got:
                        by_role[role] = got
                        stages[role] = [brief(j) for j in got]
                break
    scan = next((j for j in reversed(by_role.get("scan", [])) if j.ensemble), None)
    done = not any(j.status not in ("done", "failed") for j in jobs)
    rotation = None
    if scan and finder_rotation.is_rotation(scan.options or {}):
        back = (by_role.get("scan_back") or [None])[-1]
        rotation = finder_rotation.summary(scan, back, ts)
    # the complex and the product: the scan's two ends, optimised
    e = finder_ends.ends(finder, user, jobs)
    scan_backed = bool(e["rc"] or e["pc"])
    rc_from = pc_from = None
    ends_info: dict = {}
    irc = None
    codes: dict = {"ts": ts.full_code if ts else ""}
    if scan_backed:
        ends_jobs = [x for x in (e["rc"], e["rc_held"], e["pc"], *e["frags"]) if x]
        stages["ends"] = [brief(x) for x in ends_jobs]
        rc_job = finder_ends.complex_job(e)
        pc_job = e["pc"] if e["pc"] and e["pc"].status == "done" else None
        codes.update(rc=rc_job.full_code if rc_job else "", pc=pc_job.full_code if pc_job else "")
        if rc_job:
            geoms["rc"] = rc_job.result_xyz or rc_job.input_xyz
            ro = rc_job.options or {}
            rc_from = (
                "held"
                if ro.get("role") == "rc_held"
                else "reused"
                if ro.get("reused_start")
                else "opt"
            )
        if pc_job:
            geoms["pc"] = pc_job.result_xyz or pc_job.input_xyz
            pc_from = "held" if (pc_job.options or {}).get("constraints") else "opt"
        frags = [x for x in e["frags"] if x.status == "done" and x.result_xyz]
        if frags:
            geoms["products"] = [x.result_xyz for x in frags]
        ends_info = {
            "rc_job": str(e["rc"].id) if e["rc"] else None,
            "pc_job": str(e["pc"].id) if e["pc"] else None,
            "rc_note": " ".join(
                x
                for x in (
                    (e["rc"].results or {}).get("finder_note", "") if e["rc"] else "",
                    ((rc_job.results or {}).get("stereo_note", "") if rc_job else ""),
                )
                if x
            ),
            "pc_note": ((e["pc"].results or {}).get("finder_note", "") if e["pc"] else ""),
            "rc_edited": bool(e["rc"] and (e["rc"].options or {}).get("edited")),
            "pc_edited": bool(e["pc"] and (e["pc"].options or {}).get("edited")),
            "running": any(x.status not in ("done", "failed") for x in ends_jobs),
            "from": e["from"],
        }
        irc = finder_ends.irc_check(ts, e) if ts else None
        if irc and not irc["agrees"]:
            for k, j in irc_jobs.items():
                if j and j.status == "done":
                    geoms[f"irc_{k}"] = j.result_xyz or j.input_xyz
    elif rotation is None:
        # older searches and TS guesses with no scan: the IRC gives the two minima
        for k, j in irc_jobs.items():
            if j and j.status == "done":
                geoms[k] = j.result_xyz or j.input_xyz
                if k == "rc":
                    rc_from = "irc"
                else:
                    pc_from = "irc"
        prod = (by_role.get("product") or [None])[-1]
        if "pc" not in geoms and prod and prod.status == "done" and prod.result_xyz:
            geoms["pc"], pc_from = prod.result_xyz, "opt"
        if "rc" not in geoms and scan:
            geoms["rc"], rc_from = scan.ensemble[0]["xyz"], "scan"
        if "pc" not in geoms and scan and done and not mech:
            sr = scan.results or {}
            k = sr.get("product_index", sr.get("min_index"))
            if isinstance(k, int) and 0 < k < len(scan.ensemble):
                geoms["pc"], pc_from = scan.ensemble[k]["xyz"], "scan"
    mecp_job, s0_job = finder_ends.mecp_jobs(jobs)
    mecp = None
    if mecp_job is not None:
        m = (mecp_job.results or {}).get("mecp") or {}
        mecp = {
            "job": str(mecp_job.id),
            "code": mecp_job.full_code,
            "status": mecp_job.status,
            "error": mecp_job.error,
            "from": (mecp_job.options or {}).get("mecp_from") or "start",
            "e_s0": m.get("e_s0"),
            "e_t1": m.get("e_t1"),
            "gap_kcal": m.get("gap_kcal"),
            "converged": m.get("converged"),
            "iterations": m.get("iterations"),
            "etemp": m.get("etemp") or (mecp_job.options or {}).get("etemp"),
            "xyz": mecp_job.result_xyz if mecp_job.status == "done" else "",
            "s0": {
                "job": str(s0_job.id),
                "code": s0_job.full_code,
                "status": s0_job.status,
                "energy_eh": s0_job.energy_eh,
                "xyz": s0_job.result_xyz if s0_job.status == "done" else "",
                "smiles": _smiles_of(
                    s0_job.result_xyz, int((s0_job.options or {}).get("charge", 0))
                )
                if s0_job.status == "done"
                else "",
            }
            if s0_job
            else None,
        }
    ts_r = (ts.results or {}) if ts else {}
    ts_ok = (
        bool(ts)
        and ts_r.get("imaginary") == 1
        and (not ts_r.get("finder_note") or (chosen is not None and ts.id == chosen.id))
    )
    attempts = ts_attempts(jobs)
    return {
        "stages": stages,
        "mechanism": mech,
        "geometries": geoms,
        # the structures' codes ("3-TS1", "3-complex1", "3-product1"), shown before their names
        "codes": codes,
        "complete": bool(mech)
        or (done and (scan_backed or rotation is not None))
        or (
            not any(j.status not in ("done", "failed") for j in jobs)
            and (
                any(j.status == "failed" for j in jobs)
                or bool(ts and (ts.results or {}).get("finder_note"))
                or any((j.results or {}).get("finder_note") for j in jobs if j.kind == "xtb_scan")
            )
        ),
        "rescue": {
            "attempts": sum(1 for j in jobs if (j.options or {}).get("rescue")),
            "seconds": round(rescue_seconds(finder)),
            "budget": RESCUE_BUDGET,
        },
        "mecp": mecp,
        # a crossing search on its own (no scan, no TS): T1 minimum → MECP → S0
        "mecp_only": mecp is not None and not by_role.get("scan") and not by_role.get("ts"),
        "ts_id": str(ts.id) if ts else None,
        "ts_ok": ts_ok,
        # what to keep in mind about the TS used (a soft mode, an attempt set aside)
        "ts_warning": ts_warning(ts, jobs) if ts_ok else "",
        # every attempt with one imaginary mode, to choose from when there are several
        "ts_attempts": [
            {
                "id": str(j.id),
                "code": j.full_code,
                "freq": abs(((j.results or {}).get("imaginary_freqs") or [0])[0]),
                "energy_eh": j.energy_eh,
                "mode_on_bond": (j.results or {}).get("mode_on_bond"),
                "note": (j.results or {}).get("set_aside")
                or (j.results or {}).get("finder_note")
                or "",
                "chosen": bool(ts) and j.id == ts.id,
                "irc": "done"
                if (j.results or {}).get("irc_rc") or (j.results or {}).get("irc_check")
                else "running"
                if any(
                    (x.options or {}).get("irc_of") == str(j.id)
                    and x.status not in ("done", "failed")
                    for x in jobs
                )
                else "",
                "irc_agrees": _irc_agrees(j),
            }
            for j in attempts
        ],
        "rc_from": rc_from,
        # one molecule: the reaction starts from the molecule itself (no complex of partners)
        "one_molecule": finder_ends.one_molecule(
            geoms.get("rc") or (original_request(jobs) or {}).get("complex_xyz") or ""
        ),
        "pc_from": pc_from,
        "ends": ends_info or None,
        "irc": irc,
        "rotation": rotation,
        "caution": _inversion_caution(jobs),
        "request": original_request(jobs),
        # stopped by the user: nothing runs any more, and at least one calculation was stopped
        "stopped": any(j.error == compute.STOPPED for j in jobs)
        and not any(j.status in ("queued", "waiting", "running") for j in jobs),
        "check": _check_summary(ts),
        "rc_fix": (ts.results or {}).get("rc_fix") if ts else None,
        "next_step": _next_step(
            ts,
            jobs,
            e["pc"] if scan_backed and e["pc"] and e["pc"].status == "done" else None,
            e["rc"].input_xyz if scan_backed and e["rc"] else "",
        ),
    }


def _smiles_of(xyz: str | None, charge: int = 0) -> str:
    """What a structure is, as SMILES (connectivity from the geometry): '' when it cannot be
    told."""
    if not xyz:
        return ""
    try:
        from rdkit import Chem
        from rdkit.Chem import rdDetermineBonds

        m = Chem.MolFromXYZBlock(xyz)
        rdDetermineBonds.DetermineBonds(m, charge=charge)
        return Chem.MolToSmiles(Chem.RemoveHs(m))
    except Exception:  # noqa: BLE001 - unusual bonding: no name
        return ""


def _irc_agrees(ts) -> bool | None:
    """Did the IRC of this attempt change the picked bonds one way and not the other?"""
    c = (ts.results or {}).get("irc_check")
    if not c or c.get("inversion"):
        return None
    return not same_sides(c) and not c.get("rc_changed")


def _check_summary(ts) -> dict | None:
    """What the bond check found on the two sides of the TS, for the page."""
    c = (ts.results or {}).get("irc_check") if ts else None
    if not c:
        return None
    return {
        "rc_bonded": c.get("rc_changed", []),
        "rc_bonded_before": c.get("rc_changed_before", []),
        "intermediate": c.get("pc_unchanged", []),
        "extra_rc": c.get("extra_rc", []),
        "extra_pc": c.get("extra_pc", []),
        "pc_fragments": c.get("pc_fragments"),
    }


def _next_step(ts, jobs, product=None, start: str = "") -> dict | None:
    """A new search can start from the product side (an intermediate when picked bonds are
    still to change): its geometry, the bonds left, and whether it is one molecule or more."""
    r = (ts.results or {}) if ts else {}
    pc = product or next(
        (j for j in jobs if str(j.id) == r.get("irc_pc") and j.status == "done"), None
    )
    if pc is None:
        return None
    c = r.get("irc_check") or {}
    o = pc.options or {}
    bonds = [q for q in o.get("bonds") or [] if len(q) == 2]
    geom = pc.result_xyz or pc.input_xyz
    sym, pos = reactpath.parse_xyz(geom)
    changed = [q["atoms"] for q in c.get("pc_pairs", []) if q.get("change")]
    if product is not None and bonds and start:
        # judged on the product itself against the start of the scan
        states = reactpath.pair_states(start, geom, bonds)
        changed = [q["atoms"] for q in states if q["change"]]
        c = {
            "pc_unchanged": [q for q in states if not q["change"]],
            "pc_fragments": len(reactpath.fragments(sym, pos)),
        }
    mult = int(o.get("multiplicity", 1))
    fragments = c.get("pc_fragments") or 1
    # a triplet biradical (two radical centres in one molecule): the bond between them can only
    # close on the singlet surface, after intersystem crossing (an S0/T1 crossing on the way)
    centres = reactpath.radical_centres(sym, pos) if mult == 3 and fragments == 1 else []
    isc = len(centres) >= 2
    return {
        "job": str(pc.id),
        "intermediate": bool(c.get("pc_unchanged")),
        "pairs": [p["atoms"] for p in c.get("pc_unchanged", [])],
        "fragments": fragments,
        "charge": int(o.get("charge", 0)),
        "multiplicity": 1 if isc else mult,
        # the bonds this search (and the steps before it) made or broke: the next search keeps
        # them (held when a free optimisation would undo them)
        "keep": _merge_pairs([h["atoms"] for h in o.get("keep_bonds") or []], changed),
        **(
            {
                "isc": True,
                "from_multiplicity": mult,
                "radical_centres": centres,
                "etemp": ISC_ETEMP,
            }
            if isc
            else {}
        ),
    }


ISC_ETEMP = 1000  # K: Fermi smearing for a singlet biradical after the crossing


def _merge_pairs(*groups) -> list[list[int]]:
    out: list[list[int]] = []
    for g in groups:
        for p in g:
            if sorted(p) not in [sorted(q) for q in out]:
                out.append([int(p[0]), int(p[1])])
    return out
