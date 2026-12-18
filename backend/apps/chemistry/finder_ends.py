"""The two ends of a TS search's scan: the reaction complex and the product.

The scan is the backbone of a search. Its first point, optimised, is the reaction complex; its
last point (or the bond minimum, when the scan went on past the bond), optimised, is the
product complex, which is also split into its separate molecules, each optimised on its own
(the reactants already are). The energy profile runs reactants → complex → TS → product
complex → products from these structures. The IRC from the TS is only a check that it joins
the same two minima: its structures are shown only when it ends somewhere else.

A complex that bonds when optimised freely (a radical pair with no barrier) is optimised again
with the picked bonds held at their starting length, and marked as held. Either end can be
edited and optimised again by the user.
"""

from __future__ import annotations

import math

from rdkit import Chem

from . import reactpath
from .models import ComputeJob, Mechanism

END_ROLES = ("rc_opt", "rc_held", "pc_opt", "pc_held", "pc_frag")


def _chain(user, specs, title, base):
    from .finder import _chain as chain

    return chain(user, specs, title, base)


def _base(o: dict) -> dict:
    from .finder import _base as base

    return base(o)


def _geom(j: ComputeJob | None) -> str:
    return (j.result_xyz or j.input_xyz) if j else ""


def _formed(sym, pos, a: int, b: int) -> bool:
    return reactpath.bonded(sym, pos, a, b)


# --- starting the two ends ------------------------------------------------------------------


LEVEL_KEYS = ("method", "solvent", "charge", "multiplicity", "state")


def one_molecule(xyz: str) -> bool:
    """A single molecule (one connected piece): its reaction starts from the molecule itself,
    not from a complex of two partners."""
    try:
        sym, pos = reactpath.parse_xyz(xyz)
    except (ValueError, IndexError):
        return False
    return len(sym) > 0 and len(reactpath.fragments(sym, pos)) == 1


def rc_label(job: ComputeJob | None, inversion: bool = False) -> str:
    if inversion:
        return "pyramid"
    xyz = (job.result_xyz or job.input_xyz) if job else ""
    if xyz and one_molecule(xyz):
        return "starting structure"
    held = bool(job) and (job.options or {}).get("role") == "rc_held"
    return "reaction complex" + (" (held apart)" if held else "")


def _same_geometry(a: str, b: str, tol: float = 0.02) -> bool:
    try:
        sa, pa = reactpath.parse_xyz(a)
        sb, pb = reactpath.parse_xyz(b)
    except (ValueError, IndexError):
        return False
    return sa == sb and all(math.dist(p, q) < tol for p, q in zip(pa, pb, strict=True))


def reuse_start(
    job_id, xyz: str, base: dict, user, role: str = "rc_opt", extra: dict | None = None
) -> tuple[ComputeJob | None, str]:
    """The structure a search starts from, already optimised with frequencies at the same level
    (an earlier calculation): copied as the search's starting structure, not recomputed.
    Returns (the copy, "") or (None, why it cannot be reused)."""
    import uuid

    src = ComputeJob.objects.filter(id=job_id, user=user).first()
    if src is None or src.status != "done" or src.kind != "xtb_hess" or not src.result_xyz:
        return None, "not a finished optimisation with frequencies"
    if (src.results or {}).get("imaginary"):
        return None, "it has an imaginary frequency (not a minimum)"
    so = src.options or {}

    def norm(o, k):
        v = o.get(k)
        if k in ("charge",):
            return int(v or 0)
        if k == "multiplicity":
            return int(v or 1)
        if k == "method":
            return v or "gfn2"
        return v or ""

    if any(norm(so, k) != norm(base, k) for k in LEVEL_KEYS):
        return None, "it was computed at another level (method, solvent, charge, spin or state)"
    if not _same_geometry(src.result_xyz, xyz):
        return None, "the structure was changed after it was optimised"
    src.pk = None
    src.id = uuid.uuid4()
    src.calc_no, src.code = None, ""  # a copy in this search: numbered with it
    src.workflow = uuid.uuid4()
    src.parent = None
    src.step = 0
    src.options = {
        **so,
        **{k: v for k, v in base.items() if k not in LEVEL_KEYS},
        "role": role,
        "independent": True,
        "bonds": base.get("bonds") or [],
        "reused_start": str(job_id),
        **(extra or {}),
    }
    src.save(force_insert=True)
    return src, ""


