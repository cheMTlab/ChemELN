"""Calculations on the first excited singlet, S1, with excited-state g-xTB (ΔSCF).

xtb itself has no excited-state gradients. The excited-state g-xTB build (`xtb_ST-gxtb`, see
gxtb.py for licence and set-up) optimises in S1 by maximum-overlap ΔSCF: the HOMO→LUMO
open-shell singlet (.UHF 0, `--mom .OCC`), seeded from the converged S0 orbitals of the same
geometry. A search "from S1" (photochemistry where the triplet biradical falls apart, singlet
rearrangements such as santonin's) runs every one of its xtb calls this way:

- every call first converges S0 at its own geometry (with no restart file, or it would start
  from the previous S1 orbitals) and then S1 from it;
- optimisations, relaxed scans and gradients stay in S1 (checked: formaldehyde n→π* opens
  C=O from 1.21 to 1.27 Å);
- `--hess` and `--ohess` fall back to S0 in this build, so S1 frequencies come from a numerical
  Hessian of S1 gradients (central differences), written in xtb's own files (hessian,
  vibspectrum, g98.out) and output lines, so the rest of CheMTlab reads them unchanged;
- at the end S0 is converged at the final geometry: an "S1" within 0.05 eV of it has fallen back
  to the ground state, and the calculation stops with that message.
"""

from __future__ import annotations

import re
import subprocess  # noqa: S404 - fixed argument lists, no shell
from pathlib import Path

import numpy as np

from . import gxtb

OCC_S1 = gxtb.occupations("S1", "HL")  # HOMO → LUMO, broken-symmetry open-shell singlet
STEP = 0.005  # Å: finite-difference displacement for the Hessian
SCF_FAIL = "SCF not converged"
BOHR = 0.529177210903
AU_TO_CM = 5140.4871  # sqrt(Eh / (bohr² amu)) in cm⁻¹
COLLAPSED_EV = gxtb.COLLAPSED_EV
DROP_WITH_VALUE = {"--gfn", "--uhf", "--alpb", "--gbsa", "--chrg"}
DROP = {"--gfnff", "--tblite", "--spinpol"}


class S1Error(RuntimeError):
    pass


def available() -> bool:
    return gxtb.available()


def _energy(out: str) -> float | None:
    m = re.findall(r"TOTAL ENERGY\s+(-?\d+\.\d+)\s+Eh", out)
    return float(m[-1]) if m else None


def _split(args: list[str]) -> tuple[str, list[str], dict]:
    """xtb's arguments → (geometry file, task arguments, settings: charge, solvent)."""
    geom, rest = str(args[1]), [str(a) for a in args[2:]]
    task, conf, k = [], {"charge": "0", "solvent": ""}, 0
    while k < len(rest):
        a = rest[k]
        if a in DROP_WITH_VALUE:
            if a == "--chrg":
                conf["charge"] = rest[k + 1]
            if a in ("--alpb", "--gbsa"):
                conf["solvent"] = rest[k + 1]
            k += 2
            continue
        if a not in DROP:
            task.append(a)
        k += 1
    return geom, task, conf


