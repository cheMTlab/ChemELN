"""The Daily work planner: Lab Organizer's algorithm, then the improvements
(passive time, fixed blocks, dependencies, overnight, pinning, re-planning)."""

from datetime import date

import pytest

from apps.projects.planner import Block, Item, parse_duration, plan, score, select

H = 60
DAY = dict(day_start=9 * H, day_end=17 * H)  # an 8-hour day from 09:00
TODAY = date(2026, 12, 10)


def ids(p):
    return [x.id for x in p.placed]


# --- ported from Lab Organizer ----------------------------------------------------------------
@pytest.mark.parametrize(
    "kw,expected",
    [
        ({}, 15),
        ({"priority": 1}, 30),
        ({"priority": 3}, 6),
        ({"must_today": True}, 1015),
        ({"due": TODAY}, 15 + 70),
        ({"due": date(2026, 12, 7)}, 15 + 80 + 3 * 4),
        ({"due": date(2026, 11, 1)}, 15 + 80 + 14 * 4),  # capped at 14 days late
        ({"due": date(2026, 12, 12)}, 15 + 45 / 2.5),
        ({"due": date(2027, 1, 30)}, 15),  # more than 14 days away: nothing
        ({"created_days_ago": 10}, 15 + 4),
        ({"created_days_ago": 50}, 15 + 8),  # capped at 20 days
        ({"project_deadline": date(2026, 12, 17)}, 15 + 12 * (1 - 7 / 21)),
    ],
)
def test_score_is_lab_organizers(kw, expected):
    base = dict(
        priority=2,
        must_today=False,
        due=None,
        created_days_ago=0,
        project_deadline=None,
        today=TODAY,
    )
    assert score(**{**base, **kw}) == pytest.approx(expected)


def test_knapsack_picks_the_most_priority_that_fits():
    a, b, c = (
        Item("a", score=30, active=4 * H),
        Item("b", score=15, active=4 * H),
        Item("c", score=31, active=4 * H),
    )
    assert {x.id for x in select([a, b, c], 32)} == {"a", "c"}


def test_ties_go_to_the_earlier_task():
    a, b = Item("a", score=10, active=8 * H), Item("b", score=10, active=8 * H)
    assert [x.id for x in select([a, b], 32)] == ["a"]


def test_a_starred_task_wins_over_two_good_ones():
    star = Item("star", score=1015, active=6 * H)
    x, y = Item("x", score=100, active=4 * H), Item("y", score=100, active=4 * H)
    assert [i.id for i in select([x, y, star], 32)] == ["star"]


def test_without_the_new_features_it_is_lab_organizers_plan():
    # active tasks only, no blocks, no dependencies: chosen like buildPlan, ordered by kind
    # (reactions first, desk last), then score, one after the other from the start
    tasks = [
        Item("write", score=20, position=6, active=2 * H),
        Item("column", score=25, position=2, active=2 * H),
        Item("nmr", score=40, position=3, active=90),
        Item("synth", score=30, position=0, active=3 * H),
        Item("read", score=1, position=7, active=2 * H),  # does not fit
    ]
    p = plan(tasks, **DAY)
    # 32 quarter hours: synth + column + nmr (26 q, score 95) beats every other choice
    assert ids(p) == ["synth", "column", "nmr"]
    assert [(x.start, x.end) for x in p.placed] == [
        (9 * H, 12 * H),
        (12 * H, 14 * H),
        (14 * H, 15 * H + 30),
    ]


# --- improvements ----------------------------------------------------------------------------
def test_a_long_reaction_costs_only_its_set_up_and_starts_overnight():
    rxn = Item("rxn", score=50, position=0, active=H, run=16 * H)
    desk = Item("desk", score=40, position=6, active=7 * H)
    p = plan([rxn, desk], **DAY)
    placed = {x.id: x for x in p.placed}
    assert set(placed) == {"rxn", "desk"}  # both fit: the reaction costs 1 h, not 16
    assert placed["rxn"].overnight and placed["rxn"].start == 16 * H  # set up at the end
    assert placed["desk"].start == 9 * H


