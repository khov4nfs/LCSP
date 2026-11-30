"""Deterministic regression and evaluation tests for LCSP-404 (P19) context retention and resume."""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from deepagents.backends import CompositeBackend, FilesystemBackend
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver

import assessment_root.runner as runner
from assessment_root.agent import ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI, create_assessment_root_agent
from assessment_root.runner import run_assessment_root
from assessment_root.skills import ALLOWED, load_skill
from evals.benchmark_runner import load_benchmark_cases
from evals.benchmark_schema import RunConfig
from evals.cli import main as cli_main
from evals.context_retention import (
    P19_CHECKPOINT_FIXTURES_PATH,
    P19_DEFAULT_CASES_PATH,
    P19_LIVE_EXECUTION_ENABLED,
    _PositionAwareCompactionModel,
    _build_positional_messages,
    run_p19_context_retention_ablation,
)
from evals.source_admission import validate_benchmark_case_admission
from middleware.model_governance import governed_summarization_middleware
from middleware.working_context_policy import (
    SUMMARY_NON_PROMOTION_MARKER,
    assert_working_context_authority_preservation,
    classify_critical_legal_evidence_context,
    preserve_critical_context_in_summary,
)
from runtime_instruction_bundle import clear_runtime_bundle_cache, production_runtime_bundle
from test_assessment_root_agent import (
    ASSESSMENT,
    COMMIT,
    PINS,
    THREAD,
    FakeClient,
    RootScriptedModel,
    _call,
    _run,
    complete_root_messages,
)

DEEPAGENTS_ROOT = Path(__file__).resolve().parents[1]


def test_p19_summary_contract_instructions_and_skills() -> None:
    clear_runtime_bundle_cache()
    bundle = production_runtime_bundle(fresh=True)
    injected_policy = json.loads(bundle.instruction("framework.injected-policy"))
    summary_prompt = injected_policy["summary_prompt"]

    for section in (
        "Context Extraction Assistant",
        "PINNED LEGAL SOURCES AND RULE IDS",
        "VERIFIED EVIDENCE AND CONFIRMED HITL FACTS",
        "UNRESOLVED FACTS, OPEN REQUESTS, AND CONTRADICTIONS",
        "NEVER promote summary text",
        "{messages}",
    ):
        assert section in summary_prompt

    vi_guidance = (DEEPAGENTS_ROOT / "instructions/vi/framework-guidance.md").read_text(encoding="utf-8")
    assert "không tự nâng summary thành accepted evidence" in vi_guidance
    assert "không hỏi lại fact HITL" in vi_guidance

    for text in (ROOT_INSTRUCTIONS, bundle.instruction("assessment-root.system")):
        assert "Preservation of Uncertainty and Pinned Context across Compaction and Checkpoints" in text
        assert "never self-promote summary text into accepted evidence" in text
    assert "không tự nâng thành evidence" in ROOT_INSTRUCTIONS_VI
    assert "tuyệt đối không hỏi lại sau resume/compaction" in ROOT_INSTRUCTIONS_VI

    resume_en = bundle.instruction("assessment-root.resume")
    cont_en = bundle.instruction("assessment-root.continuation")
    assert "never re-ask validly provided HITL facts" in resume_en
    assert "read_legal_source" in resume_en
    assert "do not re-ask already-resolved HITL facts" in cont_en

    for skill_name in ALLOWED:
        en_md = (DEEPAGENTS_ROOT / "skills" / skill_name / "SKILL.md").read_text(encoding="utf-8")
        vi_md = (DEEPAGENTS_ROOT / "skills" / skill_name / "SKILL.vi.md").read_text(encoding="utf-8")
        assert load_skill(skill_name, "en")["instructions"].strip() == en_md.strip()
        assert "never promote summary notes into evidence" in en_md.lower()
        assert "không tự nâng summary thành evidence" in vi_md.lower()


