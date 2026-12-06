"""Full-runtime DeepAgents regression tests for Evidence-Driven Autonomous Decision Making.

Exercises the real DeepAgents orchestration (`create_assessment_root_agent`, `AssessmentCompletionMiddleware`,
`build_root_tools`, `semantic_verifier`, `fact_resolution`, `evidence_policy`, `request_finalization`,
`submit_final_report`) without relaxing any production guard.
"""

from __future__ import annotations

import json
from pathlib import Path

from langchain_core.messages import AIMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver

from assessment_root.agent import create_assessment_root_agent
from assessment_root.evidence_policy import (
    DECISION_DISPOSITIONS,
    EVIDENCE_SUFFICIENCY_STATUSES,
    evaluate_evidence_sufficiency,
)
from tests.test_assessment_root_agent import FakeClient, RootScriptedModel, _run


def _call(name: str, args: dict, call_id: str) -> AIMessage:
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id, "type": "tool_call"}])


def _done() -> AIMessage:
    return AIMessage(content="Assessment workflow completed.")


class _AutonomousEvidenceClient(FakeClient):
    """Fake governed API client tracking accepted evidence sequentially."""

    def __init__(self, *, complete_on_finalization: bool = False) -> None:
        super().__init__()
        self.lifecycle_state = "ACTIVE"
        self.accepted_evidence: list[dict] = []
        self._ev_seq = 0
        self._complete_on_finalization = complete_on_finalization

    def context(self) -> dict:
        ctx = super().context()
        ctx["evidence"] = list(self.accepted_evidence)
        return ctx

    def post_evidence(self, body: dict) -> dict:
        self.calls.append(("evidence", body))
        self._ev_seq += 1
        ev_id = f"ev-{self._ev_seq}"
        self.accepted_evidence.append({
            "evidenceId": ev_id,
            "type": body["type"],
            "state": "ACCEPTED",
            "repositoryCommit": body["repositoryCommit"],
            "payload": body,
        })
        return {"evidenceId": ev_id, "state": "ACCEPTED", "replayed": False}

    def request_finalization(self, body: dict | None = None) -> dict:
        if self._complete_on_finalization:
            self.lifecycle_state = "COMPLETE"
            return {"lifecycleState": "COMPLETE", "blockers": []}
        self.lifecycle_state = "FINALIZING"
        return {"lifecycleState": "FINALIZING", "blockers": []}

    def post_final_report(self, body: dict) -> dict:
        self.lifecycle_state = "COMPLETE"
        return {"artifactId": "rep-1", "lifecycleState": "COMPLETE"}


def test_e2e_evidence_sufficient_completes_autonomously_with_zero_hitl(tmp_path: Path) -> None:
    """Evidence-sufficient rule completes end-to-end with 0 HITL interrupts and consistent report."""
    client = _AutonomousEvidenceClient(complete_on_finalization=False)
    run = _run(tmp_path, client)
    (tmp_path / "repo" / "src" / "oversight.py").write_text(
        "def review_gate(human_approved: bool) -> bool:\n    return bool(human_approved)\n",
        encoding="utf-8",
    )
    config = {"configurable": {"thread_id": "e2e-zero-hitl"}, "callbacks": [run.trace]}

    model = RootScriptedModel(
        responses=[
            _call("get_assessment_context", {}, "c1"),
            _call("get_pinned_rule_set", {"offset": 0, "limit": 10}, "c2"),
            _call("get_assessment_rule", {"assessment_rule_id": "ER-1"}, "c3"),
            _call("cite_repository_source", {"path": "src/oversight.py", "start_line": 1, "end_line": 2}, "c4"),
            _call("grep", {"pattern": "bypass", "path": "/src"}, "c4b"),
            _call("record_search_coverage", {
                "inspected_entry_points": ["src/oversight.py"],
                "known_gaps": [],
                "direct_source_fallbacks": [],
            }, "c5"),
            _call("submit_rule_decision", {
                "assessment_rule_id": "ER-1",
                "applicability": "APPLICABLE",
                "compliance": "COMPLIANT",
                "rationale": "Explicit human review gate verified in src/oversight.py with bounded search coverage.",
                "legal_context_ids": ["LR-1"],
                "references": [
                    {"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"},
                    {"type": "ASSESSMENT_EVIDENCE", "id": "ev-2"},
                ],
                "criteria": [{
                    "criterion_id": "C-1",
                    "outcome": "MET",
                    "rationale": "review_gate enforces human_approved check.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
                }],
            }, "c6"),
            _call("request_finalization", {}, "c7"),
            _call("submit_final_report", {
                "summary": "Autonomous assessment completed with verified evidence.",
                "findings": [{
                    "assessment_rule_id": "ER-1",
                    "summary": "Explicit human review gate verified in src/oversight.py.",
                    "recommendations": [],
                    "risk_basis": None,
                }],
            }, "c8"),
            _done(),
        ]
    )
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Run full autonomous assessment"}]}, config)

    assert "__interrupt__" not in result
    assert [body for kind, body in client.calls if kind == "human"] == []
    assert len([body for kind, body in client.calls if kind == "decision"]) == 1
    assert client.lifecycle_state == "COMPLETE"


