from datetime import datetime, timedelta
from pathlib import Path

import pytest
from django.core.files.base import ContentFile
from django.core.management import call_command
from django.utils import timezone

from apps.backups import engine
from apps.backups.models import BackupPolicy, BackupRun
from apps.eln.models import Attachment, Experiment, Notebook
from apps.inventory.models import Container

pytestmark = pytest.mark.django_db


@pytest.fixture(autouse=True)
def _inline(settings, tmp_path):
    settings.CHEMTLAB_BACKUP_INLINE = True
    settings.CHEMTLAB_BACKUP_DIR = tmp_path / "backups"
    settings.CHEMTLAB_GROUP_BACKUP_MIN_KEEP = 2


@pytest.fixture
def lab_group(make_user, member_of, group, compound, lab):
    pi = make_user("pi@example.org", first_name="Ada", last_name="Bloggs")
    member_of(pi, "pi")
    nb = Notebook.objects.create(
        group=group, owner=pi, prefix="AB", created_by=pi, title="Ada's book"
    )
    exp = Experiment.objects.create(group=group, notebook=nb, owner=pi, title="Suzuki coupling")
    att = Attachment(experiment=exp, name="1H.jdx", kind="NMR", uploaded_by=pi)
    att.file.save("1H.jdx", ContentFile(b"##TITLE=spectrum\n"), save=False)
    att.save()
    etoh = compound("Ethanol", "CCO", cas="64-17-5")
    bottle = Container.objects.create(
        compound=etoh, group=group, amount=2.5, unit="L", location=lab["flam"]
    )
    return {"pi": pi, "nb": nb, "exp": exp, "bottle": bottle}


def url(group, rest=""):
    return f"/api/group-backups/{group.id}/{rest}"


def test_backup_test_and_history(api, group, lab_group):
    api.force_authenticate(lab_group["pi"])
    p = api.get(url(group)).json()
    assert p["enabled"] is False and p["permissions"] == {
        "change": True,
        "restore": True,
        "rules": True,
    }
    r = api.post(url(group, "run/"), {"kind": "backup"}, format="json")
    assert r.status_code == 202 and r.json()["status"] == "ok", r.json()
    run = BackupRun.objects.get(id=r.json()["id"])
    assert (
        run.counts["notebooks"] == 1
        and run.counts["attachments"] == 1
        and run.counts["bottles"] == 1
    )
    assert Path(run.file_path).is_file() and run.size > 0
    t = api.post(url(group, "run/"), {"kind": "test"}, format="json").json()
    assert t["status"] == "ok" and "can be restored" in t["message"], t
    hist = api.get(url(group, "runs/")).json()
    assert [h["kind"] for h in hist] == ["test", "backup"]
    assert hist[1]["duration_s"] is not None
    contents = api.get(url(group, f"runs/{run.id}/contents/")).json()
    assert contents["notebooks"][0]["title"] == "Ada's book" and contents["inventory"]


def test_damaged_backup_fails_its_test_and_tells_the_pi(api, group, lab_group):
    api.force_authenticate(lab_group["pi"])
    run = BackupRun.objects.get(id=api.post(url(group, "run/"), {}, format="json").json()["id"])
    Path(run.file_path).write_bytes(b"not a zip")
    t = api.post(url(group, "run/"), {"kind": "test"}, format="json").json()
    assert t["status"] == "failed" and "zip" in t["message"]
    assert lab_group["pi"].notifications.filter(kind="backup", title__contains="failed").exists()


def test_encrypted_incremental_backups(api, group, lab_group):
    api.force_authenticate(lab_group["pi"])
    r = api.patch(url(group), {"encrypt": True}, format="json")
    assert r.status_code == 400 and "passphrase" in r.json()
    r = api.patch(
        url(group),
        {"encrypt": True, "passphrase": "correct horse battery", "format": "incremental"},
        format="json",
    )
    assert r.status_code == 200 and r.json()["has_passphrase"] and "passphrase" not in r.json()
    first = BackupRun.objects.get(id=api.post(url(group, "run/"), {}, format="json").json()["id"])
    second = BackupRun.objects.get(id=api.post(url(group, "run/"), {}, format="json").json()["id"])
    assert (
        first.format == "full" and second.format == "incremental" and second.source_id == first.id
    )
    assert second.counts["files_copied"] == 0 and second.counts["attachments"] == 1
    assert Path(second.file_path).read_bytes().startswith(engine.MAGIC)  # not a readable zip
    t = api.post(
        url(group, "run/"), {"kind": "test", "source": str(second.id)}, format="json"
    ).json()
    assert t["status"] == "ok" and t["counts"]["attachments"] == 1, t
    # the passphrase is not stored in plain text
    assert "correct horse" not in BackupPolicy.objects.get(group=group).passphrase_enc


def test_retention_keeps_the_minimum_and_full_backups(group, lab_group):
    p = BackupPolicy.objects.create(group=group, keep_count=2)
    runs = [engine.start(p, "backup") for _ in range(4)]
    kept = [r for r in BackupRun.objects.filter(policy=p, kind="backup") if not r.pruned]
    assert len(kept) == 2 and all(Path(r.file_path).is_file() for r in kept)
    assert BackupRun.objects.get(id=runs[0].id).pruned
    # tiers: one per day, week and month; an incremental keeps its full backup
    p.retention, p.keep_daily, p.keep_weekly, p.keep_monthly = "tiers", 1, 1, 2
    now = timezone.make_aware(datetime(2026, 12, 15, 12, 0))
    fake = [
        BackupRun(id=i, policy=p, created_at=now - timedelta(days=d), source_id=src)
        for i, d, src in ((1, 0, 2), (2, 1, None), (3, 9, None), (4, 40, None), (5, 41, None))
    ]
    # today (daily, weekly, December), November's newest, the two newest (minimum),
    # and the full backup that today's incremental builds on
    assert engine.keep_set(p, fake) == {1, 2, 4}


