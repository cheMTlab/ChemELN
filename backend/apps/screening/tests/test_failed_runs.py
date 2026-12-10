"""Failed runs are data: the models count them as the worst result and steer away from them."""

import pytest

from apps.screening import analysis, bayes

pytestmark = pytest.mark.django_db

T = {"id": "t", "name": "T", "kind": "continuous", "unit": "°C", "low": 20, "high": 140}
Y = {"id": "y", "name": "Yield", "unit": "%", "goal": "maximize", "weight": 1.0}


def _runs():
    """Yield rises with T up to 100 °C; above 110 °C the substrate decomposes (no value)."""
    runs = []
    for i, t in enumerate([20, 35, 50, 65, 80, 95, 100, 115, 125, 140]):
        r = {"index": i + 1, "factors": {"t": t}, "results": {}, "status": "done"}
        if t > 110:
            r.update(status="failed", failure_reason="Decomposition")
        else:
            r["results"]["y"] = 10 + 0.8 * t
        runs.append(r)
    return runs


def test_failed_fill_is_the_worst_plausible_result():
    assert analysis.failed_fill(Y, [40, 80]) == 0.0
    assert analysis.failed_fill({**Y, "goal": "minimize"}, [3, 9]) == 9
    assert analysis.failed_fill({**Y, "goal": "target", "target": 95}, [60, 90, 99]) == 60
    assert analysis.failed_fill({**Y, "goal": "monitor"}, [1, 2]) is None
    assert analysis.failed_fill(Y, []) is None  # nothing measured yet: no scale to fill on


def test_failed_runs_enter_the_model_and_bend_it_down():
    runs = _runs()
    rows, y, filled = analysis.observed_points([T], runs, Y)
    assert len(y) == 10 and sum(filled) == 3 and y[-1] == 0.0
    out = analysis.analyse([T], Y, runs)
    assert out["n_failed"] == 3
    assert out["observed"]["best_value"] == pytest.approx(90)  # measured best, not a filled one
    assert out["observed"]["min"] == pytest.approx(26)  # measured values only
    assert any("3 failed runs counted as the worst result" in line for line in out["plain"])
    temp = out["importance"][0]
    assert 70 <= temp["best_at"] <= 110  # without the failures the model says "go hotter"
    assert sum(r["failed"] for r in out["model"]["residuals"]) == 3

    without = analysis.analyse([T], Y, [r for r in runs if r["status"] == "done"])
    assert without["importance"][0]["best_at"] == 140


def test_suggestions_avoid_and_flag_failures():
    runs = _runs()
    near = analysis.failed_runs_near(analysis.make_vars([T]), runs, {"t": 128})
    assert "run 9 failed at similar conditions (Decomposition)" == near[0]  # closest first
    assert analysis.failed_runs_near(analysis.make_vars([T]), runs, {"t": 60}) == []
    for sug in analysis.suggest([T], [Y], runs, k=3, explore=False, seed=1)["suggestions"]:
        assert sug["factors"]["t"] < 125
    out = bayes.suggest([T], [Y], runs, k=1, seed=1)["suggestions"][0]
    assert out["factors"]["t"] < 125


def test_api_reports_failures_near_suggestions(api, make_user, member_of, group):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Coupling"}, format="json"
    ).json()
    c = api.post(
        "/api/campaigns/",
        {"group": str(group.id), "source_experiment": exp["id"], "title": "T screen"},
        format="json",
    ).json()
    v = api.post("/api/campaign-variables/", {"campaign": c["id"], **T}, format="json").json()
    y = api.post("/api/campaign-responses/", {"campaign": c["id"], "name": "Yield"}).json()
    for r in _runs():
        body = {
            "campaign": c["id"],
            "factors": {v["id"]: r["factors"]["t"]},
            "status": r["status"],
            "failure_reason": r.get("failure_reason", ""),
            "results": {y["id"]: r["results"]["y"]} if "y" in r["results"] else {},
        }
        res = api.post("/api/campaign-runs/", body, format="json")
        assert res.status_code == 201, res.json()
    a = api.get(f"/api/campaigns/{c['id']}/analysis/").json()["responses"][0]
    assert a["n_failed"] == 3
    p = api.post(
        f"/api/campaigns/{c['id']}/predict/",
        {"response": y["id"], "factors": {v["id"]: 130}},
        format="json",
    ).json()
    assert p["near_failure"] and "Decomposition" in p["near_failure"][0]
    s = api.post(f"/api/campaigns/{c['id']}/suggest/", {"k": 2, "seed": 3}, format="json")
    assert s.status_code == 200 and all("near_failure" in x for x in s.json()["suggestions"])


def test_a_run_can_be_added_without_a_number(api, make_user, member_of, group):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    exp = api.post("/api/experiments/", {"group": str(group.id), "title": "X"}).json()
    c = api.post(
        "/api/campaigns/", {"group": str(group.id), "source_experiment": exp["id"], "title": "S"}
    ).json()
    first = api.post("/api/campaign-runs/", {"campaign": c["id"], "factors": {}}, format="json")
    assert first.status_code == 201 and first.json()["index"] == 1, first.json()
    again = api.post(
        "/api/campaign-runs/", {"campaign": c["id"], "factors": {}, "index": 1}, format="json"
    )
    assert again.status_code == 400 and "already exists" in again.json()["index"][0]
