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
