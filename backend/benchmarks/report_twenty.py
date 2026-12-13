# ruff: noqa: E501 - markdown table rows
"""Markdown report of the twenty-category benchmark: python benchmarks/report_twenty.py DIR > out.md

Barriers in kcal/mol, measured from the reaction complex (ΔE‡) unless a reference is measured
from the separated reactants ("overall"). Columns: the search at GFN2-xTB and at GFN1-xTB (each
its own geometries), then OMNI-P3x and g-xTB single points on the GFN2 geometries. ✗: that
search did not pass its checks (wrong TS, no profile): no barrier, left out of the errors.
"""

from __future__ import annotations

import json
import sys
from collections import defaultdict
from pathlib import Path

from analyse import problems
from cases_more import REFS
from props import ITEMS


def load(d: Path, pattern: str) -> list[dict]:
    out = []
    for f in sorted(d.glob(pattern)):
        out += [json.loads(x) for x in f.read_text(encoding="utf-8").splitlines() if x.strip()]
    return out


def ref_text(r: dict | None) -> str:
    if not r:
        return ""
    if "overall" in r:
        return f"{r['overall']:g} (from reactants)"
    if "value" in r:
        return f"{r['value']:g}"
    return f"{r['low']:g}-{r['high']:g}"


def ref_mid(r: dict | None) -> float | None:
    if not r:
        return None
    if "overall" in r:
        return r["overall"]
    return r.get("value", (r.get("low", 0) + r.get("high", 0)) / 2 if "low" in r else None)


def fmt(x) -> str:
    return "" if x is None else x if isinstance(x, str) else f"{x:.1f}"


def barriers(rows: list[dict]) -> list[str]:
    by: dict[str, dict] = defaultdict(dict)
    meta: dict[str, dict] = {}
    for d in rows:
        by[d["name"]][d.get("method", "gfn2")] = d
        meta[d["name"]] = d
    cats: dict[str, list[str]] = defaultdict(list)
    for name, d in meta.items():
        cats[d.get("category", "?")].append(name)
    lines = []
    errs = defaultdict(list)  # method -> |error| vs references
    agree = defaultdict(list)  # method -> |difference| from OMNI-P3x
    passed = total = 0
    for cat in sorted(cats, key=lambda c: int(c.split(".")[0])):
        lines += [f"\n### {cat}\n",
                  "| Reaction | GFN2 | GFN1 | OMNI-P3x//GFN2 | g-xTB//GFN2 | Reference | Result |",
                  "|---|---|---|---|---|---|---|"]  # fmt: skip
        for name in cats[cat]:
            m = by[name]
            g2, g1 = m.get("gfn2") or {}, m.get("gfn1") or {}
            ref = g2.get("ref") or g1.get("ref") or REFS.get(name)
            key = "overall" if ref and "overall" in ref else "barrier"
            f2, f1 = g2.get("first") or {}, g1.get("first") or {}
            rs = g2.get("rescore") or {}
            if (g2 or g1).get("family") == "rotation":  # a scan only: its highest point
                key = "scan_barrier"
            vals = {
                "gfn2": f2.get(key),
                "gfn1": f1.get(key),
                "omnip3x": (rs.get("omnip3x") or {}).get(key),
                "gxtb": (rs.get("gxtb") or {}).get(key),
            }
            bad = {"gfn2": bool(g2) and bool(problems(g2)), "gfn1": bool(g1) and bool(problems(g1))}
            if bad["gfn2"]:  # the re-scored structures are the GFN2 search's: wrong TS, no barrier
                vals["omnip3x"] = vals["gxtb"] = None
            if bad["gfn2"]:
                vals["gfn2"] = None
            if bad["gfn1"]:
                vals["gfn1"] = None
            mid = ref_mid(ref)
            for k, v in vals.items():
                if v is not None and mid is not None:
                    errs[k].append(abs(v - mid))
                if v is not None and vals["omnip3x"] is not None and k != "omnip3x":
                    agree[k].append(abs(v - vals["omnip3x"]))
            notes = []
            for meth, d in (("GFN2", g2), ("GFN1", g1)):
                if not d:
                    continue
                total += 1
                p = problems(d)
                if not p:
                    passed += 1
                else:
                    notes.append(f"{meth}: {p[0][:90]}")
            done = "scan barrier (both)" if key == "scan_barrier" else "TS found and checked (both)"
            result = "; ".join(notes) or done
            vals = {k: ("✗" if v is None and bad.get(k) else v) for k, v in vals.items()}
            lines.append(
                f"| {name} | {fmt(vals['gfn2'])} | {fmt(vals['gfn1'])} | {fmt(vals['omnip3x'])} "
                f"| {fmt(vals['gxtb'])} | {ref_text(ref)} | {result} |"
            )
    head = [
        f"Searches that ended with a checked TS and profile: **{passed}/{total}**.\n",
        "| Method | Mean abs. error vs references (n) | Mean abs. difference from OMNI-P3x (n) |",
        "|---|---|---|",
    ]
    for k, label in (("gfn2", "GFN2-xTB search"), ("gfn1", "GFN1-xTB search"),
                     ("omnip3x", "OMNI-P3x // GFN2"), ("gxtb", "g-xTB // GFN2")):  # fmt: skip
        e, a = errs.get(k, []), agree.get(k, [])
        es = f"{sum(e) / len(e):.1f} ({len(e)})" if e else "–"
        as_ = f"{sum(a) / len(a):.1f} ({len(a)})" if a else "–"
        head.append(f"| {label} | {es} | {as_} |")
    return head + lines


