"""LCSP's Root is the auditor: its production prompt and compaction policy keep every judgment with the agent."""

from langchain_core.messages import HumanMessage

from middleware.working_context_policy import (
    SUMMARY_NON_PROMOTION_MARKER,
    preserve_critical_context_in_summary,
)
from runtime_instruction_bundle import production_runtime_bundle

LEGACY_MARKER = (
    "AUTHORITY: SUMMARY_WORKING_CONTEXT_ONLY — NOT_ACCEPTED_EVIDENCE_OR_VERDICT; "
    "RE-READ_PINNED_SOURCES_BEFORE_DECISION"
)


def test_production_prompt_makes_the_root_the_deciding_auditor():
    prompt = production_runtime_bundle(fresh=True).instruction("assessment-root.system")

    assert "## Auditor authority" in prompt
    assert "Assumption:" in prompt
    for forced in ("native human-fact path", "use existing unresolved/HITL lifecycle", "Always reload"):
        assert forced not in prompt


def test_production_prompt_does_not_force_the_authorize_sequence_again_after_compaction():
    prompt = production_runtime_bundle(fresh=True).instruction("assessment-root.system")

    assert "including after context compaction" not in prompt
    assert "After context compaction, do not repeat it" in prompt


def test_vietnamese_source_prompt_matches_the_no_forced_reload_after_compaction_rule():
    from assessment_root.agent import ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI

    assert "kể cả sau compaction" not in ROOT_INSTRUCTIONS_VI
    assert "Sau compaction, không lặp lại trình tự này" in ROOT_INSTRUCTIONS_VI
    assert "including after context compaction" not in ROOT_INSTRUCTIONS
    assert "After context compaction, do not repeat it" in ROOT_INSTRUCTIONS


def test_compaction_policy_preserves_decisions_and_assumptions():
    policy = production_runtime_bundle(fresh=True).instruction("framework.injected-policy")

    assert "## DECISIONS AND ASSUMPTIONS" in policy
    assert "re-read pointers" not in policy.lower()


def test_summary_marker_no_longer_forces_rereads_and_the_legacy_marker_is_stripped():
    assert "RE-READ" not in SUMMARY_NON_PROMOTION_MARKER

    summary = preserve_critical_context_in_summary(
        f"{LEGACY_MARKER}\nNarrative.", [HumanMessage(content="Continue.")]
    )

    assert LEGACY_MARKER not in summary
    assert summary.count(SUMMARY_NON_PROMOTION_MARKER) == 1
