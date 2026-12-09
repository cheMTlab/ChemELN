"""Pasted results are checked before they reach the models; impossible values stay out."""

import pytest

from apps.screening import analysis, checks

pytestmark = pytest.mark.django_db

T = {"id": "t", "name": "T", "kind": "continuous", "unit": "°C", "low": 20, "high": 100}
Y = {"id": "y", "name": "Yield", "unit": "%", "goal": "maximize", "weight": 1.0}
C = {"id": "c", "name": "Conversion", "unit": "%", "goal": "monitor", "weight": 1.0}


def _runs(values):
    return [
        {"index": i + 1, "factors": {"t": 20 + 8 * i}, "results": res, "status": "done"}
        for i, res in enumerate(values)
    ]


def test_impossible_and_suspicious_values():
    runs = _runs(
        [
            {"y": 50, "c": 80},
            {"y": 105, "c": 100},  # above 100 %: warning
            {"y": 850, "c": 90},  # typo: error, left out
            {"y": 70, "c": 40},  # yield > conversion: warning
            {},  # done without a value: warning
            {"y": "n/a"},  # not a number: error
        ]
    )
    issues = checks.check([T], [Y, C], runs)
    by_run = {}
    for i in issues:
        by_run.setdefault(i["run"], []).append((i["level"], i["message"]))
    assert all(level == "warning" for level, _ in by_run[2])
    assert "above 100" in by_run[2][0][1]
    assert by_run[3][0][0] == "error" and "far above 100" in by_run[3][0][1]
    assert "mass balance" in by_run[4][0][1]
    assert by_run[5] == [("warning", "Done, but no value for Yield")]  # conversion is "monitor"
    assert by_run[6][0][0] == "error"
    assert 1 not in by_run

    rows, y = analysis.observed_data([T], runs, Y)
    assert y == [50, 105, 70]  # the typo stays out
    out = analysis.analyse([T], Y, runs)
    assert any("1 impossible value of Yield left out" in line for line in out["plain"])


def test_a_result_the_model_cannot_explain_is_flagged():
    vals = [{"y": 10 + 0.5 * (20 + 8 * i) + (0.3 if i % 2 else -0.3)} for i in range(11)]
    vals[6] = {"y": 95.0}  # model says ≈ 44
    issues = [i for i in checks.check([T], [Y], _runs(vals)) if "far from" in i["message"]]
    assert [i["run"] for i in issues] == [7]


def _campaign(api, make_user, member_of, group):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    exp = api.post("/api/experiments/", {"group": str(group.id), "title": "X"}).json()
    c = api.post(
        "/api/campaigns/",
        {"group": str(group.id), "source_experiment": exp["id"], "title": "S"},
        format="json",
    ).json()
    api.post("/api/campaign-variables/", {"campaign": c["id"], **T}, format="json")
    y = api.post(
        "/api/campaign-responses/", {"campaign": c["id"], "name": "Yield", "unit": "%"}
    ).json()
    api.post(f"/api/campaigns/{c['id']}/generate/", {"design": "random", "n": 4}, format="json")
    return c, y


def test_bulk_results_dry_run_then_save(api, make_user, member_of, group):
    c, y = _campaign(api, make_user, member_of, group)
    url = f"/api/campaigns/{c['id']}/bulk-results/"
    rows = [
        {"run": 1, "results": {y["id"]: "85,5 %"}},
        {"run": "2.0", "results": {y["id"]: 640}},
        {"run": 3, "results": {y["id"]: ""}},  # empty cell: nothing changes
        {"run": 99, "results": {y["id"]: 50}},
        {"run": 4, "results": {y["id"]: "abc"}},
    ]
    dry = api.post(url, {"rows": rows, "dry_run": True}, format="json").json()
    assert dry["updated"] == 2 and dry["dry_run"] is True
    assert any("no matching run" in e for e in dry["errors"])
    assert any("not a number" in e for e in dry["errors"])
    assert [i["run"] for i in dry["issues"] if i["level"] == "error"] == [2]
    runs = api.get(f"/api/campaign-runs/?campaign={c['id']}").json()
    assert all(not r["results"] for r in runs)  # nothing saved

    saved = api.post(url, {"rows": rows}, format="json").json()
    assert saved["updated"] == 2
    runs = {r["index"]: r for r in api.get(f"/api/campaign-runs/?campaign={c['id']}").json()}
    assert runs[1]["results"][y["id"]] == 85.5 and runs[1]["status"] == "done"
    assert runs[3]["status"] == "planned"
    chk = api.get(f"/api/campaigns/{c['id']}/checks/").json()
    assert chk["errors"] == 1 and chk["issues"][0]["run"] == 2


def test_failed_run_keeps_its_status_when_a_value_is_pasted(api, make_user, member_of, group):
    c, y = _campaign(api, make_user, member_of, group)
    run = api.get(f"/api/campaign-runs/?campaign={c['id']}").json()[0]
    api.patch(f"/api/campaign-runs/{run['id']}/", {"status": "failed"}, format="json")
    api.post(
        f"/api/campaigns/{c['id']}/bulk-results/",
        {"rows": [{"run": run["index"], "results": {y["id"]: 3}}]},
        format="json",
    )
    assert api.get(f"/api/campaign-runs/{run['id']}/").json()["status"] == "failed"
