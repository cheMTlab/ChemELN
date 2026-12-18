"""Someone in two research groups chooses the group of a new experiment."""

import pytest

from apps.orgs.models import ResearchGroup

pytestmark = pytest.mark.django_db


def test_new_experiment_in_the_chosen_group(api, make_user, member_of, group):
    other = ResearchGroup.objects.create(department=group.department, name="Second Lab")
    stranger = ResearchGroup.objects.create(department=group.department, name="Not mine")
    u = make_user("two@example.org", first_name="Tess", last_name="Two")
    member_of(u)
    member_of(u, grp=other)
    api.force_authenticate(u)
    first = api.post("/api/experiments/", {}, format="json")
    assert first.status_code == 201, first.json()
    home = first.json()["group"]
    res = api.post("/api/experiments/", {"group": str(other.id)}, format="json")
    assert res.status_code == 201, res.json()
    assert res.json()["group"] == str(other.id) != home
    # the same personal lab book, the next code
    assert res.json()["notebook_code"] == first.json()["notebook_code"]
    assert (
        api.post("/api/experiments/", {"group": str(stranger.id)}, format="json").status_code == 403
    )