def test_a_short_reaction_runs_while_other_work_is_done():
    rxn = Item("rxn", score=50, position=0, active=H, run=2 * H)
    other = Item("other", score=40, position=3, active=2 * H)
    p = plan([rxn, other], **DAY)
    placed = {x.id: x for x in p.placed}
    assert placed["rxn"].start == 9 * H and placed["rxn"].run_end == 12 * H
    assert placed["other"].start == 10 * H  # while the reaction runs
    assert not placed["rxn"].overnight


def test_work_up_waits_for_its_reaction():
    rxn = Item("rxn", score=50, position=0, active=H, run=3 * H)
    workup = Item("workup", score=45, position=2, active=2 * H, deps=("rxn",))
    p = plan([rxn, workup], **DAY)
    placed = {x.id: x for x in p.placed}
    assert placed["workup"].start >= placed["rxn"].run_end == 13 * H


def test_a_task_waiting_for_unfinished_work_is_not_planned():
    a = Item("a", score=10, active=H, deps=("elsewhere",))
    p = plan([a], **DAY)
    assert p.placed == [] and p.blocked == ["a"]
    p = plan([a], **DAY, done={"elsewhere"})
    assert ids(p) == ["a"]


def test_fixed_blocks_are_kept_free_and_reduce_the_day():
    meeting = Block(11 * H, 12 * H, "Group meeting")
    a, b = Item("a", score=30, active=4 * H), Item("b", score=20, active=4 * H)
    p = plan([a, b], **DAY, blocks=[meeting])
    assert ids(p) == ["a"]  # only 7 free hours: the second 4-hour task does not fit
    x = p.placed[0]
    assert x.end <= 11 * H or x.start >= 12 * H


def test_pinned_tasks_stay_put():
    pinned = Item("p", score=1, active=H, pinned_at=14 * H)
    other = Item("o", score=50, active=7 * H)
    p = plan([pinned, other], **DAY)
    placed = {x.id: x for x in p.placed}
    assert placed["p"].start == 14 * H and placed["p"].pinned
    assert "o" in p.unplaced  # 7 h in one piece no longer fits around the pinned hour


def test_replanning_starts_from_now():
    p = plan([Item("a", score=10, active=H)], **DAY, now=13 * H + 7)
    assert p.placed[0].start == 13 * H + 15


@pytest.mark.parametrize(
    "text,minutes",
    [
        ("16 h", 960),
        ("2.5 h", 150),
        ("30 min", 30),
        ("overnight", 960),
        ("2 d", 2880),
        ("reflux", None),
        ("", None),
    ],
)
def test_parse_duration(text, minutes):
    assert parse_duration(text) == minutes


def test_a_follower_competes_with_the_rest_of_the_day():
    # the column (after the Boc protection) is worth more than the reading: it gets the room
    boc = Item("boc", score=30, position=0, active=H, run=2 * H)
    column = Item("column", score=20, position=2, active=2 * H, deps=("boc",))
    nmr = Item("nmr", score=25, position=3, active=90)
    si = Item("si", score=10, position=6, active=2 * H)
    read = Item("read", score=5, position=7, active=2 * H)
    p = plan([boc, column, nmr, si, read], **DAY)
    placed = {x.id: x for x in p.placed}
    assert {"boc", "column", "nmr"} <= set(placed) and "read" not in placed
    assert placed["column"].start >= placed["boc"].run_end
    assert p.blocked == []


def test_a_follower_without_its_predecessor_waits():
    big = Item("big", score=100, active=8 * H)
    rxn = Item("rxn", score=1, position=0, active=H, run=H)
    after = Item("after", score=50, active=H, deps=("rxn",))
    p = plan([big, rxn, after], **DAY)
    assert ids(p) == ["big"] and p.blocked == ["after"]
