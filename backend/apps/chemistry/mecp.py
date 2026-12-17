"""The S0/T1 minimum-energy crossing point (MECP) of a triplet molecule or biradical, with xtb.

Where intersystem crossing happens: the lowest point at which the singlet (S0) and triplet (T1)
surfaces have the same energy. A triplet biradical (the 1,4-biradical of a Paternò–Büchi
reaction or a triplet [2+2]) reaches its singlet products only through such a crossing.

CREST has no MECP mode, so the crossing is optimised here with xtb gradients on both surfaces:
- T1: GFN2-xTB with two unpaired electrons (--uhf 2), spin-polarised when the search is;
- S0: GFN2-xTB closed shell (--uhf 0) at an electronic temperature (--etemp, 300 K by default,
  500–1000 K or more near a biradical). The Fermi smearing gives fractional occupations, which
  mimics the open-shell singlet character of the biradical and stops the SCF oscillating there.

The optimiser is Harvey's projected-gradient method (Harvey, Aschi, Schwarz, Koch, Theor. Chem.
Acc. 1998, 99, 95), as in his MECP program: the effective gradient
    G = 140 · (E1 − E2) · x̂  +  (g1 − (g1·x̂) x̂),   x̂ = (g1 − g2) / |g1 − g2|
drives the energy gap to zero along the difference gradient and minimises the energy in the
other directions, with BFGS steps (at most 0.1 bohr per coordinate) and the same convergence
criteria as his program.
"""

from __future__ import annotations

import math
import os
from collections.abc import Callable
from pathlib import Path

BOHR = 0.529177210903  # Å
KCAL = 627.5094740631

# Harvey's MECP program: the weight of the gap, the largest step, and the convergence criteria
GAP_WEIGHT = 140.0
MAX_STEP = 0.1  # bohr
T_GAP = 5e-5  # Eh
T_DX_MAX, T_DX_RMS = 4e-3, 2.5e-3  # bohr
T_G_MAX, T_G_RMS = 7e-4, 5e-4  # Eh/bohr
MAX_ITER = 200

Surfaces = Callable[[list[float]], tuple[float, list[float], float, list[float]]]


def effective_gradient(e1: float, g1: list[float], e2: float, g2: list[float]) -> list[float]:
    """Harvey's gradient on the seam: the gap along the difference gradient, the energy of
    surface 1 in every other direction."""
    dg = [a - b for a, b in zip(g1, g2, strict=True)]
    n = math.sqrt(sum(x * x for x in dg)) or 1.0
    x = [v / n for v in dg]
    along = sum(a * b for a, b in zip(g1, x, strict=True))
    return [GAP_WEIGHT * (e1 - e2) * xi + (gi - along * xi) for xi, gi in zip(x, g1, strict=True)]