def start_ends(scan: ComputeJob) -> None:
    """Optimise the first point of the scan as the complex and its product point as the
    product complex (each once per scan)."""
    o = scan.options or {}
    frames = scan.ensemble or []
    if o.get("_ends_started") or len(frames) < 2:
        return
    r = scan.results or {}
    k = r.get("product_index")
    k = k if isinstance(k, int) and 0 < k < len(frames) else len(frames) - 1
    bonds = o.get("bonds") or []
    pc_xyz, pc_extra = frames[k]["xyz"], None
    if o.get("inversion"):
        # the inverted pyramid as the pyramid's mirror image (same side chains, same energy),
        # unless the molecule has other stereo elements
        from . import compute
        from . import finder_inversion as fi

        _kind, atoms = compute.scan_atoms(o)
        if len(atoms) == 4 and fi.mirror_is_inversion(
            frames[0]["xyz"], atoms, int(o.get("charge", 0))
        ):
            pc_xyz, pc_extra = fi.mirror(frames[0]["xyz"], atoms), {"mirror": True}
    # one molecule: its starting structure is the molecule as given, optimised (opt + freq), not
    # the first scan point; a structure already optimised at this level is not recomputed
    rc_xyz = frames[0]["xyz"]
    if not o.get("inversion") and scan.input_xyz and one_molecule(scan.input_xyz):
        rc_xyz = scan.input_xyz
    have_rc = ComputeJob.objects.filter(
        options__finder=o.get("finder"), options__role="rc_opt", user=scan.user
    ).exists()
    for role, xyz, extra in (
        ("rc_opt", rc_xyz, None),
        ("pc_opt", pc_xyz, pc_extra),
    ):
        if role == "rc_opt" and have_rc:
            continue
        start_end(scan.user, scan.title, _base(o), role, xyz, bonds, str(scan.id), extra=extra)
    scan.options = {**o, "_ends_started": True}
    scan.save(update_fields=["options"])


def start_end(user, title, base, role, xyz, bonds, end_of, edited=False, extra=None):
    opts = {"role": role, "end_of": end_of, "independent": True, "bonds": bonds}
    if edited:
        opts["edited"] = True
    _wf, jobs = _chain(
        user, [{"kind": "xtb_hess", "xyz": xyz, "options": {**opts, **(extra or {})}}], title, base
    )
    return jobs[0]


# --- when an end finishes -------------------------------------------------------------------


def _names(sym, pairs) -> str:
    return ", ".join(f"{sym[a]}{a + 1}–{sym[b]}{b + 1}" for a, b in pairs)


def _held_at(xyz: str, pairs) -> list[dict]:
    _sym, pos = reactpath.parse_xyz(xyz)
    return [{"atoms": list(p), "value": round(math.dist(pos[p[0]], pos[p[1]]), 3)} for p in pairs]


def _merge(*groups) -> list[list[int]]:
    out: list[list[int]] = []
    for g in groups:
        for p in g:
            if sorted(p) not in [sorted(q) for q in out]:
                out.append(list(p))
    return out


