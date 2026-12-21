from langchain.agents.middleware import ModelRequest, ModelResponse
from langchain_core.messages import AIMessage, SystemMessage, ToolMessage

from middleware.short_ids import ShortIdMiddleware

RULE = "src-" + "ab12cd34" * 8 + ":check-ai-security-controls"
SHORT = "src-ab12cd34:check-ai-security-controls"


def test_the_model_sees_short_ids_and_everything_else_keeps_the_real_ones() -> None:
    thinking = {"type": "thinking", "thinking": RULE, "signature": "s"}
    history = [
        AIMessage(content=[thinking], tool_calls=[{"name": "get_assessment_rule", "args": {"assessment_rule_id": RULE}, "id": "c1"}]),
        ToolMessage(content=f'{{"assessmentRuleId": "{RULE}"}}', tool_call_id="c1"),
    ]
    seen = {}

    def model(request):
        seen["request"] = request
        return ModelResponse(result=[AIMessage(
            content=f"Submitting {SHORT}.",
            tool_calls=[{"name": "submit_rule_decision", "args": {"assessment_rule_id": SHORT,
                         "applicability_basis": [{"legal_requirement_id": "src-ab12cd34:ai-security-standards"}]}, "id": "c2"}],
        )])

    request = ModelRequest(model=None, system_message=SystemMessage(content=f"Selected: {RULE}"), messages=history)
    answer = ShortIdMiddleware().wrap_model_call(request, model).result[0]

    shown = seen["request"]
    assert shown.system_message.content == f"Selected: {SHORT}"
    assert shown.messages[0].tool_calls[0]["args"]["assessment_rule_id"] == SHORT
    assert shown.messages[0].content == [thinking]
    assert shown.messages[1].content == f'{{"assessmentRuleId": "{SHORT}"}}'
    # The stored history is untouched.
    assert history[0].tool_calls[0]["args"]["assessment_rule_id"] == RULE

    args = answer.tool_calls[0]["args"]
    assert args["assessment_rule_id"] == RULE
    assert args["applicability_basis"][0]["legal_requirement_id"] == "src-" + "ab12cd34" * 8 + ":ai-security-standards"
    assert answer.content == f"Submitting {RULE}."


def test_two_ids_sharing_a_short_form_are_not_merged_and_unknown_short_forms_stay() -> None:
    other = "src-ab12cd34" + "f" * 56 + ":check-auditability"
    request = ModelRequest(model=None, messages=[ToolMessage(content=f"{RULE} {other}", tool_call_id="c1")])
    seen = {}

    def model(shortened):
        seen["content"] = shortened.messages[0].content
        return ModelResponse(result=[AIMessage(content=f"{SHORT} src-99999999:x")])

    answer = ShortIdMiddleware().wrap_model_call(request, model).result[0]

    assert seen["content"] == f"{SHORT} {other}"
    assert answer.content == f"{RULE} src-99999999:x"


def test_the_root_and_its_researcher_both_use_short_ids() -> None:
    from assessment_root.researcher import researcher_subagent

    spec = researcher_subagent([], middleware=[])
    assert isinstance(spec["middleware"][-1], ShortIdMiddleware)


def test_receipt_alias_roundtrip_is_exact_and_local_to_one_model_view():
    # Similar UUIDs were spliced across two nested criterion references on retry.
    ids = ["06096288-4a23-50a1-b6ca-162768c643a1", "06d19b41-379a-5a42-a424-a26e81759ddb"]
    unbound = "01234567-0000-4000-9000-000000000000"
    aliases = ["ev-06096288", "ev-06d19b41"]
    history = [ToolMessage(tool_call_id="x", content=" ".join([*ids, unbound]))]
    request = ModelRequest(model=None, messages=history)
    middleware = ShortIdMiddleware(receipt_ids=lambda: ids)

    def model(view):
        assert view.messages[0].content == " ".join([*aliases, unbound])
        return ModelResponse(result=[AIMessage(content="", tool_calls=[{
            "name": "submit_rule_decision", "id": "c1", "args": {
                "criteria": [{"references": [{"type": "ASSESSMENT_EVIDENCE", "id": alias} for alias in aliases]}],
                "risk_basis": {"exposure": {"evidence_ids": aliases}},
                "rationale": "unknown ev-00000000", "extra": "ev-06096288-bad",
            }}])])

    args = middleware.wrap_model_call(request, model).result[0].tool_calls[0]["args"]
    assert [ref["id"] for ref in args["criteria"][0]["references"]] == ids
    assert args["risk_basis"]["exposure"]["evidence_ids"] == ids
    assert args["extra"] == "ev-06096288-bad" and args["rationale"] == "unknown ev-00000000"
    assert ids[0] in history[0].content
    # Ambiguous or stale aliases must never resolve to a guessed receipt.
    ids.append(ids[0][:-1] + "2")
    view, restore = middleware._shorten(request)
    assert ids[0] in view.messages[0].content
    assert restore(AIMessage(content=aliases[0])).content == aliases[0]
    ids.clear()
    assert middleware._shorten(request)[1](AIMessage(content=aliases[1])).content == aliases[1]
