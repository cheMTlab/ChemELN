"""Adding, editing, moving and deleting locations, and where they are drawn on the maps."""

import pytest

from apps.inventory.models import Container

pytestmark = pytest.mark.django_db


def test_pis_manage_their_places_and_delete_only_empty_ones(
    api, make_user, group, member_of, lab, compound
):
    from apps.orgs.models import ResearchGroup

    pi = make_user("pi@example.org")
    member_of(pi, "pi")
    student = make_user("st@example.org")
    member_of(student, "member")
    other = ResearchGroup.objects.create(department=group.department, name="Other lab")
    their_room = lab["building"].children.create(name="Lab 202", kind="room", group=other)

    api.force_authenticate(pi)
    rows = api.get("/api/locations/", {"parent": lab["room"].id}).json()["results"]
    assert {r["name"]: r["can_edit"] for r in rows} == {"Flammables cabinet": True, "Shelf A": True}
    # a PI adds a cabinet inside their own room, not at the top or in someone else's room
    new = {"name": "Acids", "kind": "cabinet", "group": str(group.id)}
    r = api.post("/api/locations/", {**new, "parent": str(lab["room"].id)}, format="json")
    assert r.status_code == 201 and r.json()["path"].endswith("Lab 101 / Acids")
    acids = r.json()
    assert api.post("/api/locations/", new, format="json").status_code == 403
    r = api.post("/api/locations/", {**new, "parent": str(their_room.id)}, format="json")
    assert r.status_code == 403
    # edit: storage classes and a rename; a move into someone else's room is refused
    r = api.patch(
        f"/api/locations/{acids['id']}/",
        {"name": "Acids & bases", "allowed_storage_classes": ["corrosive"]},
        format="json",
    )
    assert r.status_code == 200 and r.json()["allowed_storage_classes"] == ["corrosive"]
    bad = api.patch(
        f"/api/locations/{acids['id']}/", {"allowed_storage_classes": ["lava"]}, format="json"
    )
    assert bad.status_code == 400
    r = api.patch(f"/api/locations/{acids['id']}/", {"parent": str(their_room.id)}, format="json")
    assert r.status_code == 403
    # a move inside itself is refused, a move to the shelf is fine and repaths
    r = api.patch(f"/api/locations/{lab['room'].id}/", {"parent": acids["id"]}, format="json")
    assert r.status_code == 400
    r = api.patch(f"/api/locations/{acids['id']}/", {"parent": str(lab["shelf"].id)}, format="json")
    assert r.json()["path"].endswith("Shelf A / Acids & bases")

    # delete: only when empty (disposed or binned bottles do not count)
    hcl = compound("Hydrochloric acid", storage_class="corrosive")
    bottle = Container.objects.create(
        compound=hcl, group=group, amount=1, unit="L", location_id=acids["id"]
    )
    r = api.delete(f"/api/locations/{acids['id']}/")
    assert r.status_code == 400 and "1 container" in str(r.json())
    assert api.delete(f"/api/locations/{lab['shelf'].id}/").status_code == 400  # has a child
    bottle.status = "disposed"
    bottle.save()
    assert api.get(f"/api/locations/{acids['id']}/").json()["container_count"] == 0
    assert api.delete(f"/api/locations/{acids['id']}/").status_code == 204

    api.force_authenticate(student)
    assert api.get(f"/api/locations/{lab['flam'].id}/").json()["can_edit"] is False
    assert api.delete(f"/api/locations/{lab['flam'].id}/").status_code == 403

    # inventory managers look after shared places, top-level ones included
    keeper = make_user("keeper@example.org", capabilities=["inventory_manager"])
    api.force_authenticate(keeper)
    r = api.post("/api/locations/", {"name": "Annex", "kind": "building"}, format="json")
    assert r.status_code == 201
    assert api.get(f"/api/locations/{lab['flam'].id}/").json()["can_edit"] is True


def test_locations_know_where_they_are_drawn(api, make_user, lab):
    boss = make_user("boss@example.org", is_staff=True, capabilities=["lab_manager"])
    api.force_authenticate(boss)
    m = api.post(
        "/api/lab-maps/", {"name": "Lab 101", "kind": "lab", "location": str(lab["room"].id)}
    ).json()
    item = api.post(
        "/api/lab-map-items/",
        {"map": m["id"], "kind": "storage", "label": "Flam", "storage": str(lab["flam"].id)},
    ).json()
    assert item["storage_kind"] == "cabinet"
    under = api.get("/api/locations/", {"under": lab["room"].id}).json()["results"]
    by_name = {r["name"]: r["placements"] for r in under}
    assert by_name["Flammables cabinet"] == [
        {"item": item["id"], "map": m["id"], "map_name": "Lab 101"}
    ]
    assert by_name["Shelf A"] == []
    room = api.get(f"/api/locations/{lab['room'].id}/").json()
    assert room["placements"] == [{"item": None, "map": m["id"], "map_name": "Lab 101"}]
    # unlinking from the map
    api.patch(f"/api/lab-map-items/{item['id']}/", {"storage": None}, format="json")
    assert api.get(f"/api/locations/{lab['flam'].id}/").json()["placements"] == []