def _start_fell_apart(job, o, bonds, broken, others, sym0, split: bool) -> None:
    """The complex (or the molecule, for one molecule) came apart when optimised freely: optimised
    again from the same start with the bonds that broke (and the picked ones) held at their
    starting length, with a note that says what happened and what to check."""
    mult = int(o.get("multiplicity", 1))
    sym, pos = reactpath.parse_xyz(job.input_xyz)
    centres = reactpath.radical_centres(sym, pos)
    note = (
        ("The starting molecule fell apart" if split else "The complex came apart")
        + f" when optimised freely ({_names(sym0, broken)} broke): it is not a minimum at "
        f"charge {int(o.get('charge', 0))} and multiplicity {mult}. It was optimised again with "
        "those bonds held at their starting length; the held structure is not a minimum, so "
        "read the barrier from it with care."
    )
    if len(centres) >= 2 and mult == 1 and not o.get("etemp"):
        note += (
            f" The start has radical centres on {', '.join(f'{sym[a]}{a + 1}' for a in centres)}: "
            "as a closed-shell singlet a biradical cleaves or closes at once. If it comes from a "
            "photochemical (triplet) step, search on the triplet (multiplicity 3); for the "
            "singlet biradical, set a higher electronic temperature (1000 K)."
        )
    job.results = {**(job.results or {}), "finder_note": note, "fell_apart": _merge(broken)}
    job.save(update_fields=["results"])
    start_end(
        job.user,
        job.title,
        _base(o),
        "rc_held",
        o.get("held_from") or job.input_xyz,
        bonds,
        o.get("end_of", ""),
        extra={
            "held_of": str(job.id),
            "constraints": _held_at(
                o.get("held_from") or job.input_xyz, _merge(bonds, broken, others)
            ),
        },
    )


