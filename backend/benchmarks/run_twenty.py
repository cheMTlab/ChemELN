"""The twenty-category benchmark, barrier part: every case through Find a TS, at GFN2-xTB and at
GFN1-xTB, then the GFN2 TS, complex, product and separated reactants re-scored with single
points from every other method installed (OMNI-P3x; g-xTB, closed-shell only).

    python benchmarks/run_twenty.py --scratch DIR [--backend PATH] [--worker 0 --of 4]
                                    [--only NAME ...] [--methods gfn2 gfn1] [--no-rescore]

--backend runs the code of another checkout (the benchmark files stay where they are). One JSON
line per case and method goes to DIR/twenty-<worker>.jsonl. Scratch databases only.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback
from pathlib import Path

from cases_more import SETS  # noqa: E402 - the script's own folder

HERE = Path(__file__).resolve().parent
HARTREE = 627.5095


def setup(scratch: Path, worker: int, threads: int, backend: Path) -> None:
    scratch.mkdir(parents=True, exist_ok=True)
    os.environ["DATABASE_URL"] = "sqlite:///" + (scratch / f"twenty-{worker}.sqlite3").as_posix()
    os.environ["CHEMTLAB_MEDIA_ROOT"] = str(scratch / f"media-{worker}")
    os.environ["CHEMTLAB_COMPUTE"] = "inline"
    os.environ["DJANGO_DEBUG"] = "1"
    os.environ["DJANGO_ALLOWED_HOSTS"] = "testserver,localhost"
    os.environ["CHEMTLAB_MAX_PARALLEL_JOBS"] = str(max(1, threads))
    os.environ.setdefault("DJANGO_SECRET_KEY", "benchmark-only")
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "chemtlab.settings")
    sys.path[:0] = [str(backend), str(HERE)]
    import django

    django.setup()
    from django.core.management import call_command

    call_command("migrate", verbosity=0)


def single_point(user, kind: str, xyz: str, charge: int, mult: int, solvent: str) -> float | None:
    """One single point, run inline; its energy (Eh) or None."""
    from apps.chemistry import compute
    from apps.chemistry.models import ComputeJob

    opts = {"charge": charge, "multiplicity": mult, "role": "bench_sp"}
    if solvent:
        opts["solvent"] = solvent
    if kind == "mlp":
        opts.update(task="sp", nstates=1)
    job = ComputeJob.objects.create(
        user=user, kind=kind, input_xyz=xyz, options=opts, title="bench sp", status="queued"
    )
    compute.run_job(job.id)
    job.refresh_from_db()
    return job.energy_eh if job.status == "done" else None


def rescore(user, fid: str, body: dict) -> dict:
    """ΔE‡ (TS − complex), ΔE‡ from the separated reactants and ΔE_r at the GFN2 geometries,
    with each method's own single points."""
    from apps.chemistry import compute, finder, gxtb, mlp
    from apps.chemistry.models import ComputeJob

    st = finder.status(fid, user)
    g = st.get("geometries") or {}
    if not g.get("ts") or not g.get("rc"):
        return {}
    q, m, solv = body["charge"], body["multiplicity"], body.get("solvent", "")
    reactants = list(
        ComputeJob.objects.filter(options__finder=fid, options__role="reactant", status="done")
    )
    methods = ["xtb_sp"]
    if mlp.available() and m == 1:  # OMNI-P3x: closed-shell only
        methods.append("mlp")
    if gxtb.available() and m == 1:  # its S0 energy (ΔSCF S1/T1 come with it)
        methods.append("gxtb_st")
    out = {}
    for kind in methods:
        e = {k: single_point(user, kind, g[k], q, m, solv) for k in ("ts", "rc", "pc") if g.get(k)}
        row = {}
        if e.get("ts") is not None and e.get("rc") is not None:
            row["barrier"] = round((e["ts"] - e["rc"]) * HARTREE, 2)
        if e.get("pc") is not None and e.get("rc") is not None:
            row["reaction"] = round((e["pc"] - e["rc"]) * HARTREE, 2)
        if reactants and e.get("ts") is not None:
            parts = []
            for r in reactants:
                o = r.options or {}
                rm = int(o.get("multiplicity", 1))
                if kind != "xtb_sp" and rm != 1:
                    parts = []
                    break
                parts.append(
                    single_point(
                        user, kind, r.result_xyz or r.input_xyz, int(o.get("charge", 0)), rm, solv
                    )
                )
            if parts and None not in parts:
                row["overall"] = round((e["ts"] - sum(parts)) * HARTREE, 2)
        out[{"xtb_sp": "gfn2", "mlp": "omnip3x", "gxtb_st": "gxtb"}[kind]] = row
    del compute
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scratch", required=True)
    ap.add_argument("--backend", default=str(HERE.parent))
    ap.add_argument("--worker", type=int, default=0)
    ap.add_argument("--of", type=int, default=1)
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--set", choices=sorted(SETS), help="a named subset (cases_more.SETS)")
    ap.add_argument("--methods", nargs="*", default=["gfn2", "gfn1"])
    ap.add_argument("--no-rescore", action="store_true")
    # help a slow worker: take worker K's share from the end, skipping what K has written
    ap.add_argument("--help-worker", type=int)
    a = ap.parse_args()
    scratch = Path(a.scratch)
    setup(scratch, a.worker, a.of, Path(a.backend))
    from build import build
    from cases_more import pick
    from rest_framework.test import APIClient
    from run import run_case

    from apps.accounts.models import User

    user = User.objects.filter(email="bench@example.org").first() or User.objects.create_user(
        email="bench@example.org", password=os.urandom(16).hex()
    )
    api = APIClient()
    api.force_authenticate(user)
    cases = pick()
    if a.only:
        cases = [c for c in cases if any(o.lower() in c["name"].lower() for o in a.only)]
    if a.set:
        cases = [c for c in cases if c["name"] in SETS[a.set]]
    work = [(c, m) for c in cases for m in a.methods]
    share = a.worker if a.help_worker is None else a.help_worker
    work = [w for k, w in enumerate(work) if k % a.of == share]
    if a.help_worker is not None:
        work.reverse()
    out = scratch / f"twenty-{a.worker}.jsonl"

    def finished() -> set:
        done = set()
        for f in {out, scratch / f"twenty-{share}.jsonl"}:
            if f.exists():  # resume: skip what is already there
                for line in f.read_text(encoding="utf-8").splitlines():
                    d = json.loads(line)
                    done.add((d["name"], d.get("method")))
        return done

    for c, method in work:
        if (c["name"], method) in finished():
            continue
        case = {**c, "method": method}
        t0 = time.time()
        try:
            res = run_case(api, user, case)
            fid = (res.get("first") or {}).get("fid")
            if res.get("first"):
                res["first"]["overall"] = overall(fid)
            if fid and method == "gfn2" and not a.no_rescore:
                res["rescore"] = rescore(user, fid, build(case)["body"])
        except Exception:  # noqa: BLE001
            res = {"name": c["name"], "family": c["family"], "error": traceback.format_exc()[-800:]}
        res.update(
            method=method,
            category=c["category"],
            ref=c.get("ref"),
            seconds_total=round(time.time() - t0),
        )
        with out.open("a", encoding="utf-8") as f:
            f.write(json.dumps(res) + "\n")
        f1 = res.get("first") or {}
        print(c["name"], method, "->", res.get("error", "")[:80] or f1.get("barrier"),
              res.get("seconds_total"), flush=True)  # fmt: skip


def overall(fid: str | None) -> float | None:
    """TS energy from the separated reactants (finder's own reactant optimisations)."""
    from apps.chemistry.models import ComputeJob

    if not fid:
        return None
    ts = (
        ComputeJob.objects.filter(options__finder=fid, options__role="ts", status="done")
        .order_by("created_at")
        .last()
    )
    rs = list(
        ComputeJob.objects.filter(options__finder=fid, options__role="reactant", status="done")
    )
    if not ts or ts.energy_eh is None or not rs or any(r.energy_eh is None for r in rs):
        return None
    return round((ts.energy_eh - sum(r.energy_eh for r in rs)) * HARTREE, 2)


if __name__ == "__main__":
    main()
