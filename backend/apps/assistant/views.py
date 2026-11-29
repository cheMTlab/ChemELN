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


def run_conversation(user, messages: list[dict], context: dict | None = None) -> dict:
    sys = tools.SYSTEM_PROMPT
    if context:
        sys += "\nCurrent page context: " + json.dumps(context)[:1500]
    convo = [{"role": "system", "content": sys}, *_clean(messages)]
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
