"""Progress: best result so far in run order, and a note when the search levels off."""

import pytest

from apps.screening import analysis

pytestmark = pytest.mark.django_db

T = {"id": "t", "name": "T", "kind": "continuous", "unit": "°C", "low": 20, "high": 100}
Y = {"id": "y", "name": "Yield", "unit": "%", "goal": "maximize", "weight": 1.0}


def _runs(values, statuses=None):
    statuses = statuses or ["done"] * len(values)
    return [
        {
            "index": i + 1,
            "factors": {"t": 20 + 5 * i},
            "results": {} if v is None else {"y": v},
            "status": s,
        }
        for i, (v, s) in enumerate(zip(values, statuses, strict=True))
    ]


def test_best_so_far_and_failed_runs():
    runs = _runs([40, 55, None, 50, 70], ["done", "done", "failed", "done", "done"])
    pts = analysis.analyse([T], Y, runs)["progress"]
    assert [p["run"] for p in pts] == [1, 2, 3, 4, 5]
    assert [p["best"] for p in pts] == [40, 55, 55, 55, 70]
    assert pts[2]["failed"] and pts[2]["value"] is None
    assert [p["improved"] for p in pts] == [True, True, False, False, True]


def test_minimise_and_target_goals():
    pts, _ = analysis.progress({"goal": "minimize"}, [5, 3, 4, 1], [False] * 4, [1, 2, 3, 4])
    assert [p["best"] for p in pts] == [5, 3, 3, 1]
    pts, _ = analysis.progress(
        {"goal": "target", "target": 95}, [80, 99, 94], [False] * 3, [1, 2, 3]
    )
    assert [p["best"] for p in pts] == [80, 99, 94]


def test_notes_for_a_new_best_and_a_plateau():
    out = analysis.analyse([T], Y, _runs([40, 55, 50, 72]))
    assert any("improved the best Yield from 55 to 72" in p for p in out["plain"])
    flat = _runs([40, 80, 79, 78, 80.2, 77, 79, 80.4, 78, 79])
    out = analysis.analyse([T], Y, flat)
    assert any("No real gain in Yield over the last 8 runs" in p for p in out["plain"])