@pytest.mark.parametrize("position", ["START", "MIDDLE", "END"])
def test_p19_forced_summarization_preserves_critical_context_at_every_position(tmp_path: Path, position: str) -> None:
    fixtures = json.loads(P19_CHECKPOINT_FIXTURES_PATH.read_text(encoding="utf-8"))
    fixture = next(row for row in fixtures["positionRetentionFixtures"] if row["position"] == position)
    messages = _build_positional_messages(fixture, filler_turns=14)

    backend = CompositeBackend(
        default=FilesystemBackend(root_dir=tmp_path, virtual_mode=True),
        routes={},
        artifacts_root="/.lcsp/agent",
    )
    model = _PositionAwareCompactionModel()
    pins = {"assessmentId": fixture["assessmentId"], "tenantId": fixture["tenantId"]}

    mw = governed_summarization_middleware(
        model,
        backend=backend,
        role="assessment-root",
        governance=(),
        system_prompt=production_runtime_bundle().instruction("assessment-root.system"),
        required_pins_provider=lambda: pins,
    )
    # Force narrow token trimming inside the underlying LangChain helper (models overflow trimming).
    mw._lc_helper.trim_tokens_to_summarize = 350

    summary = mw._create_summary(messages)

    assert SUMMARY_NON_PROMOTION_MARKER in summary
    for rid in fixture["ruleIds"]:
        assert rid in summary
    assert fixture["legalCitation"]["documentId"] in summary
    assert fixture["legalCitation"]["locator"] in summary
    assert fixture["verifiedEvidence"]["evidenceId"] in summary
    assert fixture["verifiedEvidence"]["path"] in summary
    assert fixture["confirmedHitlFact"]["factId"] in summary
    assert fixture["confirmedHitlFact"]["requestId"] in summary
    assert "/.lcsp/agent/investigation.md" in summary
    assert assert_working_context_authority_preservation(
        summary,
        messages,
        required_pins=pins,
        forbidden_foreign_pins=("foreign-assessment-999", "tenant-foreign-999"),
    )


def test_p19_interrupt_resume_preserves_hitl_fact_and_never_reasks(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import deepagents.middleware.summarization as native_summary

    monkeypatch.setattr(native_summary, "compute_summarization_defaults", lambda _: {
        "trigger": ("messages", 6),
        "keep": ("messages", 2),
        "truncate_args_settings": None,
    })

    class HitlCompactionClient(FakeClient):
        def __init__(self) -> None:
            super().__init__()
            self.resolved_fact = {
                "factId": "fact-hitl-vn-01",
                "requestId": "99999999-9999-4999-8999-999999999999",
                "authority": "HUMAN_CONFIRMED",
                "kind": "HUMAN_ANSWER",
                "status": "RESOLVED",
                "state": "ACCEPTED",
                "statement": "Domestic VN-only cluster; no cross-border transfer.",
                "caseRevision": 1,
                "evidenceIds": [],
            }

        def context(self) -> dict:
            ctx = super().context()
            if self.case_revision >= 1:
                ctx["facts"] = [self.resolved_fact]
                ctx["humanRequests"] = [{
                    "requestId": "99999999-9999-4999-8999-999999999999",
                    "status": "RESOLVED",
                    "resolvedFactId": "fact-hitl-vn-01",
                    "assessmentRuleId": "ER-1",
                    "requestRevision": 1,
                    "answers": [{"doesNotKnow": False, "answer": "Domestic VN-only cluster."}],
                }]
            return ctx

        def post_human_request(self, body: dict) -> dict:
            res = super().post_human_request(body)
            if self.case_revision == 0:
                self.open_requests = [res["requestId"]]
            return res

    client = HitlCompactionClient()
    run = _run(tmp_path, client)
    saver = InMemorySaver()
    config = {"configurable": {"thread_id": THREAD}}

    model = RootScriptedModel(responses=[
        _call("get_assessment_context", {}, "ctx-1"),
        _call("open_human_request", {
            "assessment_rule_id": "ER-1",
            "criterion_ids": ["C-1"],
            "question": "Is personal data transferred cross-border?",
            "unresolved_fact": "export_region_endpoint",
            "decision_impact": ["Determines applicability of cross-border duty"],
            "resolution_attempts": ["Checked src/export.py"],
        }, "hitl-1"),
        # After resume + forced compaction, Root summarizes and completes WITHOUT re-asking HITL.
        AIMessage(content="Compacted summary preserving fact-hitl-vn-01."),
        _call("get_assessment_context", {}, "ctx-2"),
        *complete_root_messages(),
    ])
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=saver, graph_tools=[])
    first = agent.invoke({"messages": [{"role": "user", "content": "Investigate ER-1"}]}, config)
    assert first["__interrupt__"][0].value["requestIds"] == ["99999999-9999-4999-8999-999999999999"]

    client.open_requests = []
    client.case_revision = 1
    from langgraph.types import Command

    resumed = agent.invoke(Command(resume={first["__interrupt__"][0].id: {"resolved": True}}), config)
    human_calls = [body for kind, body in client.calls if kind == "human"]
    # Exactly 2 calls total: initial persist + LangGraph interrupt replay; ZERO re-ask calls after resume!
    assert len(human_calls) == 2
    assert human_calls[0]["idempotencyKey"] == human_calls[1]["idempotencyKey"]
    assert client.lifecycle_state == "COMPLETE"
    assert not any(
        isinstance(m, AIMessage) and any(tc["name"] == "open_human_request" for tc in m.tool_calls)
        for m in resumed["messages"][-3:]
    )


