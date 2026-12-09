"""Transition-state optimisation with xtb: partitioned rational-function optimisation (P-RFO).

xtb has no saddle-point optimiser, so CheMTlab drives it: xtb supplies energies, gradients and
an exact Hessian; this module takes eigenvector-following steps (Baker, J. Comput. Chem. 1986,
7, 385) that go uphill along one mode and downhill along all others, in Cartesian coordinates
with translations and rotations projected out. The Hessian is updated with Bofill's formula
between exact recalculations. The mode followed is the one that overlaps best with the
previous step's mode, so the optimiser stays on the same reaction coordinate.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path

import numpy as np

BOHR = 0.52917721067  # Å
# Convergence (Gaussian defaults, Eh/bohr and bohr)
MAX_G, RMS_G, MAX_X, RMS_X = 4.5e-4, 3.0e-4, 1.8e-3, 1.2e-3
SOFT_MODES = 4
SPURIOUS = -2e-4  # clearly negative curvature (Eh/bohr²), for the step log
# a 30i cm⁻¹ methyl rotor is only ~ -3e-5 Eh/bohr² in Cartesian units
CLEANUP = -8e-6
# Giving up early. In the 115-reaction benchmark most TS runs that ended rejected had slid into a
# minimum: no negative curvature for their last 20+ steps, while they ran on to the 120-150 step
# cap. Runs that ended as good TSs keep their negative mode. Stop after this many such steps:
LOST_STEPS = 30
# (Stopping when the followed mode's overlap with the reaction coordinate stays small was tried
# and dropped: in the benchmark it cut short runs that went on to good TSs. The overlap is kept
# in the step log, "coordinate_overlap", for a better rule later.)


def read_xyz(text: str) -> tuple[list[str], np.ndarray]:
    lines = text.strip().splitlines()
    n = int(lines[0])
    sym, xyz = [], []
    for line in lines[2 : 2 + n]:
        parts = line.split()
        sym.append(parts[0])
        xyz.append([float(v) for v in parts[1:4]])
    return sym, np.array(xyz)


def write_xyz(sym: list[str], ang: np.ndarray, comment: str = "") -> str:
    rows = [
        f"{s:<2} {x:>14.8f} {y:>14.8f} {z:>14.8f}" for s, (x, y, z) in zip(sym, ang, strict=True)
    ]
    return f"{len(sym)}\n{comment}\n" + "\n".join(rows) + "\n"


def read_engrad(path: Path) -> tuple[float, np.ndarray]:
    """xtb <name>.engrad → (energy Eh, gradient Eh/bohr as a 3N vector)."""
    blocks, cur = [], []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("#"):
            if cur:
                blocks.append(cur)
                cur = []
            continue
        if line.strip():
            cur.append(line)
    if cur:
        blocks.append(cur)
    n = int(blocks[0][0])
    energy = float(blocks[1][0])
    grad = np.array([float(x) for x in blocks[2][: 3 * n]])
    return energy, grad


def read_hessian(path: Path, n3: int) -> np.ndarray:
    text = path.read_text(encoding="utf-8", errors="replace")
    nums = [float(x) for x in re.findall(r"-?\d+\.\d+(?:[EeDd][+-]?\d+)?", text.replace("D", "E"))]
    h = np.array(nums[: n3 * n3]).reshape(n3, n3)
    return 0.5 * (h + h.T)


def internal_basis(xyz_bohr: np.ndarray) -> np.ndarray:
    """Orthonormal basis of the 3N space without the 6 (5) translations/rotations."""
    n = len(xyz_bohr)
    c = xyz_bohr - xyz_bohr.mean(axis=0)
    tr = []
    for k in range(3):
        v = np.zeros((n, 3))
        v[:, k] = 1.0
        tr.append(v.ravel())
    for axis in np.eye(3):
        tr.append(np.cross(axis, c).ravel())
    q, r = np.linalg.qr(np.array(tr).T)
    keep = np.abs(np.diag(r)) > 1e-6
    t = q[:, keep]
    proj = np.eye(3 * n) - t @ t.T
    w, v = np.linalg.eigh(proj)
    return v[:, w > 0.5]


def prfo_step(h_int: np.ndarray, g_int: np.ndarray, follow: np.ndarray | None, trust: float):
    b, u = np.linalg.eigh(h_int)
    f = u.T @ g_int
    if follow is None:
        k = 0  # the lowest mode
    else:
        # only the softest modes can be the reaction coordinate: never maximise a stiff one
        soft = min(SOFT_MODES, len(b))
        k = int(np.argmax(np.abs(u[:, :soft].T @ follow)))
    # maximise along mode k
    lam_p = 0.5 * b[k] + 0.5 * np.sqrt(b[k] ** 2 + 4 * f[k] ** 2)
    step = np.zeros_like(b)
    step[k] = -f[k] / (b[k] - lam_p) if abs(b[k] - lam_p) > 1e-12 else 0.0
    # minimise along the others: lowest eigenvalue of the augmented RFO matrix
    others = [i for i in range(len(b)) if i != k]
    if others:
        bo, fo = b[others], f[others]
        aug = np.zeros((len(others) + 1, len(others) + 1))
        aug[:-1, :-1] = np.diag(bo)
        aug[:-1, -1] = fo
        aug[-1, :-1] = fo
        lam_n = np.linalg.eigvalsh(aug)[0]
        denom = bo - lam_n
        denom[np.abs(denom) < 1e-12] = 1e-12
        step[others] = -fo / denom
    dx = u @ step
    norm = np.linalg.norm(dx)
    if norm > trust:
        dx *= trust / norm
    return dx, u[:, k], b[k], b


def bofill(h: np.ndarray, dx: np.ndarray, dg: np.ndarray) -> np.ndarray:
    z = dg - h @ dx
    zdx, dxdx, zz = z @ dx, dx @ dx, z @ z
    if dxdx < 1e-14 or zz < 1e-20:
        return h
    ms = np.outer(z, z) / zdx if abs(zdx) > 1e-12 else np.zeros_like(h)
    psb = (np.outer(z, dx) + np.outer(dx, z)) / dxdx - zdx * np.outer(dx, dx) / dxdx**2
    phi = zdx**2 / (zz * dxdx)
    return h + phi * ms + (1 - phi) * psb


def coordinate_value(xyz_bohr: np.ndarray, atoms: list[int]) -> float:
    """Distance (2 atoms), angle (3) or dihedral (4) in bohr / radians."""
    p = [xyz_bohr[i] for i in atoms]
    if len(p) == 2:
        return float(np.linalg.norm(p[1] - p[0]))
    if len(p) == 3:
        a, b = p[0] - p[1], p[2] - p[1]
        return float(np.arccos(np.clip(a @ b / np.linalg.norm(a) / np.linalg.norm(b), -1, 1)))
    b0, b1, b2 = p[0] - p[1], p[2] - p[1], p[3] - p[2]
    b1 = b1 / np.linalg.norm(b1)
    v, w = b0 - (b0 @ b1) * b1, b2 - (b2 @ b1) * b1
    return float(np.arctan2(np.cross(b1, v) @ w, v @ w))


def coordinate_direction(x: np.ndarray, atoms: list[int]) -> np.ndarray:
    """Cartesian direction in which the reaction coordinate changes (a Wilson B-matrix row)."""
    xyz = x.reshape(-1, 3)
    d = np.zeros_like(x)
    h = 1e-4
    q0 = coordinate_value(xyz, atoms)
    for i in atoms:
        for k in range(3):
            xp = xyz.copy()
            xp[i, k] += h
            dq = coordinate_value(xp, atoms) - q0
            if len(atoms) == 4:  # dihedral wrap-around
                dq = (dq + np.pi) % (2 * np.pi) - np.pi
            d[3 * i + k] = dq / h
    n = np.linalg.norm(d)
    return d / n if n else d


def focus_share(mode: np.ndarray, atoms: list[int]) -> float:
    """Share of a (Cartesian) mode's motion carried by these atoms, 0–1."""
    d = mode.reshape(-1, 3)
    total = float(np.sum(d**2))
    if not total:
        return 0.0
    return float(sum(np.sum(d[i] ** 2) for i in atoms if 0 <= i < len(d)) / total)


