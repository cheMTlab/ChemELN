"""Group message boards with @mentions and tasks."""

import pytest

from apps.notifications.models import Notification
from apps.orgs.models import ResearchGroup

pytestmark = pytest.mark.django_db


def test_mentions_tasks_and_replies(api, make_user, member_of, group):
    ann = make_user("ann@example.org", first_name="Ann", last_name="Lee")
    bob = make_user("bob@example.org", first_name="Bob", last_name="Ray")
    cat = make_user("cat@example.org")
    for u in (ann, bob, cat):
        member_of(u)
    api.force_authenticate(ann)
    people = api.get("/api/messages/people/", {"group": str(group.id)}).json()
    assert {p["name"] for p in people} >= {"Ann Lee", "Bob Ray"}

    r = api.post(
        "/api/messages/",
        {
            "group": str(group.id),
            "body": "@Bob Ray please run the NMR of NMT-12",
            "mentions": [str(bob.id)],
            "is_task": True,
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    task = r.json()
    assert Notification.objects.filter(user=bob, kind="task").count() == 1
    assert not Notification.objects.filter(user=cat).exists()

    api.force_authenticate(bob)
    mine = api.get("/api/messages/", {"tasks": "mine"}).json()["results"]
    assert [m["id"] for m in mine] == [task["id"]]
    api.post("/api/messages/", {"group": str(group.id), "parent": task["id"], "body": "On it"})
    assert Notification.objects.filter(user=ann, kind="mention").count() == 1  # reply → author
    assert api.post(f"/api/messages/{task['id']}/done/").json()["done_by_name"] == "Bob Ray"
    assert api.get("/api/messages/", {"tasks": "mine"}).json()["results"] == []
    board = api.get("/api/messages/", {"group": str(group.id)}).json()["results"]
    assert len(board) == 1 and board[0]["reply_count"] == 1

    # cat is not on the task; @all reaches everyone but the author
    api.force_authenticate(cat)
    assert api.post(f"/api/messages/{task['id']}/done/").status_code == 403
    api.post(
        "/api/messages/",
        {"group": str(group.id), "body": "@all group meeting at 3", "everyone": True},
        format="json",
    )
    assert Notification.objects.filter(kind="mention", title__contains="mentioned").count() == 3


def test_outsiders_cannot_read_write_or_be_mentioned(api, make_user, member_of, group):
    ann = make_user("ann@example.org")
    member_of(ann)
    out = make_user("out@example.org")
    member_of(out, grp=ResearchGroup.objects.create(department=group.department, name="Other"))
    api.force_authenticate(ann)
    r = api.post(
        "/api/messages/",
        {"group": str(group.id), "body": "hi", "mentions": [str(out.id)]},
        format="json",
    )
    assert r.status_code == 400
    api.post("/api/messages/", {"group": str(group.id), "body": "private"}, format="json")
    api.force_authenticate(out)
    assert api.get("/api/messages/", {"group": str(group.id)}).json()["results"] == []
    assert api.post("/api/messages/", {"group": str(group.id), "body": "x"}).status_code == 403
    assert api.get("/api/messages/people/", {"group": str(group.id)}).status_code == 403