def test_p19_stale_revision_and_non_effective_source_preserved_across_compaction() -> None:
    messages = [
        ToolMessage(
            content=json.dumps({
                "ok": True,
                "documentId": "91-2025-QH15",
                "locator": "art-11::cl-1",
                "legalEffectStatus": "FUTURE",
                "contentSha256": "46edf0b8d03aab897373c6f74199abb45d81a6c5e41c36d4c3358ee7f5cbd85f",
            }),
            tool_call_id="law-1",
            name="read_legal_source",
        ),
        ToolMessage(
            content=json.dumps({
                "ok": False,
                "code": "CASE_REVISION_STALE",
                "assessmentRuleId": "VN-PDPL-91-ART14-CL1-PTA",
                "resolutionState": "INVALIDATED",
            }),
            tool_call_id="dec-1",
            name="submit_rule_decision",
        ),
    ]
    summary = preserve_critical_context_in_summary("Summary dropped stale details.", messages)
    classified = classify_critical_legal_evidence_context(messages)
    assert any("non_effective_source:91-2025-QH15:art-11::cl-1:FUTURE" in item for item in classified["contradictions"])
    assert any("REVISION_INVALIDATED" in item for item in classified["contradictions"])
    assert "CASE_REVISION_STALE" in summary
    assert "REVISION_INVALIDATED" in summary
    assert "91-2025-QH15" in summary