class Runner:
    """state "S1": ΔSCF HOMO→LUMO open-shell singlet (MOM); "T1": the lowest triplet (.UHF 2,
    aufbau, spin-polarised); "S0": the spin-polarised ground state at the same level, the
    reference for adiabatic S0→S1 and S0→T1 energies."""

    def __init__(self, args: list[str], kw: dict, state: str = "S1"):
        exe, prm = gxtb.binary(), gxtb.param()
        if not (exe and prm):
            raise S1Error(
                "S1 needs excited-state g-xTB (xtb_ST-gxtb and its parameter file), which is "
                "not installed on this server."
            )
        self.exe, self.kw = exe, {**kw, "capture_output": True, "text": True}
        self.kw.setdefault("encoding", "utf-8")
        self.kw.setdefault("errors", "replace")
        self.cwd = Path(kw.get("cwd") or ".")
        self.geom, self.task, conf = _split(args)
        eps = gxtb.EPSILON.get(conf["solvent"].lower()) if conf["solvent"] else None
        self.state = state
        uhf = "2" if state == "T1" else "0"
        self.base = ["--gxtb", prm, "--uhf", uhf, "--chrg", conf["charge"]]
        self.base += ["--cpcm", str(eps)] if eps else []
        self.log: list[str] = []

    def _run(self, geom: str, extra: list[str], uhf: str | None = None):
        from .compute import spawn

        base = list(self.base)
        if uhf is not None:
            base[base.index("--uhf") + 1] = uhf
        return spawn([self.exe, geom, *extra, *base], **self.kw)

    def ground(self, task: list[str]) -> subprocess.CompletedProcess:
        """S0 or T1: an ordinary (aufbau, spin-polarised) g-xTB run of the task. At the end,
        a T1 optimisation also gets S0 at its final geometry (vertical phosphorescence)."""
        p = self._run(self.geom, [*task, "--spinpol"])
        if p.returncode or self.state != "T1" or "--input" in task:
            return p
        opt = "--opt" in task and (self.cwd / "xtbopt.xyz").exists()
        e_t1 = _energy(p.stdout or "")
        if e_t1 is not None:
            rst = self.cwd / "xtbrestart"
            keep = rst.read_bytes() if rst.exists() else None
            e_s0 = self.s0("xtbopt.xyz" if opt else self.geom)
            if keep is not None:
                rst.write_bytes(keep)
            p.stdout = (p.stdout or "") + _vertical("T1", e_s0)
        return p

    def s0(self, geom: str) -> float:
        (self.cwd / "xtbrestart").unlink(missing_ok=True)  # never start from S1 orbitals
        p = self._run(geom, ["--spinpol"], uhf="0")
        e = _energy(p.stdout or "")
        if p.returncode or e is None:
            raise S1Error(f"S0 (the start of the S1 calculation) did not converge at {geom}.")
        return e

    def s1(self, geom: str, extra: list[str]) -> subprocess.CompletedProcess:
        self.s0(geom)
        (self.cwd / ".OCC").write_text(OCC_S1, encoding="utf-8")
        p = self._run(geom, [*extra, "--mom", ".OCC"])
        # an optimisation whose S1 SCF stopped converging on the way (the ΔSCF orbitals
        # drifted): start again from its last geometry, with fresh S0 → S1 orbitals there
        last = self.cwd / "xtblast.xyz"
        for _retry in range(2):
            if not (p.returncode and "--opt" in extra and SCF_FAIL in (p.stdout or "")):
                break
            if not last.exists():
                break
            (self.cwd / geom).write_text(last.read_text(encoding="utf-8"), encoding="utf-8")
            last.unlink()
            self.s0(geom)
            (self.cwd / ".OCC").write_text(OCC_S1, encoding="utf-8")
            p = self._run(geom, [*extra, "--mom", ".OCC"])
        return p

    def check(self, geom: str, e_s1: float | None) -> str:
        """S0 at the final geometry: an S1 this close has fallen back to the ground state."""
        if e_s1 is None:
            return ""
        e_s0 = self.s0(geom)
        gap = (e_s1 - e_s0) * gxtb.EV
        if gap < COLLAPSED_EV:
            raise S1Error(
                f"The S1 calculation fell back to S0 at {geom} (S1 − S0 = {gap:.2f} eV): this "
                "geometry has no separate S1 at this level (near a conical intersection, or the "
                "HOMO→LUMO excitation is not the lowest one)."
            )
        return f"S1 − S0 at the final geometry: {gap:.2f} eV (ΔSCF, g-xTB)" + _vertical("S1", e_s0)

    # --- the numerical Hessian -------------------------------------------------------------

    def gradient(self, sym: list[str], ang: np.ndarray, name: str) -> tuple[float, np.ndarray]:
        from .tsopt import read_engrad, write_xyz

        (self.cwd / f"{name}.xyz").write_text(write_xyz(sym, ang), encoding="utf-8")
        p = self.s1(f"{name}.xyz", ["--grad"])
        if p.returncode or not (self.cwd / f"{name}.engrad").exists():
            raise S1Error("An S1 gradient failed while building the Hessian.")
        return read_engrad(self.cwd / f"{name}.engrad")

    def hessian(self, geom: str) -> subprocess.CompletedProcess:
        from .thermo import MASSES, thermo
        from .tsopt import read_xyz

        xyz = (self.cwd / geom).read_text(encoding="utf-8", errors="replace")
        sym, ang = read_xyz(xyz)
        n3 = ang.size
        e0, g0 = self.gradient(sym, ang, "s1ref")
        h = np.zeros((n3, n3))
        flat = ang.ravel()
        for i in range(n3):
            plus, minus = flat.copy(), flat.copy()
            plus[i] += STEP
            minus[i] -= STEP
            _ep, gp = self.gradient(sym, plus.reshape(-1, 3), "s1disp")
            _em, gm = self.gradient(sym, minus.reshape(-1, 3), "s1disp")
            h[i] = (gp - gm) / (2 * STEP / BOHR)
        h = 0.5 * (h + h.T)
        rows = "\n".join(
            "".join(f"{v:16.10f}" for v in h.ravel()[k : k + 5]) for k in range(0, n3 * n3, 5)
        )
        (self.cwd / "hessian").write_text(f"$hessian\n{rows}\n", encoding="utf-8")
        masses = np.array([MASSES.get(s, 12.0) for s in sym])
        freqs, modes = frequencies(h, ang, masses)
        _write_vib(self.cwd, sym, ang, freqs, modes)
        th = thermo(xyz, [float(f) for f in freqs[6:]], e0, multiplicity=1)
        note = self.check(geom, e0)
        out = (
            "S1 frequencies: numerical Hessian of S1 gradients (excited-state g-xTB, ΔSCF)\n"
            " projected vibrational frequencies (cm⁻¹)\n"
            + "\n".join(
                "eigval : " + " ".join(f"{f:9.2f}" for f in freqs[k : k + 6])
                for k in range(0, len(freqs), 6)
            )
            + "\n reduced masses\n"
            f"         :: zero point energy        {th['zpe']:.12f} Eh   ::\n"
            f"          | TOTAL ENERGY             {e0:.12f} Eh   |\n"
            f"          | TOTAL ENTHALPY           {th['h_qh']:.12f} Eh   |\n"
            f"          | TOTAL FREE ENERGY        {th['g_qh']:.12f} Eh   |\n"
            f"          | GRADIENT NORM            {float(np.linalg.norm(g0)):.12f} Eh/α |\n"
            f"{note}\n"
        )
        return subprocess.CompletedProcess([self.exe, geom, "--hess"], 0, out, "")

    # --- one xtb call, done in S1 --------------------------------------------------------

    def run(self) -> subprocess.CompletedProcess:
        task = list(self.task)
        if self.state in ("S0", "T1"):
            return self.ground(task)
        if "--ohess" in task:
            k = task.index("--ohess")
            level = task[k + 1] if k + 1 < len(task) and not task[k + 1].startswith("-") else ""
            opt = [*task[:k], "--opt", *([level] if level else []), *task[k + 1 + bool(level) :]]
            p = self.s1(self.geom, opt)
            if p.returncode or not (self.cwd / "xtbopt.xyz").exists():
                return p
            h = self.hessian("xtbopt.xyz")
            h.stdout = (p.stdout or "")[-6000:] + "\n" + h.stdout
            return h
        if "--hess" in task:
            return self.hessian(self.geom)
        p = self.s1(self.geom, task)
        if p.returncode:
            return p
        final = "xtbopt.xyz" if (self.cwd / "xtbopt.xyz").exists() and "--opt" in task else None
        is_scan = "--input" in task and "--opt" in task and (self.cwd / "xtbscan.log").exists()
        if not is_scan:
            note = self.check(final or self.geom, _energy(p.stdout or ""))
            p.stdout = (p.stdout or "") + f"\n{note}\n"
        return p