def optimise(x0: list[float], surfaces: Surfaces, max_iter: int = MAX_ITER, log=None) -> dict:
    """Minimise on the seam from x0 (flat coordinates in bohr). `surfaces(x)` returns
    (E1, g1, E2, g2) in Eh and Eh/bohr. Returns the crossing, both energies and the trace."""
    n = len(x0)
    x = list(x0)
    e1, g1, e2, g2 = surfaces(x)
    G = effective_gradient(e1, g1, e2, g2)
    H = [[0.7 if i == j else 0.0 for j in range(n)] for i in range(n)]  # inverse Hessian, bohr²/Eh
    trace = []
    converged = False
    dx = [0.0] * n
    for it in range(1, max_iter + 1):
        step = [-sum(H[i][j] * G[j] for j in range(n)) for i in range(n)]
        big = max(abs(s) for s in step) or 0.0
        if big > MAX_STEP:
            step = [s * MAX_STEP / big for s in step]
        x_new = [a + s for a, s in zip(x, step, strict=True)]
        e1n, g1n, e2n, g2n = surfaces(x_new)
        G_new = effective_gradient(e1n, g1n, e2n, g2n)
        # BFGS update of the inverse Hessian (skipped when the curvature condition fails)
        y = [a - b for a, b in zip(G_new, G, strict=True)]
        sy = sum(a * b for a, b in zip(step, y, strict=True))
        if sy > 1e-10:
            Hy = [sum(H[i][j] * y[j] for j in range(n)) for i in range(n)]
            yHy = sum(a * b for a, b in zip(y, Hy, strict=True))
            for i in range(n):
                for j in range(n):
                    H[i][j] += (sy + yHy) * step[i] * step[j] / (sy * sy) - (
                        Hy[i] * step[j] + step[i] * Hy[j]
                    ) / sy
        dx = step
        x, e1, g1, e2, g2, G = x_new, e1n, g1n, e2n, g2n, G_new
        gap = abs(e1 - e2)
        gmax = max(abs(v) for v in G)
        grms = math.sqrt(sum(v * v for v in G) / n)
        dmax = max(abs(v) for v in dx)
        drms = math.sqrt(sum(v * v for v in dx) / n)
        trace.append(
            {
                "it": it,
                "e1": e1,
                "e2": e2,
                "gap_kcal": round((e1 - e2) * KCAL, 4),
                "gmax": round(gmax, 6),
                "dmax": round(dmax, 5),
            }  # fmt: skip
        )
        if log:
            log(trace[-1])
        if (
            gap < T_GAP
            and gmax < T_G_MAX
            and grms < T_G_RMS
            and dmax < T_DX_MAX
            and drms < T_DX_RMS
        ):
            converged = True
            break
    return {"x": x, "e1": e1, "e2": e2, "converged": converged, "iterations": len(trace),
            "trace": trace}  # fmt: skip


# --- xtb on the two surfaces ----------------------------------------------------------------


def parse_gradient(text: str, n: int) -> list[float]:
    """The last gradient block of xtb's Turbomole-format `gradient` file (Eh/bohr, flat)."""
    lines = [ln for ln in text.splitlines() if ln.strip()]
    body = []
    for k, ln in enumerate(lines):
        if ln.strip().startswith("cycle"):
            body = lines[k + 1 + n : k + 1 + 2 * n]
    if len(body) != n:
        raise ValueError("xtb wrote no gradient")
    return [float(v.replace("D", "E")) for ln in body for v in ln.split()[:3]]


def _flags(o: dict) -> list[str]:
    from . import compute

    flags = list(compute.METHODS.get(o.get("method", "gfn2"), compute.METHODS["gfn2"])[0])
    flags += ["--chrg", str(int(o.get("charge", 0)))]
    if o.get("solvent"):
        flags += ["--alpb", str(o["solvent"])]
    return flags


def xtb_surfaces(work: Path, sym: list[str], o: dict) -> Surfaces:
    """S0 (with Fermi smearing at o["etemp"] K) and T1 (two unpaired electrons) for x in bohr."""
    from . import compute

    xtb = compute.binary("xtb")
    if not xtb:
        raise RuntimeError("xtb is not installed on this server.")
    etemp = int(o.get("etemp") or 300)
    # the triplet spin-polarised (without it GFN2-xTB puts T1 far too low and the two surfaces
    # barely cross), both surfaces with the same code (tblite)
    spin = ["--tblite", "--spinpol"] if o.get("spinpol", True) is not False else []
    nprocs = str(max(1, min(int(o.get("nprocs", 4)), (os.cpu_count() or 4))))

    def one(x: list[float], uhf: int, extra: list[str]) -> tuple[float, list[float]]:
        d = work / f"uhf{uhf}"
        d.mkdir(exist_ok=True)
        for f in ("gradient", "energy", "xtbrestart", "charges", "wbo"):
            (d / f).unlink(missing_ok=True)
        rows = "".join(
            f"{s} {x[3 * i] * BOHR:.8f} {x[3 * i + 1] * BOHR:.8f} {x[3 * i + 2] * BOHR:.8f}\n"
            for i, s in enumerate(sym)
        )
        (d / "geom.xyz").write_text(f"{len(sym)}\nmecp\n{rows}", encoding="utf-8")
        args = [xtb, "geom.xyz", "--grad", *_flags(o), "--uhf", str(uhf), "-P", nprocs, *spin]
        proc = compute._run_low(  # noqa: S603 - fixed argument list
            [*args, *extra],
            cwd=d,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=600,
            env={**os.environ, "OMP_STACKSIZE": "1G"},
        )
        e = compute._parse_energy(proc.stdout or "")
        if proc.returncode != 0 or e is None or not (d / "gradient").exists():
            surface = "S0" if uhf == 0 else "T1"
            raise RuntimeError(f"xtb failed on {surface}: {(proc.stdout or '')[-300:]}")
        return e, parse_gradient((d / "gradient").read_text(encoding="utf-8"), len(sym))

    def surfaces(x: list[float]):
        e_t, g_t = one(x, 2, [])
        e_s, g_s = one(x, 0, ["--etemp", str(etemp)])
        return e_t, g_t, e_s, g_s  # surface 1 is T1: the seam point minimises the triplet

    return surfaces