def after_end(job: ComputeJob) -> None:
    o = job.options or {}
    role = o.get("role")
    if job.status != "done" or not job.result_xyz:
        return
    bonds = [p for p in o.get("bonds") or [] if len(p) == 2]
    sym, pos = reactpath.parse_xyz(job.result_xyz)
    sym0, pos0 = reactpath.parse_xyz(job.input_xyz)
    # bonds outside the picked ones that a free optimisation made or broke: the structure is not
    # a minimum as it is on this surface (a biradical that falls apart, a complex that reacts)
    others = (
        [c["atoms"] for c in reactpath.other_changes(job.input_xyz, job.result_xyz, bonds)]
        if role in ("rc_opt", "pc_opt") and not o.get("held_of")
        else []
    )
    if role in ("rc_opt", "rc_held") and not o.get("inversion"):
        # the start must keep the configuration it was drawn with (E/Z, R/S), away from the
        # atoms that react
        from . import stereo

        turned = stereo.changes_3d(
            job.input_xyz, job.result_xyz, int(o.get("charge", 0)), {i for p in bonds for i in p}
        )
        if turned:
            job.results = {
                **(job.results or {}),
                "stereo_note": "The optimisation changed the configuration of the start: "
                + ", ".join(turned)
                + ". Check the drawn structure (or start from a conformer that keeps it).",
            }
            job.save(update_fields=["results"])
    if role == "rc_opt" and not o.get("held_of") and not o.get("inversion"):
        # the start fell apart: a picked bond that should break only later broke already, or one
        # molecule came out as several. It is not a minimum at this charge and multiplicity
        # (a singlet biradical cleaving, a weak bond letting go): held, and said so
        broken = [p for p in bonds if _formed(sym0, pos0, *p) and not _formed(sym, pos, *p)]
        split = one_molecule(job.input_xyz) and not one_molecule(job.result_xyz)
        if split and not broken and not others:
            broken = [
                c["atoms"]
                for c in reactpath.other_changes(job.input_xyz, job.result_xyz, [])
                if not _formed(sym, pos, *c["atoms"])
            ]
        if broken:
            _start_fell_apart(job, o, bonds, broken, others, sym0, split)
            return
    if role == "rc_opt" and (bonds or others):
        # bonds the complex should not have yet: those the scan forms (apart at its start)
        formed = [p for p in bonds if _formed(sym, pos, *p) and not _formed(sym0, pos0, *p)]
        far = None if formed == [] or o.get("far_of") else pushed_apart(job.input_xyz, formed)
        if far and not others:
            # the start may lie inside the bond's pull: once more from FAR_PUSH Å further apart,
            # where a loose (van der Waals) complex can be a minimum of its own
            job.options = {**o, "role": "rc_bonded"}
            job.results = {
                **(job.results or {}),
                "finder_note": "Optimised freely, the complex formed the picked bond; it is "
                f"optimised again from {FAR_PUSH:.1f} Å further apart.",
            }
            job.save(update_fields=["options", "results"])
            start_end(
                job.user,
                job.title,
                _base(o),
                "rc_opt",
                far,
                bonds,
                o.get("end_of", ""),
                extra={"far_of": str(job.id), "held_from": job.input_xyz},
            )
        elif formed or others:
            start = o.get("held_from") or job.input_xyz
            # the picked bonds too (as at the scan's start): with the others held, nothing else
            # should change, but a closure could run on in a structure that is not a minimum
            held = _held_at(start, _merge(bonds, others))
            if formed:
                note = (
                    "Optimised freely, the complex formed the picked bond"
                    + (f", also from {FAR_PUSH:.1f} Å further apart" if o.get("far_of") else "")
                    + ": no complex is a minimum at this level (nothing keeps the molecules "
                    "apart), so it was optimised again with the picked bonds held at their "
                    "starting length."
                )
            else:
                note = "Optimised freely, the starting structure did not stay as it was"
            if others:
                note += (
                    (" Also" if formed else ":")
                    + f" {_names(sym0, others)} "
                    + ("changed" if formed else "changed (it is not a minimum on this surface)")
                    + "; "
                    + ("held" if formed else "optimised again with")
                    + " those bonds at their starting length."
                )
            note += " The held structure is not a minimum: read barriers from the separated "
            note += "reactants." if formed else "structure with care."
            job.results = {**(job.results or {}), "finder_note": note}
            job.save(update_fields=["results"])
            start_end(
                job.user,
                job.title,
                _base(o),
                "rc_held",
                start,
                bonds,
                o.get("end_of", ""),
                extra={"held_of": str(job.id), "constraints": held},
            )
    elif role == "pc_opt":
        lost = [p for p in bonds if _formed(sym0, pos0, *p) and not _formed(sym, pos, *p)]
        if o.get("held_of"):
            lost = []
        # a product that splits into molecules is normal (a leaving group goes): only the bonds
        # an earlier step made or broke must stay as they are
        kept = [sorted(h["atoms"]) for h in o.get("keep_bonds") or []]
        others = [q for q in others if sorted(q) in kept]
        if lost or others:
            # the product does not keep its bonds on its own: held at the scan's end, as the
            # complex is held at its start
            changed = _merge(lost, others)
            job.options = {**o, "role": "pc_bonded"}
            job.results = {
                **(job.results or {}),
                "finder_note": "Optimised freely, the product "
                + ("comes apart again" if lost else "does not stay as it was")
                + f" ({_names(sym0, changed)} changed): it is not a minimum at this charge and "
                "multiplicity. It was optimised again with those bonds held at their length at "
                "the end of the scan; the held structure is not a minimum."
                + (
                    " For two radicals coupling, the product is a singlet (multiplicity 1)."
                    if lost and int(o.get("multiplicity", 1)) > 1
                    else ""
                ),
            }
            job.save(update_fields=["options", "results"])
            start_end(
                job.user,
                job.title,
                _base(o),
                "pc_opt",
                job.input_xyz,
                bonds,
                o.get("end_of", ""),
                extra={
                    "held_of": str(job.id),
                    "constraints": _held_at(job.input_xyz, _merge(bonds, changed)),
                },
            )
            return
        start_fragments(job, sym, pos)


FAR_PUSH = 1.0  # Å: how much further apart a bonded complex is optimised once more