def test_restore_adds_copies_after_a_fresh_backup(api, group, lab_group):
    api.force_authenticate(lab_group["pi"])
    src = api.post(url(group, "run/"), {}, format="json").json()["id"]
    bottle_id = lab_group["bottle"].id
    Container.objects.filter(id=bottle_id).delete()  # thrown away since the backup
    body = {"source": src, "notebooks": "all", "inventory": True, "confirm": "wrong"}
    assert api.post(url(group, "restore/"), body, format="json").status_code == 400
    body["confirm"] = group.name.upper()
    r = api.post(url(group, "restore/"), body, format="json")
    assert r.status_code == 202 and r.json()["status"] == "ok", r.json()["message"]
    assert (
        r.json()["counts"]["restored_notebooks"] == 1 and r.json()["counts"]["restored_files"] == 1
    )
    books = Notebook.objects.filter(group=group).order_by("created_at")
    assert books.count() == 2 and "restored" in books.last().title
    assert books.last().prefix == "ABR"  # codes are unique: the copy gets its own initials
    restored = books.last().experiments.get()
    assert restored.attachments.get().file.read() == b"##TITLE=spectrum\n"
    # the bottle is back; lab books are added as copies, the live one is untouched
    assert Container.objects.filter(id=bottle_id).exists() and r.json()["counts"]["recreated"] >= 1
    assert books.first().title == "Ada's book"
    # a backup of how things were just before
    safety = BackupRun.objects.get(id=r.json()["counts"]["safety_backup"])
    assert safety.kind == "backup" and safety.status == "ok" and safety.trigger == "restore"


def test_who_may_see_change_and_restore(api, make_user, member_of, group, lab_group):
    phd = make_user("phd@example.org")
    member_of(phd, "phd")
    api.force_authenticate(phd)
    assert api.get(url(group)).status_code == 404
    assert api.get("/api/group-backups/").json() == []
    manager = make_user("lm@example.org", capabilities=["lab_manager"])
    api.force_authenticate(manager)
    p = api.get(url(group)).json()
    assert p["permissions"] == {"change": True, "restore": False, "rules": False}
    assert api.patch(url(group), {"frequency": "daily"}, format="json").status_code == 200
    assert (
        api.patch(url(group), {"restore_roles": "pi_lab_manager"}, format="json").status_code == 403
    )
    assert api.patch(url(group), {"keep_count": 1}, format="json").status_code == 400  # minimum
    # the PI tightens the rules: lab managers may no longer change the schedule
    api.force_authenticate(lab_group["pi"])
    assert (
        api.patch(url(group), {"change_roles": "pi", "min_keep": 5}, format="json").status_code
        == 200
    )
    assert api.patch(url(group), {"keep_count": 4}, format="json").status_code == 400
    api.force_authenticate(manager)
    assert api.patch(url(group), {"frequency": "weekly"}, format="json").status_code == 403
    assert api.post(url(group, "run/"), {}, format="json").status_code == 403


def test_shares_must_be_allowed(api, group, lab_group, settings, tmp_path):
    api.force_authenticate(lab_group["pi"])
    r = api.patch(
        url(group),
        {"destination": "share", "destination_path": str(tmp_path / "nas")},
        format="json",
    )
    assert r.status_code == 400 and "CHEMTLAB_BACKUP_SHARES" in r.json()["destination_path"][0]
    settings.CHEMTLAB_BACKUP_SHARES = str(tmp_path / "nas")
    (tmp_path / "nas").mkdir()
    assert (
        api.patch(
            url(group),
            {"destination": "share", "destination_path": str(tmp_path / "elsewhere")},
            format="json",
        ).status_code
        == 400
    )
    r = api.patch(
        url(group),
        {"destination": "share", "destination_path": str(tmp_path / "nas" / "chem")},
        format="json",
    )
    assert r.status_code == 200
    run = BackupRun.objects.get(id=api.post(url(group, "run/"), {}, format="json").json()["id"])
    assert str(tmp_path / "nas" / "chem") in run.file_path
    assert (
        api.patch(url(group), {"destination": "s3"}, format="json").status_code == 400
    )  # no boto3


def test_schedule_and_command(group, lab_group):
    p = BackupPolicy.objects.create(
        group=group, enabled=True, frequency="weekly", weekday=0, time_of_day="02:00"
    )
    tz = timezone.get_current_timezone()
    wed = timezone.make_aware(datetime(2026, 12, 16, 10, 0), tz)  # a Wednesday
    nxt = engine.next_run(p, wed)
    assert nxt.weekday() == 0 and nxt.hour == 2 and nxt > wed
    p.frequency, p.day_of_month = "monthly", 31
    assert engine.next_run(p, timezone.make_aware(datetime(2027, 2, 3, 9, 0), tz)).day == 28
    p.frequency = "daily"
    assert engine.next_run(p, wed).date() == wed.date() + timedelta(days=1)
    # due now: the command runs it, and moves the next time on
    p.next_run_at = timezone.now() - timedelta(minutes=1)
    p.save()
    call_command("group_backups")
    p.refresh_from_db()
    assert p.runs.filter(kind="backup", status="ok", trigger="schedule").count() == 1
    assert p.next_run_at > timezone.now()
    call_command("group_backups")  # nothing due any more
    assert p.runs.filter(kind="backup").count() == 1
    call_command("group_backups", now=group.name)
    assert p.runs.filter(kind="backup").count() == 2
