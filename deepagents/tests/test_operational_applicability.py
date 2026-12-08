"""Native tool/checkpoint regressions for the six captured false-positive packets.

Provider-free scripted responses verify the mechanism, not live-model legal judgment.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command

from assessment_root.agent import create_assessment_root_agent
from test_assessment_root_agent import (
    FakeClient, RootScriptedModel, THREAD, PINS, _call, _run, _tools,
)

FIXTURE = json.loads((Path(__file__).parents[2] / "tests/fixtures/assessment-root/operational-applicability.json").read_text())
CASES = FIXTURE["historicalCases"]
HUMAN = "12345678-1234-4234-8234-123456789abc"


def test_live_probe_trace_exports_rejection_codes_without_private_tool_content(tmp_path):
    from langchain_core.messages import ToolMessage
    from vertical.operational_applicability_probe import ProbeTrace

    path = tmp_path / "tool-outcomes.jsonl"
    trace = ProbeTrace(path)
    trace.on_tool_start({"name":"submit_rule_decision"}, "private model input", run_id="one")
    trace.on_tool_end(ToolMessage(content=json.dumps({"ok":False,"code":"REJECTED",
                      "failures":["CASE_REVISION_STALE"],"private":"do not export"}), tool_call_id="call"), run_id="one")
    row = json.loads(path.read_text())
    assert row["tool"] == "submit_rule_decision" and row["code"] == "REJECTED"
    assert row["failures"] == ["CASE_REVISION_STALE"]
    assert set(row) == {"at", "tool", "ok", "code", "failures"}
    assert "private model input" not in path.read_text() and "do not export" not in path.read_text()


class OperativeClient(FakeClient):
    def __init__(self, row):
        super().__init__()
        self.row = row
        self.statement = FIXTURE["benchmarkContext"]
        self.case_revision = 7
        self.human_result = None
        self.rule_set_override = {
            "ruleSetVersionId": PINS["ruleSetVersionId"],
            "legalRequirements": [{k: row[k] for k in ["legalRequirementId", "operativePropositions", "applicabilityConditions", "qualifiers", "exceptions"]}],
            "assessmentRules": [{
                "assessmentRuleId": row["assessmentRuleId"], "assessmentRuleVersion": "v1",
                "legalRequirementIds": [row["legalRequirementId"]], "criteria": row["criteria"],
            }], "contextRelations": [],
        }

    def context(self):
        out = super().context()
        out["coverage"][0].update(assessmentRuleId=self.row["assessmentRuleId"])
        # Seed complete SEARCH_COVERAGE so negative NOT_MET safeguard claims cite bounded search coverage alongside HUMAN_PROVIDED facts.
        out["evidence"] = [
            {
                "evidenceId": "66666666-6666-4666-8666-666666666666",
                "type": "SEARCH_COVERAGE",
                "state": "ACCEPTED",
                "repositoryCommit": PINS["repositoryCommit"],
                "payload": {
                    "queries": [{"tool": "glob", "pattern": "**/*", "scope": ".", "result_count": 0, "truncated": False}],
                    "inspectedPaths": ["README.md"],
                    "knownGaps": [],
                },
            }
        ]
        out["facts"] = [{"factId": HUMAN, "caseRevision": self.case_revision, "kind": "FACT", "state": "ACCEPTED",
                         "authority": "HUMAN_PROVIDED", "statement": self.statement, "evidenceIds": []}]
        return out

    def post_human_request(self, body):
        if self.human_result is not None:
            return self.human_result
        result = super().post_human_request(body)
        self.human_result = result
        self.open_requests = [result["requestId"]]
        return result


def _complete_rule_field(tools, overview, rule_id, field):
    """Read a complete legal field through the same bounded replies available to the model."""
    assert overview["ok"] is True
    if not overview.get("detailRequired"):
        return overview[field]
    token = overview["detailToken"]

    def read(pointer):
        offset, parts, observed_kind = 0, [], None
        while True:
            raw = tools["get_assessment_rule_detail"].invoke({
                "assessment_rule_id": rule_id, "detail_token": token,
                "pointer": pointer, "offset": offset,
            })
            assert len(raw.encode("utf-8")) <= 4096
            reply = json.loads(raw)
            assert reply["ok"] is True
            assert reply["assessmentRuleId"] == rule_id
            assert reply["detailToken"] == token
            view = reply["detail"]
            assert view["pointer"] == pointer
            kind = view["kind"]
            if kind == "VALUE":
                assert offset == 0
                return view["value"]
            observed_kind = observed_kind or kind
            assert kind == observed_kind and view["offset"] == offset
            if kind in {"TEXT_FRAGMENT", "JSON_FRAGMENT"}:
                assert view["offsetUnit"] == "UNICODE_CODE_POINTS"
                parts.append(view["text"])
                consumed = len(view["text"])
            else:
                assert kind in {"OBJECT_INDEX", "ARRAY_INDEX"}
                assert view["offsetUnit"] == "ENTRIES"
                parts.extend(
                    (entry["key"] if kind == "OBJECT_INDEX" else entry["index"], read(entry["pointer"]))
                    for entry in view["entries"]
                )
                consumed = len(view["entries"])
            next_offset = view["nextOffset"]
            if next_offset is None:
                if kind in {"TEXT_FRAGMENT", "JSON_FRAGMENT"}:
                    text = "".join(parts)
                    assert len(text) == view["totalCharacters"]
                    assert hashlib.sha256(text.encode("utf-8")).hexdigest() == view["sha256"]
                    return text if kind == "TEXT_FRAGMENT" else json.loads(text)
                assert len(parts) == view["totalEntries"]
                if kind == "OBJECT_INDEX":
                    assert len({key for key, _ in parts}) == len(parts)
                    return dict(parts)
                assert [index for index, _ in parts] == list(range(len(parts)))
                return [value for _, value in parts]
            assert consumed > 0 and next_offset == offset + consumed
            offset = next_offset

    return read("/" + field.replace("~", "~0").replace("/", "~1"))


@pytest.mark.parametrize("row", CASES, ids=lambda r: r["assessmentRuleId"])
def test_unconditional_duties_expose_real_operative_scope_and_allow_native_resolution(tmp_path, row):
    client = OperativeClient(row)
    run = _run(tmp_path, client)
    tools = _tools(run)
    output = json.loads(tools["get_assessment_rule"].invoke({"assessment_rule_id": row["assessmentRuleId"]}))
    elements = _complete_rule_field(tools, output, row["assessmentRuleId"], "applicabilityElements")
    scopes = [e for e in elements if e["kind"] == "OPERATIVE_SCOPE"]
    assert len(scopes) == len(row["operativePropositions"])
    for index, scope in enumerate(scopes):
        assert scope["index"] == index
        assert row["operativePropositions"][index]["actor"] in scope["text"]
        assert row["operativePropositions"][index]["action"] in scope["text"]
        assert scope["sourceRefs"] == row["operativePropositions"][index]["sourceRefs"]

    question = {"assessment_rule_id": row["assessmentRuleId"],
                "condition_ref": {"legal_requirement_id": row["legalRequirementId"], "kind": "OPERATIVE_SCOPE", "index": 0},
                "question": "Who determines the purposes and means of actual data processing, and where is the service actually operated?",
                "unresolved_fact": "Actual operator, activity and deployment scope", "decision_impact": ["Actor/activity scope cannot be inferred from capability"],
                "resolution_attempts": ["Inspected accepted benchmark facts; actual operator and deployment are unverified"]}
    reference = {"type": "CONFIRMED_FACT", "id": HUMAN}
    cov_reference = {"type": "ASSESSMENT_EVIDENCE", "id": "66666666-6666-4666-8666-666666666666"}
    decision = {"assessment_rule_id": row["assessmentRuleId"], "applicability": "APPLICABLE",
                "legal_context_ids": [row["legalRequirementId"]], "references": [reference, cov_reference],
                "rationale": "Synthetic positive control: explicit trustworthy operator/deployment facts establish scope.",
                "compliance": "NON_COMPLIANT", "criteria": [{"criterion_id": c["criterionId"], "outcome": "NOT_MET",
                "rationale": "Synthetic confirmed unmet criterion.", "references": [reference, cov_reference]} for c in row["criteria"]],
                "applicability_basis": [{"legal_requirement_id": row["legalRequirementId"], "kind": "OPERATIVE_SCOPE", "index": i,
                "finding": "ESTABLISHED", "rationale": "Confirmed operator determines processing purposes and means within the pinned legal scope.",
                "references": [reference]} for i in range(len(scopes))]}
    model = RootScriptedModel(responses=[
        _call("get_assessment_context", {}, "ctx"),
        _call("get_assessment_rule", {"assessment_rule_id": row["assessmentRuleId"]}, "rule"),
        _call("open_human_request", question, "human"),
        _call("get_assessment_context", {}, "restored-context"),
        _call("submit_rule_decision", decision, "positive-decision"),
        _call("request_finalization", {}, "finalize"),
        _call("submit_final_report", {"summary": "Synthetic contract control.", "findings": [{"assessment_rule_id": row["assessmentRuleId"], "summary": "Confirmed positive control scope."}]}, "report"),
    ])
    saver = InMemorySaver()
    graph = create_assessment_root_agent(run=run, model=model, governance=(), graph_tools=[], checkpointer=saver)
    config = {"configurable": {"thread_id": THREAD}}
    paused = graph.invoke({"messages": [{"role": "user", "content": "Investigate the pinned rule."}]}, config, durability="sync")
    assert paused["__interrupt__"]
    stopped = graph.get_state(config).config["configurable"]["checkpoint_id"]
    assert not any(name in ["decision", "final_report"] for name, _ in client.calls)
    assert "Bears on this condition" in [body for name, body in client.calls if name == "human"][0]["decisionImpact"][-1]
    # A trustworthy positive fixture supplies actual operation facts; no historical benchmark is modified.
    client.statement = "A confirmed Vietnamese operator decides purposes and means and directly processes real adult customer data in its live Vietnam service; the specified safeguard is absent."
    client.case_revision = 8
    client.open_requests = []
    graph.invoke(Command(resume={paused["__interrupt__"][0].id: {"resolved": True}}), config, durability="sync")
    accepted = [body["decision"] for name, body in client.calls if name == "decision"]
    assert len(accepted) == 1 and accepted[0]["caseRevision"] == 8
    assert all(b["finding"] == "ESTABLISHED" and b["references"][0]["factId"] == HUMAN for b in accepted[0]["applicabilityBasis"])
    assert client.lifecycle_state == "COMPLETE"
    assert any(s.config["configurable"]["checkpoint_id"] == stopped for s in graph.get_state_history(config))
