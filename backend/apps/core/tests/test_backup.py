"""Lab-book and inventory backups at the administrator's frequency, keeping the last N."""

import json
import zipfile
from datetime import timedelta

import pytest
from django.utils import timezone

from apps.core import backup
from apps.core.models import SiteSettings
from apps.eln.models import Notebook

pytestmark = pytest.mark.django_db


def test_backup_schedule_contents_and_pruning(
    api, make_user, member_of, group, compound, settings, tmp_path
):
    settings.CHEMTLAB_BACKUP_DIR = tmp_path
    u = make_user()
    member_of(u)
    Notebook.objects.create(group=group, owner=u, title="Synthesis", prefix="AB")
    compound("Ethanol", "CCO")
    site = SiteSettings.get()
    assert site.backup_frequency == "monthly" and backup.is_due(site)
    p = backup.make_backup()
    with zipfile.ZipFile(p) as z:
        names = z.namelist()
        assert "inventory.json" in names and any(n.startswith("notebooks/ab-") for n in names)
        assert json.loads(z.read("manifest.json"))["notebooks"] == 1
        assert "Ethanol" in z.read("inventory.json").decode()
    site.refresh_from_db()
    assert not backup.is_due(site)
    assert backup.is_due(site, timezone.now() + timedelta(days=31))
    site.backup_frequency = "daily"
    assert backup.is_due(site, timezone.now() + timedelta(days=1, minutes=1))
    # keep only the newest N
    site.backup_keep = 2
    site.save()
    for k in range(3):
        backup.make_backup(timezone.now() + timedelta(seconds=k + 1))
    assert len(backup.list_backups()) == 2
    # administrators only
    api.force_authenticate(u)
    assert api.get("/api/backups/").status_code == 403
    u.is_staff = True
    u.save()
    lst = api.get("/api/backups/").json()["backups"]
    assert api.get(f"/api/backups/{lst[0]['name']}/").status_code == 200
    assert api.get("/api/backups/settings.py/").status_code == 404
