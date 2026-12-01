from decimal import Decimal

import pytest

from apps.chemistry.pubchem import parse_properties, to_celsius
from apps.inventory.models import Container

pytestmark = pytest.mark.django_db


def section(*strings, numbers=None, unit=""):
    info = [{"Value": {"StringWithMarkup": [{"String": s}]}} for s in strings]
    if numbers:
        info.append({"Value": {"Number": numbers, "Unit": unit}})
    return {"Record": {"Section": [{"Section": [{"Section": [{"Information": info}]}]}]}}


def test_to_celsius():
    assert to_celsius("122.4 °C") == (122.4, 122.4)
    assert to_celsius("121-123 °C") == (121.0, 123.0)
    assert to_celsius("252 °F") == (122.2, 122.2)
    assert to_celsius("−95 deg C") == (-95.0, -95.0)
    assert to_celsius("MP: 395.15 K") == (122.0, 122.0)
    assert to_celsius("no number here") is None


def test_parse_pubchem_sections():
    props = parse_properties(
        {
            # benzoic acid-like data: several reports, one outlier
            "Melting Point": section("122.4 °C", "122 °C", "252 °F", "MP: 135 °C (impure)"),
            "Boiling Point": section("133 °C at 10 mm Hg", "249.2 °C at 760 mm Hg"),
            "Refractive Index": section("Index of refraction: 1.504 at 132 °C"),
            "Flash Point": section("250 °F (121 °C) (closed cup)", "130 °C"),
            "Solubility": section("In water, 3.4 g/L at 25 °C"),
        }
    )
    assert props["mp_low"] == pytest.approx(122.2, abs=0.3)
    assert props["bp"] == pytest.approx(249.2) and props["bp_pressure_mbar"] is None
    assert props["refractive_index"] == pytest.approx(1.504)
    assert props["flash_point"] == pytest.approx(121.1, abs=0.2)  # lowest = conservative
    assert props["solubility"].startswith("In water")
    # reduced pressure is kept when it is all there is
    p = parse_properties({"Boiling Point": section("85-87 °C at 12 mmHg")})
    assert p["bp"] == 85.0 and p["bp_pressure_mbar"] == pytest.approx(16.0, abs=0.1)
    assert parse_properties({}) == {}


def test_weighing_a_bottle(api, make_user, member_of, group, compound):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    thf = compound("Tetrahydrofuran", "C1CCOC1", density=Decimal("0.889"))
    solid = compound("Benzoic acid", "OC(=O)c1ccccc1")
    b1 = Container.objects.create(compound=solid, group=group, amount=100, unit="g")
    r = api.post(f"/api/containers/{b1.id}/weigh/", {"gross_g": 300}, format="json")
    assert r.status_code == 400  # no tare yet
    r = api.post(
        f"/api/containers/{b1.id}/weigh/", {"gross_g": 312.5, "tare_g": 250}, format="json"
    )
    assert r.status_code == 200, r.json()
    b1.refresh_from_db()
    assert float(b1.amount) == pytest.approx(62.5) and b1.tare_g == 250
    assert b1.events.filter(kind="adjusted").exists()
    # a liquid in mL: mass -> volume through the density
    b2 = Container.objects.create(compound=thf, group=group, amount=1, unit="L", tare_g=420)
    api.post(f"/api/containers/{b2.id}/weigh/", {"gross_g": 420 + 444.5}, format="json")
    b2.refresh_from_db()
    assert float(b2.amount) == pytest.approx(0.5, abs=1e-3)  # 444.5 g / 0.889 = 500 mL


def test_safety_uses_boiling_and_flash_points(api, make_user, member_of, group, compound):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    dcm = compound("Dichloromethane", "ClCCl", density=Decimal("1.33"))
    dcm.bp = 39.6
    dcm.save()
    thf = compound("Tetrahydrofuran", "C1CCOC1")
    thf.bp, thf.flash_point = 66, -14
    thf.save()
    exp = api.post(
        "/api/experiments/",
        {"group": str(group.id), "title": "Hot", "temperature": "80 °C"},
        format="json",
    ).json()
    for c in (dcm, thf):
        api.post(
            "/api/reaction-components/",
            {"experiment": exp["id"], "role": "solvent", "compound": str(c.id), "volume_ml": 5},
            format="json",
        )
    report = api.get(f"/api/experiments/{exp['id']}/safety/").json()
    titles = {w["title"]: w for w in report["warnings"]}
    assert "Above the boiling point" in titles
    assert any("Dichloromethane" in n for n in titles["Above the boiling point"]["components"])
    assert any("Tetrahydrofuran" in n for n in titles["Above the flash point"]["components"])
    # under reflux the boiling point is expected, not a warning
    api.patch(f"/api/experiments/{exp['id']}/", {"temperature": "reflux (80 °C)"}, format="json")
    report = api.get(f"/api/experiments/{exp['id']}/safety/").json()
    assert "Above the boiling point" not in {w["title"] for w in report["warnings"]}
