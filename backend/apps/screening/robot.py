"""Turn a screening campaign into liquid-handling instructions.

Spec (JSON) sent by the user:
{
  "reaction_volume_ul": 200,          # final volume per well (solvent fills up to it)
  "limiting_umol": 10,                # scale per well, for "equivalents" variables
  "solvent_source": "A1",             # rack position of the bulk solvent (optional)
  "variables": {
     "<var id>": {"mode": "equivalents", "stock_mM": 500, "source": "B1"},
     "<var id>": {"mode": "concentration", "stock_mM": 100, "source": "B2"},   # final mM in well
     "<var id>": {"mode": "levels", "volume_ul": 20, "sources": {"THF": "C1", "DMF": "C2"}},
     "<var id>": {"mode": "plate"}      # set per plate (temperature, time): not pipetted
  }
}
"""

from __future__ import annotations

import csv
import io
from collections import defaultdict

MIN_VOLUME_UL = 1.0


def plan(campaign, spec: dict) -> dict:
    variables = {str(v.id): v for v in campaign.variables.all()}
    vol_total = float(spec.get("reaction_volume_ul", 200))
    scale = float(spec.get("limiting_umol", 10))
    vspec = spec.get("variables") or {}
    steps, warnings = [], []
    plate_values: dict[tuple, set] = defaultdict(set)

    runs = list(campaign.runs.exclude(status="skipped").order_by("index"))
    if not runs:
        raise ValueError("The campaign has no runs.")
    for run in runs:
        dest = run.well or _well_for(run.index)
        plate = run.plate or 1
        used = 0.0
        for vid, var in variables.items():
            s = vspec.get(vid) or {"mode": "plate"}
            val = run.factors.get(vid)
            mode = s.get("mode")
            if mode == "plate":
                plate_values[(plate, var.name)].add(str(val))
                continue
            if mode == "equivalents":
                stock = float(s["stock_mM"])  # mM = µmol/mL
                vol = float(val) * scale / stock * 1000
                steps.append(
                    _step(run, plate, dest, s.get("source", ""), vol, f"{var.name} {val} eq")
                )
            elif mode == "concentration":
                vol = float(val) / float(s["stock_mM"]) * vol_total
                steps.append(
                    _step(run, plate, dest, s.get("source", ""), vol, f"{var.name} {val} mM")
                )
            elif mode == "levels":
                src = (s.get("sources") or {}).get(str(val))
                if not src:
                    warnings.append(f"Run {run.index}: no source position for {var.name} = {val}.")
                    continue
                vol = float(s.get("volume_ul", 0))
                steps.append(_step(run, plate, dest, src, vol, f"{var.name} = {val}"))
            else:
                continue
            used += steps[-1]["volume_ul"]
            if steps[-1]["volume_ul"] < MIN_VOLUME_UL:
                warnings.append(
                    f"Run {run.index} ({dest}): {var.name} needs {steps[-1]['volume_ul']:.2f} µL, "
                    f"below {MIN_VOLUME_UL} µL. Use a more dilute stock."
                )
        fill = vol_total - used
        if fill < -1e-6:
            warnings.append(
                f"Run {run.index} ({dest}): reagents exceed the well volume by {-fill:.1f} µL. "
                "Use more concentrated stocks or a larger volume."
            )
        elif fill > 0 and spec.get("solvent_source"):
            steps.append(_step(run, plate, dest, spec["solvent_source"], fill, "solvent (fill)"))

    for (plate, name), vals in plate_values.items():
        if len(vals) > 1:
            warnings.append(
                f"Plate {plate}: {name} varies between wells ({', '.join(sorted(vals))}) "
                "but cannot be pipetted. Split runs by plate or block."
            )

    totals: dict[str, float] = defaultdict(float)
    for st in steps:
        totals[st["source"]] += st["volume_ul"]
    return {
        "steps": steps,
        "warnings": warnings,
        "source_totals_ul": {k: round(v * 1.1, 1) for k, v in totals.items()},  # +10 % dead volume
        "plates": sorted({st["plate"] for st in steps}),
    }


def _well_for(index: int) -> str:
    i = index - 1
    return f"{'ABCDEFGH'[(i // 12) % 8]}{i % 12 + 1}"


def _step(run, plate, dest, source, vol, label) -> dict:
    return {
        "run": run.index,
        "plate": plate,
        "dest": dest,
        "source": source,
        "volume_ul": round(float(vol), 2),
        "component": label,
    }


def worklist_csv(p: dict) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(
        [
            "Step",
            "Run",
            "SourceLabware",
            "SourceWell",
            "DestLabware",
            "DestWell",
            "Volume_uL",
            "Component",
        ]
    )
    for i, s in enumerate(p["steps"], 1):
        w.writerow(
            [
                i,
                s["run"],
                "StockRack",
                s["source"],
                f"Plate{s['plate']}",
                s["dest"],
                s["volume_ul"],
                s["component"],
            ]
        )
    return buf.getvalue()


def opentrons_protocol(
    campaign, p: dict, *, rack: str, plate_type: str, small_pipette: str, large_pipette: str
) -> str:
    steps = [s for s in p["steps"] if s["volume_ul"] > 0]
    lines = [
        "# Generated by CheMTlab. Review volumes, labware and positions before running.",
        f"# Campaign: {campaign.title}",
        "from opentrons import protocol_api",
        "",
        "metadata = {",
        f"    'protocolName': {campaign.title[:60]!r},",
        "    'author': 'CheMTlab',",
        "    'apiLevel': '2.15',",
        "}",
        "",
        "STEPS = [  # (plate, source_well, dest_well, volume_ul, label)",
    ]
    lines += [
        f"    ({s['plate']}, {s['source']!r}, {s['dest']!r}, {s['volume_ul']}, {s['component']!r}),"
        for s in steps
    ]
    plates = p["plates"] or [1]
    lines += [
        "]",
        "",
        "",
        "def run(protocol: protocol_api.ProtocolContext):",
        f"    rack = protocol.load_labware({rack!r}, 1)",
        "    tips20 = protocol.load_labware('opentrons_96_tiprack_20ul', 4)",
        "    tips300 = protocol.load_labware('opentrons_96_tiprack_300ul', 7)",
        "    plates = {",
    ]
    for i, pl in enumerate(plates[:3]):
        lines.append(f"        {pl}: protocol.load_labware({plate_type!r}, {2 + i * 3}),")
    lines += [
        "    }",
        f"    small = protocol.load_instrument({small_pipette!r}, 'left', tip_racks=[tips20])",
        f"    large = protocol.load_instrument({large_pipette!r}, 'right', tip_racks=[tips300])",
        "    for plate, src, dest, vol, label in STEPS:",
        "        if plate not in plates:",
        "            protocol.pause(f'Load plate {plate} and resume')",
        "            continue",
        "        pip = small if vol <= 20 else large",
        "        protocol.comment(f'{label}: {vol} uL {src} -> {dest}')",
        "        pip.transfer(vol, rack[src], plates[plate][dest], new_tip='always')",
        "",
    ]
    if len(plates) > 3:
        lines.insert(0, "# NOTE: more than 3 plates; only the first 3 are loaded at once.")
    return "\n".join(lines)
