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
    first = f"/api/experiments/{out[0]['id']}/"
    api.post(f"{first}solvents/", {"name": "THF", "volume_value": 5}, format="json")
    api.post(f"{first}conditions/", {"temperature": "80 °C", "duration": "2 h"}, format="json")
    api.post(f"{first}analyses/", {"name": "1H NMR", "document_type": "NMR"}, format="json")
    # signing only once the experiment is finished (abspace rule)
    for status in ("in_progress", "completed"):
        assert api.patch(first, {"status": status}, format="json").status_code == 200
    assert api.post(f"{first}sign/").status_code == 201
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
    # Outsiders get nothing of someone else's entries or books
    api.force_authenticate(make_user("x@example.org"))
    res = api.post("/api/experiments/pdf/", {"ids": [entries["exps"][0]["id"]]}, format="json")
    assert res.status_code == 404
    res = api.post("/api/notebooks/pdf/", {"ids": [str(entries["nb"].id)]}, format="json")
    assert res.status_code == 404


def test_screening_and_drafts_as_pdf(api, entries):
    scr = api.post(f"/api/experiments/{entries['exps'][1]['id']}/duplicate-as-screening/").json()
    assert scr["kind"] == "screening" and scr["status"] == "draft"
    res = api.post("/api/experiments/pdf/", {"ids": [scr["id"]]}, format="json")
    assert res.status_code == 200 and res.content.startswith(b"%PDF")
    assert f'filename="{scr["code"]}.pdf"' in res["Content-Disposition"]
