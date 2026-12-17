import pytest

from apps.eln.models import Experiment
from apps.screening.models import Run

pytestmark = pytest.mark.django_db


@pytest.fixture
def pi(api, make_user, member_of):
    u = make_user("pi@example.org", first_name="Paola", last_name="Investigator")
    member_of(u, "pi")
    api.force_authenticate(u)
    return u


def _onboard(api, group, **extra):
    res = api.post(
        "/api/notebooks/onboard/",
        {
            "email": "mario.rossi@example.org",
            "first_name": "Mario",
            "last_name": "Rossi",
            "initials": "MR",
            "group": str(group.id),
            **extra,
        },
        format="json",
    )
    assert res.status_code == 201, res.json()
    return res.json()


def test_onboarding_creates_account_membership_and_book(api, pi, group, make_user):
    nb = _onboard(api, group)
    assert nb["prefix"] == "MR" and nb["owner_name"] == "Mario Rossi"
    assert nb["created_user"] is True and len(nb["temporary_password"]) >= 10
    # Second book for the same person: no new account, no password
    again = _onboard(api, group, notebook_title="PhD year 2", initials="MR2")
    assert again["created_user"] is False and again["temporary_password"] is None

    # A plain member cannot onboard
    m = make_user("m@example.org")
    from apps.orgs.models import Membership

    Membership.objects.create(user=m, group=group, role="phd")
    api.force_authenticate(m)
    assert (
        api.post(
            "/api/notebooks/onboard/",
            {"email": "x@example.org", "group": str(group.id)},
            format="json",
        ).status_code
        == 403
    )


def test_only_owner_and_pi_write_in_a_book(api, pi, group, make_user, member_of):
    from apps.accounts.models import User

    nb = _onboard(api, group)
    student = User.objects.get(email="mario.rossi@example.org")
    api.force_authenticate(student)
    res = api.post(
        "/api/experiments/",
        {"notebook": nb["id"], "group": str(group.id), "title": "First"},
        format="json",
    )
    assert res.status_code == 201, res.json()
    exp = res.json()
    assert exp["code"] == "MR-001" and exp["notebook"] == nb["id"]

    colleague = make_user("c@example.org")
    member_of(colleague)
    api.force_authenticate(colleague)
    assert api.get(f"/api/experiments/{exp['id']}/").status_code == 200  # group-readable
    assert (
        api.patch(f"/api/experiments/{exp['id']}/", {"title": "x"}, format="json").status_code
        == 403
    )
    assert (
        api.post(
            "/api/experiments/",
            {"notebook": nb["id"], "group": str(group.id), "title": "Sneaky"},
            format="json",
        ).status_code
        == 403
    )
    api.force_authenticate(pi)
    assert (
        api.patch(
            f"/api/experiments/{exp['id']}/", {"title": "Edited by PI"}, format="json"
        ).status_code
        == 200
    )
    # abspace: no private lab books, but someone outside the group sees nothing
    outsider = make_user("x@example.org")
    api.force_authenticate(outsider)
    assert api.get(f"/api/experiments/{exp['id']}/").status_code == 404
    assert api.get("/api/notebooks/").json()["count"] == 0


@pytest.fixture
def reaction(api, pi, group):
    nb = _onboard(api, group)
    from apps.accounts.models import User

    student = User.objects.get(email="mario.rossi@example.org")
    api.force_authenticate(student)
    exp = api.post(
        "/api/experiments/",
        {
            "notebook": nb["id"],
            "group": str(group.id),
            "title": "Esterification",
            "temperature": "60 °C",
            "duration": "4 h",
        },
        format="json",
    ).json()
    full = api.post(
        f"/api/experiments/{exp['id']}/import-reaction/",
        {"reaction": "CC(=O)O.OCC>>CC(=O)OCC"},
        format="json",
    ).json()
    acid, etoh, ester = full["components"]
    api.patch(f"/api/reaction-components/{acid['id']}/", {"mmol": 10}, format="json")
    api.patch(f"/api/reaction-components/{etoh['id']}/", {"equivalents": 2}, format="json")
    return {"exp": exp, "nb": nb, "acid": acid, "etoh": etoh, "student": student}


