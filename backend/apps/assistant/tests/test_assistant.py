import pytest

from apps.assistant import llm, tools

pytestmark = pytest.mark.django_db


def test_safe_eval():
    assert tools.safe_eval("2*(3+4)^2") == 98
    assert tools.safe_eval("ln(e)") == pytest.approx(1)
    for bad in ("__import__('os')", "open('x')", "(1).__class__"):
        with pytest.raises(ValueError):
            tools.safe_eval(bad)


def test_local_url_guard():
    assert llm.is_local_url("http://ollama:11434")
    assert llm.is_local_url("http://127.0.0.1:11434")
    assert llm.is_local_url("http://10.1.2.3:8080")


def test_disabled_by_default(api, make_user):
    api.force_authenticate(make_user())
    assert api.get("/api/assistant/status/").json()["enabled"] is False
    r = api.post(
        "/api/assistant/chat/", {"messages": [{"role": "user", "content": "hi"}]}, format="json"
    )
    assert r.status_code == 400 and "not enabled" in r.json()["detail"]


def test_tool_loop_uses_users_data(api, make_user, member_of, group, settings, monkeypatch):
    settings.CHEMTLAB = {
        **settings.CHEMTLAB,
        "AI_PROVIDER": "ollama",
        "AI_URL": "http://ollama:11434",
    }
    u = make_user("ada@example.org", first_name="Ada", last_name="B")
    member_of(u)
    api.force_authenticate(u)
    exp = api.post(
        "/api/experiments/",
        {"group": str(group.id), "title": "Suzuki test", "temperature": "80 °C"},
        format="json",
    ).json()
    calls = []

    def fake_chat(messages, tools=None, temperature=0.2):
        calls.append(messages)
        tool_msgs = [m for m in messages if m["role"] == "tool"]
        if not tool_msgs:
            return {
                "content": "",
                "tool_calls": [{"name": "search_experiments", "arguments": {"query": "Suzuki"}}],
            }
        if len(tool_msgs) == 1:
            return {
                "content": "",
                "tool_calls": [{"name": "calculate", "arguments": {"expression": "0.5*184.0"}}],
            }
        return {"content": f"Found {exp['code']}; 0.5 mmol needs 92 mg.", "tool_calls": []}

    monkeypatch.setattr(llm, "chat", fake_chat)
    r = api.post(
        "/api/assistant/chat/",
        {"messages": [{"role": "user", "content": "my Suzuki?"}]},
        format="json",
    )
    assert r.status_code == 200, r.json()
    assert exp["code"] in r.json()["answer"]
    assert [t["tool"] for t in r.json()["trace"]] == ["search_experiments", "calculate"]
    tool_payload = [m for m in calls[-1] if m["role"] == "tool"]
    assert exp["code"] in tool_payload[0]["content"] and "92" in tool_payload[1]["content"]

    # Outsiders' data never reaches the model
    other = make_user("x@example.org")
    assert tools.t_search_experiments({"query": "Suzuki"}, other)["results"] == []

    monkeypatch.setattr(
        llm,
        "chat",
        lambda m, tools=None, temperature=0.2: {"content": "- summary", "tool_calls": []},
    )
    r = api.post(f"/api/assistant/experiments/{exp['id']}/summary/")
    assert r.status_code == 200 and r.json()["answer"] == "- summary"


def test_ollama_gets_tool_arguments_as_objects():
    from apps.assistant.llm import _ollama_messages

    msgs = [
        {"role": "user", "content": "THF?"},
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [
                {
                    "id": "call_0",
                    "type": "function",
                    "function": {"name": "search_inventory", "arguments": '{"query": "THF"}'},
                }
            ],
        },
    ]
    out = _ollama_messages(msgs)
    assert out[1]["tool_calls"][0]["function"]["arguments"] == {"query": "THF"}
    assert out[0] == msgs[0]


def test_molar_amounts_reads_purity_as_fraction_or_percent():
    from apps.assistant.tools import t_molar_amounts

    # 250 mL of 0.5 M NaCl = 125 mmol = 7.305 g, whichever way the model writes "pure"
    for purity in (None, 1, 100):
        r = t_molar_amounts(
            {"mw": 58.44, "molarity_M": 0.5, "volume_ml": 250, "purity": purity}, None
        )
        assert r["mass_g"] == 7.305 and r["answer"].startswith("7.305 g")
    assert t_molar_amounts({"mw": 100, "mmol": 10, "purity": 0.98}, None)["mass_mg"] == 1020.408
    assert t_molar_amounts({"mw": 100, "mmol": 10, "purity": 98}, None)["mass_mg"] == 1020.408
    assert "volume_ml" in t_molar_amounts({"mw": 92.14, "mmol": 10, "density": 0.867}, None)
    assert "error" in t_molar_amounts({"mw": 100}, None)


def test_calculator_refuses_huge_powers_quickly():
    import time

    from apps.assistant import tools

    t = time.monotonic()
    out = tools.run_tool("calculate", {"expression": "9**9**9**9"}, None)
    assert "error" in out and time.monotonic() - t < 1
    assert tools.run_tool("calculate", {"expression": "2^10"}, None)["result"] == 1024
