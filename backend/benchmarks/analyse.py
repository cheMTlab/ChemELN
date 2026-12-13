"""Grade the benchmark results: python benchmarks/analyse.py DIR [--all]

A case passes when the search ends with a TS with exactly one imaginary mode, a profile, no
unexpected bond changes, a reaction complex with none of the picked bonds changed (after "keep it
a complex" when that was needed), and a barrier between 0 and 80 kcal/mol. A product that is an
intermediate passes only for cases expected to be stepwise (or "any"). Cases expected "any" pass
when the search ends cleanly whatever it finds. A 2D map with no barrier along its lowest path
is a result too (the search says so).
"""

from __future__ import annotations

import json
import sys
from collections import Counter, defaultdict
from pathlib import Path


def problems(d: dict) -> list[str]:
    if d.get("error"):
        return ["error: " + d["error"].strip().splitlines()[-1][:160]]
    f = d.get("first") or {}
    expect = d.get("expect", "one-step")
    out = []
    if f.get("complete") and f.get("grid_kind") == "barrierless" and not f.get("failed"):
        # the 2D map's lowest path never rises: the search ends with "no barrier", a result
        # (singlet dihalocarbenes and triplet carbenes adding to an alkene at GFN2-xTB)
        return []
    if d.get("family") == "rotation" and f.get("complete") and not f.get("failed"):
        # a rotation is a relaxed dihedral scan: its barrier is the scan's highest point,
        # there is no TS optimisation or frequency job to check
        return [] if f.get("scan_barrier") is not None else ["no scan barrier"]
    if not f.get("complete"):
        out.append("did not finish")
    for x in f.get("failed") or []:
        out.append(f"job failed ({x['role']}): {x['error'][:120]}")
    if f.get("ts_imag") != 1:
        out.append(f"TS has {f.get('ts_imag')} imaginary modes ({f.get('ts_note') or ''})"[:200])
    elif not f.get("mechanism"):
        out.append("no profile")
    c = f.get("check") or {}
    fixed = d.get("after_fix") or {}
    fc = fixed.get("check") or {}
    if c.get("rc_bonded"):
        if not fixed:
            out.append("complex bonded, not fixed")
        elif fc.get("rc_bonded"):
            out.append("complex still bonded after keep-complex")
    if c.get("extra_rc") or c.get("extra_pc"):
        ex = [
            f"{b['atoms']} {b['change']}"
            for b in (c.get("extra_rc") or []) + (c.get("extra_pc") or [])
        ]
        out.append("other bonds changed: " + ", ".join(ex[:4]))
    if c.get("intermediate") and expect == "one-step":
        out.append(
            "product is an intermediate: " + ", ".join(str(p["atoms"]) for p in c["intermediate"])
        )
    b = fixed.get("barrier", f.get("barrier"))
    no_barrier = "no barrier" in ((fixed.get("rc_fix") or {}).get("note") or "")
    if f.get("ts_imag") == 1 and b is not None and not (-0.5 <= b <= 80) and not no_barrier:
        out.append(f"barrier {b} kcal/mol")
    if expect == "flag":  # the case is built to go another way: the check must notice
        noticed = c.get("extra_rc") or c.get("extra_pc") or c.get("intermediate")
        return [] if noticed else ["the other reaction was not noticed"]
    if expect == "any":
        hard = [p for p in out if p.startswith(("error", "did not finish", "job failed"))]
        return hard
    if d.get("second") and expect == "stepwise":
        s = d["second"]
        if s.get("error") or s.get("ts_imag") != 1:
            out.append(
                f"second step: {s.get('error') or str(s.get('ts_imag')) + ' imaginary'}"[:160]
            )
    return out


def main() -> None:
    root = Path(sys.argv[1])
    show_all = "--all" in sys.argv
    rows = [
        json.loads(ln)
        for p in sorted(root.glob("results-*.jsonl"))
        for ln in p.open(encoding="utf-8")
    ]
    fam_pass: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    kinds = Counter()
    total_s = 0
    for d in rows:
        p = problems(d)
        fam_pass[d["family"]][1] += 1
        fam_pass[d["family"]][0] += not p
        kinds.update(x.split(":")[0].split("(")[0].strip() for x in p)
        total_s += d.get("seconds") or 0
        f = d.get("first") or {}
        fx = d.get("after_fix") or {}
        if p or show_all:
            barrier, reaction = (
                fx.get("barrier", f.get("barrier")),
                fx.get("reaction", f.get("reaction")),
            )
            line = (
                f"{'FAIL' if p else 'ok  '} {d['name'][:46]:46s} imag={f.get('ts_imag')} "
                f"dE={barrier} dEr={reaction} "
                f"grid={f.get('grid_kind') or '-'} fix={'y' if fx else '-'} "
                f"step2={(d.get('second') or {}).get('ts_imag', '-')} {d.get('seconds')}s"
            )
            print(line)
            for x in p:
                print("       -", x)
    print()
    n_ok = sum(v[0] for v in fam_pass.values())
    print(f"{n_ok}/{len(rows)} passed, {total_s / 60:.0f} min of compute")
    for fam, (ok, n) in sorted(fam_pass.items()):
        print(f"  {fam:12s} {ok}/{n}")
    print("problems:", dict(kinds.most_common()))


if __name__ == "__main__":
    main()
