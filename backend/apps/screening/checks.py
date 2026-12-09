"""Checks on entered results, before they reach the models.

* error: an impossible value (a percentage below 0 or above 110). Left out of every model.
* warning: worth a second look but kept: just above 100 %, yield higher than conversion
  (mass balance off), a result far from what the model predicts for those conditions, a run
  marked done without a value.

Pure functions over the same plain dicts as analysis.py.
"""

from __future__ import annotations

import math
import re

import numpy as np

PERCENT_MAX_PLAUSIBLE = 100.0  # above: a warning (calibration, weighing)
PERCENT_MAX_POSSIBLE = 110.0  # above: an error (a typo, a wrong column)
OUTLIER_T = 3.5  # leave-one-out residual, in model standard deviations


def is_percent(response: dict) -> bool:
    return "%" in (response.get("unit") or "")


def impossible(response: dict, value: float) -> str | None:
    """Why this value cannot be right, or None."""
    if is_percent(response):
        if value < 0:
            return f"{value:g} % is below 0"
        if value > PERCENT_MAX_POSSIBLE:
            return f"{value:g} % is far above 100 % (typo or wrong column?)"
    return None


def _num(x) -> float | None:
    if x is None or x == "":
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def _find(responses: list[dict], pattern: str) -> dict | None:
    return next((r for r in responses if re.search(pattern, r["name"], re.IGNORECASE)), None)


def check(variables: list[dict], responses: list[dict], runs: list[dict]) -> list[dict]:
    """Issues as {run, response, level, message}; run is the run number, response its id."""
    issues: list[dict] = []

    def add(run, resp, level, message):
        issues.append(
            {
                "run": run.get("index"),
                "response": None if resp is None else str(resp["id"]),
                "level": level,
                "message": message,
            }
        )

    yld = _find(responses, r"yield")
    conv = _find(responses, r"conv")
    for run in runs:
        res = run.get("results") or {}
        status = run.get("status")
        for resp in responses:
            raw = res.get(str(resp["id"]))
            v = _num(raw)
            if raw not in (None, "") and v is None:
                add(run, resp, "error", f"{resp['name']}: {raw!r} is not a number")
                continue
            if v is None:
                if status == "done" and resp.get("goal") != "monitor":
                    add(run, resp, "warning", f"Done, but no value for {resp['name']}")
                continue
            why = impossible(resp, v)
            if why:
                add(run, resp, "error", f"{resp['name']}: {why}. Left out of the models.")
            elif is_percent(resp) and v > PERCENT_MAX_PLAUSIBLE:
                add(
                    run,
                    resp,
                    "warning",
                    f"{resp['name']}: {v:g} % is above 100 %: check the calibration or weighing",
                )
        if yld and conv and yld is not conv:
            y, c = _num(res.get(str(yld["id"]))), _num(res.get(str(conv["id"])))
            if y is not None and c is not None and y > c + 2:
                add(
                    run,
                    yld,
                    "warning",
                    f"{yld['name']} ({y:g}) is higher than {conv['name']} ({c:g}): "
                    "the mass balance is off",
                )
    issues += _outliers(variables, responses, runs)
    return issues


def _outliers(variables, responses, runs) -> list[dict]:
    """Results the model (fitted without them) cannot explain: likely a mistake or a surprise."""
    from .analysis import fit_model, make_vars, observed_runs

    out = []
    vars_ = make_vars(variables)
    for resp in responses:
        if resp.get("goal") == "monitor":
            continue
        rows, y, filled, index = observed_runs(variables, runs, resp)
        min_runs = 1 + sum(1 if v.numeric else max(1, len(v.levels) - 1) for v in vars_) + 2
        if len(y) < max(min_runs, 8):
            continue
        fit = fit_model(vars_, rows, y)
        if fit.dof < 2 or fit.sigma <= 0:
            continue
        lev = np.clip(np.diag(fit.X @ fit.xtx_inv @ fit.X.T), 0, 0.99)
        loo = (fit.y - fit.yhat) / (1 - lev)  # residual of a model fitted without this run
        r = (fit.y - fit.yhat) / (fit.sigma * np.sqrt(1 - lev))  # internally studentized
        # externally studentized: the noise estimated without this run, so one bad value
        # cannot hide itself by inflating sigma
        d = fit.dof
        t = r * np.sqrt((d - 1) / np.clip(d - r**2, 1e-9, None))
        for i in np.flatnonzero(np.abs(t) > OUTLIER_T):
            if filled[i]:
                continue  # a failed run's filled-in value is not a measurement
            out.append(
                {
                    "run": index[i],
                    "response": str(resp["id"]),
                    "level": "warning",
                    "message": f"{resp['name']}: {fit.y[i]:.4g} is far from what similar runs "
                    f"suggest (≈ {fit.y[i] - loo[i]:.3g}). A mistake, or a real surprise worth "
                    "repeating?",
                }
            )
    return out
