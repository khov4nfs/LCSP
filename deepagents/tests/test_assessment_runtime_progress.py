"""Offline regressions for costly Root retries, without provider or production access."""
import json
from types import SimpleNamespace

import pytest
from langchain_core.messages import AIMessage, ToolMessage

from assessment_root.agent import AssessmentCompletionMiddleware
from test_assessment_root_agent import FakeClient, _call, _run, _tools


def test_risk_runtime_binds_phase_and_requires_all_findings(tmp_path):
    client = FakeClient()
    token = "sha256:" + "a" * 64
    calls = []

    def finalize(body=None):
        calls.append(body)
        if body:
            return {"riskPhase": {"state": "COMPLETED"}}
        return {"riskPhase": {"state": "STARTED", "token": token, "expectedFindingRuleIds": ["R"]},
                "blockers": [{"code": "RISK_ASSESSMENT_REQUIRED"}]}

    client.request_finalization = finalize
    tool = _tools(_run(tmp_path, client))["request_finalization"]
    predicate = {"finding": "UNKNOWN", "rationale": "No supporting evidence."}
    proposal = {"findings": [], "statutory": {"is_ai_system": predicate, "catalogue_rows": [],
                "medium_risk_condition": predicate, "medium_risk_exclusion": predicate}}
    for _ in range(3):
        assert json.loads(tool.invoke({}))["riskPhase"]["state"] == "STARTED"
    assert len(calls) == 1
    assert json.loads(tool.invoke({"risk_assessment": proposal}))["code"] == "FINDINGS_MISMATCH"
    assert len(calls) == 1
    proposal["findings"] = [{"assessment_rule_id": "R", "risk_basis": None}]
    assert json.loads(tool.invoke({"risk_assessment": proposal}))["riskPhase"]["state"] == "COMPLETED"
    assert calls[1]["riskAssessment"]["token"] == token


def test_missing_provision_directs_to_search_and_reuses_only_exact_misses(tmp_path):
    client = FakeClient()
    tools = _tools(_run(tmp_path, client))
    for locator in ["A", "A", "B"]:
        reply = json.loads(tools["read_legal_source"].invoke({"document_id": "law", "locator": locator}))
        assert reply["reason"] == "LEGAL_SOURCE_PROVISION_NOT_FOUND"
        assert "search_legal_source" in reply["hint"]
    assert sum(n == "legal_text" for n, _ in client.calls) == 2


def test_alternating_tool_cycle_stops_but_new_queries_and_revisions_progress(tmp_path):
    run = _run(tmp_path, FakeClient())
    gate = AssessmentCompletionMiddleware(run)
    for step in range(30):
        msg = _call("search_legal_source", {"query": str(step)}, str(step))
        assert gate.after_model({"messages": [msg]}, None) is None
    for step in range(4):
        run.case_revision += 1
        gate.after_model({"messages": [_call("get_assessment_coverage", {}, str(step))]}, None)
    with pytest.raises(RuntimeError, match="REPEATED_NO_PROGRESS_LOOP"):
        for step in range(20):
            msg = _call(["get_assessment_coverage", "get_rule_decision"][step % 2], {}, str(step))
            gate.after_model({"messages": [msg]}, None)


def test_completed_rule_packet_retired_only_from_model_view(tmp_path):
    run = _run(tmp_path, FakeClient())
    run.decision_revisions["R"] = 1
    run.resolved_ids["R"] = "accepted"
    gate = AssessmentCompletionMiddleware(run)
    packet = json.dumps({"ok": True, "rules": [{"assessmentRule": {"assessmentRuleId": key},
                          "details": key * 3000} for key in ("R", "P")]})
    original = ToolMessage(content=packet, name="get_assessment_rule", tool_call_id="rule")
    messages = [original, AIMessage(content="next")]
    req = SimpleNamespace(messages=messages, override=lambda **kwargs: SimpleNamespace(**kwargs))
    view = gate._submission_request(req)
    assert "R" * 3000 not in view.messages[0].content
    assert "P" * 3000 in view.messages[0].content
    assert original.content == packet and view.messages[0].tool_call_id == "rule"


