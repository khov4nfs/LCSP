"""Provider-free readiness check for the governed Harness² LIVE phase.

This module never resolves a provider client, runs a paid request or promotes a
candidate. Existing P12/P19 execution policies remain authoritative.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from math import isfinite
from typing import Any

from evals.benchmark_schema import BenchmarkCase, RunConfig
from evals.harness_production_validation import production_inventory
from evals.context_retention import P19_LIVE_EXECUTION_ENABLED
from evals.evaluation_boundary import provider_settings_from_config
from evals.run_manifest import digest, stable_hash
from evals.source_admission import validate_benchmark_case_admission
from harness_optimization.components import Component, build_component_bundle
from harness_optimization.registry import ResearchRegistry
from rule_set_preparation.reviewed_eval_gate import reviewed_case_package_preflight
from runtime_instruction_bundle import registered_instruction_reference, instruction_content_digest

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def validate_research_candidate(registry: ResearchRegistry, identity: str) -> str:
    """Business purpose: Reconstruct an exact catalog candidate for independent evaluation.

    Business rules:
    - Only unified Root or Preparation component versions qualify for this readiness check.
    - Content replay must match the fresh registered baseline; a registry record grants no authority.

    Execution flow:
    1. Resolve the immutable research version and its parent.
    2. Rebuild the catalog overlay under the current baseline.
    3. Verify exact candidate content and shared parent pins.

    Failure cases:
    - Baseline drift, unsupported guidance or missing/tampered records reject before dispatch.

    Side effects:
    - Reads local research metadata and packaged instructions only.
    """
    version = registry.get_version(identity)
    if not version.parent or not version.guidance:
        raise ValueError("HARNESS_LIVE_NON_BASELINE_CANDIDATE_REQUIRED")
    parent = registry.get_version(version.parent)
    baseline = registered_instruction_reference()
    base = instruction_content_digest(baseline)
    if (parent.parent is not None or parent.guidance or parent.resolved_bundle != base
            or version.base_bundle != base or parent.base_bundle != base
            or parent.component != version.component or parent.common_pins != version.common_pins):
        raise ValueError("HARNESS_LIVE_CANDIDATE_PARENT_DRIFT")
    preparation = version.component == "RULE_SET_PREPARATION"
    prefix = "preparation_component_" if preparation else "root_component_"
    if any(not item.startswith(prefix) for item in version.guidance):
        raise ValueError("HARNESS_LIVE_COMPONENT_VERSION_REQUIRED")
    if preparation:
        # The persisted Preparation identifiers have a workflow-specific prefix.
        components = tuple(
            Component.PREPARATION_INVARIANT if item == "preparation_component_invariant" else
            Component.PREPARATION_DOMAIN if item == "preparation_component_domain" else
            Component.PREPARATION_SKILLS if item == "preparation_component_skills" else
            Component.CLAIM_AUTHOR for item in version.guidance
        )
    else:
        components = tuple(Component(item[len(prefix):]) for item in version.guidance)
    rebuilt = build_component_bundle(baseline, base, components, preparation=preparation)
    actual = instruction_content_digest(rebuilt)
    if actual != version.resolved_bundle or actual == base:
        raise ValueError("HARNESS_LIVE_CANDIDATE_CONTENT_DRIFT")
    return actual


def live_readiness(
    config: RunConfig, *, registry: ResearchRegistry | None = None,
    candidate_id: str | None = None,
    reviewed_package: Path | None = None, trusted_package_sha256: str | None = None,
) -> dict[str, Any]:
    """Business purpose: Identify outstanding prerequisites before a paid Harness evaluation.

    Business rules:
    - This is a read-only diagnostic, not an authorization or a dispatch endpoint.
    - Checked-in fixture reviewer strings never count as independent P15 review.
    - P12 comparative LIVE and P19 LIVE policies may not be bypassed by allow_live or a local package.
    - Paid ceilings and the trusted external review digest must precede provider resolution.

    Execution flow:
    1. Inspect the existing public Root and Preparation gold provenance and split isolation.
    2. Check requested LIVE settings and candidate replay against the local registry.
    3. Reuse the reviewed-case preflight and collect all missing execution prerequisites.
    4. Return a blocked readiness receipt without contacting any provider.

    Failure cases:
    - Invalid or incomplete inputs produce stable blocking reasons; malformed fixture data rejects.

    Side effects:
    - Reads local research files only; never dispatches, charges or activates a harness.
    """
    blockers = ["P12_LIVE_COMPARABILITY_NOT_ESTABLISHED",
                "HARNESS_PHYSICAL_USAGE_RECONCILIATION_REQUIRED",
                "HARNESS_ROOT_INDEPENDENT_P15_REVIEW_REQUIRED",
                "HARNESS_LIVE_EDITOR_ADMISSION_NOT_IMPLEMENTED"]
    if not P19_LIVE_EXECUTION_ENABLED:
        blockers.append("P19_LIVE_EXECUTION_DISABLED")
    raw = (FIXTURES / "benchmark/cases.json").read_bytes()
    case_doc = json.loads(raw)
    cases = [BenchmarkCase.model_validate(row) for row in (case_doc["cases"] if isinstance(case_doc, dict) else case_doc)]
    dev = [case for case in cases if case.split == "DEV"]
    holdout = [case for case in cases if case.split == "HOLDOUT"]
    # Repository identity and snapshot content must both be disjoint to claim holdout independence.
    shared = ({case.repo_pin.repo_id for case in dev} & {case.repo_pin.repo_id for case in holdout})
    shared_commits = ({case.repo_pin.commit_sha for case in dev} & {case.repo_pin.commit_sha for case in holdout})
    if not dev or not holdout or shared or shared_commits:
        blockers.append("HARNESS_ROOT_INDEPENDENT_HOLDOUT_REQUIRED")
    if any(validate_benchmark_case_admission(case, require_official_vn=True) for case in cases):
        blockers.append("HARNESS_ROOT_SOURCE_ADMISSION_REQUIRED")
    prep_raw = (FIXTURES / "xtrareg_vn_cong_bao_v1_gold.json").read_bytes()
    preparation = json.loads(prep_raw)
    if preparation.get("goldApprovalStatus") != "INDEPENDENTLY_REVIEWED":
        blockers.append("HARNESS_PREPARATION_INDEPENDENT_GOLD_REQUIRED")
    if config.mode != "LIVE" or not config.allow_live:
        blockers.append("HARNESS_LIVE_EXPLICIT_MODE_REQUIRED")
    if config.model_route == "offline-scripted":
        blockers.append("HARNESS_LIVE_MODEL_ROUTE_REQUIRED")
    settings = provider_settings_from_config(config)
    budget = settings.max_trial_budget_usd
    estimate = settings.estimated_cost_per_call_usd
    if (budget is None or estimate is None or not isfinite(budget) or not isfinite(estimate)
            or budget <= 0 or estimate <= 0 or estimate > budget
            or config.max_model_calls_per_trial is None
            or config.max_input_tokens is None or config.max_output_tokens is None):
        blockers.append("HARNESS_LIVE_EXPLICIT_RESOURCE_CEILINGS_REQUIRED")
    if config.trials_per_case < 3:
        blockers.append("HARNESS_LIVE_THREE_REPEATS_REQUIRED")
    candidate_digest = None
    if registry is None or candidate_id is None:
        blockers.append("HARNESS_LIVE_FROZEN_CANDIDATE_REQUIRED")
    else:
        try:
            candidate_digest = validate_research_candidate(registry, candidate_id)
        except (ValueError, OSError):
            blockers.append("HARNESS_LIVE_CANDIDATE_REPLAY_FAILED")
    if reviewed_package is None or not trusted_package_sha256:
        blockers.append("PM_REVIEW_PACKAGE_EXTERNAL_DIGEST_REQUIRED")
    else:
        try:
            package_raw = reviewed_package.read_bytes()
            package = json.loads(package_raw)
            errors = reviewed_case_package_preflight(package, package_raw, trusted_package_sha256)
            blockers.extend(errors)
            # Reviewed package authorizes only its exact configured model and rubric, not arbitrary routes.
            authorization = package.get("evaluationAuthorization") or {}
            if not errors and authorization.get("budgetCurrency") != "USD":
                blockers.append("HARNESS_LIVE_BUDGET_CURRENCY_MISMATCH")
            if not errors and budget is not None:
                # Two paired arms over all Root cases; this is a conservative planned ceiling,
                # not billed cost and not permission to execute either arm.
                required = 2 * len(cases) * config.trials_per_case * budget
                if required > authorization["maximumProviderCost"]:
                    blockers.append("HARNESS_LIVE_TOTAL_BUDGET_EXCEEDS_APPROVAL")
        except (OSError, ValueError, TypeError, AttributeError, KeyError):
            blockers.append("HARNESS_LIVE_REVIEW_PACKAGE_INVALID")
    return {
        "status": "BLOCKED",
        "productionValidation": production_inventory(),
        "providerDispatchAllowed": False,
        "productionActivationAllowed": False,
        "blockingReasons": sorted(set(blockers)),
        "rootDevCases": len(dev),
        "rootHoldoutCases": len(holdout),
        "sharedRepositoryCount": len(shared),
        "sharedCommitCount": len(shared_commits),
        "authenticatedRootGoldCount": 0,
        "preparationGoldStatus": preparation.get("goldApprovalStatus"),
        "rootDatasetSha256": digest(raw),
        "preparationGoldSha256": digest(prep_raw),
        "requestedProviderSettingsSha256": stable_hash(settings.model_dump()),
        "candidateBundleSha256": candidate_digest,
        "liveCalls": 0,
    }


def main() -> None:
    """Business purpose: Print a read-only readiness report for the existing research gate.

    Business rules:
    - No provider client or paid execution option is exposed by this command.

    Execution flow:
    1. Parse a frozen LIVE run configuration and optional external review package.
    2. Evaluate readiness and print metadata without source or gold text.

    Failure cases:
    - Invalid config or missing files cause a nonzero process exit.

    Side effects:
    - Reads local files and prints a report; no provider or production action.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--registry-dir", type=Path)
    parser.add_argument("--candidate-id")
    parser.add_argument("--reviewed-package", type=Path)
    parser.add_argument("--trusted-package-sha256")
    args = parser.parse_args()
    config = RunConfig.model_validate_json(args.config.read_bytes())
    registry = ResearchRegistry(args.registry_dir) if args.registry_dir else None
    print(json.dumps(live_readiness(config, registry=registry, candidate_id=args.candidate_id,
                                    reviewed_package=args.reviewed_package,
                                    trusted_package_sha256=args.trusted_package_sha256), indent=2))


if __name__ == "__main__":
    main()
