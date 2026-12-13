"""S1 and T1 energies (and the singlet–triplet gap) from excited-state g-xTB (ΔSCF).

Grimme lab, "Screening of OLED emitters by excited-state general extended tight-binding"
(ChemRxiv 2026, doi:10.26434/chemrxiv.15013339; github.com/grimme-lab/SI-OLEDgxtb). The
`xtb_ST-gxtb` binary and its parameter file are licensed CC BY-NC-SA 4.0 (non-commercial), so
CheMTlab never ships them: an administrator installs them and points CheMTlab at them:

    CHEMTLAB_GXTB_ST=/opt/gxtb/xtb_ST-gxtb          (or xtb_ST-gxtb on the PATH)
    CHEMTLAB_GXTB_PARAM=/opt/gxtb/gxtb-030926-release.toml   (or gxtbPARAM)

On Windows, CHEMTLAB_GXTB_ST can be a .cmd launcher that runs the Linux binary in WSL (like
sTDA's); the parameter path is then the WSL path, passed on the command line.

Recipe of the paper's examples, at one (ground-state) geometry:
- S0: spin-polarised (`--spinpol`, .UHF 0); its `xtbrestart` seeds the excited states;
- S1 and T1: maximum-overlap ΔSCF (`--mom .OCC`) from HOMO, HOMO−1 to LUMO, LUMO+1 (HL, H1L,
  HL1, H1L1), S1 as the broken-symmetry open-shell singlet (.UHF 0), T1 with .UHF 2;
- each state is the lowest of its four that converged and did not fall back to S0.
.OCC holds two lines (α, β) of six occupations: HOMO−2, HOMO−1, HOMO, LUMO, LUMO+1, LUMO+2.
"""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

EV = 27.211386245988
RUN_TIMEOUT = 20 * 60  # one SCF
COLLAPSED_EV = 0.05  # an "excited state" this close to S0 fell back to the ground state

GROUND = "1 1 1 0 0 0"
# (from, to) of the excited electron in the six-orbital window
CONFIGS = {"HL": (2, 3), "H1L": (1, 3), "HL1": (2, 4), "H1L1": (1, 4)}

# dielectric constants for CPCM (the ALPB solvent names of the rest of the studio)
EPSILON = {
    "water": 78.36, "h2o": 78.36, "acetonitrile": 35.69, "dmso": 46.83, "dmf": 37.22,
    "methanol": 32.61, "ethanol": 24.85, "acetone": 20.49, "thf": 7.43, "ch2cl2": 8.93,
    "chcl3": 4.71, "toluene": 2.37, "benzene": 2.27, "hexane": 1.88, "ether": 4.24,
    "ethylacetate": 5.99, "cs2": 2.61, "octanol": 9.86, "phenol": 12.4, "furane": 2.94,
    "dioxane": 2.21,
}  # fmt: skip


def binary() -> str | None:
    env = os.environ.get("CHEMTLAB_GXTB_ST")
    if env and Path(env).exists():
        return env
    return shutil.which("xtb_ST-gxtb")


def param() -> str | None:
    p = os.environ.get("CHEMTLAB_GXTB_PARAM") or os.environ.get("gxtbPARAM")
    # on a Windows workstation the Linux binary runs through WSL: a /mnt/… or /home/… path
    wsl = os.name == "nt" and bool(p) and p.startswith("/")
    return p if p and (wsl or Path(p).exists()) else None


def available() -> bool:
    return bool(binary() and param())


def occupations(state: str, config: str) -> str:
    """The .OCC file: S1 moves one α electron, T1 one β electron (into an α orbital)."""
    i, j = CONFIGS[config]
    a, b = [1, 1, 1, 0, 0, 0], [1, 1, 1, 0, 0, 0]
    if state == "S1":
        a[i], a[j] = 0, 1
    else:
        a[j], b[i] = 1, 0
    return " ".join(map(str, a)) + "\n" + " ".join(map(str, b)) + "\n"


def parse(out: str) -> dict:
    """Total energy (Eh) and <S**2> of one run."""
    res: dict = {}
    m = re.findall(r"\|\s*TOTAL ENERGY\s+(-?\d+\.\d+)\s+Eh", out)
    if m:
        res["energy_eh"] = float(m[-1])
    k = out.rfind("Spin contamination")
    if k >= 0:
        for line in out[k:].splitlines()[1:8]:
            nums = re.findall(r"-?\d+\.\d+", line)
            if len(nums) >= 3:
                res["s2"] = float(nums[0])
                break
    res["scf_failed"] = "SCF not converged" in out or "did not converge" in out
    return res