def frequencies(h: np.ndarray, ang: np.ndarray, masses: np.ndarray):
    """Harmonic frequencies (cm⁻¹, imaginary ones negative) and Cartesian normal modes, with
    translations and rotations projected out (the first six, set to zero)."""
    n = len(masses)
    m3 = np.repeat(masses, 3)
    hm = h / np.sqrt(np.outer(m3, m3))
    x = ang / BOHR
    com = (masses[:, None] * x).sum(0) / masses.sum()
    r = x - com
    vecs = []
    for a in range(3):
        t = np.zeros((n, 3))
        t[:, a] = 1
        vecs.append((t * np.sqrt(masses)[:, None]).ravel())
    for a in range(3):
        axis = np.zeros(3)
        axis[a] = 1
        vecs.append((np.cross(axis, r) * np.sqrt(masses)[:, None]).ravel())
    b = np.array([v for v in vecs if np.linalg.norm(v) > 1e-8]).T
    q, _ = np.linalg.qr(b)
    q = q[:, np.linalg.svd(q, compute_uv=False) > 1e-6]
    p = np.eye(3 * n) - q @ q.T
    w, v = np.linalg.eigh(p @ hm @ p)
    order = np.argsort(np.abs(w))
    w, v = w[order], v[:, order]
    nz = q.shape[1]
    w[:nz] = 0.0
    rest = np.argsort(w[nz:]) + nz
    w = np.concatenate([w[:nz], w[rest]])
    v = np.concatenate([v[:, :nz], v[:, rest]], axis=1)
    freqs = np.sign(w) * np.sqrt(np.abs(w)) * AU_TO_CM
    cart = v / np.sqrt(m3)[:, None]
    cart /= np.maximum(np.linalg.norm(cart, axis=0), 1e-12)
    return freqs, cart


