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
"""

from __future__ import annotations

import math

from . import compute
from .models import ComputeJob, Mechanism

IRC_STEP = 0.6  # Å, largest atomic displacement along the imaginary mode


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


def _start_ts(user, title, base: dict, xyz: str, opts: dict) -> None:
    _chain(user, [{"kind": "xtb_ts", "xyz": xyz, "options": opts}], title, base)


def after_scan(scan: ComputeJob) -> None:
    o = scan.options or {}
    if scan.status != "done" or not scan.ensemble or o.get("_ts_started"):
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
        return False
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
    if ts.status != "done" or o.get("_irc_started"):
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
        or any(j.status == "failed" for j in jobs)
        or bool(ts and (ts.results or {}).get("finder_note")),
        "ts_id": str(ts.id) if ts else None,
    }
