"""Tasks and Daily work through the API (docs/project-organizer.md §4)."""

from datetime import date, time, timedelta

import pytest
from django.utils import timezone

from apps.eln.models import Experiment, ReactionComponent
from apps.inventory.models import Container
from apps.orders.models import Order
from apps.projects.models import ActivityKind, DayPlan, FixedBlock, Task, WorkProfile

pytestmark = pytest.mark.django_db

T = "/api/organizer/tasks/"
TODAY_URL = "/api/organizer/today/"


def _task(api, user, project, **extra):
    api.force_authenticate(user)
    return api.post(
        T, {"project": str(project.id), "title": "Column of crude 3", **extra}, format="json"
    )


def test_who_gives_tasks_to_whom(api, world):
    p, a, b = world["people"], world["a"], world["b"]
    # your own task, kind guessed from the title like Lab Organizer
    res = _task(api, p["phd"], b)
    assert res.status_code == 201, res.json()
    assert res.json()["kind_name"] == "Workup / purification"
    assert res.json()["assignee"] == str(p["phd"].id)
    # downward: PostDoc → their student; PI → anyone on the project
    assert _task(api, p["postdoc"], a, assignee=str(p["student"].id)).status_code == 201
    assert _task(api, p["pi"], a, assignee=str(p["postdoc"].id)).status_code == 201
    # not upward, not sideways, not outside one's projects
    assert _task(api, p["student"], a, assignee=str(p["postdoc"].id)).status_code == 403
    assert _task(api, p["phd"], a, assignee=str(p["student"].id)).status_code == 403
    assert _task(api, p["phd"], a).status_code == 403  # the PhD is not on A
    assert _task(api, p["technician"], b).status_code == 403


def test_done_star_and_who_may_change_it(api, world):
    p = world["people"]
    tid = _task(api, p["postdoc"], world["a"], assignee=str(p["student"].id)).json()["id"]
    api.force_authenticate(p["student"])
    assert api.post(f"{T}{tid}/star/").json()["must_today"] == timezone.localdate().isoformat()
    res = api.post(f"{T}{tid}/done/")
    assert res.json()["status"] == "done" and res.json()["done_at"]
    assert api.post(f"{T}{tid}/done/", {"done": False}, format="json").json()["status"] == "open"
    api.force_authenticate(p["phd"])  # reads A, does not work on it
    assert api.post(f"{T}{tid}/done/").status_code == 403
    assert api.patch(f"{T}{tid}/", {"hours": 2}, format="json").status_code == 403


def test_dependencies_must_be_in_the_same_project(api, world):
    p = world["people"]
    in_b = _task(api, p["phd"], world["b"]).json()["id"]
    res = _task(api, p["postdoc"], world["a"], depends_on=[in_b])
    assert res.status_code == 400


def test_the_day_is_planned_around_meetings_and_reactions(api, world):
    p = world["people"]
    phd, b, group = p["phd"], world["b"], world["group"]
    WorkProfile.objects.create(user=phd, day_hours=8, start_time=time(9, 0))
    day = date.today() + timedelta(days=1)  # tomorrow: "now" does not cut the day
    FixedBlock.objects.create(
        group=group, title="Group meeting", date=day, start=time(11), end=time(12)
    )
    exp = Experiment.objects.create(
        group=group,
        owner=phd,
        project=b,
        title="Suzuki",
        duration="16 h",
        notebook=world["exps"]["b"].notebook,
    )
    kinds = {k.name: k for k in ActivityKind.objects.filter(group=group)} or None
    api.force_authenticate(phd)
    rxn = api.post(
        T,
        {"project": str(b.id), "title": "Set up the Suzuki coupling", "experiment": str(exp.id)},
        format="json",
    ).json()
    desk = api.post(
        T, {"project": str(b.id), "title": "Write the report", "hours": 5}, format="json"
    ).json()
    res = api.get(f"{TODAY_URL}?date={day.isoformat()}")
    assert res.status_code == 200, res.json()
    d = res.json()
    kinds = {k.name: k for k in ActivityKind.objects.filter(group=group)}
    assert kinds["Synthesis"].is_passive
    items = {i["task"]["id"]: i for i in d["items"]}
    assert set(items) == {rxn["id"], desk["id"]}
    # the 16 h reaction is set up late, to run overnight; it costs only its hands-on time
    assert items[rxn["id"]]["overnight"] and items[rxn["id"]]["run_end"] > d["day_end"]
    # nothing overlaps the meeting
    for i in d["items"]:
        assert i["end"] <= 11 * 60 or i["start"] >= 12 * 60
    assert d["blocks"][0]["title"] == "Group meeting"


