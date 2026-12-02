import json

from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import llm, tools

MAX_STEPS = 6


class ChatSerializer(serializers.Serializer):
    messages = serializers.ListField(child=serializers.DictField(), min_length=1, max_length=40)
    context = serializers.DictField(required=False, default=dict)


def _clean(messages):
    out = []
    for m in messages:
        role = m.get("role")
        if role in ("user", "assistant") and isinstance(m.get("content"), str):
            out.append({"role": role, "content": m["content"][:8000]})
    return out


def run_conversation(
    user, messages: list[dict], context: dict | None = None, progress=None
) -> dict:
    # The system prompt and tool list never change, so the model server can reuse its cache
    # of them (a ~5x speed-up on a CPU); the page context goes with the latest question.
    convo = [{"role": "system", "content": tools.SYSTEM_PROMPT}, *_clean(messages)]
    if context and convo[-1]["role"] == "user":
        convo[-1] = {
            "role": "user",
            "content": convo[-1]["content"] + "\n\n(Page: " + json.dumps(context)[:500] + ")",
        }
    trace = []
    for _ in range(MAX_STEPS):
        reply = llm.chat(convo, tools=tools.TOOL_DEFS)
        if not reply["tool_calls"]:
            return {"answer": reply["content"].strip(), "trace": trace}
        convo.append(
            {
                "role": "assistant",
                "content": reply["content"] or "",
                "tool_calls": [
                    {
                        "id": c.get("id") or f"call_{i}",
                        "type": "function",
                        "function": {"name": c["name"], "arguments": json.dumps(c["arguments"])},
                    }
                    for i, c in enumerate(reply["tool_calls"])
                ],
            }
        )
        for i, call in enumerate(reply["tool_calls"]):
            result = tools.run_tool(call["name"], call["arguments"], user)
            trace.append(
                {"tool": call["name"], "arguments": call["arguments"], "ok": "error" not in result}
            )
            if progress:
                progress(trace)
            convo.append(
                {
                    "role": "tool",
                    "tool_call_id": call.get("id") or f"call_{i}",
                    "name": call["name"],
                    "content": json.dumps(result, default=str)[:6000],
                }
            )
    final = llm.chat(convo + [{"role": "user", "content": "Answer now with what you have."}])
    return {"answer": final["content"].strip(), "trace": trace}


@api_view(["GET"])
def status(request):
    return Response(llm.status())


def _warm():
    try:
        llm.chat(
            [
                {"role": "system", "content": tools.SYSTEM_PROMPT},
                {"role": "user", "content": "Reply with OK."},
            ],
            tools=tools.TOOL_DEFS,
        )
    except Exception:  # noqa: BLE001, S110 - warming is best effort
        pass


@api_view(["POST"])
def warmup(request):
    """Load the model and its prompt cache in the background (called when the panel opens)."""
    import threading

    if llm.enabled():
        threading.Thread(target=_warm, daemon=True).start()
    return Response({"ok": True})


ASK_TTL = 30 * 60


@api_view(["POST"])
def ask(request):
    """Start a question in the background; poll ask/<id>/ for the steps and the answer."""
    import threading
    import uuid

    from django.core.cache import cache

    s = ChatSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    if not llm.enabled():
        raise ValidationError({"detail": "The AI assistant is not enabled on this instance."})
    key = f"assistant-ask:{uuid.uuid4()}"
    user = request.user
    cache.set(key, {"user": user.id, "status": "running", "trace": []}, ASK_TTL)

    def work():
        from django.db import close_old_connections

        def progress(trace):
            cache.set(key, {"user": user.id, "status": "running", "trace": trace}, ASK_TTL)

        try:
            res = run_conversation(
                user, s.validated_data["messages"], s.validated_data["context"], progress=progress
            )
            cache.set(key, {"user": user.id, "status": "done", **res}, ASK_TTL)
        except Exception as e:  # noqa: BLE001
            cache.set(
                key,
                {"user": user.id, "status": "failed", "error": str(e)[:500], "trace": []},
                ASK_TTL,
            )
        finally:
            close_old_connections()

    threading.Thread(target=work, daemon=True).start()
    return Response({"id": key.split(":", 1)[1]}, status=202)


@api_view(["GET"])
def ask_result(request, key):
    from django.core.cache import cache

    data = cache.get(f"assistant-ask:{key}")
    if not data or data.get("user") != request.user.id:
        raise ValidationError({"detail": "Unknown or expired question."})
    return Response({k: v for k, v in data.items() if k != "user"})


@api_view(["POST"])
def chat(request):
    s = ChatSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    try:
        return Response(
            run_conversation(
                request.user, s.validated_data["messages"], s.validated_data["context"]
            )
        )
    except llm.LLMError as e:
        raise ValidationError({"detail": str(e)}) from e


@api_view(["POST"])
def experiment_action(request, pk, what):
    """Quick actions on one experiment: summary, procedure draft, safety review, next steps."""
    from apps.eln.views import ExperimentViewSet

    view = ExperimentViewSet(
        request=request, format_kwarg=None, kwargs={"pk": pk}, action="retrieve"
    )
    exp = get_object_or_404(view.get_queryset(), pk=pk)
    data = tools.t_get_experiment({"code": exp.code}, request.user)
    prompts = {
        "summary": "Summarise this experiment in 4-6 bullet points for a group meeting: aim, "
        "conditions, outcome (yield), issues, next step.",
        "procedure": "Draft a clear, numbered experimental procedure in the style of a journal "
        "Supporting Information, using exactly these reagents and amounts. Mark anything "
        "you had to assume with [check].",
        "safety": "Review the hazards of this reaction (reagents, conditions, work-up) and list "
        "precautions and PPE. Be specific; say when the data is insufficient.",
        "next": "Suggest 3 sensible next experiments to improve or understand this reaction, each "
        "with one-line rationale.",
    }
    if what not in prompts:
        raise ValidationError({"detail": "Unknown action."})
    try:
        out = llm.chat(
            [
                {"role": "system", "content": tools.SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": prompts[what]
                    + "\n\nExperiment data:\n"
                    + json.dumps(data, default=str),
                },
            ]
        )
    except llm.LLMError as e:
        raise ValidationError({"detail": str(e)}) from e
    return Response({"answer": out["content"].strip()})