def test_scoped_history_recovery_rejects_tampering(tmp_path):
    from assessment_root.history import persist_history, restore_history
    run = _run(tmp_path, FakeClient())
    path = "/.lcsp/agent/conversation_history/session.md"
    event = {"file_path": path}
    pins = {"assessmentId": run.assessment_id, "auditRequestId": "audit"}
    assert not run.backend.write(path, "history").error
    persist_history(event, run.backend, pins)
    local = tmp_path / "repo" / path.lstrip("/")
    local.unlink()
    with pytest.raises(AssertionError):
        restore_history(event, run.backend, dict(pins, auditRequestId="other"))
    assert not local.exists()
    restore_history(event, run.backend, pins)
    assert local.read_text() == "history"
    local.unlink()
    with pytest.raises(AssertionError):
        restore_history(dict(event, file_path="/outside.md"), run.backend, pins)


def test_only_identical_complete_receipt_in_same_revision_is_reused(tmp_path):
    client = FakeClient()
    run = _run(tmp_path, client)
    tool = _tools(run)["record_search_coverage"]
    for i, query in enumerate(["notify", "notify", "send", "send"]):
        if i == 3:
            run.case_revision += 1
        run.trace.on_tool_start({"name": "grep"}, "", run_id=str(i), inputs={"pattern": query, "path": "/src"})
        run.trace.on_tool_end("(no results)", run_id=str(i))
        assert json.loads(tool.invoke({"known_gaps": []}))["coverageComplete"]
    assert sum(n == "evidence" for n, _ in client.calls) == 3


def test_duplicate_human_fact_gets_lookup_guidance():
    from assessment_root.tools import _failure, AssessmentApiError
    result = _failure(AssessmentApiError(422, "ASSESSMENT_HUMAN_REQUEST_INVALID", {"duplicateOfFactId": "fact"}))
    assert "get_assessment_context_page" in result["hint"]


def test_usage_observation_does_not_log_model_arguments(tmp_path, monkeypatch):
    from assessment_root import agent
    events = []
    monkeypatch.setattr(agent.logger, "info", lambda event, **data: events.append((event, data)))
    gate = AssessmentCompletionMiddleware(_run(tmp_path, FakeClient()))
    gate.run.decision_revisions["R"] = 0
    msg = _call("get_rule_decision", {"assessment_rule_id": "R", "sensitive": "private"}, "t")
    msg.usage_metadata = {"input_tokens": 10, "output_tokens": 2, "total_tokens": 12,
                          "input_token_details": {"cache_read": 6}}
    gate.after_model({"messages": [msg]}, None)
    step = next(data for event, data in events if event == "ASSESSMENT_ROOT_STEP")
    assert step["cached_input"] == 6 and step["input_tokens"] == 10 and step["rule_ids"] == ["R"]
    assert "private" not in str(step)


def test_risk_polls_do_not_escape_through_changing_empty_searches(tmp_path):
    run = _run(tmp_path, FakeClient())
    run.risk_start = {"riskPhase": {"state": "STARTED", "token": "active", "expectedFindingRuleIds": []}}
    gate = AssessmentCompletionMiddleware(run)
    with pytest.raises(RuntimeError, match="REPEATED_NO_PROGRESS_LOOP"):
        for step in range(30):
            msg = _call("search_legal_source", {"query": str(step)}, str(step))
            empty = ToolMessage(content='{"ok":true,"matches":[]}', name="search_legal_source", tool_call_id=str(step))
            gate.after_model({"messages": [empty, msg]}, None)


def test_missing_bound_coverage_shows_candidates_without_claiming_them(tmp_path):
    from test_assessment_root_completion import WorkflowClient, decision
    from assessment_root.tools import build_root_tools
    client = WorkflowClient()
    run = _run(tmp_path, client)
    tools = {t.name: t for t in build_root_tools(run, require_authoritative_context=True)}
    json.loads(tools["cite_repository_source"].invoke({"path": "src/retention.py", "start_line": 1, "end_line": 1}))
    args = decision("ER-1")
    args["references"] = args["references"][:1]
    args["criteria"][0]["references"] = args["references"]
    result = json.loads(tools["submit_rule_decision"].invoke(args))
    assert result["code"] == "SUFFICIENCY_COUNTEREVIDENCE"
    assert result["candidateReceiptIds"] == [client.evidence[0]["evidenceId"]]
    assert not client.decisions


