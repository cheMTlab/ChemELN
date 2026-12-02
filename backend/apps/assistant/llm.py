"""Minimal clients for local LLM servers (no extra dependencies).

* Ollama  — POST {url}/api/chat           (native tool calling)
* OpenAI-compatible (llama.cpp server, vLLM, LM Studio) — POST {url}/v1/chat/completions

Only hosts on the institution's own network are allowed unless an admin sets
CHEMTLAB_AI_ALLOW_REMOTE=true, so notebook data never leaves the site by accident.
"""

from __future__ import annotations

import ipaddress
import json
import socket
import urllib.error
import urllib.request
from urllib.parse import urlparse

from django.conf import settings


class LLMError(RuntimeError):
    pass


def config() -> dict:
    c = settings.CHEMTLAB
    return {
        "provider": c.get("AI_PROVIDER", ""),
        "url": c.get("AI_URL", "").rstrip("/"),
        "model": c.get("AI_MODEL", ""),
        "allow_remote": c.get("AI_ALLOW_REMOTE", False),
        "timeout": c.get("AI_TIMEOUT", 180),
    }


def is_local_url(url: str) -> bool:
    host = urlparse(url).hostname or ""
    if host in ("localhost", "ollama", "llm", "host.docker.internal") or host.endswith(
        (".local", ".internal", ".lan")
    ):
        return True
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not (ip.is_private or ip.is_loopback or ip.is_link_local):
            return False
    return bool(infos)


def enabled() -> bool:
    return config()["provider"] in ("ollama", "openai")


def _post(url: str, payload: dict, timeout: int) -> dict:
    if urlparse(url).scheme not in ("http", "https"):
        raise LLMError("The model server URL must start with http:// or https://.")
    req = urllib.request.Request(  # noqa: S310 - scheme checked above
        url,
        data=json.dumps(payload).encode(),
        method="POST",
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - admin-set local URL
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        raise LLMError(f"Model server error {e.code}: {e.read()[:300]!r}") from e
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise LLMError(f"Cannot reach the local model server ({e}).") from e


def _ollama_messages(messages: list[dict]) -> list[dict]:
    """Ollama wants tool-call arguments as objects (the OpenAI format uses JSON strings)."""
    out = []
    for m in messages:
        calls = m.get("tool_calls")
        if not calls:
            out.append(m)
            continue
        fixed = []
        for tc in calls:
            fn = dict(tc.get("function") or {})
            args = fn.get("arguments")
            if isinstance(args, str):
                try:
                    fn["arguments"] = json.loads(args or "{}")
                except json.JSONDecodeError:
                    fn["arguments"] = {}
            fixed.append({"function": fn})
        out.append({**m, "tool_calls": fixed})
    return out


def chat(messages: list[dict], tools: list[dict] | None = None, temperature: float = 0.2) -> dict:
    """Returns {"content": str, "tool_calls": [{"name", "arguments", "id"?}]}."""
    c = config()
    if not enabled():
        raise LLMError("The AI assistant is not enabled on this instance.")
    if not c["allow_remote"] and not is_local_url(c["url"]):
        raise LLMError("The model server is not on the local network; refusing to send data.")
    if c["provider"] == "ollama":
        payload = {
            "model": c["model"],
            "messages": _ollama_messages(messages),
            "stream": False,
            # keep the model in memory between questions (loading it takes 10-20 s on a CPU)
            "keep_alive": "30m",
            "options": {"temperature": temperature, "num_ctx": 8192},
        }
        if tools:
            payload["tools"] = tools
        data = _post(f"{c['url']}/api/chat", payload, c["timeout"])
        msg = data.get("message") or {}
        calls = [
            {"name": tc["function"]["name"], "arguments": tc["function"].get("arguments") or {}}
            for tc in msg.get("tool_calls") or []
        ]
        return {"content": msg.get("content", ""), "tool_calls": calls}
    payload = {"model": c["model"], "messages": messages, "temperature": temperature}
    if tools:
        payload.update({"tools": tools, "tool_choice": "auto"})
    data = _post(f"{c['url']}/v1/chat/completions", payload, c["timeout"])
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    calls = []
    for tc in msg.get("tool_calls") or []:
        args = tc["function"].get("arguments") or "{}"
        try:
            args = json.loads(args) if isinstance(args, str) else args
        except json.JSONDecodeError:
            args = {}
        calls.append({"name": tc["function"]["name"], "arguments": args, "id": tc.get("id")})
    return {"content": msg.get("content") or "", "tool_calls": calls}


def status() -> dict:
    c = config()
    out = {
        "enabled": enabled(),
        "provider": c["provider"],
        "model": c["model"],
        "reachable": False,
        "local": is_local_url(c["url"]) if c["url"] else False,
    }
    if not out["enabled"]:
        return out
    try:
        path = "/api/tags" if c["provider"] == "ollama" else "/v1/models"
        with urllib.request.urlopen(c["url"] + path, timeout=3) as r:  # noqa: S310
            body = json.loads(r.read().decode())
        out["reachable"] = True
        names = [m.get("name") or m.get("id") for m in body.get("models") or body.get("data") or []]
        out["models"] = names
        base = c["model"].split(":")[0]
        out["model_installed"] = any((n or "").startswith(base) for n in names)
    except Exception as e:  # noqa: BLE001
        out["error"] = str(e)[:200]
    return out
