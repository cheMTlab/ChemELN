"""Regression tests for the inventory-area audit (December 2026)."""

from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.inventory import services
from apps.inventory.models import Container
from apps.orgs.models import ResearchGroup

pytestmark = pytest.mark.django_db


@pytest.fixture
def chemist(api, make_user, member_of):
    user = make_user("chemist@example.org")
    member_of(user)
    api.force_authenticate(user)
    return user


@pytest.mark.parametrize(
    "url",
    [
        "/api/containers/?group=abc",
        "/api/containers/?location=abc",
        "/api/containers/?compound=abc",
        "/api/locations/?parent=abc",
        "/api/locations/?under=abc",
        "/api/orders/?group=abc",
        "/api/cost-centres/?group=abc",
        "/api/supplier-offers/?compound=abc",
    ],
)
def test_bad_id_in_a_filter_is_a_400(api, chemist, url):
    assert api.get(url).status_code == 400


def _upload(api, group, content, dry_run=True):
    return api.post(
        "/api/containers/import/",
        {
            "file": SimpleUploadedFile("stock.csv", content.encode()),
            "group": str(group.id),
            "dry_run": dry_run,
        },
        format="multipart",
    )


def test_import_row_with_an_extra_column_is_read(api, chemist, group):
    res = _upload(api, group, "Name,Amount,Unit\nAcetone,1,L,\n")
    assert res.status_code == 200, res.content
    assert res.json()["errors"] == [] and res.json()["created_containers"] == 1


@pytest.mark.parametrize(
    ("amount", "message"),
    [("-5", "negative"), ("NaN", "not a number"), ("1e20", "too large")],
)
def test_import_rejects_impossible_amounts(api, chemist, group, amount, message):
    res = _upload(api, group, f"Name,Amount,Unit\nAcetone,{amount},L\n")
    assert res.status_code == 200, res.content
    assert message in res.json()["errors"][0]["message"]


def test_stocktake_ignores_binned_bottles_and_letter_case(api, chemist, group, compound, lab):
    acetone = compound("Acetone", "CC(C)=O")
    shelf = lab["shelf"]
    here = Container.objects.create(
        compound=acetone, group=group, amount=1, unit="L", location=shelf, barcode="ct-lower-1"
    )
    binned = Container.objects.create(
        compound=acetone, group=group, amount=0, unit="L", location=shelf, status="finished"
    )
    services.maybe_trash(binned)  # `here` is another usable bottle: into the bin
    binned.refresh_from_db()
    assert binned.trashed_at

    res = api.post(
        "/api/stocktake/", {"location": str(shelf.id), "barcodes": ["CT-LOWER-1"]}, format="json"
    ).json()
    assert [r["barcode"] for r in res["present"]] == [here.barcode]
    assert res["missing"] == [] and res["unknown"] == []


def test_stocktake_skips_other_groups_bottles_instead_of_failing(
    api, chemist, group, compound, lab
):
    other = ResearchGroup.objects.create(department=group.department, name="Other")
    acetone = compound("Acetone", "CC(C)=O")
    theirs = Container.objects.create(
        compound=acetone, group=other, amount=1, unit="L", location=lab["flam"], status="missing"
    )
    mine = Container.objects.create(
        compound=acetone, group=group, amount=1, unit="L", location=lab["flam"]
    )
    res = api.post(
        "/api/stocktake/",
        {
            "location": str(lab["shelf"].id),
            "barcodes": [theirs.barcode, mine.barcode],
            "apply": True,
        },
        format="json",
    )
    assert res.status_code == 200, res.json()
    body = res.json()
    assert body["applied"]["moved"] == 1
    assert [s["barcode"] for s in body["skipped"]] == [theirs.barcode]
    theirs.refresh_from_db()
    mine.refresh_from_db()
    assert mine.location == lab["shelf"]
    assert theirs.location == lab["flam"] and theirs.status == "available"  # found, not moved


def test_returning_stock_does_not_revive_a_disposed_bottle(chemist, group, compound):
    c = Container.objects.create(
        compound=compound("Acetone"), group=group, amount=0, unit="mL", status="disposed"
    )
    services.book(c, Decimal("-5"), "mL", chemist, note="row removed")
    c.refresh_from_db()
    assert c.status == "disposed"


def test_returning_stock_takes_a_finished_bottle_out_of_the_bin(chemist, group, compound):
    acetone = compound("Acetone")
    Container.objects.create(compound=acetone, group=group, amount=100, unit="mL")
    c = Container.objects.create(compound=acetone, group=group, amount=10, unit="mL")
    services.book(c, Decimal("10"), "mL", chemist)
    c.refresh_from_db()
    assert c.status == "finished" and c.trashed_at
    services.book(c, Decimal("-4"), "mL", chemist)
    c.refresh_from_db()
    assert c.status == "available" and c.trashed_at is None


def test_pick_assigns_the_bottle_only_with_a_scan_of_its_label(api, chemist, group, compound):
    c = Container.objects.create(
        compound=compound("Acetone"), group=group, amount=1, unit="L", label_code="C06-3"
    )
    other = Container.objects.create(compound=compound("Ethanol"), group=group, amount=1, unit="L")
    url = f"/api/containers/{c.id}/pick/"
    assert api.post(url, {}, format="json").status_code == 400  # no scan, no pick
    res = api.post(url, {"code": other.barcode}, format="json")  # the wrong bottle
    assert res.status_code == 400 and "not the label" in str(res.json()["code"])
    c.refresh_from_db()
    assert c.status == "available" and c.in_use_by is None

    res = api.post(url, {"code": c.barcode.lower(), "note": "Picked for AB-0042"}, format="json")
    assert res.status_code == 200, res.json()
    c.refresh_from_db()
    assert c.status == "in_use" and c.in_use_by == chemist
    assert "label scanned" in c.status_note
    # the printed short code is on the label too
    assert api.post(url, {"code": "c06-3"}, format="json").status_code == 200


def test_put_back_releases_my_bottles_without_a_scan(api, chemist, group, compound, make_user):
    acetone = compound("Acetone")
    mine = Container.objects.create(compound=acetone, group=group, amount=1, unit="L")
    services.set_status(mine, "in_use", chemist)
    someone = make_user("someone@example.org")
    theirs = Container.objects.create(compound=acetone, group=group, amount=1, unit="L")
    services.set_status(theirs, "in_use", someone)
    idle = Container.objects.create(compound=acetone, group=group, amount=1, unit="L")

    res = api.post(
        "/api/containers/release/",
        {"ids": [str(mine.id), str(theirs.id), str(idle.id)], "note": "Put back after AB-1"},
        format="json",
    )
    assert res.status_code == 200, res.json()
    body = res.json()
    assert body["done"] == 1 and body["already"] == 1
    assert [s["barcode"] for s in body["skipped"]] == [theirs.barcode]
    mine.refresh_from_db()
    theirs.refresh_from_db()
    assert mine.status == "available" and mine.in_use_by is None
    assert theirs.status == "in_use" and theirs.in_use_by == someone
