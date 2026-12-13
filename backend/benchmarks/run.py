"""Run the TS-finder benchmark through the real API, on a scratch database (never the dev one).

    python benchmarks/run.py --scratch DIR [--worker 0 --of 4] [--only NAME-SUBSTRING ...]

Each worker uses its own sqlite file and media folder under DIR, runs its share of the cases
with jobs inline (one after another, xtb with the threads it is given) and appends one JSON line
per case to DIR/results-<worker>.jsonl. When the complex side came out bonded the runner asks
to keep it a complex (as a user would press the button); when the product is an intermediate it
starts the next search from it, as the page offers.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
HARTREE = 627.5095


def setup(scratch: Path, worker: int, threads: int) -> None:
    scratch.mkdir(parents=True, exist_ok=True)
    db = scratch / f"bench-{worker}.sqlite3"
    os.environ["DATABASE_URL"] = "sqlite:///" + db.as_posix()
    os.environ["CHEMTLAB_MEDIA_ROOT"] = str(scratch / f"media-{worker}")
    os.environ["CHEMTLAB_COMPUTE"] = "inline"
    os.environ["DJANGO_DEBUG"] = "1"
    os.environ["DJANGO_ALLOWED_HOSTS"] = "testserver,localhost"
    os.environ["CHEMTLAB_MAX_PARALLEL_JOBS"] = str(
        max(1, threads)
    )  # xtb gets cores // workers threads
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "chemtlab.settings")
    sys.path.insert(0, str(HERE.parent))
    sys.path.insert(0, str(HERE))
    import django

    django.setup()
    from django.core.management import call_command

    call_command("migrate", verbosity=0)


def energies(fid: str) -> dict:
    from apps.chemistry.models import ComputeJob

    ts = (
        ComputeJob.objects.filter(options__finder=fid, options__role="ts")
        .order_by("created_at")
        .last()
    )
    if not ts or ts.status != "done":
        return {}
    r = ts.results or {}
    by_id = {str(j.id): j for j in ComputeJob.objects.filter(options__finder=fid)}
    rc, pc = by_id.get(r.get("irc_rc") or ""), by_id.get(r.get("irc_pc") or "")
    out = {"ts_e": ts.energy_eh}
    if rc and rc.energy_eh is not None and ts.energy_eh is not None:
        out["barrier"] = round((ts.energy_eh - rc.energy_eh) * HARTREE, 2)
    if rc and pc and rc.energy_eh is not None and pc.energy_eh is not None:
        out["reaction"] = round((pc.energy_eh - rc.energy_eh) * HARTREE, 2)
    return out


def summary(fid: str, user) -> dict:
    from apps.chemistry import finder
    from apps.chemistry.models import ComputeJob

    st = finder.status(fid, user)
    ts = (st["stages"].get("ts") or [None])[-1]
    scan = (
        ComputeJob.objects.filter(options__finder=fid, kind="xtb_scan")
        .order_by("created_at")
        .first()
    )
    sres = (scan.results or {}) if scan else {}
    failed = [
        {"role": k, "error": (j["error"] or "")[:300]}
        for k, v in st["stages"].items()
        for j in v
        if j["status"] == "failed"
    ]
    return {
        "fid": fid,
        "complete": st["complete"],
        "jobs": {k: len(v) for k, v in st["stages"].items()},
        "ts_imag": ts and ts["imaginary"],
        "ts_freqs": ts and ts["imaginary_freqs"],
        "ts_verified": ts and ts["verified"],
        "ts_note": ts and ts["note"],
        "mechanism": bool(st["mechanism"]),
        "check": st["check"],
        "rc_fix": st["rc_fix"],
        "next_step": st["next_step"],
        "rescues": st["rescue"]["attempts"],
        "failed": failed,
        "scan_barrier": sres.get("barrier_kcal"),
        "grid_kind": (sres.get("grid_analysis") or {}).get("kind"),
        "grid_saddles": len((sres.get("grid_analysis") or {}).get("saddles") or []),
        **energies(fid),
    }


def continue_body(prev_body: dict, nxt: dict) -> dict | None:
    """The page's "find the next TS from this intermediate": the product geometry, the bonds
    still to change, forming ones scanned to bond length."""
    from apps.chemistry import reactpath
    from apps.chemistry.models import ComputeJob

    pc = ComputeJob.objects.get(id=nxt["job"])
    xyz = pc.result_xyz or pc.input_xyz
    sym, pos = reactpath.parse_xyz(xyz)
    pairs = []
    for a, b in nxt["pairs"]:
        import math

        now = math.dist(pos[a], pos[b])
        bond = reactpath.RADII.get(sym[a], 0.8) + reactpath.RADII.get(sym[b], 0.8)
        breaking = reactpath.bonded(sym, pos, a, b)
        end = now + 1.6 if breaking else 1.05 * bond
        pairs.append(
            {"atoms": [a, b], "start": round(now, 3), "end": round(end, 3), "breaking": breaking}
        )
    if not pairs:
        return None
    from build import shift_ends

    shift_ends(sym, pos, pairs)
    pairs = [{k: p[k] for k in ("atoms", "start", "end")} for p in pairs]
    body = {
        "title": prev_body["title"] + " (step 2)",
        "complex_xyz": xyz,
        "charge": nxt["charge"],
        "multiplicity": nxt["multiplicity"],
        "solvent": prev_body.get("solvent", ""),
        "steps": prev_body.get("steps", 20),
        "reactants": [],
        # the bonds earlier steps changed stay as they are; a triplet biradical goes on as a
        # (smeared, open-shell-like) singlet
        "keep_bonds": nxt.get("keep") or [],
        **({"etemp": nxt["etemp"]} if nxt.get("etemp") else {}),
    }
    if len(pairs) == 1:
        p = pairs[0]
        body.update(approach="bond", atoms=p["atoms"], scan_start=p["start"], scan_end=p["end"])
    else:
        body.update(
            approach="concerted",
            atoms=pairs[0]["atoms"],
            atoms2=pairs[1]["atoms"],
            pairs=pairs,
            scan_start=pairs[0]["start"],
            scan_end=pairs[0]["end"],
        )
    return body


def _err(r) -> str:
    try:
        return str(r.json())[:300]
    except ValueError:
        return r.content[:300].decode(errors="replace")


def run_case(api, user, case: dict) -> dict:
    from build import build

    t0 = time.time()
    out = {
        "name": case["name"],
        "family": case["family"],
        "expect": case.get("expect", "one-step"),
        "grid": case.get("grid"),
    }
    try:
        req = build(case)
    except Exception as e:  # noqa: BLE001
        out.update(error=f"build: {e}", seconds=0)
        return out
    out["n_atoms"] = int(req["body"]["complex_xyz"].split("\n", 1)[0])
    out["mult"] = req["body"]["multiplicity"]
    r = api.post("/api/chem/ts-finder/", req["body"], format="json")
    if r.status_code != 201:
        out.update(error=f"POST {r.status_code}: {_err(r)}", seconds=round(time.time() - t0))
        return out
    fid = r.json()["finder"]
    s = summary(fid, user)
    out["first"] = s
    if s["check"] and s["check"]["rc_bonded"]:
        k = api.post(f"/api/chem/ts-finder/{fid}/keep-complex/")
        out["keep_complex"] = {"status": k.status_code}
        s2 = summary(fid, user)
        out["after_fix"] = {
            "check": s2["check"],
            "rc_fix": s2["rc_fix"],
            "barrier": s2.get("barrier"),
            "reaction": s2.get("reaction"),
        }
    nxt = s.get("next_step")
    if nxt and nxt.get("intermediate"):
        body = continue_body(req["body"], nxt)
        if body:
            r2 = api.post("/api/chem/ts-finder/", body, format="json")
            if r2.status_code == 201:
                out["second"] = summary(r2.json()["finder"], user)
            else:
                out["second"] = {"error": f"POST {r2.status_code}: {_err(r2)}"}
    out["seconds"] = round(time.time() - t0)
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scratch", required=True)
    ap.add_argument("--worker", type=int, default=0)
    ap.add_argument("--of", type=int, default=1)
    ap.add_argument("--only", nargs="*")
    a = ap.parse_args()
    scratch = Path(a.scratch)
    setup(scratch, a.worker, a.of)
    from cases import CASES
    from rest_framework.test import APIClient

    from apps.accounts.models import User

    user = User.objects.filter(email="bench@example.org").first() or User.objects.create_user(
        email="bench@example.org", password=os.urandom(16).hex()
    )
    api = APIClient()
    api.force_authenticate(user)
    cases = CASES
    if a.only:
        cases = [c for c in CASES if any(o.lower() in c["name"].lower() for o in a.only)]
    cases = [c for k, c in enumerate(cases) if k % a.of == a.worker]  # each worker its share
    out = scratch / f"results-{a.worker}.jsonl"
    for c in cases:
        try:
            res = run_case(api, user, c)
        except Exception:  # noqa: BLE001
            res = {"name": c["name"], "family": c["family"], "error": traceback.format_exc()[-800:]}
        with out.open("a", encoding="utf-8") as f:
            f.write(json.dumps(res) + "\n")
        print(
            c["name"],
            "->",
            res.get("error") or res.get("first", {}).get("ts_imag"),
            res.get("seconds"),
            flush=True,
        )


if __name__ == "__main__":
    main()
