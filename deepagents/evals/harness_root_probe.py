"""Native Assessment Root harness ablation: scripted DEV only, never production release."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from dataclasses import replace
import json
from pathlib import Path
from types import MappingProxyType
from typing import Iterator, Literal

from evals.benchmark_runner import DEEPAGENTS_ROOT, load_benchmark_cases, run_benchmark
from evals.benchmark_schema import RunConfig, TrialOutcome
from evals.run_manifest import digest, stable_hash
from evals.scorer import validate_run_artifacts_for_scoring
from harness_optimization.adaptive import (
    RootGuidance, diagnostic_counts, select_root_guidance, paired_diagnostic_gain,
)
from harness_optimization.registry import ResearchRegistry, ResearchVersion, DiagnosticLesson
from harness_optimization.model_editor import propose_with_scripted_model
from langchain_core.language_models.fake_chat_models import FakeListChatModel
from harness_optimization.contracts import Guidance
from harness_optimization.editors import CATALOG
import runtime_instruction_bundle as runtime_bundle

Arm = Literal["H0", "H1", "H2", "H3"]
ROOT_ID = "assessment-root.system"
# The only mutable research surface is additive Root guidance; all tool schemas,
# source authority, completion rules, permissions and researcher text remain intact.
INVARIANT = (CATALOG[Guidance.TRACE_EVIDENCE][1], CATALOG[Guidance.CHECK_KNOWN_FACTS][1])
DOMAIN = (
    "Resolve the obligated actor, triggering conditions and statutory exceptions from "
    "the pinned legal source before deciding whether a rule applies. Distinguish "
    "unknown material facts from negative evidence; do not invent a violation.",
)
ARMS = MappingProxyType({"H0": (), "H1": INVARIANT, "H2": DOMAIN, "H3": INVARIANT + DOMAIN})
ROOT_CATALOG = MappingProxyType({
    RootGuidance.EVIDENCE: INVARIANT[0],
    RootGuidance.HITL: INVARIANT[1],
    RootGuidance.APPLICABILITY: DOMAIN[0],
})
ARM_GUIDANCE = MappingProxyType({
    "H0": (), "H1": (RootGuidance.EVIDENCE, RootGuidance.HITL),
    "H2": (RootGuidance.APPLICABILITY,),
    "H3": (RootGuidance.EVIDENCE, RootGuidance.HITL, RootGuidance.APPLICABILITY),
})
# Fixed public fixtures cover positive evidence, absence, fabricated evidence and HITL.
DEV_CASE_IDS = ("CASE-06", "CASE-07", "CASE-10", "CASE-15")


def bundle_digest(bundle: runtime_bundle.ApprovedEnglishRuntimeBundle) -> str:
    """Business purpose: Bind the actual loaded instruction bytes for all roles.

    Business rules:
    - Do not rely on optional legacy SHA metadata.

    Execution flow:
    1. Hash each registered entry.
    2. Hash the ordered mapping.

    Failure cases:
    - A missing registered entry prevents binding.

    Side effects:
    - Pure digest computation; no source text exported.
    """
    return runtime_bundle.instruction_content_digest(bundle)


@contextmanager
def root_arm_scope(
    arm: Arm, baseline: runtime_bundle.ApprovedEnglishRuntimeBundle, expected_digest: str,
    *, guidance: tuple[RootGuidance, ...] | None = None,
) -> Iterator[str]:
    """Business purpose: Apply one exact research arm through the native instruction loader.

    Business rules:
    - Only fixed additive Root guidance is allowed; never mutate global assets or other role entries; retain the scoped version throughout initial and resume calls.

    Execution flow:
    1. Verify baseline identity.
    2. Construct immutable overlay.
    3. Bind the existing context-local loader and restore it on exit.

    Failure cases:
    - Reject nested scopes, unknown arms, or baseline drift.

    Side effects:
    - Context-local evaluation-only binding; no persistent runtime mutation.
    """
    if arm not in ARMS:
        raise ValueError("ROOT_HARNESS_UNKNOWN_ARM")
    if bundle_digest(baseline) != expected_digest:
        raise ValueError("ROOT_HARNESS_BASELINE_DRIFT")
    chosen = ARM_GUIDANCE[arm] if guidance is None else guidance
    if (len(set(chosen)) != len(chosen)
            or any(not isinstance(item, RootGuidance) or item not in ARM_GUIDANCE[arm] for item in chosen)):
        raise ValueError("ROOT_HARNESS_GUIDANCE_OUTSIDE_ARM")
    entries = dict(baseline.entries)
    old = entries[ROOT_ID]
    if chosen:
        text = old.english_runtime + "\n\n" + "\n".join(ROOT_CATALOG[item] for item in chosen)
        entries[ROOT_ID] = replace(old, english_runtime=text, english_runtime_sha256=digest(text))
    scoped = replace(baseline, entries=MappingProxyType(entries))
    # Use the loader-owned scope so native runner checkpoint guards see the same identity.
    with runtime_bundle.root_research_instruction_scope(scoped, bundle_digest(scoped)) as pin:
        yield pin


def _paired_rows(run_dir: Path, manifest: dict) -> dict[tuple[str, int, str], TrialOutcome]:
    """Business purpose: Require complete paired native graph observations.

    Business rules:
    - Missing or duplicate cases/stages, non-scripted and HOLDOUT rows are invalid.

    Execution flow:
    1. Read the existing scorer's trial records.
    2. Check expected coverage.

    Failure cases:
    - Reject malformed, duplicate or unmatched trial inventories.

    Side effects:
    - Reads local benchmark artifacts; does not expose raw traces.
    """
    expected = {(row["caseId"], row["trialIndex"], row["stage"])
                for row in manifest["expectedTrialInventory"]}
    rows = {}
    for line in (run_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines():
        row = TrialOutcome.model_validate_json(line)
        key = (row.case_id, row.trial_index, row.stage)
        if (key in rows or row.mode != "SCRIPTED" or row.split != "DEV"
                or row.run_id != manifest["runId"]):
            raise ValueError("ROOT_HARNESS_INVALID_TRIAL")
        # Bind the exact privacy-checked trace written by P12; never read an arbitrary path.
        trace_name = f"traces/{row.case_id}_t{row.trial_index}_{row.stage}.json"
        if key not in expected or row.trace_path != trace_name:
            raise ValueError("ROOT_HARNESS_TRACE_PATH_MISMATCH")
        if digest((run_dir / trace_name).read_bytes()) != row.trace_sha256:
            raise ValueError("ROOT_HARNESS_TRACE_DIGEST_MISMATCH")
        if (row.usage.physical_attempts or row.usage.simulated_provider_calls
                or row.usage.unverified_callback_calls or row.usage.provider_cost is not None):
            raise ValueError("ROOT_HARNESS_UNEXPECTED_PROVIDER_DISPATCH")
        # Bind trace identity and checkpoint to the scored row before accepting diagnostics.
        trace = json.loads((run_dir / trace_name).read_text(encoding="utf-8"))
        if (trace.get("runId"), trace.get("caseId"), trace.get("trialIndex"),
                trace.get("stage"), trace.get("threadId"), trace.get("checkpointId")) != (
                row.run_id, row.case_id, row.trial_index, row.stage, row.thread_id, row.checkpoint_id):
            raise ValueError("ROOT_HARNESS_TRACE_IDENTITY_MISMATCH")
        rows[key] = row
    if set(rows) != expected or not rows:
        raise ValueError("ROOT_HARNESS_INCOMPLETE_PAIRS")
    # Reuse the canonical scorer to bind metric-affecting fields, not only trace hashes.
    validate_run_artifacts_for_scoring(manifest, list(rows.values()), base_dir=run_dir,
                                      require_extended_binding=True)
    return rows


def run_root_probe(
    output_dir: Path, *, repeats: int = 1, adaptive: bool = False,
    editor_model: FakeListChatModel | None = None,
    registry_dir: Path | None = None,
) -> dict:
    """Business purpose: Rehearse four actual native Root arms on fixed public DEV fixtures.

    Business rules:
    - SCRIPTED mode only, no external model factory, gold-informed scripted responses are diagnostics rather than independent legal evidence. Baseline stays selected.

    Execution flow:
    1. Load official-source DEV fixtures and pin instructions.
    2. Run H0, H1, H2 and H3 via the canonical benchmark runner.
    3. Verify pair integrity and report native graph, evidence, verdict, HITL and authority outcomes.

    Failure cases:
    - Reject invalid budget, fixture drift, missing pairs or manifest mismatch.

    Side effects:
    - Writes existing benchmark artifacts and a summary under a new research directory.
    """
    if editor_model is not None and (not adaptive or type(editor_model) is not FakeListChatModel):
        raise ValueError("ROOT_HARNESS_EDITOR_SCRIPTED_ONLY")
    if type(repeats) is not int or not 1 <= repeats <= 3:
        raise ValueError("ROOT_HARNESS_EXECUTION_BUDGET")
    cases = load_benchmark_cases(
        DEEPAGENTS_ROOT / "evals/fixtures/benchmark/cases.json",
        split="DEV", case_ids=DEV_CASE_IDS, include_fault_injection=False,
    )
    if {case.case_id for case in cases} != set(DEV_CASE_IDS) or any(
        case.repo_pin.snapshot_kind != "SYNTHETIC_FIXTURE" for case in cases
    ):
        raise ValueError("ROOT_HARNESS_FIXTURE_DRIFT")
    config = RunConfig(mode="SCRIPTED", split="DEV", trials_per_case=repeats,
                       k_values=(1,), include_fault_injection=False)
    baseline = runtime_bundle.production_runtime_bundle(fresh=True)
    base_digest = bundle_digest(baseline)
    output_dir.mkdir(parents=True, exist_ok=False)
    results = {}
    common = None
    baseline_rows = None
    registry = ResearchRegistry(registry_dir if registry_dir is not None else output_dir / "registry")
    prior_guidance: tuple[RootGuidance, ...] = ()
    versions = {}
    proposed = {}
    gains = {}
    # The same four probes are charged even when a proposal is empty; no unbounded recursion.
    for arm in ARMS:
        guidance = ARM_GUIDANCE[arm]
        if adaptive and arm in ("H1", "H2"):
            counts = diagnostic_counts(baseline_rows)
            guidance = (
                propose_with_scripted_model(counts, domain=arm == "H2", model=editor_model,
                                            prior_guidance=prior_guidance)
                if editor_model is not None else select_root_guidance(counts, domain=arm == "H2")
            )
        elif adaptive and arm == "H3":
            # Compose only individually improving proposals, then execute a fresh probe.
            guidance = tuple(dict.fromkeys(item for candidate in ("H1", "H2")
                                         if gains[candidate] for item in proposed[candidate]))
        proposed[arm] = guidance
        with root_arm_scope(arm, baseline, base_digest, guidance=guidance) as scoped_digest:
            run_benchmark(cases=cases, config=config, output_dir=output_dir, run_id=arm)
            run_dir = output_dir / arm
            manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
            if stable_hash({k: v for k, v in manifest.items() if k != "manifestSha256"}) != manifest["manifestSha256"]:
                raise ValueError("ROOT_HARNESS_MANIFEST_TAMPER")
            if manifest["promptsSha256"]["assessment-root"] != digest(
                runtime_bundle.production_runtime_bundle().instruction(ROOT_ID)
            ):
                raise ValueError("ROOT_HARNESS_PROMPT_NOT_BOUND")
            matched = {key: manifest[key] for key in (
                "sourcePins", "model", "toolDescriptionsSha256", "availableSkillsSha256",
                "providerSettings", "runConfig", "expectedTrialInventory",
            )}
            if common is None:
                common = matched
            elif matched != common:
                raise ValueError("ROOT_HARNESS_COMPARISON_PIN_DRIFT")
            rows = _paired_rows(run_dir, manifest)
            if baseline_rows is None:
                baseline_rows = rows
            if rows.keys() != baseline_rows.keys():
                raise ValueError("ROOT_HARNESS_COMPARISON_PAIR_DRIFT")
            gains[arm] = paired_diagnostic_gain(baseline_rows, rows)
            version = ResearchVersion(
                component="ASSESSMENT_ROOT", base_bundle=base_digest, resolved_bundle=scoped_digest,
                guidance=tuple(item.value for item in guidance), common_pins=stable_hash(common),
                parent=versions.get("H0") if arm != "H0" else None,
            )
            versions[arm] = registry.put_version(version)
            if arm == "H0" and adaptive:
                # A matching lesson is only a candidate hint, never permission to skip current probes.
                prior_guidance = tuple(dict.fromkeys(RootGuidance(lesson.guidance)
                                                    for lesson in registry.matching_lessons(version)))
            results[arm] = {
                "versionSha256": versions[arm],
                "guidance": list(version.guidance),
                "pairedDiagnosticGain": gains[arm],
                "bundleSha256": scoped_digest,
                "manifestSha256": manifest["manifestSha256"],
                "stageCount": len(rows),
                "nativeGraphCount": sum(row.graph_executed for row in rows.values()),
                "passedCount": sum(row.passed for row in rows.values()),
                "verdictMatchCount": sum(row.verdict_match for row in rows.values()),
                "evidenceMatchCount": sum(row.evidence_match for row in rows.values()),
                "hitlMatchCount": sum(row.hitl_match for row in rows.values()),
                "authorityViolations": sum(row.authority_violation for row in rows.values()),
                "regressedStages": sum(
                    old.passed and not rows[key].passed for key, old in baseline_rows.items()
                ),
                # Score each dimension separately; a verdict mismatch alone is not a root-cause label.
                "diagnosticFailures": {
                    "verdict": sum(not row.verdict_match for row in rows.values()),
                    "evidence": sum(not row.evidence_match for row in rows.values()),
                    "hitl": sum(not row.hitl_match for row in rows.values()),
                    "persistedState": sum(not row.persisted_state_match for row in rows.values()),
                    "authority": sum(row.authority_violation for row in rows.values()),
                    "execution": sum(not row.graph_executed or row.error_code is not None for row in rows.values()),
                },
                "latencyMs": sum(row.latency_ms for row in rows.values()),
                "scriptedModelCalls": sum(row.usage.scripted_invocations for row in rows.values()),
                "resumeCheckpointCount": sum(
                    row.stage == "RESUME_FINAL" and row.checkpoint_id is not None for row in rows.values()
                ),
                "traceDigestsSha256": stable_hash(
                    sorted(row.trace_sha256 for row in rows.values())
                ),
                "providerCostUsd": None,
            }
    # Lessons are bounded candidate metadata only; a scripted response cannot establish a legal gain.
    if adaptive and gains["H3"]:
        for item in proposed["H3"]:
            registry.put_lesson(DiagnosticLesson(
                version=versions["H3"], guidance=item.value,
                evidence=results["H3"]["traceDigestsSha256"],
                common_pins=stable_hash(common),
            ))
    report = {
        "mode": "SCRIPTED_NATIVE_ROOT_DIAGNOSTIC",
        "adaptive": adaptive,
        "priorCandidateGuidance": [item.value for item in prior_guidance],
        "editorMode": "SCRIPTED_MODEL" if editor_model is not None else "DETERMINISTIC_CATALOG",
        "diagnosticSelection": "H3" if adaptive and gains["H3"] else "H0",
        "productionSelection": "H0",
        "executions": 4 * len(cases) * repeats,
        "releaseStatus": "BLOCKED",
        "selectedArm": "H0",
        "semanticGainClaimed": False,
        "baselineBundleSha256": base_digest,
        "commonPinsSha256": stable_hash(common),
        "arms": results,
    }
    # The summary is intentionally metadata only; P12 owns bounded trace persistence.
    with (output_dir / "root-harness-report.json").open("x", encoding="utf-8") as handle:
        json.dump(report, handle, indent=2, sort_keys=True)
    return report


def main() -> None:
    """Business purpose: Launch a developer's bounded native Root research rehearsal.

    Business rules:
    - Only the fixed public DEV fixtures and provider-free SCRIPTED mode are supported.

    Execution flow:
    1. Parse output directory and bounded experiment settings.
    2. Run the diagnostic and print its result without production activation.

    Failure cases:
    - Argument or experiment validation failures propagate to a nonzero process exit.

    Side effects:
    - Writes local benchmark artifacts and prints aggregate diagnostic evidence.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--adaptive", action="store_true", help="Propose from DEV diagnostics and selectively compose")
    parser.add_argument("--registry-dir", type=Path, help="Optional trusted local research registry for candidate reuse")
    args = parser.parse_args()
    print(json.dumps(run_root_probe(args.output_dir, repeats=args.repeats, adaptive=args.adaptive,
                                    registry_dir=args.registry_dir), indent=2))


if __name__ == "__main__":
    main()
