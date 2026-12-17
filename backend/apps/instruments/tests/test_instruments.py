import io
import json
import zipfile

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.eln.models import Experiment
from apps.instruments import spectra
from apps.instruments.models import InboxFile

pytestmark = pytest.mark.django_db

JCAMP_AFFN = """##TITLE=ethanol 1H
##JCAMP-DX=4.24
##DATA TYPE=NMR SPECTRUM
##XUNITS=PPM
##YUNITS=ARBITRARY UNITS
##FIRSTX=10
##LASTX=0
##NPOINTS=11
##XFACTOR=1
##YFACTOR=2
##XYDATA=(X++(Y..Y))
10 0 0 1 5
6 1 0 0 3
2 9 0 0
##END=
"""

# ASDF compressed (DIF form): y = 0 0 1 6 5 4 4 13 19 18 17; line 2 starts with the
# SQZ check value (D = 4) repeating the last y of line 1.
JCAMP_DIF = """##TITLE=dif
##DATA TYPE=INFRARED SPECTRUM
##XUNITS=1/CM
##FIRSTX=4000
##LASTX=3990
##NPOINTS=11
##YFACTOR=1
##XYDATA=(X++(Y..Y))
4000@%JNjj%
3994DROjj
##END=
"""


def test_jcamp_affn_and_dif():
    s = spectra.parse_jcamp(JCAMP_AFFN)
    assert s["n"] == 11 and s["reverse_x"] is True
    ys = [p["y"] for p in s["points"]]  # sorted by x ascending (0 → 10)
    assert ys[::-1] == [0, 0, 2, 10, 2, 0, 0, 6, 18, 0, 0]
    d = spectra.parse_jcamp(JCAMP_DIF)
    assert [p["y"] for p in d["points"]][::-1] == [0, 0, 1, 6, 5, 4, 4, 13, 19, 18, 17]
    assert d["reverse_x"] is True
    c = spectra.parse_csv("x,y\n1,2\n2,4\n3,8\n")
    assert c["n"] == 3


@pytest.fixture
def setup(api, make_user, member_of, group):
    pi = make_user("pi@example.org", first_name="Ada", last_name="Bloggs")
    member_of(pi, "pi")
    api.force_authenticate(pi)
    res = api.post(
        "/api/instruments/",
        {"name": "Bruker 400", "kind": "NMR", "group": str(group.id)},
        format="json",
    )
    assert res.status_code == 201, res.json()
    exp = Experiment.objects.create(group=group, owner=pi, title="Test")
    return {"pi": pi, "token": res.json()["token"], "instrument": res.json(), "exp": exp}


def _upload(client, token, name, content=JCAMP_AFFN):
    from rest_framework.test import APIClient

    c = APIClient()
    return c.post(
        "/api/instruments/upload/",
        {"file": SimpleUploadedFile(name, content.encode())},
        format="multipart",
        HTTP_AUTHORIZATION=f"Instrument {token}",
    )


def test_upload_matching_and_inbox(api, setup):
    exp = setup["exp"]
    assert exp.code == "AB-001"
    r = _upload(api, setup["token"], "AB-001_1H.jdx")
    assert r.status_code == 201, r.json()
    assert r.json()["status"] == "assigned" and r.json()["experiment_code"] == "AB-001"
    att = exp.attachments.get()
    assert att.kind.startswith("NMR")
    # duplicate content is de-duplicated
    assert _upload(api, setup["token"], "AB-001_1H.jdx").status_code == 200
    # unmatched → inbox, then assigned by a user
    r = _upload(api, setup["token"], "sample42.jdx", JCAMP_DIF)
    assert r.json()["status"] == "pending"
    pending = api.get("/api/instrument-inbox/", {"status": "pending"}).json()["results"]
    assert len(pending) == 1
    r = api.post(
        f"/api/instrument-inbox/{pending[0]['id']}/assign/",
        {"experiment": str(exp.id)},
        format="json",
    )
    assert r.status_code == 200 and exp.attachments.count() == 2
    # spectrum viewer endpoint
    spec = api.get(f"/api/attachments/{att.id}/spectrum/").json()
    assert spec["title"] == "ethanol 1H" and len(spec["points"]) == 11
    # bad token
    assert _upload(api, "ct_wrong", "x.jdx").status_code in (401, 403)
    assert InboxFile.objects.count() == 2