def optimise_ts(
    xyz: str,
    run_xtb: Callable[[list[str]], str],
    work: Path,
    max_iter: int = 120,
    recalc: int = 4,
    trust: float = 0.15,
    coordinate: list[int] | None = None,
    focus: list[int] | None = None,
) -> dict:
    """run_xtb(extra_args) runs xtb on work/geom.xyz and returns its output.

    `coordinate`: atoms (0-based) of the reaction coordinate (bond, angle or dihedral). The
    optimiser maximises along the Hessian mode that overlaps best with it at every step, so it
    cannot drift onto a soft rotor. Without it, the lowest mode at the start is followed.
    `focus`: atoms the user wants the imaginary mode to move (any number): the start mode is the
    soft mode that moves them most (and the coordinate, when both are given).

    Returns {xyz, converged, iterations, trace, trajectory, log}.
    """
    sym, ang = read_xyz(xyz)
    x = ang.ravel() / BOHR
    n3 = len(x)
    log, trace, frames = [], [], []
    follow = None
    h = None
    g_old = x_old = None
    converged = False
    cleanups = 0
    first_converged = None
    it = 0
    since_hess = 0
    lost = 0
    stopped = ""
    for it in range(1, max_iter + 1):
        geom = write_xyz(sym, (x * BOHR).reshape(-1, 3), f"TS optimisation step {it}")
        (work / "geom.xyz").write_text(geom, encoding="utf-8")
        frames.append(geom)
        exact = h is None or since_hess >= recalc
        if exact:
            run_xtb(["--hess"])
            h = read_hessian(work / "hessian", n3)
            since_hess = 0
        run_xtb(["--grad"])
        energy, g = read_engrad(work / "geom.engrad")
        if not exact and g_old is not None:
            h = bofill(h, x - x_old, g - g_old)
        since_hess += 1
        v = internal_basis(x.reshape(-1, 3))
        h_int, g_int = v.T @ h @ v, v.T @ g
        gmax, grms = float(np.max(np.abs(g))), float(np.sqrt(np.mean(g**2)))
        if follow is None and (coordinate or focus):
            # start on the soft mode that moves the reaction coordinate (or the chosen atoms)
            b0, u0 = np.linalg.eigh(h_int)
            soft = min(SOFT_MODES, len(b0))
            score = np.zeros(soft)
            if coordinate:
                ref = v.T @ coordinate_direction(x, coordinate)
                score += np.abs(u0[:, :soft].T @ ref)
            if focus:
                score += np.array([focus_share(v @ u0[:, i], focus) for i in range(soft)])
            follow = v @ u0[:, int(np.argmax(score))]
        follow_int = None if follow is None else v.T @ follow
        # near the saddle point, smaller steps: soft modes (methyl rotors) otherwise make
        # the optimiser slide back and forth at full step length
        step_cap = trust if gmax > 3e-3 else max(0.02, trust * gmax / 3e-3)
        dx_int, mode, b_k, b_all = prfo_step(h_int, g_int, follow_int, step_cap)
        follow = v @ mode  # continuity: next step follows the mode most like this one
        dx = v @ dx_int
        xmax = float(np.max(np.abs(dx)))
        n_neg = int(np.sum(b_all < SPURIOUS))
        lost = lost + 1 if n_neg == 0 else 0
        overlap = share = None
        if exact and coordinate:
            overlap = float(abs(follow @ coordinate_direction(x, coordinate)))
        if exact and focus:
            share = focus_share(follow, focus)
        trace.append(
            {
                "step": it,
                "energy_eh": energy,
                "max_grad": gmax,
                "rms_grad": grms,
                "max_step": xmax,
                "negative_modes": n_neg,
                "mode_eigenvalue": float(b_k),
                **({"coordinate_overlap": round(overlap, 3)} if overlap is not None else {}),
                **({"focus_share": round(share, 3)} if share is not None else {}),
            }
        )
        log.append(
            f"step {it:3d}  E {energy:.8f}  max|g| {gmax:.2e}  rms|g| {grms:.2e}  "
            f"max|dx| {xmax:.2e}  neg. eigenvalues {n_neg}"
        )
        tight = 0.5 if cleanups else 1.0  # after a nudge, converge harder along the flat mode
        if gmax < MAX_G * tight and grms < RMS_G * tight:
            # forces converged (Gaussian thresholds); check the curvature with an exact Hessian
            if not exact:
                run_xtb(["--hess"])
                h = read_hessian(work / "hessian", n3)
                since_hess = 0
                h_int = v.T @ h @ v
            b_all, u_all = np.linalg.eigh(h_int)
            k = int(np.argmax(np.abs(u_all[:, : min(SOFT_MODES, len(b_all))].T @ (v.T @ follow))))
            extra = [i for i in range(len(b_all)) if b_all[i] < CLEANUP and i != k]
            if first_converged is None:
                first_converged = (x.copy(), it)
            if extra and cleanups < 2:
                # a leftover negative mode (often a methyl rotor): nudge along it and go on
                cleanups += 1
                for i in extra:
                    x = x + 0.35 * (v @ u_all[:, i])
                log.append(
                    f"  converged with {len(extra)} extra negative mode(s): displaced "
                    f"along them and continuing (clean-up {cleanups})"
                )
                h, g_old, x_old = None, None, None
                continue
            converged = True
            break
        if lost >= LOST_STEPS and first_converged is None:
            stopped = (
                f"Stopped early: no negative curvature for {lost} steps (the optimiser slid "
                "into a minimum, there is no saddle point near this guess)."
            )
            break
        x_old, g_old = x.copy(), g.copy()
        x = x + dx
    note = stopped
    if stopped:
        log.append("  " + stopped)
    if not converged and first_converged is not None:
        # the clean-up of a leftover soft mode did not converge: keep the converged TS
        x, converged = first_converged[0], True
        note = "A small extra imaginary mode could not be removed (typically a methyl rotor)."
        log.append("  " + note)
    final = write_xyz(sym, (x * BOHR).reshape(-1, 3), "TS (P-RFO, xtb)")
    return {
        "xyz": final,
        "converged": converged,
        "stopped_early": bool(stopped),
        "note": note,
        "iterations": it,
        "trace": trace,
        "trajectory": "".join(frames),
        "log": "\n".join(log),
    }