def pushed_apart(xyz: str, formed: list[list[int]], delta: float = FAR_PUSH) -> str:
    """The structure with the molecule of each formed bond's second atom moved `delta` Å
    further away along the bond ("" when the two atoms are in the same molecule)."""
    sym, pos = reactpath.parse_xyz(xyz)
    frags = reactpath.fragments(sym, pos)
    where = {i: k for k, f in enumerate(frags) for i in f}
    moved: dict[int, list[float]] = {}
    for a, b in formed:
        if where[a] == where[b]:
            return ""
        d = [pos[b][i] - pos[a][i] for i in range(3)]
        n = math.sqrt(sum(x * x for x in d)) or 1.0
        acc = moved.setdefault(where[b], [0.0, 0.0, 0.0])
        for i in range(3):
            acc[i] += d[i] / n
    if not moved:
        return ""
    new = [list(p) for p in pos]
    for k, v in moved.items():
        n = math.sqrt(sum(x * x for x in v)) or 1.0
        for i in frags[k]:
            for c in range(3):
                new[i][c] += delta * v[c] / n
    lines = [str(len(sym)), "pushed apart"]
    lines += [
        f"{s:<2} {x:>12.6f} {y:>12.6f} {z:>12.6f}" for s, (x, y, z) in zip(sym, new, strict=True)
    ]
    return "\n".join(lines) + "\n"


def electrons(sym: list[str], charge: int) -> int:
    table = Chem.GetPeriodicTable()
    return sum(table.GetAtomicNumber(s) for s in sym) - charge


def start_fragments(pc: ComputeJob, sym, pos) -> list[ComputeJob]:
    """The separate molecules of the product complex, each optimised on its own. A charged
    complex is not split (where the charge sits is not known)."""
    o = pc.options or {}
    parts = reactpath.fragments(sym, pos)
    if len(parts) < 2 or int(o.get("charge", 0)) != 0:
        return []
    out = []
    from . import spin as spins

    # the pieces share the complex's spin: a triplet that splits keeps a triplet piece
    centres = (
        set(reactpath.radical_centres(sym, pos)) if int(o.get("multiplicity", 1)) > 1 else set()
    )
    mults = spins.split_multiplicities(
        int(o.get("multiplicity", 1)),
        [electrons([sym[i] for i in part], 0) for part in parts],
        [len(centres & set(part)) for part in parts],
    )
    for part, mult in zip(parts, mults, strict=True):
        xyz = f"{len(part)}\nfragment\n" + "".join(
            f"{sym[i]} {pos[i][0]:.6f} {pos[i][1]:.6f} {pos[i][2]:.6f}\n" for i in part
        )
        spin = {"multiplicity": mult, "spinpol": True if mult > 1 else None, "charge": 0}
        out.append(
            start_end(
                pc.user,
                f"{pc.title}: product {len(out) + 1}",
                {**_base(o), **spin},
                "pc_frag",
                xyz,
                [],
                o.get("end_of", ""),
                extra={"frag_of": str(pc.id), "atoms": part},
            )
        )
    return out


# --- which ends a search uses ---------------------------------------------------------------


def parent_finder(jobs: list[ComputeJob]) -> str | None:
    """The search this one was re-run from: named by a TS guess taken from it (a scan point,
    its TS), or by the reactant calculations reused from it."""
    for key in ("rerun_of", "reused_from"):
        for j in jobs:
            if (j.options or {}).get(key):
                return j.options[key]
    return None


def ancestors(finder: str, user, jobs: list[ComputeJob]) -> list[tuple[str, list[ComputeJob]]]:
    """The searches this one was re-run from, nearest first (a re-run of a re-run…), each with
    its jobs."""
    out: list[tuple[str, list[ComputeJob]]] = []
    seen, pool = {finder}, jobs
    for _ in range(8):
        parent = parent_finder(pool)
        if not parent or parent in seen:
            break
        seen.add(parent)
        pool = list(
            ComputeJob.objects.filter(options__finder=parent, user=user).order_by("created_at")
        )
        out.append((parent, pool))
    return out


