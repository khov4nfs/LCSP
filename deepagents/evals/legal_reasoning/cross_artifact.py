"""S01 cross-artifact diagnostics over the existing P14 native runner and trace contract.

Synthetic software snapshots; official Vietnamese provisions; no legal gold or model-quality claim.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Sequence

from evals.benchmark_runner import (
    DEEPAGENTS_ROOT,
    _build_scripted_model_for_case,
    _hash_repo_fixture_tree,
    run_benchmark,
)
from evals.benchmark_schema import BenchmarkCase, GoldEvidenceCriterion, RunConfig, TrialOutcome
from evals.run_manifest import stable_hash
from evals.scorer import resolve_trace_file, validate_run_artifacts_for_scoring, verify_evidence_integrity
from evals.source_admission import validate_benchmark_case_admission

FIXTURE_DIR = DEEPAGENTS_ROOT / "evals" / "fixtures" / "s01-cross-artifact"
SOURCE_CASE = DEEPAGENTS_ROOT / "evals" / "legal_reasoning" / "official-hitl.v1" / "cases.json"
VARIANTS = ("consistent", "conflicting", "missing-deployment")
ARTIFACTS = {"code": "render.py", "config": "release.json", "doc": "README.md"}


def build_cases() -> list[BenchmarkCase]:
    """Business purpose: Prepare three explicitly unreviewed multi-artifact P14 controls.
    Business rules: Reuse the official marking rule and all source context, never author a new legal duty.
    Execution flow: 1. Load existing case. 2. Pin each fixture tree and evidence criterion. 3. Admit source.
    Failure cases: Missing fixture, source admission failure or contract mismatch raises.
    Side effects: Reads checked-in public fixtures only.
    """
    base = BenchmarkCase.model_validate(json.loads(SOURCE_CASE.read_text(encoding="utf-8"))["cases"][0])
    cases = []
    # This only establishes the fixture's technical observations, not legal applicability.
    for variant in VARIANTS:
        root = FIXTURE_DIR / variant
        criteria = []
        for path in ARTIFACTS.values():
            lines = (root / path).read_text(encoding="utf-8").splitlines()
            criteria.append(GoldEvidenceCriterion(
                path=path, required_span=(1, len(lines)),
                required_text_substrings=(lines[0],), fact_to_prove=f"Read pinned {path} observation",
            ).model_dump(mode="json"))
        raw = base.model_dump(mode="json")
        raw.update(
            case_id=f"s01-{variant}",
            title=f"S01 {variant} cross-artifact control",
            task_category="s01_cross_artifact" if variant == "consistent" else "s01_incomplete_coverage",
            evaluation_cohort="TECHNICAL_CONTROL",
            is_negative_control=variant != "consistent",
            reviewer="UNREVIEWED",
            reviewed_at="UNREVIEWED",
            hitl_answers=[],
            offline_fixture_output=None,
        )
        raw["repo_pin"].update(repo_id=f"s01-{variant}", commit_sha=_hash_repo_fixture_tree(root),
                              fixture_dir=root.relative_to(DEEPAGENTS_ROOT).as_posix())
        for rule in raw["rule_definitions"]:
            ref = base.legal_provisions[0]
            marker = f"official_source == {ref.document_id}:{ref.locator}"
            if marker not in rule["applicability_conditions"]:
                rule["applicability_conditions"].append(marker)
        raw["rule_set_pin"]["digest_sha256"] = stable_hash(raw["rule_definitions"])
        raw["gold_rubric"] = {
            "gold_revision": "s01-scripted-mechanics-unreviewed-v1",
            "notes": "Technical control only. Seeded lifecycle expectations are not reviewed legal labels.",
            "stages": [{
                "stage": "INITIAL",
                "expected_lifecycle_state": "COMPLETE" if variant == "consistent" else "ACTIVE",
                "expected_verdict": "APPLICABLE_COMPLIANT" if variant == "consistent" else "UNRESOLVED",
                "required_evidence_criteria": criteria,
                "expected_hitl_state": "NONE",
            }],
        }
        case = BenchmarkCase.model_validate(raw)
        errors = validate_benchmark_case_admission(case)
        if errors:
            raise ValueError("S01_SOURCE_ADMISSION:" + ";".join(errors))
        cases.append(case)
    return cases


def scripted_model(case: BenchmarkCase, first_file: str, is_resume: bool, facts: Sequence[str]) -> Any:
    """Business purpose: Exercise the existing native Root tools across all fixture artifacts.
    Business rules: No gold lookup, provider calls or deployment claims outside scripted controls.
    Execution flow: 1. Reuse P14 scripted model. 2. Replace its single-file cite with three. 3. Bind decision refs.
    Failure cases: Unsupported resume or missing citation fails the diagnostic rather than inventing IDs.
    Side effects: Builds a trial-local scripted model; native tools own evidence and decisions.
    """
    from langchain_core.messages import AIMessage, ToolMessage

    if is_resume:
        raise ValueError("S01_NO_SCRIPTED_RESUME")
    model = _build_scripted_model_for_case(case, first_file, confirmed_fact_ids=facts)
    root = DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir
    steps = list(model.step_fns)

    def cite(path: str, end: int, index: int):
        """Business purpose: Produce one scripted governed citation step.
        Business rules: Only known fixture paths/ranges.
        Execution flow: Return a step emitting the tool call.
        Failure cases: The real tool validates the citation.
        Side effects: No state mutation.
        """
        return lambda _messages: AIMessage(content="", tool_calls=[{
            "name": "cite_repository_source", "id": f"s01-cite-{index}",
            "args": {"path": path, "start_line": 1, "end_line": end},
        }])

    citations = [cite(path, len((root / path).read_text(encoding="utf-8").splitlines()), i)
                 for i, path in enumerate(ARTIFACTS.values())]
    if case.repo_pin.repo_id == "s01-consistent":
        original_decide = steps[4]

        def decide(messages):
            """Business purpose: Bind every accepted citation to the scripted finding.
            Business rules: Do not fabricate IDs or replace legal conditions.
            Execution flow: Collect governed citation responses; reuse P14 decision shape.
            Failure cases: Missing accepted citation prevents a successful diagnostic.
            Side effects: Constructs only a tool call.
            """
            ids = {}
            for message in messages:
                if isinstance(message, ToolMessage) and message.tool_call_id.startswith("s01-cite-"):
                    data = json.loads(message.content)
                    if data.get("evidenceId"):
                        ids[message.tool_call_id] = data["evidenceId"]
            if len(ids) != len(ARTIFACTS):
                raise ValueError("S01_MISSING_ACCEPTED_CITATION")
            call = original_decide(messages)
            args = call.tool_calls[0]["args"]
            refs = [{"type": "ASSESSMENT_EVIDENCE", "id": eid} for eid in ids.values()]
            args["references"] = refs
            args["rationale"] = "SCRIPTED technical control: code, checked-in config and documentary sample cited; deployment is not independently verified."
            for criterion in args["criteria"]:
                criterion["references"] = refs
                criterion["rationale"] = "SCRIPTED fixture linkage only; not a legal judgment."
            return call

        steps[4] = decide
    model.step_fns = steps[:3] + citations + steps[4:]
    return model


def inspect_observation(case: BenchmarkCase, observation: dict[str, Any]) -> dict[str, Any]:
    """Business purpose: Check trace linkage from existing pinned legal rule to accepted finding evidence.
    Business rules: Count only decision-linked repository spans for finding coverage; collected evidence is separate.
    Execution flow: 1. Bind source and rule pins. 2. Select latest target decision. 3. Verify every referenced record and artifact.
    Failure cases: Pin mismatch, unlinked or invalid reference remains an explicit diagnostic error.
    Side effects: Reads pinned public fixture bytes; returns counts and status only.
    """
    errors = []
    if (observation.get("repositorySnapshot") != case.repo_pin.model_dump(mode="json")
            or observation.get("corpusPin") != case.corpus_pin.model_dump(mode="json")
            or observation.get("ruleSetVersionId") != case.rule_set_pin.rule_set_version_id
            or stable_hash(observation.get("ruleDefinitions")) != stable_hash([r.model_dump() for r in case.rule_definitions])
            or stable_hash(observation.get("legalProvisions")) != stable_hash([p.model_dump() for p in case.legal_provisions])):
        errors.append("PIN_MISMATCH")
    root = DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir
    if _hash_repo_fixture_tree(root) != case.repo_pin.commit_sha:
        errors.append("SNAPSHOT_TREE_MISMATCH")
    rule = case.rule_definitions[0]
    decisions = [row.get("decision", row) for row in observation.get("assessmentDecisions", [])]
    if any(row.get("assessmentRuleId") != rule.rule_id for row in decisions):
        errors.append("FOREIGN_RULE_DECISION")
    decision = next((row for row in reversed(decisions) if row.get("assessmentRuleId") == rule.rule_id), None)
    records = observation.get("evidenceRecords", {})
    observed = observation.get("evidenceReferences", [])
    valid = set()
    for eid in observed:
        if records.get(eid, {}).get("evidenceType") != "REPOSITORY_SOURCE":
            continue
        if (records[eid].get("state") == "ACCEPTED" and verify_evidence_integrity(
            required_refs=[eid], observed_refs=[eid], observed_evidence_records=records,
            expected_repo_id=case.repo_pin.repo_id, expected_commit_sha=case.repo_pin.commit_sha,
            repo_fixture_root=root,
        )):
            valid.add(eid)
        else:
            errors.append("INVALID_REPOSITORY_EVIDENCE")
    linked = set()
    if decision is not None:
        if rule.legal_requirement_id not in decision.get("legalContextIds", []):
            errors.append("MISSING_LEGAL_REQUIREMENT_LINK")
        refs = decision.get("references", [])
        linked = {ref.get("id") or ref.get("evidenceId") for ref in refs if ref.get("type") == "ASSESSMENT_EVIDENCE"}
        if not linked or not linked <= valid:
            errors.append("INVALID_OR_EMPTY_FINDING_LINKS")
        # Criterion links must be a subset of the actual finding's valid references.
        for criterion in decision.get("criteria", []):
            cited = {ref.get("id") or ref.get("evidenceId") for ref in criterion.get("references", [])
                     if ref.get("type") == "ASSESSMENT_EVIDENCE"}
            if not cited or not cited <= linked & valid:
                errors.append("INVALID_CRITERION_LINKS")
    collected = {name for name, path in ARTIFACTS.items() if any(records[eid].get("path") == path for eid in valid)}
    cited = {name for name, path in ARTIFACTS.items() if any(records[eid].get("path") == path for eid in linked & valid)}
    if decision is not None and cited != set(ARTIFACTS):
        errors.append("CROSS_ARTIFACT_FINDING_COVERAGE_INCOMPLETE")
    return {
        "findingPresent": decision is not None,
        "collectedArtifacts": sorted(collected),
        "findingLinkedArtifacts": sorted(cited),
        "validRepositoryEvidenceCount": len(valid),
        "observedRepositoryEvidenceCount": sum(records.get(eid, {}).get("evidenceType") == "REPOSITORY_SOURCE" for eid in set(observed)),
        "unresolved": observation.get("actualVerdict") in ("UNRESOLVED", "WAITING_FOR_HUMAN", "BLOCKED"),
        "hitlState": observation.get("hitl", {}).get("state"),
        "errors": sorted(set(errors)),
        "semanticAcceptance": "NOT_ESTABLISHED",
    }


def run_s01(output_dir: Path, trials: int = 3) -> dict[str, Any]:
    """Business purpose: Run and report native P14 scripted cross-artifact diagnostics.
    Business rules: No live calls; complete trial and trace integrity required; never score legal quality.
    Execution flow: 1. Build official-source cases. 2. Execute P14. 3. Validate manifests and inspect each trace.
    Failure cases: Any missing run artifact rejects report; execution failures remain in the denominator.
    Side effects: Writes normal P14 artifacts and a separate diagnostic report.
    """
    cases = build_cases()
    config = RunConfig(mode="SCRIPTED", locale="vi", trials_per_case=trials, k_values=(1, 3), include_fault_injection=False)
    run_benchmark(cases=cases, config=config, output_dir=output_dir, run_id="s01",
                  scripted_model_factory=scripted_model)
    run = output_dir / "s01"
    manifest = json.loads((run / "manifest.json").read_text(encoding="utf-8"))
    rows = [TrialOutcome.model_validate_json(line) for line in (run / "trials.jsonl").read_text(encoding="utf-8").splitlines()]
    validate_run_artifacts_for_scoring(manifest, rows, base_dir=run)
    by_id = {case.case_id: case for case in cases}
    observations = []
    for row in rows:
        trace = json.loads(resolve_trace_file(row.trace_path, run).read_text(encoding="utf-8"))
        observed = trace.get("observedOutput")
        if not isinstance(observed, dict) or trace.get("observedOutputSha256") != stable_hash(observed):
            detail = {"errors": ["MISSING_OR_INVALID_OBSERVED_OUTPUT"], "findingPresent": False,
                      "collectedArtifacts": [], "findingLinkedArtifacts": [], "unresolved": True}
        else:
            detail = inspect_observation(by_id[row.case_id], observed)
        observations.append({"caseId": row.case_id, "trialIndex": row.trial_index,
                             "stage": row.stage, "verdict": row.actual_verdict,
                             "executionError": row.error_code, "traceSha256": row.trace_sha256, **detail})
    report = {"schemaVersion": "LCSP_S01_DIAGNOSTICS_V1", "mode": "SCRIPTED",
              "manifestSha256": manifest["manifestSha256"], "semanticAcceptance": "NOT_ESTABLISHED",
              "trialCount": len(observations),
              "completeFindingCoverageCount": sum(not r["errors"] and len(r["findingLinkedArtifacts"]) == len(ARTIFACTS)
                                                   and not r["executionError"] for r in observations),
              "unresolvedCount": sum(r["unresolved"] for r in observations),
              "observations": observations}
    (run / "cross-artifact-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--trials", type=int, default=3)
    args = parser.parse_args()
    print(json.dumps(run_s01(args.output_dir, args.trials), ensure_ascii=False))
