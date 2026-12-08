"""Regression coverage for the fail-closed LIVE readiness phase."""
from __future__ import annotations

import pytest

from evals.benchmark_schema import RunConfig
from evals.harness_live_preflight import live_readiness, validate_research_candidate
from evals.comparative_benchmark import _gold_provenance_summary
from harness_optimization.components import Component, build_component_bundle
from harness_optimization.registry import ResearchRegistry, ResearchVersion
from runtime_instruction_bundle import registered_instruction_reference, instruction_content_digest

pytestmark = pytest.mark.production_instruction_bundle


def test_live_readiness_does_not_dispatch_or_accept_seeded_gold():
    result = live_readiness(RunConfig(mode="LIVE", allow_live=True))
    assert result["status"] == "BLOCKED"
    assert not result["providerDispatchAllowed"] and not result["productionActivationAllowed"]
    assert result["liveCalls"] == 0 and result["authenticatedRootGoldCount"] == 0
    assert result["preparationGoldStatus"] == "SEEDED_UNREVIEWED"
    assert result["sharedRepositoryCount"] > 0
    assert {"P12_LIVE_COMPARABILITY_NOT_ESTABLISHED", "P19_LIVE_EXECUTION_DISABLED",
            "HARNESS_ROOT_INDEPENDENT_HOLDOUT_REQUIRED",
            "PM_REVIEW_PACKAGE_EXTERNAL_DIGEST_REQUIRED"} <= set(result["blockingReasons"])


def test_seeded_reviewer_sentinel_is_not_independent_review():
    from types import SimpleNamespace
    case = SimpleNamespace(reviewer="UNREVIEWED_SEEDED_FIXTURE",
                           gold_rubric=SimpleNamespace(gold_revision="seeded"))
    assert _gold_provenance_summary([case])["independentReviewOverlayCount"] == 0


@pytest.mark.parametrize("preparation", [False, True])
def test_exact_registry_replay_does_not_authorize_live(tmp_path, preparation):
    baseline = registered_instruction_reference()
    base = instruction_content_digest(baseline)
    component = Component.PREPARATION_SKILLS if preparation else Component.SKILLS
    candidate = build_component_bundle(baseline, base, (component,), preparation=preparation)
    registry = ResearchRegistry(tmp_path)
    family = "RULE_SET_PREPARATION" if preparation else "ASSESSMENT_ROOT"
    parent = registry.put_version(ResearchVersion(component=family, base_bundle=base,
                                   resolved_bundle=base, common_pins="a" * 64, guidance=()))
    version = ResearchVersion(component=family, base_bundle=base,
                               resolved_bundle=instruction_content_digest(candidate),
                               common_pins="a" * 64, parent=parent,
                               guidance=("preparation_component_skills" if preparation else "root_component_skills",))
    identity = registry.put_version(version)
    assert validate_research_candidate(registry, identity) == version.resolved_bundle
    result = live_readiness(RunConfig(mode="LIVE", allow_live=True), registry=registry, candidate_id=identity)
    assert not result["providerDispatchAllowed"]
    assert result["candidateBundleSha256"] == version.resolved_bundle
    assert "HARNESS_LIVE_FROZEN_CANDIDATE_REQUIRED" not in result["blockingReasons"]
