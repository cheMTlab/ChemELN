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
"""

from __future__ import annotations

import math

from . import compute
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


def nudge_bonds(xyz: str, bonds: list[list[int]], delta: float) -> str:
    """Shorten (delta < 0) or lengthen each forming/breaking bond by moving its two atoms
    apart or together symmetrically: a guess a little further along the reaction."""
    sym, pos = _parse(xyz)
    for a, b in bonds:
        v = [pos[b][k] - pos[a][k] for k in range(3)]
        n = math.sqrt(sum(c * c for c in v)) or 1.0
        for k in range(3):
            pos[a][k] -= v[k] / n * delta / 2
            pos[b][k] += v[k] / n * delta / 2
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
                "forming bonds shortened by 0.1 Å (a later TS)",
                nudge_bonds(best_xyz, bonds, -0.1),
                {"ts_max_iter": 150},
            )
        )
        out.append(
            (
                "forming bonds lengthened by 0.1 Å (an earlier TS)",
                nudge_bonds(best_xyz, bonds, 0.1),
                {"ts_max_iter": 150},
            )
        )
    if scan and scan.ensemble and len(scan.ensemble) > 2:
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
    if not finder:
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
    if scan and scan.status == "done" and scan.ensemble:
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
        **extra,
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
    n = len(scan.ensemble)
    r = scan.results or {}
    default = max(range(n), key=lambda k: scan.ensemble[k]["energy_eh"])
    cands = r.get("ts_candidates") or [int(r.get("ts_index", default))]
    cands = [min(max(int(c), 1), n - 2) if n > 2 else int(c) for c in cands]
    _kind, atoms = compute.scan_atoms(o)
    opts = {
        "role": "ts",
        "auto_irc": True,
        "ts_coordinate": atoms,
        "frame": cands[0],
        "independent": True,
        "bonds": o.get("bonds", []),
        "scan_id": str(scan.id),
        "candidates": cands,
        "attempt": 0,
    }
    _start_ts(scan.user, scan.title, _base(o), scan.ensemble[cands[0]]["xyz"], opts)
    scan.options = {**o, "_ts_started": True}
    scan.save(update_fields=["options"])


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
    nxt = cands[attempt]
    opts = {
        **{k: v for k, v in o.items() if not k.startswith("_")},
        "role": "ts",
        "frame": nxt,
        "attempt": attempt,
    }
    _start_ts(ts.user, ts.title, _base(o), scan.ensemble[nxt]["xyz"], opts)
    return True


def after_ts(ts: ComputeJob) -> None:
    o = ts.options or {}
    r = ts.results or {}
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
        if share < 0.15:
            why = (
                f"The imaginary mode ({abs(mode['freq']):.0f}i cm⁻¹) barely moves the forming "
                "bond: a conformational saddle point, not the reaction's TS."
            )
            if _retry_ts(ts, why + " Trying the next candidate point of the scan."):
                return
            ts.options = {**(ts.options or {}), "role": "ts"}
            ts.results = {**(ts.results or {}), "finder_note": why + " No more candidates."}
            ts.save(update_fields=["options", "results"])
            return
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
    ts.options = {**(ts.options or {}), "_irc_started": True}
    ts.save(update_fields=["options"])


def after_irc(job: ComputeJob) -> None:
    o = job.options or {}
    ts_id = o.get("irc_of")
    if not ts_id:
        return
    sides = list(ComputeJob.objects.filter(options__irc_of=ts_id))
    if len(sides) < 2 or any(s.status not in ("done", "failed") for s in sides):
        return
    ts = ComputeJob.objects.filter(id=ts_id).first()
    if ts is None or (ts.results or {}).get("profile_mechanism"):
        return
    done = [s for s in sides if s.status == "done"]
    bonds = o.get("bonds") or []
    rc = pc = None
    if len(done) == 2:
        if bonds:
            # the reaction complex has the forming bond(s) still long
            def stretch(j):
                return sum(_distance(j.result_xyz or j.input_xyz, b) for b in bonds)

            rc, pc = sorted(done, key=stretch, reverse=True)
        else:
            rc, pc = sorted(done, key=lambda j: j.energy_eh or 0, reverse=True)
        for j, sp in ((rc, "rc"), (pc, "pc")):
            j.options = {**(j.options or {}), "species": sp}
            j.save(update_fields=["options"])
    finder = o.get("finder")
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
    if rc:
        species.append(
            {
                "id": "rc",
                "label": "reaction complex",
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
                "label": "product",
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
    }
    ts.save(update_fields=["results"])


def on_finished(job: ComputeJob) -> None:
    """Called after every job: moves a TS-finder run to its next stage."""
    o = job.options or {}
    if not o.get("finder"):
        return
    if job.kind == "xtb_scan" and o.get("auto_ts"):
        after_scan(job)
    elif job.kind == "xtb_ts" and o.get("auto_irc"):
        after_ts(job)
    elif job.kind == "xtb_hess" and o.get("irc_of"):
        after_irc(job)


def original_request(jobs: list) -> dict | None:
    """The finder's settings, rebuilt from its first scan (or TS guess) and its reactants, in
    the shape POST /api/chem/ts-finder/ takes, so a finished search can be edited and re-run."""
    first = [j for j in jobs if not (j.options or {}).get("rescue")]
    scan = next((j for j in first if (j.options or {}).get("role") == "scan"), None)
    guess = next(
        (j for j in first if (j.options or {}).get("role") == "ts" and j.kind == "xtb_ts"), None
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
        "bonds": o.get("bonds") or [],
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
        req.update(approach="direct", atoms=o.get("ts_coordinate") or [])
        return req
    atoms = [int(x) for x in o.get("atoms") or []]
    pairs = o.get("pairs") or []
    if len(atoms) == 4:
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
        scan_start=o.get("scan_start"),
        scan_end=o.get("scan_end"),
        steps=int(o.get("scan_steps", 20)),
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

    ts = (by_role.get("ts") or [None])[-1]
    mech = (ts.results or {}).get("profile_mechanism") if ts else None
    stages = {k: [brief(j) for j in v] for k, v in by_role.items()}
    rc_id = (ts.results or {}).get("irc_rc") if ts else None
    pc_id = (ts.results or {}).get("irc_pc") if ts else None
    geoms = {}
    for key, jid in (("ts", str(ts.id) if ts else None), ("rc", rc_id), ("pc", pc_id)):
        j = next((x for x in jobs if str(x.id) == jid), None)
        if j and j.status == "done":
            geoms[key] = j.result_xyz or j.input_xyz
    return {
        "stages": stages,
        "mechanism": mech,
        "geometries": geoms,
        "complete": bool(mech)
        or (
            not any(j.status not in ("done", "failed") for j in jobs)
            and (
                any(j.status == "failed" for j in jobs)
                or bool(ts and (ts.results or {}).get("finder_note"))
            )
        ),
        "rescue": {
            "attempts": sum(1 for j in jobs if (j.options or {}).get("rescue")),
            "seconds": round(rescue_seconds(finder)),
            "budget": RESCUE_BUDGET,
        },
        "ts_id": str(ts.id) if ts else None,
        "request": original_request(jobs),
    }
