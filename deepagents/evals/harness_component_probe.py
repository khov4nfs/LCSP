"""Native Root component ablation with explicit mutation receipts and fail-closed composition."""
from __future__ import annotations

import argparse
import json
from collections import Counter
from pathlib import Path
from typing import Any

from evals.benchmark_runner import DEEPAGENTS_ROOT, load_benchmark_cases, run_benchmark
from evals.benchmark_schema import RunConfig
from evals.harness_root_probe import DEV_CASE_IDS, _paired_rows
from evals.run_manifest import digest, stable_hash, save_runtime_manifest
from harness_optimization.adaptive import paired_diagnostic_gain
from harness_optimization.registry import DiagnosticLesson, ResearchRegistry, ResearchVersion
from harness_optimization.components import (
    CATALOG, PROTECTED, ROOT_COMPONENTS, UNIFIED_ROOT_COMPONENTS, Component, build_component_bundle, component_diff,
)
from middleware.approved_instructions import approved_tool_specs
from runtime_instruction_bundle import (
    instruction_content_digest, registered_instruction_reference, root_research_instruction_scope,
)

# Fixed code surfaces are fingerprinted for the experiment; no editor can modify them.
PROTECTED_FILES = (
    "harness.py", "agent.py", "assessment_root/agent.py", "assessment_root/researcher.py",
    "assessment_root/runner.py", "assessment_root/skills.py", "assessment_root/learning.py",
    "assessment_root/tools.py", "middleware/approved_instructions.py",
    "middleware/model_governance.py", "middleware/paid_admission.py",
    "model_policy.py", "rule_set_preparation/agent.py",
)
PROBE_TOOLS = ("search_code_text", "record_search_coverage", "task",
               "retrieve_shared_heuristics", "load_assessment_skill", "write_todos", "read_file")


def resolved_tool_hashes(bundle: Any) -> dict[str, str]:
    """Business purpose: Fingerprint effective model-facing tool guidance after final projection.

    Business rules:
    - Resolve the same approved description precedence as the actual middleware.
    - Synthetic empty schemas are used only to inspect descriptions, never to execute tools.

    Execution flow:
    1. Construct fixed description-inspection specs for registered tool identities.
    2. Apply the canonical approved tool projector and hash resolved descriptions.

    Failure cases:
    - Unregistered or missing tool descriptions reject before a probe starts.

    Side effects:
    - Pure metadata inspection; no executable schema or tool registry changes.
    """
    specs = [{"type": "function", "function": {"name": name, "description": "",
             "parameters": {"type": "object", "properties": {}}}} for name in PROBE_TOOLS]
    return {item["function"]["name"]: digest(item["function"]["description"])
            for item in approved_tool_specs(specs, bundle)}