def props(rows: list[dict]) -> list[str]:
    lines = []
    by: dict[str, list[dict]] = defaultdict(list)
    for d in rows:
        by[d["cat"]].append(d)
    for cat in sorted(by, key=lambda c: (c[0] == "t", c)):
        lines.append(f"\n### {cat}\n")
        rs = by[cat]
        if cat.startswith("5."):
            lines += ["| Molecule | g-xTB ΔE_ST (S1, T1) | sTDA S1 − xTB T1 | OMNI-P3x S1 | Reference | Notes |",
                      "|---|---|---|---|---|---|"]  # fmt: skip
            for d in rs:
                g = (f"{d['gxtb_dest_ev']:.2f} ({d['gxtb_s1_ev']:.2f}, {d['gxtb_t1_ev']:.2f})"
                     if d.get("gxtb_dest_ev") is not None else "")  # fmt: skip
                lines.append(f"| {d['name']} | {g} | {fmt2(d.get('stda_dest_ev'))} | "
                             f"{fmt2(d.get('mlp_s1_ev'))} | {fmt2(d.get('ref'))} | {note(d)} |")  # fmt: skip
        elif cat.startswith("6."):
            lines += ["| Molecule | sTDA λmax (S1) nm | OMNI-P3x λmax (S1) nm | Reference nm | Notes |",
                      "|---|---|---|---|---|"]  # fmt: skip
            for d in rs:
                lines.append(f"| {d['name']} | {d.get('stda_lambda_max_nm')} ({d.get('stda_s1_nm')}) | "
                             f"{d.get('mlp_lambda_max_nm')} ({d.get('mlp_s1_nm')}) | {d.get('ref')} | {note(d)} |")  # fmt: skip
        elif cat.startswith("7."):
            lines += [
                "| Molecule | E(ox) V vs SCE | E(red) | E_T eV | Reference E(ox) | Error |",
                "|---|---|---|---|---|---|",
            ]
            for d in rs:
                err = f"{d['e_ox'] - d['ref']:+.2f}" if d.get("e_ox") is not None else ""
                lines.append(f"| {d['name']} | {fmt2(d.get('e_ox'))} | {fmt2(d.get('e_red'))} | "
                             f"{fmt2(d.get('e_t'))} | {d['ref']} | {err or note(d)} |")  # fmt: skip
        elif cat.startswith("15."):
            lines += [
                "| Molecule | pKa (xtb, isodesmic) | Reference | Error | Notes |",
                "|---|---|---|---|---|",
            ]
            for d in rs:
                err = f"{d['pka'] - d['ref']:+.1f}" if d.get("pka") is not None else ""
                lines.append(f"| {d['name']} | {fmt(d.get('pka'))} | {d['ref']} | {err} | "
                             f"{d.get('warning') or note(d)} |")  # fmt: skip
        elif cat.startswith("20."):
            lines += [
                "| Bond | ΔH298 kcal/mol | Reference | Error | Notes |",
                "|---|---|---|---|---|",
            ]
            for d in rs:
                b = (d.get("bonds") or [{}])[0] or {}
                h = b.get("dH") if isinstance(b, dict) else None
                err = f"{h - d['ref']:+.1f}" if isinstance(h, (int, float)) else ""
                lines.append(f"| {d['name']} | {fmt(h) if isinstance(h, (int, float)) else json.dumps(b)[:80]} "
                             f"| {d['ref']} | {err} | {note(d)} |")  # fmt: skip
        else:
            lines += ["| Molecule | Result | Notes |", "|---|---|---|"]
            for d in rs:
                js = d.get("jobs") or []
                res = "; ".join(f"{j['kind']} {j['status']}, {j['conformers']} conformers"
                                + (f", S1 {j['s1_ev']} eV" if j.get("s1_ev") else "")
                                for j in js)  # fmt: skip
                lines.append(f"| {d['name']} | {res} | {note(d)} |")
    return lines


def fmt2(x) -> str:
    return "" if x is None else f"{x:.2f}"


# property items with no result: why (shown in the table instead of a value)
NOT_DONE = {
    "ibuprofen": "stopped on request after 3 h 40 min (CREST in WSL, 4 threads): no result",
}


def note(d: dict) -> str:
    if d.get("not_done"):
        return d["not_done"]
    if d.get("error"):
        return "error: " + d["error"].strip().splitlines()[-1][:120]
    f = d.get("failed") or []
    return "; ".join(f"{x['role']} failed: {(x.get('error') or '')[:80]}" for x in f)


def main() -> None:
    d = Path(sys.argv[1])
    out = ["# Twenty-category benchmark\n", "## Barriers (Find a TS)\n"]
    out += barriers(load(d, "twenty-*.jsonl"))
    rows = load(d, "props*.jsonl")
    have = {(r["cat"], r["name"]) for r in rows}
    for it in ITEMS:  # every planned item gets a row, run or not
        if (it["cat"], it["name"]) not in have:
            rows.append({"cat": it["cat"], "name": it["name"], "ref": it.get("ref"),
                         "not_done": NOT_DONE.get(it["name"], "not run")})  # fmt: skip
    out += ["\n## Properties\n"] + props(rows)
    sys.stdout.reconfigure(encoding="utf-8")
    print("\n".join(out))


if __name__ == "__main__":
    main()
