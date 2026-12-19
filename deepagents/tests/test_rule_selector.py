"""Unit tests for Group-Level Applicability Gate and Stage-2 checkpointing in rule_selector."""

from __future__ import annotations

import json
from types import SimpleNamespace

from assessment_root.rule_selector import (
    load_stage2_gate_checkpoint,
    run_group_applicability_gate,
    save_stage2_gate_checkpoint,
)


def _sample_rules() -> list[dict]:
    return [
        {
            "assessmentRuleId": "r1:check-high-risk",
            "mainGroup": "AI_RISK_MANAGEMENT_ASSURANCE",
            "concept": "High-risk AI conformity",
            "applicabilityGuidance": "Applies only to high-risk AI systems",
        },
        {
            "assessmentRuleId": "r2:check-consent",
            "mainGroup": "CONSENT_AND_NOTICE",
            "concept": "Consent per purpose",
            "applicabilityGuidance": "Applies to personal data processing",
        },
        {
            "assessmentRuleId": "r3:check-ambiguous",
            "mainGroup": "CONSENT_AND_NOTICE",
            "concept": "Retention notice",
            "applicabilityGuidance": "Applies when retention policy is declared",
        },
    ]


def test_group_applicability_gate_excludes_clear_non_applicable_and_keeps_unknown_fail_safe():
    def fake_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict[str, str]:
        if group_name == "AI_RISK_MANAGEMENT_ASSURANCE":
            return {"r1:check-high-risk": "EXCLUDE"}
        # Omit r3 intentionally to verify fail-safe retention as UNKNOWN.
        return {"r2:check-consent": "INCLUDE"}

    result = run_group_applicability_gate(
        authorized_rules=_sample_rules(),
        context_summary="Medium-risk FAQ chatbot, not high-risk AI.",
        group_classifier=fake_invoke,
    )
    assert [r["assessmentRuleId"] for r in result.kept_rules] == [
        "r2:check-consent",
        "r3:check-ambiguous",
    ]
    assert [r["assessmentRuleId"] for r in result.excluded_rules] == ["r1:check-high-risk"]
    assert result.decisions["r3:check-ambiguous"] == "UNKNOWN"


def test_group_applicability_gate_falls_back_fail_safe_on_classifier_error():
    def broken_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict[str, str]:
        raise RuntimeError("transient model error")

    result = run_group_applicability_gate(
        authorized_rules=_sample_rules(),
        context_summary="Medium-risk FAQ chatbot.",
        group_classifier=broken_invoke,
    )
    assert len(result.kept_rules) == 3
    assert len(result.excluded_rules) == 0
    assert all(v == "UNKNOWN" for v in result.decisions.values())


def test_stage2_gate_checkpoint_roundtrip(tmp_path):
    def fake_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict[str, str]:
        return {r["assessmentRuleId"]: "EXCLUDE" if "high-risk" in r["assessmentRuleId"] else "INCLUDE" for r in rules}

    result = run_group_applicability_gate(
        authorized_rules=_sample_rules(),
        context_summary="Medium-risk FAQ chatbot.",
        group_classifier=fake_invoke,
    )
    ckpt = tmp_path / "stage2_gate.json"
    save_stage2_gate_checkpoint(ckpt, result, metadata={"repositoryId": "T31", "commitSha": "abc"})
    loaded = load_stage2_gate_checkpoint(ckpt)
    assert loaded["metadata"]["repositoryId"] == "T31"
    assert loaded["summary"]["keptCount"] == 2
    assert loaded["summary"]["excludedCount"] == 1
    assert loaded["decisions"]["r1:check-high-risk"] == "EXCLUDE"


def test_group_applicability_gate_splits_large_groups_into_sub_batches():
    large_group = [
        {"assessmentRuleId": f"r{i}", "mainGroup": "BIG_GROUP"}
        for i in range(40)
    ]
    seen_sizes: list[int] = []

    def fake_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict[str, str]:
        seen_sizes.append(len(rules))
        return {r["assessmentRuleId"]: "EXCLUDE" for r in rules}

    result = run_group_applicability_gate(
        authorized_rules=large_group,
        context_summary="ctx",
        group_classifier=fake_invoke,
        max_workers=1,
        max_rules_per_batch=15,
    )
    assert seen_sizes == [15, 15, 10]
    assert len(result.excluded_rules) == 40


def test_structured_exclude_without_reason_is_downgraded_to_unknown():
    def fake_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict:
        return {
            "r1:check-high-risk": {"decision": "EXCLUDE", "reason": "System is medium-risk, not high-risk"},
            "r2:check-consent": {"decision": "EXCLUDE", "reason": ""},
        }

    result = run_group_applicability_gate(
        authorized_rules=_sample_rules()[:2],
        context_summary="ctx",
        group_classifier=fake_invoke,
        max_workers=1,
    )
    assert [r["assessmentRuleId"] for r in result.excluded_rules] == ["r1:check-high-risk"]
    assert [r["assessmentRuleId"] for r in result.kept_rules] == ["r2:check-consent"]
    assert result.decisions["r2:check-consent"] == "UNKNOWN"


def test_evaluate_rule_set_gate_scopes_selected_ids_and_pools_ungrouped_rules():
    from assessment_root.rule_selector import build_phase2_context_summary, evaluate_rule_set_gate

    rule_set = {
        "assessmentRules": [
            {"assessmentRuleId": "src-aaa:rule-1", "concept": "AI chatbot notice"},
            {"assessmentRuleId": "src-bbb:rule-2", "concept": "Hospital clinical diagnosis"},
            {"assessmentRuleId": "src-ccc:rule-3", "concept": "Unselected rule"},
        ]
    }
    seen_groups: list[str] = []

    def fake_classifier(group_name: str, rules: list[dict], context_summary: str) -> dict:
        seen_groups.append(group_name)
        return {
            r["assessmentRuleId"]: (
                {"decision": "EXCLUDE", "reason": "Not a healthcare system"}
                if r["assessmentRuleId"] == "src-bbb:rule-2"
                else {"decision": "INCLUDE", "reason": "Chatbot system"}
            )
            for r in rules
        }

    summary = build_phase2_context_summary(
        {"assessmentId": "a-1", "systemName": "FAQ Bot", "facts": [{"summary": "IT support FAQ only"}]}
    )
    assert "FAQ Bot" in summary and "IT support FAQ only" in summary

    result = evaluate_rule_set_gate(
        rule_set=rule_set,
        selected_rule_ids={"src-aaa:rule-1", "src-bbb:rule-2"},
        context_summary=summary,
        group_classifier=fake_classifier,
        max_workers=1,
    )
    assert seen_groups == ["CATALOG"]
    assert [r["assessmentRuleId"] for r in result.kept_rules] == ["src-aaa:rule-1"]
    assert [r["assessmentRuleId"] for r in result.excluded_rules] == ["src-bbb:rule-2"]
    assert "src-ccc:rule-3" not in result.decisions
