"""Provider-free regressions for contrastive selection and immutable research memory."""
from __future__ import annotations

import pytest

from evals.benchmark_schema import TrialOutcome, TrialUsage
from harness_optimization.adaptive import (
    RootGuidance, diagnostic_counts, paired_diagnostic_gain, select_root_guidance,
)
from harness_optimization.registry import DiagnosticLesson, ResearchRegistry, ResearchVersion


def row(**updates):
    base = TrialOutcome(
        run_id="offline", case_id="fixture", trial_index=0, thread_id="fixture-thread",
        mode="SCRIPTED", split="DEV", stage="INITIAL", passed=False, verdict_match=True,
        evidence_match=False, hitl_match=True, persisted_state_match=True,
        graph_executed=True, lifecycle_state="COMPLETE", actual_verdict="fixture",
        latency_ms=1.0, usage=TrialUsage(scripted_invocations=2),
    )
    return base.model_copy(update=updates)


def test_editor_only_receives_bounded_diagnostics():
    counts = diagnostic_counts({("fixture", 0, "INITIAL"): row()})
    assert select_root_guidance(counts, domain=False) == (RootGuidance.EVIDENCE,)
    assert select_root_guidance(counts, domain=True) == ()
    with pytest.raises(ValueError, match="DEV_DIAGNOSTICS"):
        diagnostic_counts({("fixture", 0, "INITIAL"): row(split="HOLDOUT")})
    with pytest.raises(ValueError, match="INVALID_DIAGNOSTICS"):
        select_root_guidance({**counts, "raw_trace": "secret"}, domain=False)
    assert select_root_guidance({**counts, "authority": 1}, domain=False) == ()


def test_paired_gain_rejects_any_regression_or_expense():
    key = ("fixture", 0, "INITIAL")
    baseline = {key: row()}
    candidate = {key: row(passed=True, evidence_match=True)}
    assert paired_diagnostic_gain(baseline, candidate)
    assert not paired_diagnostic_gain(baseline, baseline)
    assert not paired_diagnostic_gain(baseline, {})
    assert not paired_diagnostic_gain(baseline, {key: row(evidence_match=True, hitl_match=False)})
    assert not paired_diagnostic_gain(baseline, {key: row(evidence_match=True, authority_violation=True)})
    assert not paired_diagnostic_gain(baseline, {key: row(evidence_match=True, usage=TrialUsage(scripted_invocations=3))})


def test_immutable_registry_and_candidate_lesson(tmp_path):
    registry = ResearchRegistry(tmp_path)
    base = ResearchVersion(component="ASSESSMENT_ROOT", base_bundle="a" * 64,
                           resolved_bundle="a" * 64, guidance=(), common_pins="b" * 64)
    base_id = registry.put_version(base)
    candidate = base.model_copy(update={"resolved_bundle": "c" * 64,
                                       "guidance": ("root_evidence",), "parent": base_id})
    candidate_id = registry.put_version(candidate)
    assert registry.put_version(candidate) == candidate_id
    assert registry.get_version(candidate_id) == candidate
    lesson = DiagnosticLesson(version=candidate_id, guidance="root_evidence",
                              evidence="d" * 64, common_pins="b" * 64)
    lesson_id = registry.put_lesson(lesson)
    assert registry.put_lesson(lesson) == lesson_id
    assert registry.get_lesson(lesson_id) == lesson
    assert registry.matching_lessons(base) == (lesson,)
    assert not registry.matching_lessons(base.model_copy(update={"common_pins": "e" * 64}))
    with pytest.raises(ValueError, match="LESSON_MISMATCH"):
        registry.put_lesson(lesson.model_copy(update={"guidance": "root_hitl"}))
    with pytest.raises(ValueError, match="PARENT_MISMATCH"):
        registry.put_version(candidate.model_copy(update={"common_pins": "e" * 64}))
    with pytest.raises(ValueError, match="GUIDANCE_SCOPE"):
        registry.put_version(candidate.model_copy(update={"guidance": ("preparation_scope",)}))
    with pytest.raises(ValueError, match="INVALID_ID"):
        registry.get_version("../foreign")
    (tmp_path / "lessons" / (lesson_id + ".json")).write_text("{}", encoding="utf-8")
    with pytest.raises(ValueError, match="TAMPER"):
        registry.get_lesson(lesson_id)
    (tmp_path / "versions" / (candidate_id + ".json")).write_text("{}", encoding="utf-8")
    with pytest.raises(ValueError, match="TAMPER"):
        registry.get_version(candidate_id)
