"""Selected experiments and whole lab books as a PDF (the full record)."""

import pytest

from apps.eln.models import Notebook

pytestmark = pytest.mark.django_db


@pytest.fixture
def entries(api, make_user, member_of, group):
    me = make_user("chem@example.org", initials="CH", first_name="Clara", last_name="Hill")
    member_of(me)
    nb = Notebook.objects.create(group=group, owner=me, prefix="CH", title="Clara's book")
    api.force_authenticate(me)
    out = []
    for title in ("Ester", "Amide"):
        e = api.post(
            "/api/experiments/",
            {
                "group": str(group.id),
                "notebook": str(nb.id),
                "title": title,
                "procedure": "Stir 2 h.",
            },
            format="json",
        ).json()
        api.post(
            f"/api/experiments/{e['id']}/import-reaction/",
            {"reaction": "CC(=O)O.OCC>>CC(=O)OCC"},
            format="json",
        )
        out.append(e)
    prod = next(
        c
        for c in api.get(f"/api/experiments/{out[0]['id']}/").json()["components"]
        if c["role"] == "product"
    )
    api.patch(
        f"/api/reaction-components/{prod['id']}/",
        {"actual_mass_mg": 500, "characterization": {"h1": "δ 4.12 (q, 2H), ¹³C ok"}},
        format="json",
    )
    api.post(f"/api/experiments/{out[0]['id']}/sign/")
    return {"me": me, "nb": nb, "exps": out}


def test_selected_experiments_as_pdf(api, entries):
    ids = [e["id"] for e in entries["exps"]]
    res = api.post("/api/experiments/pdf/", {"ids": ids}, format="json")
    assert res.status_code == 200
    assert res["Content-Type"] == "application/pdf"
    body = res.content
    assert body.startswith(b"%PDF") and len(body) > 3000
    assert api.post("/api/experiments/pdf/", {"ids": []}, format="json").status_code == 400


def test_lab_books_as_pdf_only_what_you_may_read(api, entries, make_user, group):
    res = api.post("/api/notebooks/pdf/", {"ids": [str(entries["nb"].id)]}, format="json")
    assert res.status_code == 200 and res.content.startswith(b"%PDF")
    assert 'filename="CH.pdf"' in res["Content-Disposition"]
    # Outsiders get an empty file, not someone else's book
    api.force_authenticate(make_user("x@example.org"))
    res = api.post("/api/experiments/pdf/", {"ids": [entries["exps"][0]["id"]]}, format="json")
    assert (
        res.status_code == 200
        and len(res.content)
        < len(
            api.post(
                "/api/notebooks/pdf/",
                {"ids": ["00000000-0000-0000-0000-000000000000"]},
                format="json",
            ).content
        )
        + 2000
    )
