import io
import json

import pytest
from rest_framework.test import APIClient

from apps.federation import views as fed_views
from apps.federation import zenodo
from apps.inventory.models import Container

pytestmark = pytest.mark.django_db


def test_partner_catalogue_shares_only_opted_in_groups(
    api, make_user, group, compound, lab, settings
):
    settings.CHEMTLAB = {**settings.CHEMTLAB, "ALLOW_FEDERATION": True}
    admin = make_user("root@example.org", is_staff=True)
    api.force_authenticate(admin)
    r = api.post(
        "/api/federation/partners/",
        {"name": "Uni X", "url": "https://chemtlab.unix.edu"},
        format="json",
    )
    assert r.status_code == 201
    token = r.json()["inbound_token"]
    etoh = compound("Ethanol", "CCO", cas="64-17-5")
    Container.objects.create(compound=etoh, group=group, amount=2.5, unit="L", location=lab["flam"])
    partner = APIClient()
    hdr = {"HTTP_AUTHORIZATION": f"Partner {token}"}
    assert (
        partner.get("/api/federation/catalogue/", {"q": "ethanol"}, **hdr).json()["results"] == []
    )
    group.share_with_partners = True
    group.contact_email = "lab@example.org"
    group.save()
    res = partner.get("/api/federation/catalogue/", {"q": "64-17-5"}, **hdr).json()["results"]
    assert res[0]["compound"] == "Ethanol" and res[0]["amounts"] == {"L": 2.5}
    assert "barcode" not in json.dumps(res) and "Flammables" not in json.dumps(res)
    assert partner.get(
        "/api/federation/catalogue/", {"q": "ethanol"}, HTTP_AUTHORIZATION="Partner nope"
    ).status_code in (401, 403)
    # switched off: partners get nothing, even with a valid token
    settings.CHEMTLAB = {**settings.CHEMTLAB, "ALLOW_FEDERATION": False}
    assert partner.get("/api/federation/catalogue/", {"q": "64-17-5"}, **hdr).status_code == 403


def test_federated_search(api, make_user, settings, monkeypatch):
    settings.CHEMTLAB = {**settings.CHEMTLAB, "ALLOW_FEDERATION": True}
    admin = make_user("root@example.org", is_staff=True)
    api.force_authenticate(admin)
    api.post(
        "/api/federation/partners/",
        {"name": "Uni X", "url": "https://x.edu", "outbound_token": "ctp_abc"},
        format="json",
    )
    monkeypatch.setattr(
        fed_views,
        "_ask_partner",
        lambda p, q: {"partner": p.name, "results": [{"compound": "THF"}]},
    )
    r = api.get("/api/federation/search/", {"q": "THF"}).json()
    assert r["partners"][0]["results"][0]["compound"] == "THF"


class FakeResp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_zenodo_draft(api, make_user, member_of, group, settings, monkeypatch):
    settings.CHEMTLAB = {**settings.CHEMTLAB, "ALLOW_PUBLISHING": True}
    u = make_user(
        "ada@example.org", first_name="Ada", last_name="Lovelace", orcid="0000-0002-1825-0097"
    )
    member_of(u)
    api.force_authenticate(u)
    exp = api.post(
        "/api/experiments/",
        {"group": str(group.id), "title": "Data", "status": "completed"},
        format="json",
    ).json()
    assert (
        api.post(
            f"/api/experiments/{exp['id']}/publish-zenodo/", {"token": "t"}, format="json"
        ).status_code
        == 400
    )
    api.post(f"/api/experiments/{exp['id']}/sign/")
    calls = []

    def fake_urlopen(req, timeout=0):
        calls.append((req.get_method(), req.full_url))
        if req.full_url.endswith("/depositions") and req.get_method() == "POST":
            return FakeResp(
                json.dumps(
                    {
                        "id": 42,
                        "links": {
                            "bucket": "https://sandbox.zenodo.org/api/files/b1",
                            "html": "https://sandbox.zenodo.org/deposit/42",
                        },
                    }
                ).encode()
            )
        return FakeResp(b"{}")

    monkeypatch.setattr(zenodo.urllib.request, "urlopen", fake_urlopen)
    r = api.post(
        f"/api/experiments/{exp['id']}/publish-zenodo/", {"token": "secret"}, format="json"
    )
    assert r.status_code == 201, r.json()
    assert r.json() == {
        "id": 42,
        "url": "https://sandbox.zenodo.org/deposit/42",
        "state": "draft",
        "sandbox": True,
    }
    assert [m for m, _ in calls] == ["POST", "PUT", "PUT"]
    assert calls[1][1].endswith("-rocrate.zip")