def test_clone_as_is_and_with_changes(api, reaction):
    e, etoh = reaction["exp"], reaction["etoh"]
    same = api.post(f"/api/experiments/{e['id']}/clone/", {}, format="json").json()
    assert same["code"] == "MR-002" and same["parent_code"] == "MR-001"
    assert same["temperature"] == "60 °C"
    rows = {c["name"]: c for c in same["components"]}
    assert rows["Ethanol"]["mmol"] == pytest.approx(20)

    changed = api.post(
        f"/api/experiments/{e['id']}/clone/",
        {
            "title": "Hotter, more EtOH",
            "scale_factor": 2,
            "conditions": {"temperature": 80},
            "changes": {f"component:{etoh['id']}:equivalents": 5},
        },
        format="json",
    )
    assert changed.status_code == 201, changed.json()
    c = changed.json()
    assert c["temperature"] == "80 °C" and "Variant of MR-001" in c["aim"]
    rows = {x["name"]: x for x in c["components"]}
    assert rows["Acetic acid"]["mmol"] == pytest.approx(20)  # scaled ×2
    assert rows["Ethanol"]["mmol"] == pytest.approx(100)  # 5 eq of 20 mmol


def test_variants_series(api, reaction):
    e = reaction["exp"]
    res = api.post(
        f"/api/experiments/{e['id']}/variant-series/",
        {"target": "temperature", "values": [40, 60, 80, 100]},
        format="json",
    )
    assert res.status_code == 201, res.json()
    assert [x["title"].split("= ")[-1].rstrip("]") for x in res.json()] == ["40", "60", "80", "100"]
    temps = sorted(
        Experiment.objects.filter(parent_id=e["id"]).values_list("temperature", flat=True)
    )
    assert temps == ["100 °C", "40 °C", "60 °C", "80 °C"]


def test_screen_reaction_and_relationships(api, reaction):
    e, etoh = reaction["exp"], reaction["etoh"]
    sug = api.get(f"/api/experiments/{e['id']}/screen-suggestions/").json()
    assert sug[0]["target"] == "temperature" and sug[0]["low"] == 40 and sug[0]["high"] == 80
    assert any(s["target"] == f"component:{etoh['id']}:equivalents" for s in sug)

    res = api.post(
        f"/api/experiments/{e['id']}/screen/",
        {
            "title": "T × EtOH screen",
            "variables": [
                {
                    "name": "Temperature",
                    "kind": "continuous",
                    "unit": "°C",
                    "low": 40,
                    "high": 100,
                    "target": "temperature",
                },
                {
                    "name": "EtOH equiv",
                    "kind": "continuous",
                    "low": 1,
                    "high": 5,
                    "target": f"component:{etoh['id']}:equivalents",
                },
            ],
            "responses": [
                {"name": "Yield", "unit": "%", "goal": "maximize"},
                {"name": "Cost", "unit": "€", "goal": "minimize"},
            ],
            "design": "full_factorial",
            "levels": 4,
        },
        format="json",
    )
    assert res.status_code == 201, res.json()
    camp_id = res.json()["id"]
    assert res.json()["runs"] == 16
    camp = api.get(f"/api/campaigns/{camp_id}/").json()
    assert camp["notebook"] == reaction["nb"]["id"] and camp["source_experiment"] == e["id"]
    assert api.get("/api/campaigns/", {"notebook": reaction["nb"]["id"]}).json()["count"] == 1

    # Strong T × EtOH interaction; cost tracks EtOH
    t_id, q_id = (v["id"] for v in camp["variables"])
    y_id, c_id = (r["id"] for r in camp["responses"])
    for run in Run.objects.filter(campaign_id=camp_id):
        t = (run.factors[t_id] - 70) / 30
        q = (run.factors[q_id] - 3) / 2
        run.results = {y_id: 60 + 5 * t + 4 * q + 12 * t * q, c_id: 10 + 3 * run.factors[q_id]}
        run.status = "done"
        run.save()
    rel = api.get(f"/api/campaigns/{camp_id}/relationships/").json()
    cell = rel["interactions"][y_id]["matrix"][0][1]
    assert cell["strength"] > 0.5 and cell["f"] > 10
    assert any("are linked" in p for p in rel["plain"])
    assert rel["design"][0][1] < 0.1  # factorial: not confounded
    assert rel["responses"][0]["a"] == "Yield"

    # Run → lab-book entry with that run's settings
    run = Run.objects.filter(campaign_id=camp_id).order_by("index").first()
    r = api.post(f"/api/campaign-runs/{run.id}/to-experiment/")
    assert r.status_code == 201, r.json()
    child = Experiment.objects.get(pk=r.json()["id"])
    assert child.notebook_id is not None and child.kind == "screening"
    assert child.temperature == f"{run.factors[t_id]:g} °C"
    eq = child.components.get(name="Ethanol").equivalents
    assert eq == pytest.approx(run.factors[q_id])