def run_component_probe(output_dir: Path, *, repeats: int = 1,
                        registry_dir: Path | None = None, unified: bool = False) -> dict:
    """Business purpose: Compare each mutable Root harness component and re-probe a selective composition.

    Business rules:
    - Only fixed public DEV fixtures and native SCRIPTED runner; eight arms by default, ten when unified.
    - Source/model/config/inventory pins stay identical; skill/prompt/description drift must
      match the intervention; protected code remains byte-identical.
    - An unused component cannot establish improvement and production always keeps H0.

    Execution flow:
    1. Load public DEV cases, baseline bundle and protected-code fingerprints.
    2. Run baseline and each independent catalog component under its exact scoped bundle.
    3. Verify paired receipts and observed component use; retain only non-regressing improvements.
    4. Re-run the selected composition and persist a metadata-only blocked release report.

    Failure cases:
    - Invalid budgets, unexpected inventory or pin drift, malformed receipts and provider use reject.

    Side effects:
    - Writes local native benchmark artifacts and immutable research metadata only.
    """
    if type(repeats) is not int or not 1 <= repeats <= 3:
        raise ValueError("HARNESS_COMPONENT_BUDGET")
    cases = load_benchmark_cases(DEEPAGENTS_ROOT / "evals/fixtures/benchmark/cases.json",
                                 split="DEV", case_ids=DEV_CASE_IDS, include_fault_injection=False)
    if {case.case_id for case in cases} != set(DEV_CASE_IDS) or any(
        case.repo_pin.snapshot_kind != "SYNTHETIC_FIXTURE" for case in cases
    ):
        raise ValueError("HARNESS_COMPONENT_FIXTURE_DRIFT")
    config = RunConfig(mode="SCRIPTED", split="DEV", trials_per_case=repeats,
                       k_values=(1,), include_fault_injection=False)
    baseline = registered_instruction_reference()
    baseline_digest = instruction_content_digest(baseline)
    protected = {path: digest((DEEPAGENTS_ROOT / path).read_bytes()) for path in PROTECTED_FILES}
    base_tools = resolved_tool_hashes(baseline)
    output_dir.mkdir(parents=True, exist_ok=False)
    baseline_rows = None
    common = None
    baseline_manifest = None
    selected = []
    reports = {}
    registry = ResearchRegistry(registry_dir if registry_dir is not None else output_dir / "registry")
    baseline_id = None
    prior_hints = ()
    # The composed arm is a fresh run, never a sum of prior scores. Unified mode
    # evaluates Root instructions and the surrounding components against one baseline.
    families = UNIFIED_ROOT_COMPONENTS if unified else ROOT_COMPONENTS
    compose_arm = f"H{len(families) + 1}"
    arms = [("H0", ())] + [(f"H{i}", (item,)) for i, item in enumerate(families, 1)] + [(compose_arm, None)]
    for arm, components in arms:
        chosen = tuple(selected) if components is None else components
        candidate = build_component_bundle(baseline, baseline_digest, chosen)
        version = instruction_content_digest(candidate)
        changes = component_diff(baseline, candidate)
        permitted = {edit.entry for item in chosen for edit in CATALOG[item]}
        if set(changes) != permitted:
            raise ValueError("HARNESS_COMPONENT_UNEXPECTED_DIFF")
        tool_hashes = resolved_tool_hashes(candidate)
        with root_research_instruction_scope(candidate, version):
            run_benchmark(cases=cases, config=config, output_dir=output_dir, run_id=arm,
                          research_component_rehearsal=True)
        run_dir = output_dir / arm
        manifest = json.loads((run_dir / "manifest.json").read_bytes())
        rows = _paired_rows(run_dir, manifest)
        if (manifest.get("researchHarnessSha256") != version
                or manifest.get("researchResolvedToolGuidanceSha256") != tool_hashes
                or manifest.get("researchScriptedProfileSha256") != digest((DEEPAGENTS_ROOT / "evals/benchmark_runner.py").read_bytes())):
            raise ValueError("HARNESS_COMPONENT_EFFECTIVE_GUIDANCE_DRIFT")
        pinned = {key: manifest[key] for key in (
            "sourcePins", "model", "providerSettings", "runConfig", "expectedTrialInventory",
            "toolDescriptionsSha256", "researchScriptedProfileSha256",
        )}
        if common is None:
            common = pinned
            baseline_rows = rows
            baseline_manifest = manifest
        elif pinned != common or rows.keys() != baseline_rows.keys():
            raise ValueError("HARNESS_COMPONENT_PAIR_DRIFT")
        expected_prompts = {"assessment-root": digest(candidate.instruction("assessment-root.system")),
                            "repository-researcher": digest(candidate.instruction("repository-researcher.system"))}
        if manifest["promptsSha256"] != expected_prompts:
            raise ValueError("HARNESS_COMPONENT_PROMPT_DRIFT")
        expected_skills = {name: digest(candidate.instruction("skill." + name))
                           for name in baseline_manifest["availableSkillsSha256"]}
        if manifest["availableSkillsSha256"] != expected_skills:
            raise ValueError("HARNESS_COMPONENT_SKILL_DRIFT")
        if protected != {path: digest((DEEPAGENTS_ROOT / path).read_bytes()) for path in PROTECTED_FILES}:
            raise ValueError("HARNESS_COMPONENT_PROTECTED_CODE_DRIFT")
        uses = Counter()
        for row in rows.values():
            trace = json.loads((run_dir / str(row.trace_path)).read_bytes())
            uses["task"] += int(trace.get("taskCallCount", 0))
            for event in trace.get("toolCalls", []):
                name = event.get("name") or event.get("tool")
                if name in PROBE_TOOLS and name != "task" and event.get("status") == "OK":
                    uses[name] += 1
            uses["resume"] += int(row.stage == "RESUME_FINAL" and row.graph_executed)
        coverage = {
            Component.SKILLS: uses["load_assessment_skill"],
            Component.SUBAGENT: uses["task"],
            Component.TOOL_GUIDANCE: uses["read_file"] + uses["search_code_text"] + uses["record_search_coverage"],
            Component.DELEGATION: uses["task"],
            Component.MEMORY: uses["resume"] + uses["retrieve_shared_heuristics"],
            Component.PLANNING: uses["write_todos"],
            Component.ROOT_INVARIANT: sum(row.graph_executed for row in rows.values()),
            Component.ROOT_DOMAIN: sum(row.graph_executed for row in rows.values()),
        }
        gain = bool(chosen and all(coverage[item] > 0 for item in chosen)
                    and paired_diagnostic_gain(baseline_rows, rows))
        if arm != compose_arm and gain:
            selected.extend(chosen)
        common_pin = stable_hash({"benchmark": common, "protected": protected,
                                  "probeFamily": "UNIFIED_ROOT_ABLATION_V1" if unified else "ROOT_COMPONENT_ABLATION_V1"})
        record = ResearchVersion(
            component="ASSESSMENT_ROOT", base_bundle=baseline_digest, resolved_bundle=version,
            guidance=tuple("root_component_" + item.value for item in chosen),
            common_pins=common_pin, parent=baseline_id,
        )
        version_id = registry.put_version(record)
        if arm == "H0":
            baseline_id = version_id
            prior_hints = tuple(sorted({lesson.guidance for lesson in registry.matching_lessons(record)}))
        evidence_hash = stable_hash(sorted(row.trace_sha256 for row in rows.values()))
        if arm == compose_arm and gain:
            for guidance in record.guidance:
                registry.put_lesson(DiagnosticLesson(version=version_id, guidance=guidance,
                                                    evidence=evidence_hash, common_pins=common_pin))
        reports[arm] = {
            "versionSha256": version_id,
            "components": [item.value for item in chosen],
            "bundleSha256": version,
            "changedEntries": changes,
            "resolvedToolGuidanceSha256": tool_hashes,
            "changedToolGuidance": sorted(name for name in tool_hashes if tool_hashes[name] != base_tools[name]),
            "manifestSha256": manifest["manifestSha256"],
            "traceDigestsSha256": evidence_hash,
            "observedUse": {item.value: coverage[item] for item in chosen},
            "stageCount": len(rows),
            "passedCount": sum(row.passed for row in rows.values()),
            "authorityViolations": sum(row.authority_violation for row in rows.values()),
            "scriptedModelCalls": sum(row.usage.scripted_invocations for row in rows.values()),
            "latencyMs": sum(row.latency_ms for row in rows.values()),
            "pairedDiagnosticGain": gain,
        }
    report = {
        "mode": "SCRIPTED_NATIVE_COMPONENT_DIAGNOSTIC",
        "behavioralRehearsalOnly": True,
        "unifiedPromptAndComponents": unified,
        "baselineBundleSha256": baseline_digest,
        "commonPinsSha256": stable_hash(common),
        "protectedCodeSha256": protected,
        "protectedComponents": list(PROTECTED),
        "priorCandidateGuidance": list(prior_hints),
        "executions": len(arms) * len(cases) * repeats,
        "diagnosticSelection": compose_arm if reports[compose_arm]["pairedDiagnosticGain"] else "H0",
        "productionSelection": "H0",
        "releaseStatus": "BLOCKED",
        "semanticGainClaimed": False,
        "arms": reports,
    }
    save_runtime_manifest(output_dir / "component-harness-report.json",
                          {**report, "manifestSha256": stable_hash(report)})
    return report


def main() -> None:
    """Business purpose: Expose the bounded native component research experiment to developers.

    Business rules:
    - The command accepts no provider, customer repository, policy mutation or production options.

    Execution flow:
    1. Parse the new output directory and repetition limit.
    2. Run the native component diagnostic and print its metadata.

    Failure cases:
    - Invalid or incomplete experiments terminate with a nonzero process exit.

    Side effects:
    - Writes local research artifacts without production activation.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--registry-dir", type=Path, help="Reuse a trusted local research registry")
    parser.add_argument("--unified", action="store_true", help="Include Root invariant and domain prompt ablations")
    args = parser.parse_args()
    print(json.dumps(run_component_probe(args.output_dir, repeats=args.repeats,
                                         registry_dir=args.registry_dir, unified=args.unified), indent=2))


if __name__ == "__main__":
    main()