def ends(finder: str, user, jobs: list[ComputeJob] | None = None) -> dict:
    """The complex, the product complex and the product molecules a search uses: its own
    (latest, edited ones included), else those of the search it was re-run from (or that
    search's own source)."""
    jobs = (
        jobs
        if jobs is not None
        else list(
            ComputeJob.objects.filter(options__finder=finder, user=user).order_by("created_at")
        )
    )
    out: dict = {"rc": None, "rc_held": None, "pc": None, "frags": [], "from": None}
    pools = [jobs, *(pool for _f, pool in ancestors(finder, user, jobs))]
    for pool in pools:

        def latest(role, pool=pool):
            return next((j for j in reversed(pool) if (j.options or {}).get("role") == role), None)

        if out["rc"] is None and (rc := latest("rc_opt")):
            out["rc"] = rc
            out["rc_held"] = next(
                (
                    j
                    for j in reversed(pool)
                    if (j.options or {}).get("role") == "rc_held"
                    and (j.options or {}).get("held_of") == str(rc.id)
                ),
                None,
            )
        if out["pc"] is None and (pc := latest("pc_opt")):
            out["pc"] = pc
            out["frags"] = [
                j
                for j in pool
                if (j.options or {}).get("role") == "pc_frag"
                and (j.options or {}).get("frag_of") == str(pc.id)
            ]
        if out["from"] is None and (out["rc"] or out["pc"]):
            out["from"] = "own" if pool is jobs else "parent"
    return out


def complex_job(e: dict) -> ComputeJob | None:
    """The complex used: the held one when the free one bonded."""
    held = e.get("rc_held")
    if held is not None and held.status == "done":
        return held
    rc = e.get("rc")
    return rc if rc is not None and rc.status == "done" else None


def product_job(e: dict) -> ComputeJob | None:
    """The product used (held at the scan's end when it does not keep its bonds freely)."""
    pc = e.get("pc")
    return pc if pc is not None and pc.status == "done" else None


def mecp_jobs(jobs: list[ComputeJob]) -> tuple[ComputeJob | None, ComputeJob | None]:
    """The latest S0/T1 crossing of a search and the S0 structure it relaxed to."""
    mecp = next((j for j in reversed(jobs) if (j.options or {}).get("role") == "mecp"), None)
    s0 = None
    if mecp is not None:
        s0 = next(
            (
                j
                for j in jobs
                if (j.options or {}).get("role") == "mecp_s0" and j.parent_id == mecp.id
            ),
            None,
        )
    return mecp, s0


# --- the IRC as a check ---------------------------------------------------------------------


def irc_check(ts: ComputeJob, e: dict) -> dict | None:
    """Do the two IRC minima agree with the scan's complex and product (by the picked bonds)?"""
    r = ts.results or {}
    c = r.get("irc_check")
    if not c:
        return None
    rc, pc = complex_job(e), e.get("pc")
    if rc is None and pc is None:
        return None
    if c.get("inversion"):
        from .finder_inversion import irc_note

        return irc_note(c)

    def names(ps):
        return ", ".join(f"{p['atoms'][0] + 1}–{p['atoms'][1] + 1}" for p in ps)

    notes = []
    if _same(c) and c.get("rc_changed"):
        notes.append(
            "Both IRC directions fall to the product: this saddle point does not lead back to "
            "the reaction complex. At this level the reaction may have no barrier; the profile "
            "uses the scan's complex and product."
        )
    elif _same(c):
        notes.append(
            "Neither IRC direction changes the picked bonds: this saddle point is a "
            "conformational change, not the bond-forming step."
        )
    else:
        if c.get("rc_changed"):
            notes.append(
                f"Towards the reactants the IRC already changes {names(c['rc_changed'])}: it "
                "ends in another minimum than the scan's complex."
            )
        if c.get("pc_unchanged"):
            notes.append(
                f"Towards the product the IRC stops before {names(c['pc_unchanged'])} changes: "
                "an intermediate, not the scan's product."
            )
    return {"agrees": not notes, "note": " ".join(notes)}


def _same(c: dict) -> bool:
    from .finder import same_sides

    return same_sides(c)


# --- the profile ----------------------------------------------------------------------------


def accepted_ts(jobs: list[ComputeJob]) -> ComputeJob | None:
    ts = next((j for j in reversed(jobs) if (j.options or {}).get("role") == "ts"), None)
    if ts is None or ts.status != "done":
        return None
    r = ts.results or {}
    return ts if r.get("imaginary") == 1 and not r.get("finder_note") else None


