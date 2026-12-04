"""Watched folders: files matched to experiments by code, large files linked instead of
copied, and only safe folders may be watched."""

import os
import time

import pytest
from django.test import override_settings

from apps.eln.models import Experiment
from apps.instruments import folders
from apps.instruments.models import LINK_ONLY_BYTES, InboxFile, WatchFolder

from .test_instruments import JCAMP_AFFN, _upload, setup  # noqa: F401 - fixture

pytestmark = pytest.mark.django_db


def _old(path):
    t = time.time() - 60
    os.utime(path, (t, t))


def test_folder_scan_copies_small_and_links_large(tmp_path, make_user, member_of, group):
    u = make_user()
    member_of(u)
    exp = Experiment.objects.create(group=group, owner=u, title="Test")
    (tmp_path / exp.code).mkdir()
    small = tmp_path / exp.code / "1H.jdx"  # the code is in the folder name
    small.write_text(JCAMP_AFFN)
    big = tmp_path / f"{exp.code}_raw.fid"
    with big.open("wb") as f:
        f.truncate(LINK_ONLY_BYTES + 1)
    other = tmp_path / "unknown.csv"
    other.write_text("x,y\n1,2\n")
    for p in (small, big, other):
        _old(p)
    fresh = tmp_path / f"{exp.code}_writing.jdx"  # still being written: left for later
    fresh.write_text("##TITLE=x")
    wf = WatchFolder.objects.create(owner=u, group=group, path=str(tmp_path))
    assert folders.scan(wf) == 3
    atts = {a.name: a for a in exp.attachments.all()}
    assert atts["1H.jdx"].file and not atts["1H.jdx"].link
    linked = atts[big.name]
    assert not linked.file and linked.link == str(big) and linked.size == LINK_ONLY_BYTES + 1
    assert InboxFile.objects.get(name="unknown.csv").status == "pending"
    # nothing new on the next pass; a changed file is taken in again
    assert folders.scan(wf) == 0
    other.write_text("x,y\n1,2\n2,3\n")
    _old(other)
    os.utime(other, (time.time() - 30, time.time() - 30))
    assert folders.scan(wf) == 1


def test_only_safe_folders_can_be_watched(api, make_user, tmp_path, settings):
    u = make_user()
    api.force_authenticate(u)
    tmp_path = tmp_path / "instruments"  # (tmp_path itself holds the test media folder)
    tmp_path.mkdir()
    # no roots configured: only administrators add folders
    r = api.post("/api/watch-folders/", {"path": str(tmp_path)}, format="json")
    assert r.status_code == 400 and "administrator" in str(r.json())
    with override_settings(CHEMTLAB_WATCH_ROOTS=str(tmp_path)):
        inside = tmp_path / "nmr"
        inside.mkdir()
        assert (
            api.post("/api/watch-folders/", {"path": str(inside)}, format="json").status_code == 201
        )
        assert (
            api.post(
                "/api/watch-folders/", {"path": str(tmp_path.parent.parent)}, format="json"
            ).status_code
            == 400
        )
        # the app's own files are never watchable, even by an administrator
        u.is_staff = True
        u.save()
        r = api.post("/api/watch-folders/", {"path": str(settings.MEDIA_ROOT)}, format="json")
        assert r.status_code == 400


def test_agent_sends_only_a_link_for_large_files(api, setup):  # noqa: F811
    from rest_framework.test import APIClient

    exp = setup["exp"]
    r = APIClient().post(
        "/api/instruments/upload/",
        {
            "name": f"{exp.code}_big.raw",
            "link": r"\nmr-pc\data\big.raw",
            "size": 50_000_000,
            "sha256": "a" * 64,
        },
        format="multipart",
        HTTP_AUTHORIZATION=f"Instrument {setup['token']}",
    )
    assert r.status_code == 201, r.json()
    att = exp.attachments.get()
    assert att.link.endswith("big.raw") and not att.file
    assert _upload(api, setup["token"], "x.jdx").status_code == 201  # normal uploads still work
