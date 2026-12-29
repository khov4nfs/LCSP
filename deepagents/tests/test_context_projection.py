import json
from hashlib import sha256

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from assessment_root.context_projection import project_root_messages


def skill(call_id, text="investigation procedure " * 100):
    return ToolMessage(name="load_assessment_skill", tool_call_id=call_id, content=json.dumps({
        "ok": True, "name": "assessment-model-integrity", "locale": "en",
        "contentSha256": sha256(text.encode()).hexdigest(),
        "authority": "NON_NORMATIVE_INVESTIGATION_GUIDANCE", "instructions": text,
    }))


def test_repeated_search_coordinates_preserve_every_line_and_truncation():
    # The trace parser needs raw hit rows. Only model-facing requests may group them.
    path = "/services/records/handlers/attachments.py"
    warning = "[truncated; narrow the query]"
    rows = [f'  "{path}" {i}' for i in range(1, 81)]
    raw = "\n".join(["results: 80 (cols: file lines)", *rows, warning])
    msg = ToolMessage(name="search_code_text", content=raw, tool_call_id="text")
    projected = project_root_messages([msg])[0]
    assert len(projected.content) < len(raw) // 2
    assert msg.content == raw and projected.tool_call_id == "text"
    assert projected.content.endswith(warning)
    assert json.dumps(path) + " " + ",".join(map(str, range(1, 81))) in projected.content
    broken = msg.model_copy(update={"content": raw.replace(rows[-1], "missing path")})
    assert project_root_messages([broken])[0] is broken


def test_native_summary_removed_anchor_keeps_next_full():
    summary = HumanMessage(content="summary")
    second = skill("two")
    assert project_root_messages([summary, second]) == [summary, second]
    result = project_root_messages([summary, second, skill("three")])
    assert json.loads(result[2].content)["instructions"]["shownInToolCallId"] == "two"


def test_skill_reuse_and_changed_digest_and_missing_anchor():
    first, second = skill("one"), skill("two")
    projected = project_root_messages([first, second])
    assert json.loads(projected[1].content)["instructions"]["shownInToolCallId"] == "one"
    assert json.loads(second.content)["instructions"].startswith("investigation")
    assert project_root_messages([second])[0] is second
    changed = skill("three", "different skill content " * 100)
    assert project_root_messages([first, changed])[1] is changed


def test_untrusted_or_malformed_messages_are_never_anchors():
    original = skill("one")
    body = json.loads(original.content)
    body["contentSha256"] = "0" * 64
    bad = original.model_copy(update={"content": json.dumps(body)})
    another = bad.model_copy(update={"tool_call_id": "two"})
    assert project_root_messages([bad, another]) == [bad, another]
    malformed = skill("bad").model_copy(update={"content": "not-json"})
    failure = skill("bad2").model_copy(update={"status": "error"})
    assert project_root_messages([malformed, failure]) == [malformed, failure]


def test_other_authoritative_tools_and_message_order_are_preserved():
    decision = ToolMessage(name="submit_rule_decision", tool_call_id="decision", content='{"ok":true}')
    ai = AIMessage(content="continue")
    assert project_root_messages([decision, ai, decision]) == [decision, ai, decision]


def test_duplicate_provider_call_ids_are_not_anchors():
    first, second, third = skill("one"), skill("one"), skill("three")
    assert project_root_messages([first, second, third]) == [first, second, third]


def test_skill_catalog_reuses_only_the_exact_visible_metadata():
    body = {"ok": True, "locale": "en", "skills": [
        {"name": "skill-a", "when_relevant": "Trace a relevant control. " * 12},
        {"name": "skill-b", "when_relevant": "Read only relevant source spans. " * 12},
    ]}
    first = ToolMessage(name="list_assessment_skills", tool_call_id="one", content=json.dumps(body))
    second = first.model_copy(update={"tool_call_id": "two"})
    projected = project_root_messages([first, second])
    assert json.loads(projected[1].content)["skills"] == {"unchanged": True, "shownInToolCallId": "one"}
    assert json.loads(second.content)["skills"] == body["skills"]
    assert project_root_messages([second])[0] is second

    changed = second.model_copy(update={"content": json.dumps({**body, "locale": "vi"})})
    assert project_root_messages([first, changed])[1] is changed
    malformed = second.model_copy(update={"content": json.dumps({**body, "skills": {"unchanged": True}})})
    assert project_root_messages([malformed, second]) == [malformed, second]


def test_exact_repeated_rule_reads_use_the_visible_full_result():
    body = {"ok": True, "assessmentRule": {"assessmentRuleId": "rule-1", "concept": "criterion " * 100}}
    first = ToolMessage(name="get_assessment_rule", tool_call_id="first", content=json.dumps(body))
    repeat = first.model_copy(update={"tool_call_id": "repeat"})
    changed = repeat.model_copy(update={"content": json.dumps({**body, "criterionEvidence": {"evidence": {"new": {}}}})})
    assert json.loads(project_root_messages([first, repeat])[1].content)["shownInToolCallId"] == "first"
    assert project_root_messages([repeat])[0] is repeat
    assert project_root_messages([first, changed])[1] is changed


def test_duplicate_search_table_uses_only_a_visible_unique_anchor():
    # Complete repeated results are safe to reference. Partial results retain the narrowing warning.
    raw = "results: 3 (cols: file lines)\n" + "\n".join(
        f'  "/apps/api/assessment/repository/handler-{i}.ts" 10' for i in range(3))
    first = ToolMessage(name="search_code_text", content=raw, tool_call_id="first")
    again = first.model_copy(update={"tool_call_id": "second"})
    out = project_root_messages([first, again])
    assert json.loads(out[1].content)["shownInToolCallId"] == "first"
    assert len(out[1].content) < len(raw) and again.content == raw
    assert project_root_messages([again]) == [again]
    assert project_root_messages([first, first]) == [first, first]
    partial = raw + "\n[truncated; narrow the query]"
    pair = [m.model_copy(update={"content": partial}) for m in (first, again)]
    assert project_root_messages(pair) == pair