def test_pin_exclude_and_replan(api, world):
    p = world["people"]
    phd, b = p["phd"], world["b"]
    day = (date.today() + timedelta(days=1)).isoformat()
    t1 = _task(api, phd, b, title="Read the review", hours=1).json()["id"]
    t2 = _task(api, phd, b, title="Write SI", hours=1).json()["id"]
    api.force_authenticate(phd)
    d = api.get(f"{TODAY_URL}?date={day}").json()
    assert {i["task"]["id"] for i in d["items"]} == {t1, t2}
    # take one out: it stays out on re-planning, until it is put back
    d = api.post(f"{TODAY_URL}exclude/", {"task": t2, "date": day}, format="json").json()
    assert t2 in d["excluded"] and t2 not in {i["task"]["id"] for i in d["items"]}
    d = api.post(f"{TODAY_URL}replan/", {"date": day}, format="json").json()
    assert {i["task"]["id"] for i in d["items"]} == {t1}
    d = api.post(
        f"{TODAY_URL}exclude/", {"task": t2, "out": False, "date": day}, format="json"
    ).json()
    assert t2 in {i["task"]["id"] for i in d["items"]}
    # pin one at 15:00: re-planning keeps it there
    api.post(f"{TODAY_URL}pin/", {"task": t1, "start": 15 * 60, "date": day}, format="json")
    d = api.post(f"{TODAY_URL}replan/", {"date": day}, format="json").json()
    pinned = next(i for i in d["items"] if i["task"]["id"] == t1)
    assert pinned["pinned"] and pinned["start"] == 15 * 60
    # someone else's task cannot be pinned in your day
    other = _task(api, p["postdoc"], world["a"]).json()["id"]
    api.force_authenticate(phd)
    res = api.post(f"{TODAY_URL}pin/", {"task": other, "date": day}, format="json")
    assert res.status_code == 400
    assert DayPlan.objects.filter(user=phd).count() == 1


def test_unfinished_tasks_roll_to_the_next_day(api, world):
    p = world["people"]
    tid = _task(api, p["phd"], world["b"], hours=1).json()["id"]
    api.force_authenticate(p["phd"])
    for n in (1, 2):
        day = (date.today() + timedelta(days=n)).isoformat()
        items = api.get(f"{TODAY_URL}?date={day}").json()["items"]
        assert tid in {i["task"]["id"] for i in items}


def test_reagent_check_and_draft_order(api, world, compound):
    p, b, group = world["people"], world["b"], world["group"]
    ethanol = compound("Ethanol", "CCO")
    Container.objects.create(compound=ethanol, group=group, amount=1, unit="L")
    exp = Experiment.objects.create(
        group=group,
        owner=p["phd"],
        project=b,
        title="Esterify",
        notebook=world["exps"]["b"].notebook,
    )
    have = ReactionComponent.objects.create(
        experiment=exp, role="reactant", name="EtOH", smiles="OCC"
    )
    missing = ReactionComponent.objects.create(
        experiment=exp,
        role="reagent",
        name="Benzoyl chloride",
        smiles="O=C(Cl)c1ccccc1",
        mass_mg=700,
    )
    tid = _task(api, p["phd"], b, title="Set up the esterification", experiment=str(exp.id)).json()[
        "id"
    ]
    rows = {r["component"]: r for r in api.get(f"{T}{tid}/reagents/").json()}
    assert rows[str(have.id)]["status"] == "ok"
    assert rows[str(missing.id)]["status"] == "missing"
    res = api.post(f"{T}{tid}/draft-order/", {"component": str(missing.id)}, format="json")
    assert res.status_code == 201, res.json()
    order = Order.objects.get(pk=res.json()["id"])
    assert order.status == "draft" and order.requested_by == p["phd"]
    assert order.item_name == "Benzoyl chloride" and order.package_amount == 5  # ≥ 2 × 0.7 g
    assert exp.code in order.justification


def test_kinds_group_and_personal(api, world):
    p, group = world["people"], world["group"]
    api.force_authenticate(p["student"])
    kinds = api.get(f"/api/organizer/kinds/?group={group.id}").json()
    assert kinds[0]["name"] == "Synthesis" and len(kinds) == 10
    synth = kinds[0]["id"]
    assert (
        api.patch(f"/api/organizer/kinds/{synth}/", {"default_hours": 4}, format="json").status_code
        == 403
    )
    mine = api.post(
        "/api/organizer/kinds/",
        {"group": str(group.id), "name": "Glovebox", "default_hours": 1.1, "keywords": "glovebox"},
        format="json",
    )
    assert mine.status_code == 201 and mine.json()["personal"]
    assert mine.json()["default_hours"] == 1.0  # rounded to quarter hours
    res = api.get(f"/api/organizer/kinds/guess/?group={group.id}&title=Weigh in the glovebox")
    assert res.json()["name"] == "Glovebox"
    api.force_authenticate(p["pi"])
    assert (
        api.patch(f"/api/organizer/kinds/{synth}/", {"default_hours": 4}, format="json").status_code
        == 200
    )


def test_work_profile_and_blocks(api, world):
    p, group = world["people"], world["group"]
    api.force_authenticate(p["phd"])
    assert api.get("/api/organizer/work-profile/").json()["day_hours"] == 8
    res = api.put(
        "/api/organizer/work-profile/", {"day_hours": 9, "start_time": "08:30"}, format="json"
    )
    assert res.status_code == 200 and res.json()["start_time"] == "08:30:00"
    assert (
        api.put(
            "/api/organizer/work-profile/", {"day_hours": 20, "start_time": "08:30"}, format="json"
        ).status_code
        == 400
    )
    block = {
        "title": "Seminar",
        "date": date.today().isoformat(),
        "start": "14:00",
        "end": "15:00",
        "group": str(group.id),
    }
    assert api.post("/api/organizer/blocks/", block, format="json").status_code == 403
    api.force_authenticate(p["pi"])
    assert (
        api.post("/api/organizer/blocks/", {**block, "weekly": True}, format="json").status_code
        == 201
    )
    api.force_authenticate(p["phd"])
    assert len(api.get("/api/organizer/blocks/").json()["results"]) == 1
    assert FixedBlock.objects.get().on(date.today() + timedelta(days=7))
    assert Task.objects.count() == 0
