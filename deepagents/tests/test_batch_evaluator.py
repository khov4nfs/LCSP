"""Unit tests for P1 batch NOT_APPLICABLE verification, P2 parallel shard evaluation, and Intake scope triage."""

from __future__ import annotations

import json
from pathlib import Path

from assessment_root.batch_evaluator import (
    run_parallel_rule_group_evaluation,
    save_parallel_eval_checkpoint,
    verify_excluded_rules_batch,
)
from assessment_root.rule_selector import GroupGateResult, build_intake_scope_questions


def test_build_intake_scope_questions_prioritizes_highest_leverage_unknown_buckets():
    unknown_rules = [
        {"assessmentRuleId": "r1", "concept": "Bảo vệ dữ liệu trẻ em", "applicabilityGuidance": "người chưa thành niên"},
        {"assessmentRuleId": "r2", "concept": "Dữ liệu trẻ em trên mạng", "applicabilityGuidance": "trẻ em"},
        {"assessmentRuleId": "r3", "concept": "Hệ thống AI rủi ro cao", "applicabilityGuidance": "phân loại rủi ro"},
        {"assessmentRuleId": "r4", "concept": "Chấm điểm tín dụng ngân hàng", "applicabilityGuidance": "tài chính"},
    ]
    gate = GroupGateResult(
        kept_rules=tuple(unknown_rules),
        excluded_rules=(),
        decisions={r["assessmentRuleId"]: "UNKNOWN" for r in unknown_rules},
        groups_processed=1,
        failed_groups=(),
    )
    questions = build_intake_scope_questions(gate, max_questions=3)
    assert len(questions) == 3
    assert questions[0]["bucketId"] == "CHILDREN_AND_VULNERABLE"
    assert questions[0]["matchedUnknownRuleCount"] == 2


def test_verify_excluded_rules_batch_escalates_unconfirmed_and_empty_rationale():
    excluded = [
        {"assessmentRuleId": "r-ok", "concept": "Hospital diagnosis", "legalRequirementIds": ["lr-1"]},
        {"assessmentRuleId": "r-no-reason", "concept": "Bank credit scoring", "legalRequirementIds": ["lr-2"]},
        {"assessmentRuleId": "r-doubt", "concept": "Children privacy", "legalRequirementIds": ["lr-3"]},
    ]

    def fake_verifier(rules, ctx):
        return {
            "r-ok": {"confirmed": True, "rationale": "Hệ thống là chatbot FAQ CNTT, không phục vụ y tế."},
            "r-no-reason": {"confirmed": True, "rationale": ""},
            "r-doubt": {"confirmed": False, "rationale": "Chưa có age gate."},
        }

    confirmed, escalated, failed = verify_excluded_rules_batch(
        excluded_rules=excluded,
        context_summary="IT FAQ chatbot",
        verifier=fake_verifier,
        max_workers=1,
    )
    assert failed == ()
    assert [c.assessment_rule_id for c in confirmed] == ["r-ok"]
    assert confirmed[0].legal_context_ids == ("lr-1",)
    assert set(escalated) == {"r-no-reason", "r-doubt"}


