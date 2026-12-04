import ast

import pytest

from apps.screening import bayes, design

pytestmark = pytest.mark.django_db

VARS = [
    {
        "id": "t",
        "name": "Temperature",
        "kind": "continuous",
        "unit": "°C",
        "low": 20,
        "high": 100,
        "levels": [],
    },
    {
        "id": "e",
        "name": "Equiv",
        "kind": "continuous",
        "unit": "eq",
        "low": 1,
        "high": 3,
        "levels": [],
    },
]


def truth(f):
    return 90 - 0.02 * (f["t"] - 75) ** 2 - 8 * (f["e"] - 2.2) ** 2


def test_bayes_moves_towards_optimum():
    pts = design.latin_hypercube(VARS, 10, seed=4)
    runs = [{"factors": f, "results": {"y": truth(f)}, "status": "done"} for f in pts]
    out = bayes.suggest(VARS, [{"id": "y", "name": "Yield", "goal": "maximize"}], runs, k=3, seed=1)
    assert out["method"] == "bayesian" and len(out["suggestions"]) == 3
    first = out["suggestions"][0]["factors"]
    best_seen = max(runs, key=lambda r: r["results"]["y"])["factors"]
    # first proposal should be near the true optimum (75 °C, 2.2 eq) or explore uncertainty
    assert abs(first["t"] - 75) < 30 or out["suggestions"][0]["purpose"] == "explore"
    assert truth(first) > truth(best_seen) - 15
    # suggestions in a batch are distinct
    keys = {(round(s["factors"]["t"], 1), round(s["factors"]["e"], 2)) for s in out["suggestions"]}
    assert len(keys) == 3


def test_bayes_needs_data():
    with pytest.raises(ValueError):
        bayes.suggest(VARS, [{"id": "y", "name": "Y", "goal": "maximize"}], [], k=2)


def test_robot_plan_and_protocol(api, make_user, member_of, group):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    src = api.post("/api/experiments/", {"group": str(group.id), "title": "HTE"}, format="json")
    c = api.post(
        "/api/campaigns/",
        {
            "group": str(group.id),
            "source_experiment": src.json()["id"],
            "title": "HTE",
            "equipment": "hte_plate",
            "plate_format": 24,
        },
        format="json",
    ).json()
    eq = api.post(
        "/api/campaign-variables/",
        {"campaign": c["id"], "name": "Base", "kind": "continuous", "low": 1, "high": 3},
        format="json",
    ).json()
    solv = api.post(
        "/api/campaign-variables/",
        {"campaign": c["id"], "name": "Solvent", "kind": "categorical", "levels": ["THF", "DMF"]},
        format="json",
    ).json()
    temp = api.post(
        "/api/campaign-variables/",
        {"campaign": c["id"], "name": "T", "kind": "continuous", "low": 40, "high": 80},
        format="json",
    ).json()
    api.post(
        "/api/campaign-responses/",
        {"campaign": c["id"], "name": "Yield", "goal": "maximize"},
        format="json",
    )
    api.post(
        f"/api/campaigns/{c['id']}/generate/",
        {"design": "full_factorial", "levels": 2},
        format="json",
    )
    spec = {
        "reaction_volume_ul": 200,
        "limiting_umol": 10,
        "solvent_source": "A1",
        "variables": {
            eq["id"]: {"mode": "equivalents", "stock_mM": 500, "source": "B1"},
            solv["id"]: {"mode": "levels", "volume_ul": 50, "sources": {"THF": "C1", "DMF": "C2"}},
            temp["id"]: {"mode": "plate"},
        },
    }
    r = api.post(f"/api/campaigns/{c['id']}/robot/", {"spec": spec}, format="json")
    assert r.status_code == 200, r.json()
    d = r.json()
    base_steps = [s for s in d["steps"] if s["component"].startswith("Base")]
    vols = sorted({s["volume_ul"] for s in base_steps})
    assert vols == [20.0, 60.0]  # 1 eq and 3 eq of 10 µmol from 500 mM
    by_run = {}
    for s in d["steps"]:
        by_run.setdefault(s["run"], {})[s["component"].split()[0]] = s["volume_ul"]
    for comps in by_run.values():
        assert comps["solvent"] == pytest.approx(200 - 50 - comps["Base"])
    assert any("T varies between wells" in w for w in d["warnings"])  # temperature in one plate
    assert d["worklist_csv"].splitlines()[0].startswith("Step,Run,SourceLabware")
    ast.parse(d["opentrons"])  # valid Python
    assert "pip.transfer" in d["opentrons"]
