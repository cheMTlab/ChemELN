import pytest

from apps.eln.cmr import classify
from apps.inventory import services as inventory
from apps.inventory.models import Container
from apps.orgs.models import Role

pytestmark = pytest.mark.django_db


def test_classify():
    assert classify(["H225", "H350", "H372"])["category"] == "1A/1B"
    assert classify(["H351"]) == {"category": "2", "effects": ["carcinogenic"], "codes": ["H351"]}
    assert classify(["H360FD", "H341"])["effects"] == ["mutagenic", "reprotoxic"]
    assert classify(["H315"]) is None


def test_record_permissions_and_csv(api, make_user, member_of, group, compound):
    student = make_user("stud@example.org", first_name="Sam", last_name="Student")
    other = make_user("other@example.org", first_name="Olga", last_name="Other")
    pi = make_user("pi@example.org", first_name="Pia", last_name="PI")
    member_of(student)
    member_of(pi, role=Role.PI)
    benzene = compound("Benzene", "c1ccccc1")
    benzene.h_statements = ["H225", "H304", "H340", "H350", "H372"]
    benzene.save()
    dcm = compound("Dichloromethane", "ClCCl")
    dcm.h_statements = ["H351"]
    dcm.save()
    bottle = Container.objects.create(compound=benzene, group=group, amount=500, unit="mL")

    api.force_authenticate(student)
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Nitration"}, format="json"
    )
    eid = exp.json()["id"]
    api.post(
        "/api/reaction-components/",
        {"experiment": eid, "role": "solvent", "container": str(bottle.id), "volume_ml": 20},
        format="json",
    )
    api.post(
        "/api/reaction-components/",
        {"experiment": eid, "role": "solvent", "compound": str(dcm.id), "volume_ml": 5},
        format="json",
    )
    inventory.use(bottle, 2, "mL", student, note="Rinsed the NMR tube")

    r = api.get("/api/safety/cmr-report/").json()
    assert r["person"]["name"].startswith("Sam")
    subs = {s["substance"]: s for s in r["summary"]["substances"]}
    assert subs["Benzene"]["category"] == "1A/1B" and subs["Benzene"]["handlings"] == 2
    assert subs["Benzene"]["totals"]["mL"] == pytest.approx(22)
    assert subs["Dichloromethane"]["category"] == "2"
    assert r["summary"]["category_1"] == 2
    only1 = api.get("/api/safety/cmr-report/?cat2=0").json()
    assert {x["substance"] for x in only1["records"]} == {"Benzene"}
    csv = api.get("/api/safety/cmr-report/?export=csv").content.decode()
    assert "Benzene" in csv and "H350" in csv and csv.splitlines()[1].startswith("Date,Substance")

    # another member cannot read Sam's record; the PI can
    api.force_authenticate(other)
    assert api.get(f"/api/safety/cmr-report/?user={student.id}").status_code == 403
    api.force_authenticate(pi)
    assert api.get(f"/api/safety/cmr-report/?user={student.id}").status_code == 200
    people = {p["email"]: p for p in api.get("/api/safety/cmr-people/").json()}
    assert people["stud@example.org"]["category_1_12m"] == 2
    assert "other@example.org" not in people  # not in the PI's group