def build_profile(finder: str, user) -> Mechanism | None:
    """Reactants → complex → TS → product complex → products, once nothing of the search runs.
    Kept in one Mechanism per search, updated when an end is optimised again."""
    jobs = list(ComputeJob.objects.filter(options__finder=finder, user=user).order_by("created_at"))
    if not jobs or any(j.status not in ("done", "failed") for j in jobs):
        return None
    e = ends(finder, user, jobs)
    for j in (e["rc"], e["rc_held"], e["pc"], *e["frags"]):
        if j is not None and j.status not in ("done", "failed"):
            return None
    rc, pc = complex_job(e), e["pc"] if e["pc"] and e["pc"].status == "done" else None
    if rc is None and pc is None:
        return None  # a search with no scan: the IRC gives the profile (finder.after_irc)
    from .finder import chosen_ts

    ts = chosen_ts(jobs)  # the user's pick among the attempts, else the accepted TS
    reactants = [
        j for j in jobs if (j.options or {}).get("role") == "reactant" and j.status == "done"
    ]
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
    inversion = bool(((rc or pc).options or {}).get("inversion"))
    crossing_only = ts is None and pc is None and mecp_jobs(jobs)[0] is not None
    if rc is not None:
        species.append(
            {
                "id": "rc",
                "label": "T₁ minimum" if crossing_only else rc_label(rc, inversion),
                "kind": "int",
                "terms": [{"job": str(rc.id), "coef": 1}],
            }
        )
    if ts is not None:
        species.append(
            {"id": "ts", "label": "TS", "kind": "ts", "terms": [{"job": str(ts.id), "coef": 1}]}
        )
    if pc is not None:
        held = bool((pc.options or {}).get("constraints"))
        species.append(
            {
                "id": "pc",
                "label": "inverted pyramid"
                if inversion
                else ("product complex" if e["frags"] else "product") + (" (held)" if held else ""),
                "kind": "int",
                "terms": [{"job": str(pc.id), "coef": 1}],
            }
        )
    frags = [j for j in e["frags"] if j.status == "done"]
    if frags and len(frags) == len(e["frags"]):
        species.append(
            {
                "id": "p",
                "label": " + ".join(f"product {k + 1}" for k in range(len(frags))),
                "kind": "int",
                "terms": [{"job": str(j.id), "coef": 1} for j in frags],
            }
        )
    # the S0/T1 crossing from the triplet and the singlet structure it relaxes to
    mecp, s0 = mecp_jobs(jobs)
    if mecp is not None and mecp.status == "done":
        species.append(
            {
                "id": "mecp",
                "label": "S₀/T₁ crossing (MECP)",
                "kind": "ts",
                "terms": [{"job": str(mecp.id), "coef": 1}],
            }
        )
        if s0 is not None and s0.status == "done":
            species.append(
                {
                    "id": "s0",
                    "label": "S₀ after the crossing",
                    "kind": "int",
                    "terms": [{"job": str(s0.id), "coef": 1}],
                }
            )
    data = {"species": species, "cycle": False}
    holder = next((j for j in reversed(jobs) if (j.results or {}).get("profile_mechanism")), None)
    mech = None
    if holder is not None:
        mech = Mechanism.objects.filter(id=holder.results["profile_mechanism"]).first()
    if mech is not None:
        if (mech.data or {}).get("view"):  # the user's hidden and combined points stay
            data["view"] = mech.data["view"]
        if mech.data != data:
            mech.data = data
            mech.save(update_fields=["data", "updated_at"])
        return mech
    title = next((j.options or {}).get("reaction_title") for j in jobs) or jobs[0].title
    mech = Mechanism.objects.create(user=user, title=title or "Reaction", data=data)
    holder = (
        ts or next((j for j in jobs if (j.options or {}).get("role") == "scan"), None) or jobs[-1]
    )
    holder.results = {**(holder.results or {}), "profile_mechanism": str(mech.id)}
    holder.save(update_fields=["results"])
    return mech
