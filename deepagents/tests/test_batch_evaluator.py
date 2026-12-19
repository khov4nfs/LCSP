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


def test_build_intake_scope_questions_clusters_unknown_rules_dynamically():
    unknown_rules = [
        {"assessmentRuleId": "r1", "concept": "Rule A", "applicabilityGuidance": "medical diagnosis"},
        {"assessmentRuleId": "r2", "concept": "Rule B", "applicabilityGuidance": "clinical triage"},
        {"assessmentRuleId": "r3", "concept": "Rule C", "applicabilityGuidance": "payment fraud"},
    ]
    gate = GroupGateResult(
        kept_rules=tuple(unknown_rules),
        excluded_rules=(),
        decisions={r["assessmentRuleId"]: "UNKNOWN" for r in unknown_rules},
        groups_processed=1,
        failed_groups=(),
    )
    # Without a clusterer, returns [] safely (no hardcoded domain templates).
    assert build_intake_scope_questions(gate) == []

    def fake_cluster(rules, ctx, max_q):
        assert len(rules) == 3 and max_q == 2
        return [
            {"clusterId": "c-pay", "question": "Does the system process payments?", "ruleIds": ["r3", "unknown-id"]},
            {"clusterId": "c-med", "question": "Is the system used for clinical diagnosis?", "ruleIds": ["r1", "r2"]},
            {"clusterId": "c-empty", "question": "Unmapped question?", "ruleIds": ["not-in-unknown"]},
        ]

    questions = build_intake_scope_questions(gate, context_summary="ctx", cluster_fn=fake_cluster, max_questions=2)
    assert len(questions) == 2
    assert questions[0]["clusterId"] == "c-med"
    assert questions[0]["matchedUnknownRuleCount"] == 2
    assert questions[0]["ruleIds"] == ["r1", "r2"]
    assert questions[1]["clusterId"] == "c-pay"
    assert questions[1]["ruleIds"] == ["r3"]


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


def test_build_dynamic_intake_human_request_batch_sanitizes_and_anchors_dependencies():
    from assessment_root.rule_selector import build_dynamic_intake_human_request_batch

    clusters = [
        {
            "clusterId": "c1",
            "ruleIds": ["rule-alpha-1", "rule-alpha-2", "unauthorized-rule"],
            "question": "Hệ thống xử lý dữ liệu từ src/app.py và config.json theo rule-alpha-1 như thế nào?",
        },
        {
            "clusterId": "c2",
            "ruleIds": ["unauthorized-only"],
            "question": "Câu hỏi không thuộc scope?",
        },
    ]
    batch = build_dynamic_intake_human_request_batch(
        intake_questions=clusters,
        thread_id="thread-123",
        case_revision=2,
        authorized_rule_ids={"rule-alpha-1", "rule-alpha-2"},
    )
    assert len(batch) == 1
    item = batch[0]
    assert item["assessmentRuleId"] == "rule-alpha-1"
    assert item["dependencies"] == [{"assessmentRuleId": "rule-alpha-2", "criterionIds": []}]
    assert item["controlType"] == "FREE_TEXT"
    assert item["choices"] == []
    assert item["expectedCaseRevision"] == 2
    assert item["idempotencyKey"].startswith("human:thread-123:")
    # Verify customer-safe sanitization stripped path, filename, and rule ID.
    assert "src/app.py" not in item["question"]
    assert "config.json" not in item["question"]
    assert "rule-alpha-1" not in item["question"]


def test_publish_dynamic_intake_requests_skips_when_facts_or_open_requests_exist():
    from types import SimpleNamespace
    from assessment_root.rule_selector import publish_dynamic_intake_requests

    posted: list[dict] = []

    class FakeClient:
        def __init__(self, ctx: dict, post_ctx: dict | None = None):
            self._ctxs = [ctx, post_ctx or ctx]
            self._idx = 0

        def context(self) -> dict:
            val = self._ctxs[min(self._idx, len(self._ctxs) - 1)]
            self._idx += 1
            return val

        def post_human_requests_batch(self, body: dict) -> dict:
            posted.append(body)
            return {"requests": [{"requestId": "req-1"}]}

    run = SimpleNamespace(thread_id="t-1", case_revision=0, adopt_context=lambda c: setattr(run, "case_revision", c.get("caseRevision", 0)))
    clusters = [{"clusterId": "c1", "ruleIds": ["rule-1"], "question": "Hệ thống có triển khai cho người dùng cuối tại Việt Nam không?"}]

    # Already has confirmed facts -> must skip without posting.
    assert publish_dynamic_intake_requests(
        client=FakeClient({"caseRevision": 1, "openHumanRequestIds": [], "facts": [{"factId": "f1"}]}),
        run=run,
        intake_questions=clusters,
        authorized_rule_ids={"rule-1"},
    ) == []
    assert posted == []

    # Fresh assessment (no facts, no open requests) -> publishes and returns open requestId.
    open_ids = publish_dynamic_intake_requests(
        client=FakeClient(
            {"caseRevision": 0, "openHumanRequestIds": [], "facts": []},
            {"caseRevision": 1, "openHumanRequestIds": ["req-1"], "facts": []},
        ),
        run=run,
        intake_questions=clusters,
        authorized_rule_ids={"rule-1"},
    )
    assert open_ids == ["req-1"]
    assert len(posted) == 1
    assert run.case_revision == 1