def _write_vib(cwd: Path, sym: list[str], ang: np.ndarray, freqs, modes) -> None:
    """vibspectrum and g98.out as xtb writes them (the parts CheMTlab reads)."""
    from rdkit import Chem

    pt = Chem.GetPeriodicTable()
    nz = sum(1 for f in freqs if f == 0)
    lines = ["$vibrational spectrum", "#  mode     symmetry     wave number   IR intensity"]
    for k, f in enumerate(freqs, 1):
        tag = "-" if k <= nz else "YES"
        lines.append(f"  {k:4d}        {'a' if k > nz else ' '}  {f:14.2f}      0.00000      {tag}")
    (cwd / "vibspectrum").write_text("\n".join(lines) + "\n$end\n", encoding="utf-8")
    out = [" Gaussian 98: frequency output generated by CheMTlab (S1, numerical)"]
    real = list(range(nz, len(freqs)))
    for c in range(0, len(real), 3):
        ks = real[c : c + 3]
        out.append(" Frequencies -- " + "".join(f"{freqs[k]:22.4f}" for k in ks))
        out.append(" Atom AN      X      Y      Z" + "        X      Y      Z" * (len(ks) - 1))
        for a, s in enumerate(sym):
            z = pt.GetAtomicNumber(s) if s != "X" else 0
            row = "".join(
                "".join(f"{modes[3 * a + d, k]:7.2f}" for d in range(3)) + "  " for k in ks
            )
            out.append(f"{a + 1:6d}{z:4d}  {row}")
    (cwd / "g98.out").write_text("\n".join(out) + "\n", encoding="utf-8")


def _vertical(state: str, e_s0: float) -> str:
    """A line the results read back: S0 at the excited state's final geometry."""
    nl = chr(10)
    return f"{nl}CHEMTLAB {state} vertical: E(S0 at this geometry) = {e_s0:.12f} Eh{nl}"


VERTICAL = re.compile(r"CHEMTLAB (S1|T1) vertical: E\(S0 at this geometry\) = (-?\d+\.\d+) Eh")


def run(args: list[str], kw: dict, state: str = "S1") -> subprocess.CompletedProcess:
    try:
        return Runner(args, kw, state).run()
    except S1Error as e:
        return subprocess.CompletedProcess(args, 1, f"S1 (excited-state g-xTB): {e}\n", str(e))
