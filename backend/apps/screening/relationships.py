"""Which variables of a screen are linked to each other.

* Interactions: for every pair (A, B) and every response, a partial F-test of the model
  y ~ A + B + A×B against y ~ A + B. A strong interaction means the best value of one variable
  depends on the other, so they must be optimised together.
* Design confounding: correlation between factors as they were actually varied; two factors
  changed together cannot be told apart.
* Response trade-offs: correlation between responses (e.g. yield vs cost).
"""

from __future__ import annotations

import numpy as np

from .analysis import Var, complete_factors, make_vars, observed_data


def _column(v: Var, rows: list[dict]) -> np.ndarray:
    if v.numeric:
        return np.array([v.code(r[v.id]) for r in rows], dtype=float)
    levels = v.level_values()
    return np.array([levels.index(r[v.id]) if r[v.id] in levels else -1 for r in rows], dtype=float)


def _num(x) -> float | None:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if np.isfinite(v) else None


def _corr(a: np.ndarray, b: np.ndarray) -> float:
    if len(a) < 3 or a.std() == 0 or b.std() == 0:
        return 0.0
    return float(np.corrcoef(a, b)[0, 1])


def _encode(v: Var, rows: list[dict]) -> list[np.ndarray]:
    if v.numeric:
        return [np.array([v.code(r[v.id]) for r in rows], dtype=float)]
    lv = v.level_values()
    return [np.array([1.0 if r[v.id] == x else 0.0 for r in rows]) for x in lv[1:]]


def _design(a: Var, b: Var, rows: list[dict], interaction: bool) -> np.ndarray:
    ea, eb = _encode(a, rows), _encode(b, rows)
    cols = [np.ones(len(rows)), *ea, *eb]
    if interaction:
        cols += [x * y for x in ea for y in eb]
    return np.column_stack(cols)


def _sse(X: np.ndarray, y: np.ndarray) -> tuple[float, int]:
    beta, *_ = np.linalg.lstsq(X, y, rcond=None)
    r = y - X @ beta
    return float(r @ r), int(np.linalg.matrix_rank(X))


def relationships(variables: list[dict], responses: list[dict], runs: list[dict]) -> dict:
    vars_ = make_vars(variables)
    done = [r for r in runs if r.get("status") == "done"]
    out: dict = {
        "variables": [v.name for v in vars_],
        "design": [],
        "interactions": {},
        "responses": [],
        "plain": [],
    }

    # 1. Design confounding
    # runs missing a variable (added later) cannot show how the design varied it
    rows_all = [f for r in runs if (f := complete_factors(vars_, r.get("factors"))) is not None]
    if len(rows_all) >= 3:
        cols = [_column(v, rows_all) for v in vars_]
        mat = [
            [1.0 if i == j else round(abs(_corr(cols[i], cols[j])), 3) for j in range(len(vars_))]
            for i in range(len(vars_))
        ]
        out["design"] = mat
        for i in range(len(vars_)):
            for j in range(i + 1, len(vars_)):
                if mat[i][j] >= 0.5:
                    out["plain"].append(
                        f"Warning: {vars_[i].name} and {vars_[j].name} were changed together in "
                        f"this design (|r| = {mat[i][j]:.2f}); their effects cannot be told apart. "
                        "Add runs that vary them independently."
                    )

    # 2. Interactions
    for resp in responses:
        rows, y = observed_data(variables, done, resp["id"])
        Y = np.array(y, dtype=float)
        matrix: list[list[dict | None]] = [[None] * len(vars_) for _ in vars_]
        notes = []
        sst = float(((Y - Y.mean()) ** 2).sum()) if len(Y) else 0.0
        if len(Y) >= 6 and sst > 0:
            for i, a in enumerate(vars_):
                for j in range(i + 1, len(vars_)):
                    b = vars_[j]
                    X0, X1 = _design(a, b, rows, False), _design(a, b, rows, True)
                    sse0, p0 = _sse(X0, Y)
                    sse1, p1 = _sse(X1, Y)
                    df1, df2 = p1 - p0, len(Y) - p1
                    if df1 <= 0 or df2 <= 0:
                        continue
                    gain = max(0.0, (sse0 - sse1) / sst)
                    f = ((sse0 - sse1) / df1) / (sse1 / df2) if sse1 > 1e-12 * sst else 999.0
                    cell = {
                        "strength": round(min(1.0, gain * 4), 3),
                        "f": round(min(f, 999.0), 2),
                        "gain": round(gain, 4),
                    }
                    matrix[i][j] = matrix[j][i] = cell
                    if f >= 4 and gain >= 0.03:
                        notes.append((gain, a, b))
        out["interactions"][resp["id"]] = {"name": resp["name"], "matrix": matrix}
        for gain, a, b in sorted(notes, key=lambda t: -t[0])[:3]:
            out["plain"].append(
                f"{resp['name']}: {a.name} and {b.name} are linked. The best setting of one "
                f"depends on the other (their interaction explains {gain * 100:.0f} % of the "
                "variation), so optimise them together, not one at a time."
            )
        if len(Y) >= 6 and not notes and len(vars_) > 1:
            out["plain"].append(
                f"{resp['name']}: no clear interactions; each variable can be tuned on its own."
            )
        elif len(Y) < 6:
            out["plain"].append(
                f"{resp['name']}: at least 6 finished runs are needed to look for links."
            )

    # 3. Response trade-offs
    for i, r1 in enumerate(responses):
        for r2 in responses[i + 1 :]:
            pairs = [
                (a, b)
                for r in done
                if (a := _num((r.get("results") or {}).get(r1["id"]))) is not None
                and (b := _num((r.get("results") or {}).get(r2["id"]))) is not None
            ]
            if len(pairs) < 4:
                continue
            c = _corr(np.array([p[0] for p in pairs]), np.array([p[1] for p in pairs]))
            out["responses"].append(
                {"a": r1["name"], "b": r2["name"], "r": round(c, 3), "n": len(pairs)}
            )
            if abs(c) >= 0.6:
                same_goal = r1.get("goal") == r2.get("goal")
                conflict = (c > 0) != same_goal
                out["plain"].append(
                    f"{r1['name']} and {r2['name']} are correlated (r = {c:.2f})"
                    + (
                        ": improving one costs the other, a trade-off to balance."
                        if conflict
                        else ", so both goals point the same way."
                    )
                )
    return out