def test_rocrate_and_safety(api, setup, compound):
    exp = setup["exp"]
    nbuli = compound(
        "n-Butyllithium",
        "[Li]CCCC",
        h_statements=["H250", "H260", "H314"],
        ghs_pictograms=["GHS02", "GHS05"],
    )
    api.post(
        "/api/reaction-components/",
        {"experiment": str(exp.id), "role": "reagent", "compound": str(nbuli.id), "mmol": 10},
        format="json",
    )
    api.post(
        "/api/reaction-components/",
        {"experiment": str(exp.id), "role": "solvent", "name": "Water", "smiles": "O"},
        format="json",
    )
    api.post(
        "/api/reaction-components/",
        {
            "experiment": str(exp.id),
            "role": "reactant",
            "name": "Benzyl azide",
            "smiles": "[N-]=[N+]=NCc1ccccc1",
        },
        format="json",
    )
    s = api.get(f"/api/experiments/{exp.id}/safety/").json()
    titles = [w["title"] for w in s["warnings"]]
    assert "Pyrophoric reagent" in titles
    assert "Water-reactive reagent together with water" in titles
    assert "Azide group" in titles
    assert s["warnings"][0]["level"] == "danger"
    assert "Face shield" in s["ppe"]

    _upload(api, setup["token"], "AB-001_1H.jdx")
    r = api.get(f"/api/experiments/{exp.id}/rocrate/")
    assert r.status_code == 200 and r["Content-Type"] == "application/zip"
    z = zipfile.ZipFile(io.BytesIO(r.content))
    names = z.namelist()
    assert "ro-crate-metadata.json" in names and "data/AB-001_1H.jdx" in names
    meta = json.loads(z.read("ro-crate-metadata.json"))
    ids = {e["@id"] for e in meta["@graph"]}
    assert "./" in ids and "data/AB-001_1H.jdx" in ids
    assert any(
        e.get("@type") == "ChemicalSubstance"
        and e.get("name") == "n-Butyllithium"
        and e.get("smiles")
        for e in meta["@graph"]
    )


def test_lookup_stocktake_and_dashboard(api, setup, group, compound, lab):
    from apps.inventory.models import Container

    c1 = Container.objects.create(
        compound=compound("A", "C"), group=group, amount=1, unit="g", location=lab["shelf"]
    )
    c2 = Container.objects.create(
        compound=compound("B", "CC"), group=group, amount=1, unit="g", location=lab["shelf"]
    )
    c3 = Container.objects.create(
        compound=compound("D", "CCC"), group=group, amount=1, unit="g", location=lab["flam"]
    )
    assert api.get("/api/lookup/", {"code": c1.barcode}).json()["type"] == "container"
    assert api.get("/api/lookup/", {"code": "AB-001"}).json()["url"].startswith("/eln/")
    r = api.post(
        "/api/stocktake/",
        {"location": str(lab["shelf"].id), "barcodes": [c1.barcode, c3.barcode.lower(), "NOPE"]},
        format="json",
    ).json()
    assert [x["barcode"] for x in r["present"]] == [c1.barcode]
    assert [x["barcode"] for x in r["misplaced"]] == [c3.barcode]
    assert [x["barcode"] for x in r["missing"]] == [c2.barcode]
    assert r["unknown"] == ["NOPE"] and r["applied"] is None
    r = api.post(
        "/api/stocktake/",
        {"location": str(lab["shelf"].id), "barcodes": [c1.barcode, c3.barcode], "apply": True},
        format="json",
    ).json()
    assert r["applied"] == {"moved": 1, "marked_missing": 1, "restored": 0}
    c2.refresh_from_db()
    c3.refresh_from_db()
    assert c2.status == "missing" and c3.location == lab["shelf"]
    d = api.get("/api/dashboard/").json()
    assert set(d["counts"]) >= {"my_open", "to_sign", "to_witness", "orders_to_approve", "inbox"}


def test_pi_cannot_move_instrument_to_another_group(api, setup, group):
    from apps.orgs.models import ResearchGroup

    other = ResearchGroup.objects.create(department=group.department, name="Other Lab")
    url = f"/api/instruments/{setup['instrument']['id']}/"
    assert api.patch(url, {"group": str(other.id)}, format="json").status_code == 403
    assert api.patch(url, {"group": None}, format="json").status_code == 403  # shared: staff only
    assert api.patch(url, {"name": "Bruker 400 MHz"}, format="json").status_code == 200
