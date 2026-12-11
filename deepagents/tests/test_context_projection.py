import json
from hashlib import sha256

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from assessment_root.context_projection import project_root_messages


def discovery(call_id, *, revision=1, scope="scope", record="r1", pins=None):
    return ToolMessage(name="get_assessment_context", tool_call_id=call_id, content=json.dumps({
        "ok": True, "caseRevision": revision, "decisionScopeId": scope,
        "pins": pins or {"repositorySnapshotId": "repo-1"},
        "repositoryDiscovery": {"recordId": record, "overview": "source lead " * 100},
        "coverageSummary": {"totalRuleCount": 1, "snapshotToken": call_id},
    }))


def skill(call_id, text="investigation procedure " * 100):
    return ToolMessage(name="load_assessment_skill", tool_call_id=call_id, content=json.dumps({
        "ok": True, "name": "assessment-model-integrity", "locale": "en",
        "contentSha256": sha256(text.encode()).hexdigest(),
        "authority": "NON_NORMATIVE_INVESTIGATION_GUIDANCE", "instructions": text,
    }))


def test_exact_discovery_reuse_retains_raw_and_latest_coverage():
    first, second, third = discovery("one"), discovery("two"), discovery("three")
    original = [first, second, third]
    result = project_root_messages(original)
    assert result[0] is first
    for msg in result[1:]:
        body = json.loads(msg.content)
        assert body["repositoryDiscovery"] == {"unchanged": True, "shownInToolCallId": "one"}
        assert body["coverageSummary"]["snapshotToken"] == msg.tool_call_id
    assert json.loads(second.content)["repositoryDiscovery"]["recordId"] == "r1"
    assert result[1].tool_call_id == second.tool_call_id
    assert result[1].name == second.name
    assert sum(len(m.content) for m in result) < sum(len(m.content) for m in original)


def test_native_summary_removed_anchor_keeps_next_full():
    summary = HumanMessage(content="summary")
    second = discovery("two")
    assert project_root_messages([summary, second]) == [summary, second]
    result = project_root_messages([summary, second, discovery("three")])
    assert json.loads(result[2].content)["repositoryDiscovery"]["shownInToolCallId"] == "two"


def test_changed_pins_revision_scope_and_discovery_remain_full():
    first = discovery("one")
    for second in (discovery("two", revision=2), discovery("two", scope="other"),
                   discovery("two", record="r2"), discovery("two", pins={"repositorySnapshotId": "repo-2"})):
        assert project_root_messages([first, second])[1] is second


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
    malformed = discovery("bad").model_copy(update={"content": "not-json"})
    failure = discovery("bad2").model_copy(update={"status": "error"})
    assert project_root_messages([malformed, failure]) == [malformed, failure]


def test_legacy_pointer_never_becomes_anchor():
    first = discovery("one")
    body = json.loads(first.content)
    body["repositoryDiscovery"] = {"unchanged": True, "shownInToolCallId": "gone"}
    legacy = first.model_copy(update={"content": json.dumps(body)})
    second = discovery("two")
    assert project_root_messages([legacy, second]) == [legacy, second]


def test_other_authoritative_tools_and_message_order_are_preserved():
    decision = ToolMessage(name="submit_rule_decision", tool_call_id="decision", content='{"ok":true}')
    ai = AIMessage(content="continue")
    assert project_root_messages([decision, ai, decision]) == [decision, ai, decision]


def test_small_discovery_not_expanded_by_reference():
    first = discovery("one")
    body = json.loads(first.content)
    body["repositoryDiscovery"] = {"recordId": "r1"}
    first = first.model_copy(update={"content": json.dumps(body)})
    second = first.model_copy(update={"tool_call_id": "two"})
    assert project_root_messages([first, second]) == [first, second]


def test_multi_repository_discovery_requires_exact_match():
    first = discovery("one")
    body = json.loads(first.content)
    body["repositoryDiscoveries"] = [{"repositoryId": "another", "overview": "source lead " * 100}]
    first = first.model_copy(update={"content": json.dumps(body)})
    second = first.model_copy(update={"tool_call_id": "two"})
    output = json.loads(project_root_messages([first, second])[1].content)
    assert output["repositoryDiscoveries"]["shownInToolCallId"] == "one"
    body["repositoryDiscoveries"][0]["repositoryId"] = "changed"
    changed = second.model_copy(update={"content": json.dumps(body)})
    assert project_root_messages([first, changed])[1] is changed


def test_duplicate_provider_call_ids_are_not_anchors():
    first, second, third = discovery("one"), discovery("one"), discovery("three")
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