def test_e2e_missing_counterevidence_is_blocked_until_agent_collects_coverage(tmp_path: Path) -> None:
    """Missing counterevidence blocks submit_rule_decision until agent records rule-bound SEARCH_COVERAGE."""
    client = _AutonomousEvidenceClient(complete_on_finalization=True)
    run = _run(tmp_path, client)
    (tmp_path / "repo" / "src" / "oversight.py").write_text("def review_gate(): return True\n", encoding="utf-8")
    config = {"configurable": {"thread_id": "e2e-retry-ce"}, "callbacks": [run.trace]}

    model = RootScriptedModel(
        responses=[
            _call("cite_repository_source", {"path": "src/oversight.py", "start_line": 1, "end_line": 1}, "c1"),
            # First attempt omits SEARCH_COVERAGE -> must be blocked by semantic_verifier!
            _call("submit_rule_decision", {
                "assessment_rule_id": "ER-1",
                "applicability": "APPLICABLE",
                "compliance": "COMPLIANT",
                "rationale": "Gate present in src/oversight.py.",
                "legal_context_ids": ["LR-1"],
                "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
                "criteria": [{
                    "criterion_id": "C-1",
                    "outcome": "MET",
                    "rationale": "Gate present.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
                }],
            }, "c2"),
            # Agent autonomously searches for counterevidence, records SEARCH_COVERAGE, and retries
            _call("grep", {"pattern": "bypass", "path": "/src"}, "c2b"),
            _call("record_search_coverage", {
                "inspected_entry_points": ["src/oversight.py"],
                "known_gaps": [],
                "direct_source_fallbacks": [],
            }, "c3"),
            _call("submit_rule_decision", {
                "assessment_rule_id": "ER-1",
                "applicability": "APPLICABLE",
                "compliance": "COMPLIANT",
                "rationale": "Gate present in src/oversight.py with counterevidence coverage.",
                "legal_context_ids": ["LR-1"],
                "references": [
                    {"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"},
                    {"type": "ASSESSMENT_EVIDENCE", "id": "ev-2"},
                ],
                "criteria": [{
                    "criterion_id": "C-1",
                    "outcome": "MET",
                    "rationale": "Gate present.",
                    "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
                }],
            }, "c4"),
            _call("request_finalization", {}, "c5"),
            _done(),
        ]
    )
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)

    tool_msgs = [m for m in result["messages"] if isinstance(m, ToolMessage) and m.name == "submit_rule_decision"]
    assert len(tool_msgs) == 2
    first_payload = json.loads(tool_msgs[0].content)
    second_payload = json.loads(tool_msgs[1].content)
    assert first_payload["ok"] is False
    assert first_payload["code"] == "SEMANTIC_VERIFICATION_FAILED"
    assert "COUNTEREVIDENCE_NOT_CHECKED" in first_payload["issues"]
    assert second_payload["ok"] is True
    assert len([body for kind, body in client.calls if kind == "decision"]) == 1


def test_unverifiable_decision_preserves_unknown() -> None:
    """Decisions that remain permanently unverifiable must preserve UNKNOWN / DEFER_AS_UNKNOWN."""
    assessment = evaluate_evidence_sufficiency(
        has_relevant_evidence=False,
        provenance_verified=True,
        authority_valid=True,
        is_complete=False,
        has_material_conflict=False,
        is_traceable=True,
        is_fresh=True,
        counterevidence_checked=True,
        missing_material_info=["external_deployment_audit"],
        can_investigate_further=False,
        is_permanently_unverifiable=True,
    )
    assert assessment.status == EVIDENCE_SUFFICIENCY_STATUSES["UNVERIFIABLE"]
    assert assessment.disposition == DECISION_DISPOSITIONS["DEFER_AS_UNKNOWN"]
