# ruff: noqa
"""Score bench.py's results: python analyse.py (docs/studio.md, C-H pKa benchmark)."""

from pathlib import Path

HERE = Path(__file__).parent
import json, sys, statistics as st

exec(open(str(HERE / "bench.py")).read().split("def forms")[0].split("XTB =")[0])
src = open(str(HERE / "bench.py")).read()
SET = eval(src.split("SET = ")[1].split("\n]\n")[0] + "\n]")
R = json.load(open(str(HERE / "results.json")))
K = 627.5094740631 / 1.3643  # Eh -> pKa units at 298 K
ref = {c: n for n, s, p, c, r in SET if r}
exp = {n: p for n, s, p, c, r in SET}
cls = {n: c for n, s, p, c, r in SET}


def pka(n, refname, key="g"):
    g = lambda m, f: R[f"{m}|{f}"][key]
    return exp[refname] + (g(n, "A") + g(refname, "HA") - g(n, "HA") - g(refname, "A")) * K


rows = []
for n, s, p, c, r in SET:
    if r:
        continue
    a = pka(n, ref[c])
    b = pka(n, "acetone")
    e = pka(n, ref[c], "e")
    rows.append((n, c, p, a, b, e))
    print(
        f"{n:24s} {c:12s} exp {p:5.1f}  class-ref {a:5.1f} ({a - p:+5.1f})  acetone-ref {b:5.1f} ({b - p:+5.1f})  E-only {e:5.1f}"
    )
for j, lab in ((3, "class reference, G"), (4, "acetone only, G"), (5, "class reference, E")):
    err = [r[j] - r[2] for r in rows]
    print(
        f"{lab:22s} MAE {st.mean(map(abs, err)):.2f}  mean {st.mean(err):+.2f}  max {max(map(abs, err)):.1f}  within 2: {sum(abs(x) <= 2 for x in err)}/{len(err)}"
    )
for c in sorted(set(cls.values())):
    err = [r[3] - r[2] for r in rows if r[1] == c]
    if err:
        print(f"  {c:12s} MAE {st.mean(map(abs, err)):.2f} (n={len(err)})")
print("\n-- each member as the class reference (MAE over the others) --")
for c in sorted(set(cls.values())):
    members = [n for n in exp if cls[n] == c]
    for rname in members:
        err = [pka(n, rname) - exp[n] for n in members if n != rname]
        if err:
            print(
                f"  {c:12s} ref {rname:22s} MAE {st.mean(map(abs, err)):.2f} mean {st.mean(err):+.2f} max {max(map(abs, err)):.1f}"
            )
print("\n-- dicarbonyls vs diethyl malonate --")
for n in ["dimethyl malonate", "acetylacetone", "ethyl acetoacetate", "Meldrum's acid"]:
    print(f"  {n:22s} {pka(n, 'diethyl malonate'):5.1f} ({exp[n]})")