def pick(states: list[dict], s0_eh: float) -> dict | None:
    """The lowest state that converged and is not the ground state again."""
    ok = [
        s
        for s in states
        if s.get("energy_eh") is not None
        and not s.get("scf_failed")
        and (s["energy_eh"] - s0_eh) * EV > COLLAPSED_EV
    ]
    return min(ok, key=lambda s: s["energy_eh"]) if ok else None


def summarise(s0_eh: float, runs: list[dict]) -> dict:
    out: dict = {"s0_eh": s0_eh, "runs": []}
    for r in runs:
        row = {k: r.get(k) for k in ("state", "config", "s2")}
        if r.get("energy_eh") is not None:
            row["ev"] = round((r["energy_eh"] - s0_eh) * EV, 3)
        row["ok"] = r.get("energy_eh") is not None and not r.get("scf_failed")
        row["collapsed"] = row["ok"] and row.get("ev", 1) <= COLLAPSED_EV
        out["runs"].append(row)
    for state in ("S1", "T1"):
        best = pick([r for r in runs if r["state"] == state], s0_eh)
        if best:
            out[f"{state.lower()}_ev"] = round((best["energy_eh"] - s0_eh) * EV, 3)
            out[f"{state.lower()}_config"] = best["config"]
            out[f"{state.lower()}_s2"] = best.get("s2")
    if "s1_ev" in out and "t1_ev" in out:
        out["delta_est_ev"] = round(out["s1_ev"] - out["t1_ev"], 3)
    return out


def run(job, work: Path) -> None:
    """S0, then S1 and T1 from four orbital pairs each, at the job's geometry."""
    from .compute import _run_low

    o = job.options or {}
    exe, prm = binary(), param()
    if not exe or not prm:
        job.status, job.error = "failed", "excited-state g-xTB is not installed on this server."
        return
    eps = EPSILON.get(str(o.get("solvent") or "").lower().replace(" ", ""))
    solv = ["--cpcm", str(eps)] if eps else []
    nprocs = str(max(1, int(o.get("nprocs", 2))))
    env = {**os.environ, "gxtbPARAM": prm, "OMP_NUM_THREADS": nprocs, "OMP_STACKSIZE": "2G"}
    charge = int(o.get("charge", 0))

    def calc(name: str, uhf: int, occ: str | None, restart: Path | None) -> tuple[dict, Path]:
        d = work / name
        d.mkdir(parents=True)
        (d / "struc.xyz").write_text(job.input_xyz, encoding="utf-8")
        (d / ".UHF").write_text(f"{uhf}\n")
        if charge:
            (d / ".CHRG").write_text(f"{charge}\n")
        if restart is not None:
            shutil.copy(restart, d / "xtbrestart")
        args = [exe, "struc.xyz", "--gxtb", prm]
        if occ is None:
            args.append("--spinpol")
        else:
            (d / ".OCC").write_text(occ)
            args += ["--mom", ".OCC"]
        proc = _run_low(  # noqa: S603 - fixed argument list
            [*args, *solv],
            cwd=d,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=RUN_TIMEOUT,
            env=env,
        )
        text = (proc.stdout or "") + (proc.stderr or "")
        res = parse(text)
        if proc.returncode != 0:
            res["scf_failed"] = True
        logs.append(f"--- {name} (exit {proc.returncode}) ---\n" + text[-4000:])
        return res, d

    logs: list[str] = []
    try:
        s0, d0 = calc("S0", 0, None, None)
        if s0.get("energy_eh") is None or s0.get("scf_failed"):
            job.status = "failed"
            job.error = "The g-xTB ground state did not converge (see the log)."
            return
        restart = d0 / "xtbrestart"
        keep = work / "s0_xtbrestart"  # each excited run overwrites its own copy
        if restart.exists():
            shutil.copy(restart, keep)
        runs = []
        for state, uhf in (("S1", 0), ("T1", 2)):
            for config in CONFIGS:
                r, _ = calc(
                    f"{state}_{config}",
                    uhf,
                    occupations(state, config),
                    keep if keep.exists() else None,
                )
                runs.append({**r, "state": state, "config": config})
        job.results = {**summarise(s0["energy_eh"], runs), "method": "excited-state g-xTB (ΔSCF)"}
        job.energy_eh = s0["energy_eh"]
        job.result_xyz = job.input_xyz  # one geometry: every state is vertical at it
        if "s1_ev" not in job.results and "t1_ev" not in job.results:
            job.status, job.error = "failed", "No excited state converged (see the log)."
        else:
            job.status = "done"
    finally:
        job.log = "\n".join(logs)[-200_000:]
