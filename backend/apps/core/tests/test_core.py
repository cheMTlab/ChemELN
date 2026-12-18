import pytest
from django.core.management import CommandError, call_command


@pytest.mark.django_db
def test_health_is_public(api):
    res = api.get("/api/health/")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"


@pytest.mark.django_db
def test_config_is_public_and_private_by_default(api):
    data = api.get("/api/config/").json()
    assert data["structure_editor"] == "ketcher"
    assert data["external_lookups"] is False
    assert data["open_signup"] is False


@pytest.mark.django_db
@pytest.mark.parametrize("url", ["/api/me/", "/api/groups/", "/api/institutions/"])
def test_api_requires_login(api, url):
    assert api.get(url).status_code == 403


@pytest.mark.django_db
def test_doctor_passes_with_strong_secret(settings, capsys):
    settings.SECRET_KEY = "x" * 60
    call_command("doctor")
    assert "healthy" in capsys.readouterr().out


@pytest.mark.django_db
def test_doctor_fails_on_default_secret_in_production(settings):
    settings.DEBUG = False
    settings.SECRET_KEY = "change-me-in-production"
    with pytest.raises(CommandError):
        call_command("doctor")


@pytest.mark.django_db
def test_openapi_schema_builds(api, make_user):
    api.force_authenticate(make_user())
    res = api.get("/api/schema/")
    assert res.status_code == 200


def test_preferences_merge_and_tool_usage(api, make_user):
    u = make_user()
    api.force_authenticate(u)
    assert api.patch("/api/me/", {"preferences": {"a": 1}}, format="json").status_code == 200
    api.patch("/api/me/", {"preferences": {"b": 2}}, format="json")
    for t in ("dilution", "dilution", "molarity"):
        assert api.post("/api/me/tool-used/", {"tool": t}, format="json").status_code == 200
    prefs = api.get("/api/me/").json()["preferences"]
    assert prefs["a"] == 1 and prefs["b"] == 2
    assert prefs["tool_usage"] == {"dilution": 2, "molarity": 1}


def test_home_quick_functions_are_saved_per_person(api, make_user):
    api.force_authenticate(make_user())
    slots = ["scan", None, "/inventory"]
    r = api.patch("/api/me/", {"preferences": {"home_quick": slots}}, format="json")
    assert r.status_code == 200 and r.json()["preferences"]["home_quick"] == slots
    too_many = {"preferences": {"home_quick": ["scan"] * 13}}
    assert api.patch("/api/me/", too_many, format="json").status_code == 400
    bad = {"preferences": {"home_quick": [{"x": 1}]}}
    assert api.patch("/api/me/", bad, format="json").status_code == 400


def test_section_colours_are_saved_per_person(api, make_user):
    api.force_authenticate(make_user())
    colors = {"projects": "#7950f2", "lab": "#FD7E14"}
    r = api.patch("/api/me/", {"preferences": {"section_colors": colors}}, format="json")
    assert r.status_code == 200 and r.json()["preferences"]["section_colors"] == colors
    for bad in ({"projects": "violet"}, {"projects": "#12345"}, ["#7950f2"]):
        r = api.patch("/api/me/", {"preferences": {"section_colors": bad}}, format="json")
        assert r.status_code == 400


def test_the_palette_is_saved_with_the_section_colours_and_kept_with_the_rest(api, make_user):
    api.force_authenticate(make_user())
    api.patch("/api/me/", {"preferences": {"compute_autoclean": False}}, format="json")
    colors = {"projects": "#9b4f8c", "notebooks": "#0072b2"}
    body = {"preferences": {"section_colors": colors, "palette": "okabe-ito", "chart_shapes": True}}
    r = api.patch("/api/me/", body, format="json")
    prefs = r.json()["preferences"]
    assert r.status_code == 200 and prefs["palette"] == "okabe-ito" and prefs["chart_shapes"]
    assert prefs["section_colors"] == colors and prefs["compute_autoclean"] is False
    for bad in ({"palette": "rainbow"}, {"palette": 3}, {"chart_shapes": "yes"}):
        assert api.patch("/api/me/", {"preferences": bad}, format="json").status_code == 400
