"""Home "To sign" / "To witness" open the list of exactly what waits for the user."""

import pytest
from django.utils import timezone

from apps.eln.models import Experiment

pytestmark = pytest.mark.django_db


@pytest.fixture
def lab(make_user, member_of, group):
    pi = make_user("pi@example.org", first_name="Pia", last_name="Head")
    member_of(pi, role="pi")
    ann = make_user("ann@example.org", first_name="Ann", last_name="Bench")
    member_of(ann)

    def make(code, owner, status="completed", signed=False, witnessed=False):
        now = timezone.now()
        return Experiment.objects.create(
            code=code,
            group=group,
            owner=owner,
            status=status,
            signed_at=now if signed else None,
            signed_by=owner if signed else None,
            witnessed_at=now if witnessed else None,
        )

    return {
        "pi": pi,
        "ann": ann,
        "to_sign": make("AB-1", ann),
        "running": make("AB-2", ann, status="in_progress"),
        "signed": make("AB-3", ann, signed=True),
        "witnessed": make("AB-4", ann, signed=True, witnessed=True),
    }


def _codes(api, waiting):
    res = api.get("/api/experiments/", {"waiting": waiting, "page_size": 100})
    assert res.status_code == 200, res.json()
    body = res.json()
    rows = body["results"] if isinstance(body, dict) else body
    return sorted(r["code"] for r in rows)


def test_to_sign_and_to_witness_match_home(api, lab):
    api.force_authenticate(lab["ann"])
    assert _codes(api, "sign") == ["AB-1"]
    home = api.get("/api/dashboard/").json()
    assert home["counts"]["to_sign"] == 1
    api.force_authenticate(lab["pi"])
    assert _codes(api, "witness") == ["AB-3"]
    assert api.get("/api/dashboard/").json()["counts"]["to_witness"] == 1
    assert _codes(api, "sign") == []  # the PI has nothing of their own to sign
    assert api.get("/api/experiments/", {"waiting": "lunch"}).status_code == 400