def test_parallel_rule_group_evaluation_reinjects_p1_escalations_and_saves_checkpoint(tmp_path: Path):
    candidates = [
        {"assessmentRuleId": "grpA:r1", "concept": "AI interaction notice"},
        {"assessmentRuleId": "grpA:r2", "concept": "Ambiguous high-risk rule"},
    ]
    excluded = [
        {"assessmentRuleId": "grpB:r3", "concept": "Healthcare clinical AI", "legalRequirementIds": ["lr-3"]},
        {"assessmentRuleId": "grpB:r4", "concept": "Uncertain exclusion", "legalRequirementIds": ["lr-4"]},
    ]

    def fake_verifier(rules, ctx):
        return {
            "grpB:r3": {"confirmed": True, "rationale": "Không thuộc lĩnh vực y tế."},
            "grpB:r4": {"confirmed": False, "rationale": "Cần kiểm tra thêm."},
        }

    def fake_shard_eval(shard_name, rules, ctx):
        out = {}
        for r in rules:
            rid = r["assessmentRuleId"]
            if rid == "grpA:r1":
                out[rid] = {
                    "applicability": "APPLICABLE",
                    "compliance": "COMPLIANT",
                    "rationale": "Có banner thông báo AI.",
                    "escalate_to_opus": False,
                    "missing_fact_topic": None,
                }
            elif rid == "grpA:r2":
                out[rid] = {
                    "applicability": "APPLICABLE",
                    "compliance": "INSUFFICIENT_EVIDENCE",
                    "rationale": "Cần Opus đối chiếu thêm.",
                    "escalate_to_opus": True,
                    "missing_fact_topic": "risk_classification",
                }
            else:
                out[rid] = {
                    "applicability": "NOT_APPLICABLE",
                    "compliance": None,
                    "rationale": "Không áp dụng sau khi kiểm tra lại.",
                    "escalate_to_opus": False,
                    "missing_fact_topic": None,
                }
        return out

    summary = run_parallel_rule_group_evaluation(
        candidate_rules=candidates,
        excluded_rules=excluded,
        context_summary="T31 IT FAQ Chatbot",
        exclude_verifier=fake_verifier,
        shard_evaluator=fake_shard_eval,
        max_workers=2,
        max_rules_per_shard=2,
    )
    assert [c.assessment_rule_id for c in summary.confirmed_not_applicable] == ["grpB:r3"]
    assert summary.escalated_from_exclude == ("grpB:r4",)
    # grpB:r4 must have been re-injected into candidate evaluation alongside grpA:r1 & grpA:r2
    assert {i.assessment_rule_id for i in summary.evaluated_items} == {"grpA:r1", "grpA:r2", "grpB:r4"}
    assert summary.escalated_to_opus == ("grpA:r2",)
    assert summary.failed_shards == ()

    ckpt = save_parallel_eval_checkpoint(tmp_path / "p2.json", summary, metadata={"assessmentId": "t31"})
    loaded = json.loads(ckpt.read_text(encoding="utf-8"))
    assert loaded["schemaVersion"] == "LCSP_STAGE2_PARALLEL_EVAL_V1"
    assert loaded["summary"]["confirmedNotApplicableCount"] == 1
    assert loaded["summary"]["escalatedToOpusCount"] == 1


def test_commit_confirmed_not_applicable_decisions_uses_governed_api_and_skips_without_facts():
    from types import SimpleNamespace
    from assessment_root.batch_evaluator import (
        ExcludedRuleVerification,
        commit_confirmed_not_applicable_decisions,
    )

    items = [
        ExcludedRuleVerification("r-1", True, "Not healthcare.", ("lr-1",)),
        ExcludedRuleVerification("r-2", True, "Missing version.", ("lr-2",)),
    ]
    posted: list[dict] = []

    class FakeClient:
        def post_decision(self, body: dict) -> dict:
            posted.append(body)
            return {"decisionRevision": 1}

    run = SimpleNamespace(
        pins={"ruleSetVersionId": "rs-1", "repositorySnapshotId": "snap-1", "repositoryCommit": "abc"},
        case_revision=3,
        decision_revisions={},
    )
    # Without CONFIRMED_FACT IDs, fail-safe skips every submission.
    acc0, fail0 = commit_confirmed_not_applicable_decisions(
        client=FakeClient(), run=run, confirmed_items=items, rule_versions={"r-1": "1"}, confirmed_fact_ids=[]
    )
    assert acc0 == [] and fail0 == [] and posted == []

    # With confirmed fact IDs, submits r-1 through POST /decisions and records r-2 missing version safely.
    acc, fail = commit_confirmed_not_applicable_decisions(
        client=FakeClient(), run=run, confirmed_items=items, rule_versions={"r-1": "1"}, confirmed_fact_ids=["fact-1"]
    )
    assert acc == ["r-1"]
    assert fail[0][0] == "r-2"
    assert posted[0]["decision"]["applicability"] == "NOT_APPLICABLE"
    assert posted[0]["idempotencyKey"].startswith("decision:")
    assert posted[0]["decision"]["references"] == [
        {"type": "CONFIRMED_FACT", "factId": "fact-1", "caseRevision": 3}
    ]
    assert run.decision_revisions["r-1"] == 1
