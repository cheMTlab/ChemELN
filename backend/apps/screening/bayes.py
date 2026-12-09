"""Bayesian optimisation for screening campaigns (numpy only).

* Objective: weighted geometric mean of per-response desirabilities (0–1), so several goals
  (maximise yield, minimise cost, hit an ee target) become one number.
* Surrogate: Gaussian process, RBF kernel with one length scale per input + noise; hyper-
  parameters chosen by maximising the log marginal likelihood on a small grid.
* Acquisition: expected improvement (EI) over random candidates; a batch of k is built with
  the "kriging believer" heuristic (pretend the GP mean was observed, then pick again).
"""

from __future__ import annotations

import itertools
import math

import numpy as np

from .analysis import Var, desirability, is_extrapolation, make_vars, observed_data


def _encode(vars_: list[Var], f: dict) -> list[float]:
    out = []
    for v in vars_:
        x = f.get(v.id)
        if v.numeric:
            lo, hi = v.bounds()
            out.append(0.5 if hi == lo else (float(x) - lo) / (hi - lo))
        else:
            out += [1.0 if x == lv else 0.0 for lv in v.level_values()]
    return out


def _objective(variables, responses, runs):
    """Rows (factors) and the combined desirability per finished run."""
    active = [r for r in responses if r.get("goal") != "monitor"]
    if not active:
        raise ValueError("Give at least one response a goal (maximize, minimize, target).")
    per = []
    for r in active:
        rows, y = observed_data(variables, runs, r["id"])
        per.append((r, {_key(f): val for f, val in zip(rows, y, strict=True)}, rows))
    keys = set.intersection(*[set(d) for _, d, _ in per]) if per else set()
    if len(keys) < 3:
        raise ValueError("Need at least 3 finished runs with values for every goal.")
    rows_by_key = {_key(f): f for f in per[0][2]}
    rows, ys = [], []
    for k in keys:
        ds, wsum = [], 0.0
        for r, d, _ in per:
            vals = list(d.values())
            w = float(r.get("weight", 1.0))
            ds.append(math.log(desirability(d[k], r, min(vals), max(vals))) * w)
            wsum += w
        rows.append(rows_by_key[k])
        ys.append(math.exp(sum(ds) / (wsum or 1.0)))
    return rows, np.array(ys)


def _key(f: dict) -> str:
    return repr(sorted((str(k), str(v)) for k, v in f.items()))


class GP:
    def __init__(self, X: np.ndarray, y: np.ndarray, ls: float, noise: float):
        self.X, self.ls, self.noise = X, ls, noise
        self.mu0 = float(y.mean())
        self.sd0 = float(y.std()) or 1.0
        self.yn = (y - self.mu0) / self.sd0
        K = self._k(X, X) + (noise + 1e-9) * np.eye(len(X))
        self.L = np.linalg.cholesky(K)
        self.alpha = np.linalg.solve(self.L.T, np.linalg.solve(self.L, self.yn))

    def _k(self, A, B):
        d2 = ((A[:, None, :] - B[None, :, :]) ** 2).sum(-1)
        return np.exp(-0.5 * d2 / self.ls**2)

    def lml(self) -> float:
        return float(
            -0.5 * self.yn @ self.alpha
            - np.log(np.diag(self.L)).sum()
            - 0.5 * len(self.yn) * math.log(2 * math.pi)
        )

    def predict(self, Xs: np.ndarray):
        Ks = self._k(Xs, self.X)
        mu = Ks @ self.alpha
        v = np.linalg.solve(self.L, Ks.T)
        var = np.clip(1.0 - (v**2).sum(0), 1e-12, None)
        return mu * self.sd0 + self.mu0, np.sqrt(var) * self.sd0


def fit_gp(X: np.ndarray, y: np.ndarray) -> GP:
    best = None
    for ls, noise in itertools.product((0.1, 0.2, 0.35, 0.6, 1.0, 1.8), (1e-4, 1e-3, 1e-2, 5e-2)):
        try:
            g = GP(X, y, ls, noise)
        except np.linalg.LinAlgError:
            continue
        score = g.lml()
        if best is None or score > best[0]:
            best = (score, g)
    if best is None:
        raise ValueError("Could not fit the surrogate model.")
    return best[1]


def _ei(mu, sd, best, xi=0.01):
    from math import erf, sqrt

    z = (mu - best - xi) / sd
    cdf = 0.5 * (1 + np.vectorize(erf)(z / sqrt(2)))
    pdf = np.exp(-0.5 * z**2) / sqrt(2 * math.pi)
    return (mu - best - xi) * cdf + sd * pdf


def suggest(variables, responses, runs, k: int = 4, seed=None) -> dict:
    from .design import random_design

    vars_ = make_vars(variables)
    rows, y = _objective(variables, responses, runs)
    X = np.array([_encode(vars_, r) for r in rows])
    gp = fit_gp(X, y)
    rng = np.random.default_rng(seed)
    cands = random_design(
        [
            {
                "id": v.id,
                "kind": v.kind if v.kind != "discrete" else "categorical",
                "low": v.low,
                "high": v.high,
                "levels": v.levels,
                "name": v.name,
            }
            for v in vars_
        ],
        3000,
        seed=int(rng.integers(1 << 31)),
    )
    C = np.array([_encode(vars_, c) for c in cands])
    box = {}
    for v in vars_:
        if v.numeric:
            vals = [float(r[v.id]) for r in rows]
            box[v.id] = (min(vals), max(vals))
        else:
            box[v.id] = {r[v.id] for r in rows}

    picked = []
    Xb, yb = X.copy(), y.copy()
    model = gp
    best = float(y.max())
    min_gap = min(0.15, 0.5 * gp.ls) * np.sqrt(X.shape[1])
    for _ in range(max(1, min(k, 24))):
        if not cands:
            break
        mu, sd = model.predict(C)
        ei = _ei(mu, sd, best)
        # when nothing is expected to improve, fall back to the most uncertain point
        i = int(np.argmax(ei)) if float(ei.max()) > 1e-9 else int(np.argmax(sd))
        c = cands[i]
        reasons = is_extrapolation(vars_, box, c)
        picked.append(
            {
                "factors": c,
                "predicted_desirability": round(float(mu[i]), 3),
                "uncertainty": round(float(sd[i]), 3),
                "expected_improvement": round(float(ei[i]), 4),
                "purpose": "explore" if sd[i] > abs(mu[i] - best) else "exploit",
                "extrapolation": bool(reasons),
                "warnings": reasons,
            }
        )
        # kriging believer: pretend we observed the mean, refit with the same hyper-parameters
        Xb = np.vstack([Xb, C[i]])
        yb = np.append(yb, mu[i])
        try:
            model = GP(Xb, yb, gp.ls, gp.noise)
        except np.linalg.LinAlgError:
            break
        # keep batch members apart (a plate of near-identical wells teaches nothing)
        far = np.linalg.norm(C - C[i], axis=1) > min_gap
        far[i] = False
        C = C[far]
        cands = [c for c, keep in zip(cands, far, strict=True) if keep]
    return {
        "method": "bayesian",
        "best_observed_desirability": round(best, 3),
        "kernel": {"length_scale": gp.ls, "noise": gp.noise},
        "suggestions": picked,
    }
