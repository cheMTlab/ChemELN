import pytest

from apps.bio.ec import classify

pytestmark = pytest.mark.django_db


def test_ec_classification():
    c = classify("3.1.1.3")
    assert c["class_name"] == "Hydrolases" and c["subclass"] == "3.1"
    assert classify("1.14.-.-")["class_name"] == "Oxidoreductases"
    assert classify("nonsense")["valid"] is False


@pytest.fixture
def bio(api, make_user, member_of):
    u = make_user("bio@example.org")
    member_of(u)
    api.force_authenticate(u)
    return u


def test_enzymes_and_classification(api, bio, group, lab):
    r = api.post(
        "/api/enzymes/",
        {
            "group": str(group.id),
            "name": "CALB",
            "ec_number": "3.1.1.3",
            "storage_temperature": "-20",
            "location": str(lab["shelf"].id),
            "box_position": "B4",
            "activity": 120,
        },
        format="json",
    )
    assert r.status_code == 201, r.json()
    e = r.json()
    assert e["code"] == "EZ0001" and e["ec_info"]["class_name"] == "Hydrolases"
    assert (
        api.post(
            "/api/enzymes/",
            {"group": str(group.id), "name": "Bad", "ec_number": "3.1"},
            format="json",
        ).status_code
        == 400
    )
    api.post(
        "/api/enzymes/",
        {"group": str(group.id), "name": "ADH", "ec_number": "1.1.1.1"},
        format="json",
    )
    tree = api.get("/api/enzymes/classification/").json()["tree"]
    hyd = next(t for t in tree if t["class"] == "3")
    assert hyd["count"] == 1 and hyd["subclasses"][0]["subclass"] == "3.1"
    assert api.get("/api/enzymes/", {"ec_class": "1"}).json()["count"] == 1
    box = api.get("/api/bio/box-map/", {"location": str(lab["shelf"].id)}).json()
    assert box["items"][0]["position"] == "B4" and box["rows"] == 9


def test_plasmid_tracking(api, bio, group, lab):
    parent = api.post(
        "/api/plasmids/", {"group": str(group.id), "name": "pET-28a"}, format="json"
    ).json()
    child = api.post(
        "/api/plasmids/",
        {"group": str(group.id), "name": "pET-28a-GFP", "parent": parent["id"]},
        format="json",
    ).json()
    grand = api.post(
        "/api/plasmids/",
        {"group": str(group.id), "name": "pET-28a-GFP-K42A", "parent": child["id"]},
        format="json",
    ).json()
    api.post(
        "/api/bio-samples/",
        {
            "group": str(group.id),
            "kind": "dna",
            "name": "miniprep 1",
            "plasmid": child["id"],
            "location": str(lab["shelf"].id),
            "box_position": "A1",
        },
        format="json",
    )
    api.post(
        "/api/strains/",
        {
            "group": str(group.id),
            "name": "BL21 GFP",
            "kind": "bacterium",
            "plasmids": [child["id"]],
        },
        format="json",
    )
    api.patch(f"/api/plasmids/{child['id']}/", {"verified": True}, format="json")
    api.post(
        f"/api/plasmids/{child['id']}/log-event/",
        {"kind": "shipped", "note": "To Lab B"},
        format="json",
    )
    t = api.get(f"/api/plasmids/{child['id']}/tracking/").json()
    assert [a["code"] for a in t["ancestors"]] == [parent["code"]]
    assert t["descendants"][0]["code"] == grand["code"]
    kinds = {e["kind"] for e in t["events"]}
    assert kinds >= {"derived", "prepped", "transformed", "sequenced", "shipped"}
    assert t["summary"]["stocks_available"] == 1 and t["strains"][0]["name"] == "BL21 GFP"
    ov = api.get("/api/bio/overview/").json()
    assert ov["counts"]["plasmids"] == 3 and ov["lineage_roots"] == 1
