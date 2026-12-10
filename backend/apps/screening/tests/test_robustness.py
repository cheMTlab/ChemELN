"""Campaigns keep working when the data is untidy: variables added later, odd CSVs, HTE wells."""

import pytest

from apps.screening import analysis, bayes, relationships

pytestmark = pytest.mark.django_db

T = {"id": "t", "name": "T", "kind": "continuous", "unit": "°C", "low": 20, "high": 100}
S = {"id": "s", "name": "Solvent", "kind": "categorical", "levels": ["THF", "DMF"]}
EQ = {"id": "e", "name": "Base", "kind": "continuous", "unit": "equiv", "low": 1, "high": 3}
Y = {"id": "y", "name": "Yield", "unit": "%", "goal": "maximize", "weight": 1.0}


def _runs():
    out = []
    for i, t in enumerate([20, 30, 40, 50, 60, 70, 80, 90, 100, 25, 55, 85]):
        s = "THF" if i % 2 else "DMF"
        out.append(
            {
                "factors": {"t": t, "s": s},
                "results": {"y": 0.5 * t + (5 if s == "THF" else 0)},
                "status": "done",
            }
        )
    return out


def test_variable_added_after_runs_does_not_break_the_analysis():
    runs = _runs()
    runs.append({"factors": {"t": 60, "s": "THF", "e": 2}, "results": {"y": 40}, "status": "done"})
    variables = [T, S, EQ]  # "Base" was added after 12 runs were done
    out = analysis.analyse(variables, Y, runs)
    assert out["n"] == 1
    assert any("12 finished runs left out" in line for line in out["plain"])
    rel = relationships.relationships(variables, [Y], runs)
    assert rel["variables"] == ["T", "Solvent", "Base"]
    with pytest.raises(ValueError, match="Base"):
        analysis.predict(variables, Y, runs, {"t": 50, "s": "THF"})
    with pytest.raises(ValueError):  # not enough complete runs, but a clear message
        bayes.suggest(variables, [Y], runs, k=2, seed=1)


def test_zero_weights_and_empty_results():
    runs = _runs()
    runs[0]["results"]["c"] = ""  # a blank cell for a second response
    cost = {"id": "c", "name": "Cost", "goal": "minimize", "weight": 0.0}
    y0 = {**Y, "weight": 0.0}
    for r in runs[1:]:
        r["results"]["c"] = r["factors"]["t"] / 10
    assert analysis.suggest([T, S], [y0, cost], runs, k=2, seed=1)["suggestions"]
    assert bayes.suggest([T, S], [y0, cost], runs, k=2, seed=1)["suggestions"]
    assert relationships.relationships([T, S], [Y, cost], runs)["responses"]


def _campaign(api, make_user, member_of, group, **extra):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Coupling"}, format="json"
    ).json()
    c = api.post(
        "/api/campaigns/",
        {"group": str(group.id), "source_experiment": exp["id"], "title": "Screen", **extra},
        format="json",
    ).json()
    api.post("/api/campaign-variables/", {"campaign": c["id"], **T}, format="json")
    return c


def test_import_needs_a_run_column_and_survives_one_column(api, make_user, member_of, group):
    c = _campaign(api, make_user, member_of, group)
    api.post(f"/api/campaigns/{c['id']}/generate/", {"design": "random", "n": 2}, format="json")
    r = api.post(f"/api/campaigns/{c['id']}/import-results/", {"csv": "yield\n50\n"})
    assert r.status_code == 400 and "run" in r.json()["detail"]
    r = api.post(f"/api/campaigns/{c['id']}/import-results/", {"csv": "run\n1\n"})
    assert r.status_code == 200, r.json()


def test_target_goal_needs_a_target_and_weights_are_not_negative(api, make_user, member_of, group):
    c = _campaign(api, make_user, member_of, group)
    base = {"campaign": c["id"], "name": "ee"}
    assert api.post("/api/campaign-responses/", {**base, "goal": "target"}).status_code == 400
    assert api.post("/api/campaign-responses/", {**base, "weight": -1}).status_code == 400
    ok = api.post("/api/campaign-responses/", {**base, "goal": "target", "target": 95})
    assert ok.status_code == 201


def test_suggested_runs_get_the_next_free_wells(api, make_user, member_of, group):
    c = _campaign(api, make_user, member_of, group, equipment="hte_plate", plate_format=6)
    runs = api.post(
        f"/api/campaigns/{c['id']}/generate/",
        {"design": "random", "n": 5, "seed": 2},
        format="json",
    ).json()
    assert [r["well"] for r in sorted(runs, key=lambda r: r["index"])][-1] == "B2"
    resp = api.post("/api/campaign-responses/", {"campaign": c["id"], "name": "Yield"}).json()
    for r in runs:
        api.patch(
            f"/api/campaign-runs/{r['id']}/",
            {"results": {resp["id"]: next(iter(r["factors"].values())) / 2}},
            format="json",
        )
    bad = api.post(f"/api/campaigns/{c['id']}/suggest/", {"k": "four"}, format="json")
    assert bad.status_code == 400
    url, body = f"/api/campaigns/{c['id']}/suggest/", {"k": 2, "method": "bayes", "seed": 7}
    shown = api.post(url, body, format="json").json()["suggestions"]
    out = api.post(url, {**body, "add": True}, format="json")
    assert out.status_code == 200, out.json()
    allr = api.get(f"/api/campaign-runs/?campaign={c['id']}").json()
    new = sorted((r for r in allr if r["source"] == "suggestion"), key=lambda r: r["index"])
    assert [(r["plate"], r["well"]) for r in new] == [(1, "B3"), (2, "A1")]
    assert [r["factors"] for r in new] == [sug["factors"] for sug in shown]  # what was shown