def run(job, work: Path) -> None:
    """An MECP job (xtb_opt with options["mecp"]): from its input geometry to the crossing."""
    from . import reactpath

    o = job.options or {}
    sym, pos = reactpath.parse_xyz(job.input_xyz)
    x0 = [c / BOHR for p in pos for c in p]
    lines: list[str] = []
    frames: list[str] = []

    def log(t):
        lines.append(
            f"{t['it']:4d}  E(T1) {t['e1']:.8f}  E(S0) {t['e2']:.8f}  gap {t['gap_kcal']:+.3f} "
            f"kcal/mol  |G|max {t['gmax']:.2e}  step {t['dmax']:.3f} bohr"
        )

    surfaces = xtb_surfaces(work, sym, o)
    seen: list[list[float]] = []

    def traced(x):
        seen.append(list(x))
        return surfaces(x)

    res = optimise(x0, traced, max_iter=int(o.get("mecp_max_iter", MAX_ITER)), log=log)
    for x in seen[:: max(1, len(seen) // 100)]:
        frames.append(_xyz(sym, x, "MECP search"))
    e_t, e_s = res["e1"], res["e2"]
    job.result_xyz = _xyz(sym, res["x"], "S0/T1 crossing (MECP)")
    job.energy_eh = (e_t + e_s) / 2
    etemp = int(o.get("etemp") or 300)
    job.results = {
        "method": "GFN2-xTB" if o.get("method", "gfn2") == "gfn2" else "GFN1-xTB",
        "mecp": {
            "e_t1": e_t,
            "e_s0": e_s,
            "gap_kcal": round((e_t - e_s) * KCAL, 3),
            "converged": res["converged"],
            "iterations": res["iterations"],
            "etemp": etemp,
            "trace": res["trace"][-200:],
        },
    }
    job.files = {"mecp-trajectory.xyz": "".join(frames)[-2_000_000:]}
    job.log = (
        f"MECP (S0/T1), Harvey projected gradient, xtb --grad; S0 at --etemp {etemp} K, "
        "T1 --uhf 2\n" + "\n".join(lines)
    )[-200_000:]
    if res["converged"]:
        job.status = "done"
    else:
        job.status, job.error = (
            "failed",
            f"The crossing search did not converge in {res['iterations']} steps (last gap "
            f"{(e_t - e_s) * KCAL:+.2f} kcal/mol). Try a higher S0 electronic temperature.",
        )


def _xyz(sym: list[str], x: list[float], comment: str) -> str:
    rows = "".join(
        f"{s} {x[3 * i] * BOHR:.6f} {x[3 * i + 1] * BOHR:.6f} {x[3 * i + 2] * BOHR:.6f}\n"
        for i, s in enumerate(sym)
    )
    return f"{len(sym)}\n{comment}\n{rows}"
