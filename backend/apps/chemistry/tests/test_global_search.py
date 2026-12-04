"""One structure search across inventory, lab books, screening, plates and calculations."""

import pytest

from apps.bio.models import Plate, Well
from apps.chemistry.models import ComputeJob
from apps.inventory.models import Container
from apps.orgs.models import ResearchGroup

pytestmark = pytest.mark.django_db

ACID = "OC(=O)c1ccccc1"


def test_exact_similar_and_substructure_everywhere(api, make_user, member_of, group, compound):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    acid = compound("Benzoic acid", ACID)
    compound("4-Methylbenzoic acid", "Cc1ccc(C(=O)O)cc1")
    compound("Ethanol", "CCO")
    Container.objects.create(compound=acid, group=group, amount=5000, unit="mg")
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Esterification"}, format="json"
    ).json()
    api.patch(
        f"/api/experiments/{exp['id']}/",
        {"reaction_smiles": f"{ACID}.CO>>COC(=O)c1ccccc1"},
        format="json",
    )
    api.post(
        "/api/campaigns/",
        {"group": str(group.id), "source_experiment": exp["id"], "title": "T screen"},
        format="json",
    )
    plate = Plate.objects.create(group=group, name="Dose plate", barcode="PL-1")
    Well.objects.create(plate=plate, row=0, col=0, compound=acid)
    ComputeJob.objects.create(
        user=u, kind="xtb_opt", smiles=ACID, input_xyz="1\n\nH 0 0 0\n", title="acid opt"
    )

    r = api.get(
        "/api/chem/structure-search/", {"structure": "c1ccccc1C(=O)O", "mode": "exact"}
    ).json()
    found = {a["area"]: a["count"] for a in r["areas"]}
    assert found == {"inventory": 1, "labbooks": 1, "screening": 1, "plates": 1, "studio": 1}
    inv = r["areas"][0]["items"][0]
    assert inv["exact"] and "1 bottle" in inv["subtitle"]

    sim = api.get(
        "/api/chem/structure-search/", {"structure": ACID, "mode": "similar", "threshold": 0.3}
    ).json()
    names = [i["title"] for i in sim["areas"][0]["items"]]
    assert names[0] == "Benzoic acid" and "4-Methylbenzoic acid" in names and "Ethanol" not in names

    sub = api.post(
        "/api/chem/structure-search/",
        {"structure": "C(=O)[OH]", "mode": "substructure", "areas": "inventory"},
        format="json",
    ).json()
    assert {i["title"] for i in sub["areas"][0]["items"]} == {
        "Benzoic acid",
        "4-Methylbenzoic acid",
    }

    assert (
        api.get("/api/chem/structure-search/", {"structure": "not a molecule"}).status_code == 400
    )


def test_other_groups_stay_private(api, make_user, member_of, group, compound):
    owner = make_user("a@example.org")
    member_of(owner)
    api.force_authenticate(owner)
    exp = api.post(
        "/api/experiments/", {"group": str(group.id), "title": "Secret"}, format="json"
    ).json()
    api.patch(
        f"/api/experiments/{exp['id']}/", {"reaction_smiles": f"{ACID}>>c1ccccc1"}, format="json"
    )
    acid = compound("Benzoic acid", ACID)
    Container.objects.create(compound=acid, group=group, amount=5, unit="g")
    other = make_user("b@example.org")
    member_of(
        other, grp=ResearchGroup.objects.create(department=group.department, name="Other lab")
    )
    api.force_authenticate(other)
    r = api.get("/api/chem/structure-search/", {"structure": ACID, "mode": "exact"}).json()
    found = {a["area"]: a for a in r["areas"]}
    assert found["labbooks"]["count"] == 0
    # the compound is shared reference data, but the other lab's bottle is not counted
    assert "no bottle in stock" in found["inventory"]["items"][0]["subtitle"]
