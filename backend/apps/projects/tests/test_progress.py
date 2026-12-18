"""Progress and health, ported from Lab Organizer's progress()."""

from datetime import date, timedelta

import pytest

from apps.projects import progress
from apps.projects.progress import Part, characterisation_complete, health, overall

TODAY = date(2026, 12, 10)


def test_weighted_mean_like_lab_organizer():
    # tasks 6 of 8 h (75 %, ×3), characterisation 1 of 4 (25 %, ×2), papers 1 of 3 (33 %, ×1)
    parts = [
        Part("tasks", "", 6, 8, 3),
        Part("characterisation", "", 1, 4, 2),
        Part("literature", "", 1, 3, 1),
    ]
    assert overall(parts) == round((75 * 3 + 25 * 2 + 33 * 1) / 6)


def test_empty_parts_and_zero_weights_drop_out():
    assert overall([Part("tasks", "", 0, 0, 3), Part("characterisation", "", 1, 2, 2)]) == 50
    assert overall([Part("milestones", "", 1, 1, 0), Part("tasks", "", 1, 4, 3)]) == 25
    assert overall([Part("tasks", "", 0, 0, 3)]) == 0


def test_rounding_is_half_up_like_javascript():
    assert progress.js_round(2.5) == 3 and progress.js_round(0.5) == 1
    assert progress.pc(1, 8) == 13  # 12.5 → 13 (Python's round would give 12)


def _h(**kw):
    base = dict(
        status="active",
        today=TODAY,
        deadline=None,
        open_tasks=0,
        overdue_tasks=0,
        days_since_activity=0,
        hours_left=0,
        day_hours=8,
    )
    return health(**{**base, **kw})


@pytest.mark.parametrize(
    "kw,level,label",
    [
        ({"status": "archived", "overdue_tasks": 3}, "muted", "Signed & archived"),
        ({"status": "completed", "overdue_tasks": 3}, "muted", "Closed"),
        ({"status": "on_hold"}, "muted", "On hold"),
        (
            {"deadline": TODAY - timedelta(days=1), "open_tasks": 2, "overdue_tasks": 1},
            "bad",
            "Past deadline",
        ),
        ({"overdue_tasks": 2, "days_since_activity": 30}, "bad", "2 overdue"),
        ({"days_since_activity": 14}, "warn", "No activity for 14 d"),
        ({"days_since_activity": 13}, "ok", "On track"),
        (
            {"deadline": TODAY + timedelta(days=5), "open_tasks": 4, "hours_left": 30},
            "warn",
            "Tight: 30 h left, 5 d to deadline",
        ),
        (
            {"deadline": TODAY + timedelta(days=10), "open_tasks": 4, "hours_left": 30},
            "ok",
            "On track",
        ),
    ],
)
def test_health_first_match_wins(kw, level, label):
    h = _h(**kw)
    assert (h.level, h.label) == (level, label)


def test_characterisation_complete():
    assert characterisation_complete(
        {"nmr_1h": "δ 7.26", "nmr_13c": "δ 128", "hrms_found": "151.0756"}
    )
    assert characterisation_complete({"nmr_1h": "x", "nmr_13c": "x", "hrms": "legacy text"})
    assert not characterisation_complete({"nmr_1h": "x", "nmr_13c": " ", "hrms": "x"})
    assert not characterisation_complete({})


@pytest.mark.django_db
def test_project_summary_counts_characterised_products(api, make_user, member_of, group):
    from apps.eln.models import Experiment, Project, ReactionComponent

    pi = make_user("pi@example.org", initials="PI")
    member_of(pi, "pi")
    p = Project.objects.create(group=group, name="Route to X")
    exp = Experiment.objects.create(group=group, owner=pi, project=p, title="step 1")
    full = {"nmr_1h": "a", "nmr_13c": "b", "hrms_found": "1"}
    ReactionComponent.objects.create(
        experiment=exp, role="product", name="1", characterization=full
    )
    ReactionComponent.objects.create(experiment=exp, role="product", name="2", characterization={})
    ReactionComponent.objects.create(experiment=exp, role="reactant", name="sm")
    api.force_authenticate(pi)
    d = api.get(f"/api/organizer/projects/{p.id}/").json()
    char = next(x for x in d["progress"]["parts"] if x["key"] == "characterisation")
    assert (char["done"], char["total"]) == (1, 2)
    assert d["progress"]["percent"] == 50 and d["progress"]["health"]["label"] == "On track"
    assert d["my_access"] == "manage"
    # the PI overrides, then goes back to the computed value
    r = api.patch(
        f"/api/organizer/projects/{p.id}/profile/",
        {"progress_override": 80, "override_note": "paper submitted"},
        format="json",
    )
    assert r.json()["progress"]["percent"] == 80
    assert r.json()["progress"]["override"]["by"]
    r = api.patch(
        f"/api/organizer/projects/{p.id}/profile/", {"progress_override": None}, format="json"
    )
    assert r.json()["progress"]["percent"] == 50 and r.json()["progress"]["override"] is None