def test_catalog_projection_preserves_active_rule_and_checkpoint(tmp_path):
    from pathlib import Path
    catalog = Path(__file__).resolve().parents[2] / "output/assessment-rules/v2"
    rules = [rule for path in sorted(catalog.glob("*.import.json"))
             for item in json.loads(path.read_text())["items"] for rule in item["assessmentRules"]]
    assert len(rules) > 1
    run = _run(tmp_path, FakeClient())
    gate = AssessmentCompletionMiddleware(run)
    messages = []
    for index, rule in enumerate(rules):
        rid = rule["assessmentRuleId"]
        if index < len(rules) - 1:
            run.decision_revisions[rid] = 1
            run.resolved_ids[rid] = str(index)
        messages.append(ToolMessage(content=json.dumps({"ok": True, "assessmentRule": rule}, ensure_ascii=False),
                                    tool_call_id=str(index), name="get_assessment_rule"))
    req = SimpleNamespace(messages=[*messages, AIMessage(content="review pending")],
                          override=lambda **kwargs: SimpleNamespace(**kwargs))
    view = gate._submission_request(req).messages[:-1]
    before = sum(len(m.content.encode()) for m in messages)
    after = sum(len(m.content.encode()) for m in view)
    print(f"catalog={len(rules)} rule_packet_bytes={before} projected_bytes={after}")
    assert after < before and view[-1].content == messages[-1].content
    assert [m.tool_call_id for m in view] == [m.tool_call_id for m in messages]
    assert all(json.loads(m.content)["assessmentRule"] == r for m, r in zip(messages, rules, strict=True))


def test_two_rule_native_risk_canary(tmp_path):
    from deepagents.backends import FilesystemBackend
    from langgraph.checkpoint.memory import InMemorySaver
    from assessment_root.runner import run_assessment_root
    from test_assessment_root_agent import ASSESSMENT, RootScriptedModel
    from test_assessment_root_completion import WorkflowClient, decision

    class RiskClient(WorkflowClient):
        def request_finalization(self, body=None):
            if body is None:
                self.calls.append(("start", None))
                return {"riskPhase": {"state": "STARTED", "token": "sha256:" + "f" * 64,
                                      "expectedFindingRuleIds": []},
                        "blockers": [{"code": "RISK_ASSESSMENT_REQUIRED"}]}
            assert body["riskAssessment"]["token"] == "sha256:" + "f" * 64
            return super().request_finalization()

    (tmp_path / "source.py").write_text("retain = True\n")
    client = RiskClient()
    predicate = {"finding": "UNKNOWN", "rationale": "No supporting evidence."}
    proposal = {"findings": [], "statutory": {"is_ai_system": predicate, "catalogue_rows": [],
                "medium_risk_condition": predicate, "medium_risk_exclusion": predicate}}
    model = RootScriptedModel(responses=[
        _call("get_assessment_context", {}, "context"),
        _call("cite_repository_source", {"path": "source.py", "start_line": 1, "end_line": 1}, "cite"),
        _call("submit_rule_decision", decision("ER-1"), "first"),
        _call("submit_rule_decision", decision("ER-1"), "replay"),
        _call("submit_rule_decision", decision("ER-2"), "second"),
        _call("request_finalization", {}, "start"),
        _call("request_finalization", {}, "poll"),
        _call("request_finalization", {"risk_assessment": proposal}, "submit"),
        _call("submit_final_report", {"summary": "Verified report.", "findings": [
            {"assessment_rule_id": rule, "summary": "Verified rule."} for rule in ("ER-1", "ER-2")]}, "report"),
        AIMessage(content="Complete."),
    ])
    result = run_assessment_root(client, ASSESSMENT,
        backend_factory=lambda *_: (FilesystemBackend(root_dir=tmp_path, virtual_mode=True), None),
        model=model, checkpointer=InMemorySaver(), governance=())
    assert result["state"] == "SUCCEEDED" and client.lifecycle == "COMPLETE"
    assert [name for name, _ in client.calls if name in {"decision", "start", "finalization", "final_report"}] == [
        "decision", "decision", "start", "finalization", "final_report"]


def test_risk_continuation_does_not_reopen_rule_decisions(tmp_path):
    run = _run(tmp_path, FakeClient())
    run.risk_start = {"riskPhase": {"state": "STARTED", "token": "private", "expectedFindingRuleIds": ["ER-1"]}}
    gate = AssessmentCompletionMiddleware(run)
    for _ in range(3):
        update = gate.after_model({"messages": [AIMessage(content="done")]}, None)
        hint = update["messages"][-1].content
        assert "risk_assessment" in hint and "ER-1" in hint
        assert "private" not in hint and "DECISION_RECOVERY_GUIDANCE" not in hint