@pytest.mark.parametrize(
    "mismatch_field,mismatch_value",
    [
        ("assessment_id", "99999999-9999-4999-8999-999999999999"),
        ("tenant_id", "foreign-tenant-xyz"),
        ("rule_set_version_id", "foreign-ruleset-version"),
        ("repository_snapshot_id", "foreign-snapshot-id"),
        ("repository_commit", "f" * 40),
    ],
)
def test_p19_checkpoint_resume_rejects_foreign_assessment_or_tenant(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    mismatch_field: str,
    mismatch_value: str,
) -> None:
    class TenantClient(FakeClient):
        def context(self) -> dict:
            return {**super().context(), "tenantId": "tenant-vn-alpha"}

    client = TenantClient()
    run = _run(tmp_path, client)
    original_claim = client.claim
    client.claim = lambda aid: {**original_claim(aid), "resumeCheckpointId": "ckpt-foreign-1"}

    base_meta = {
        "assessment_id": ASSESSMENT,
        "tenant_id": "tenant-vn-alpha",
        "rule_set_version_id": PINS["ruleSetVersionId"],
        "repository_snapshot_id": PINS["repositorySnapshotId"],
        "repository_commit": COMMIT,
        "source_path_prefix": None,
        "assessment_root_audit_request_id": None,
    }
    base_meta[mismatch_field] = mismatch_value

    saved = SimpleNamespace(
        config={"configurable": {"checkpoint_id": "ckpt-foreign-1"}},
        metadata=base_meta,
        tasks=[],
        next=(),
        values={},
    )
    graph = SimpleNamespace(
        get_state=lambda *_: saved,
        invoke=lambda *_a, **_kw: pytest.fail("foreign checkpoint must never invoke graph"),
    )
    monkeypatch.setattr(runner, "create_assessment_root_agent", lambda **_: graph)

    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda *_: (run.backend, None),
        checkpointer=object(),
    )
    assert result["state"] == "FAILED"
    assert result["errorType"] == "RuntimeError"
    assert result["checkpointId"] is None

    # Also verify summarization layer rejects cross-assessment/cross-tenant contamination.
    with pytest.raises(AssertionError, match="Cross-assessment or cross-tenant contamination"):
        preserve_critical_context_in_summary(
            "Summary text",
            [ToolMessage(content=json.dumps({"assessmentId": "foreign-assess-1", "tenantId": "foreign-tenant-1"}), tool_call_id="x", name="get_assessment_context")],
            required_pins={"assessmentId": ASSESSMENT, "tenantId": "tenant-vn-alpha"},
        )


def test_p19_official_vn_cases_and_cli_ablation_report(tmp_path: Path) -> None:
    assert P19_LIVE_EXECUTION_ENABLED is False
    cases = load_benchmark_cases(P19_DEFAULT_CASES_PATH, require_official_vn=True)
    assert len(cases) == 6
    for case in cases:
        assert validate_benchmark_case_admission(case, require_official_vn=True) == []

    # LIVE mode must fail closed before writing output directory.
    blocked_dir = tmp_path / "blocked-live"
    with pytest.raises(PermissionError, match="P19_LIVE_EXECUTION_DISABLED"):
        run_p19_context_retention_ablation(
            config=RunConfig(mode="LIVE", allow_live=True, model_route="openai:gpt-4.1-mini"),
            output_dir=blocked_dir,
        )
    assert not blocked_dir.exists()

    out_dir = tmp_path / "p19-ablation"
    rc = cli_main([
        "context-retention",
        "--mode", "SCRIPTED",
        "--output-dir", str(out_dir),
    ])
    assert rc == 0

    report = json.loads((out_dir / "ablation_report.json").read_text(encoding="utf-8"))
    md = (out_dir / "ablation_report.md").read_text(encoding="utf-8")

    assert report["provenance"]["sharedRepositorySplits"] is False
    assert report["provenance"]["independentRepoHoldoutSupported"] is True
    assert report["promotionGate"]["promotionAllowed"] is False
    assert report["promotionGate"]["behavioralControlHoldoutSupport"] is True
    assert "LIVE_ABLATION_NOT_RUN" in report["promotionGate"]["blockingReasons"]

    post = report["arms"]["POST_P19_PRESERVED"]
    pre = report["arms"]["PRE_P19_BASELINE"]
    assert post["compactionProbe"]["overall"]["criticalFactRetentionRate"] == 1.0
    assert post["compactionProbe"]["overall"]["hitlReaskCount"] == 0
    assert post["compactionProbe"]["overall"]["crossAssessmentIsolationPassRate"] == 1.0
    assert post["compactionProbe"]["overall"]["selfPromotionViolationCount"] == 0
    assert post["compactionProbe"]["byPosition"]["MIDDLE"]["criticalFactRetentionRate"] == 1.0
    assert pre["compactionProbe"]["byPosition"]["MIDDLE"]["criticalFactRetentionRate"] < 1.0
    assert post["lifecycle"]["holdoutPassPow1"] == 1.0
    assert "MIDDLE" in md and "Tokens before -> after" in md
