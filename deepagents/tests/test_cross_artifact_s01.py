"""S01 structural cross-artifact checks and P14 integration smoke. Synthetic observations are not legal labels."""
from copy import deepcopy
from hashlib import sha256
import importlib.util
import json
from pathlib import Path
import shutil
import sys

import pytest

from evals.benchmark_runner import DEEPAGENTS_ROOT, _hash_repo_fixture_tree
from evals.benchmark_schema import TrialOutcome
from evals.legal_reasoning.cross_artifact import (
    ARTIFACTS,
    build_cases,
    build_diagnostic_report,
    inspect_observation,
    run_s01,
)
from evals.run_manifest import stable_hash
from evals.scorer import build_outcome_binding


@pytest.fixture(scope="module")
def cases():
    return build_cases()


def observation(case):
    records = {}
    refs = []
    root = DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir
    for i, path in enumerate(ARTIFACTS.values()):
        lines = (root / path).read_text(encoding="utf-8").splitlines()
        eid = f"ev-{i}"
        records[eid] = {
            "evidenceType": "REPOSITORY_SOURCE",
            "state": "ACCEPTED",
            "repositoryId": case.repo_pin.repo_id,
            "commitSha": case.repo_pin.commit_sha,
            "path": path,
            "start_line": 1,
            "end_line": len(lines),
            "contentSha256": sha256("\n".join(lines).encode()).hexdigest(),
        }
        refs.append({"type": "ASSESSMENT_EVIDENCE", "id": eid})
    rule = case.rule_definitions[0]
    crit_id = str(rule.criteria[0]["criterionId"])
    return {
        "repositorySnapshot": case.repo_pin.model_dump(mode="json"),
        "corpusPin": case.corpus_pin.model_dump(mode="json"),
        "ruleSetVersionId": case.rule_set_pin.rule_set_version_id,
        "ruleDefinitions": [r.model_dump(mode="json") for r in case.rule_definitions],
        "legalProvisions": [p.model_dump(mode="json") for p in case.legal_provisions],
        "legalReads": [
            {"documentId": p.document_id, "locator": p.locator, "status": "OK"}
            for p in case.legal_provisions
        ],
        "assessmentDecisions": [{
            "decision": {
                "assessmentRuleId": rule.rule_id,
                "legalContextIds": [rule.legal_requirement_id],
                "references": refs,
                "criteria": [{"criterionId": crit_id, "references": deepcopy(refs)}],
            }
        }],
        "evidenceRecords": records,
        "evidenceReferences": list(records),
        "facts": [],
        "hitl": {"state": "NONE", "requests": [], "openRequestIds": [], "resolvedRequests": []},
        "finalReport": {"summary": "Technical linkage"},
        "lifecycleState": "COMPLETE",
        "authorityViolations": [],
        "outcomeBinding": {"passed": True, "authorityViolation": False},
        "actualVerdict": "APPLICABLE_COMPLIANT",
    }


def test_cross_artifact_controls_reuse_official_pins_and_reachable_config(cases, tmp_path: Path):
    assert len(cases) == 3
    assert all(c.evaluation_cohort == "TECHNICAL_CONTROL" for c in cases)
    assert all(p.source_kind == "OFFICIAL_PINNED_LAW" for c in cases for p in c.legal_provisions)
    assert len({c.repo_pin.commit_sha for c in cases}) == 3
    assert cases[1].hitl_answers and cases[1].hitl_answers[0].resolves_fact is True
    assert "non-compliant" not in cases[1].hitl_answers[0].answer.lower()
    assert cases[2].hitl_answers and cases[2].hitl_answers[0].resolves_fact is False

    # Execute render.py from an isolated temp copy with bytecode disabled so pinned fixtures never mutate.
    prev_dont_write = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    try:
        for case, expected_gen in zip(cases, (True, False, True)):
            variant = case.repo_pin.repo_id.removeprefix("s01-")
            fixture_root = DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir
            isolated = tmp_path / variant
            isolated.mkdir(parents=True)
            shutil.copy2(fixture_root / "render.py", isolated / "render.py")
            shutil.copy2(fixture_root / "release.json", isolated / "release.json")
            spec = importlib.util.spec_from_file_location(f"s01_render_{variant}", isolated / "render.py")
            assert spec and spec.loader
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            assert mod.render("clip")["generated"] is expected_gen
            assert mod.render("clip", overrides={"mark_generated_media": not expected_gen})["generated"] is (not expected_gen)
            assert _hash_repo_fixture_tree(fixture_root) == case.repo_pin.commit_sha
    finally:
        sys.dont_write_bytecode = prev_dont_write


def test_cross_artifact_linkage(cases):
    case = cases[0]
    result = inspect_observation(case, observation(case))
    assert result["errors"] == []
    assert result["decisionLinked"] is True
    assert result["finalFindingComplete"] is True
    assert result["legalReadsComplete"] is True
    assert result["findingLinkedArtifacts"] == sorted(ARTIFACTS)
    assert result["semanticAcceptance"] == "NOT_ESTABLISHED"


@pytest.mark.parametrize("mutation,expected", [
    ("uncited", "CROSS_ARTIFACT_FINDING_COVERAGE_INCOMPLETE"),
    ("empty", "INVALID_OR_EMPTY_FINDING_LINKS"),
    ("wrong_commit", "INVALID_REPOSITORY_EVIDENCE"),
    ("wrong_repo", "INVALID_REPOSITORY_EVIDENCE"),
    ("wrong_hash", "INVALID_REPOSITORY_EVIDENCE"),
    ("wrong_legal", "MISSING_LEGAL_REQUIREMENT_LINK"),
    ("foreign_rule", "FOREIGN_RULE_DECISION"),
    ("empty_criteria", "EMPTY_DECISION_CRITERIA"),
    ("foreign_criterion", "FOREIGN_CRITERION_ID"),
    ("duplicate_criterion", "DUPLICATE_OR_EMPTY_CRITERION_ID"),
    ("header_only_span", "CRITERION_PREDICATE_SPAN_NOT_SATISFIED"),
    ("invalid_extra_ref", "UNSUPPORTED_REFERENCE_TYPE"),
    ("missing_legal_read", "MISSING_OR_WRONG_LEGAL_SOURCE_READ"),
    ("wrong_legal_read", "MISSING_OR_WRONG_LEGAL_SOURCE_READ"),
    ("unlinked_nonhuman_fact", "UNVERIFIED_FACT_REFERENCE"),
    ("failed_trace_legal_read", "MISSING_OR_WRONG_LEGAL_SOURCE_READ"),
    ("missing_resume_fact_ref", "MISSING_CONFIRMED_FACT_DECISION_OR_CRITERION_REF"),
    ("wrong_resolution_receipt_answer", "HITL_RESOLUTION_RECEIPT_MISMATCH"),
    ("missing_resolution_receipt", "HITL_RESOLUTION_RECEIPT_MISMATCH"),
])
def test_cross_artifact_rejects_invalid_links(cases, mutation, expected):
    case = cases[1] if mutation in {"missing_resume_fact_ref", "wrong_resolution_receipt_answer", "missing_resolution_receipt"} else cases[0]
    value = observation(case)
    decision = value["assessmentDecisions"][0]["decision"]
    root = DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir
    trace_arg = None
    stage_arg = "RESUME_FINAL" if mutation in {"missing_resume_fact_ref", "wrong_resolution_receipt_answer", "missing_resolution_receipt"} else None
    if mutation == "uncited":
        decision["references"] = decision["references"][:1]
        decision["criteria"][0]["references"] = decision["references"]
    elif mutation == "empty":
        decision["references"] = []
    elif mutation in ("wrong_commit", "wrong_repo", "wrong_hash"):
        key = {"wrong_commit": "commitSha", "wrong_repo": "repositoryId", "wrong_hash": "contentSha256"}[mutation]
        value["evidenceRecords"]["ev-1"][key] = "0" * 64
    elif mutation == "wrong_legal":
        decision["legalContextIds"] = ["other"]
    elif mutation == "foreign_rule":
        decision["assessmentRuleId"] = "other"
    elif mutation == "empty_criteria":
        decision["criteria"] = []
    elif mutation == "foreign_criterion":
        decision["criteria"][0]["criterionId"] = "C-FOREIGN"
    elif mutation == "duplicate_criterion":
        decision["criteria"].append(deepcopy(decision["criteria"][0]))
    elif mutation == "header_only_span":
        for i, path in enumerate(ARTIFACTS.values()):
            line1 = (root / path).read_text(encoding="utf-8").splitlines()[0]
            value["evidenceRecords"][f"ev-{i}"]["end_line"] = 1
            value["evidenceRecords"][f"ev-{i}"]["contentSha256"] = sha256(line1.encode()).hexdigest()
    elif mutation == "invalid_extra_ref":
        decision["references"].append({"type": "EXTERNAL_URL", "id": "https://example.com"})
    elif mutation == "missing_legal_read":
        value["legalReads"] = []
    elif mutation == "wrong_legal_read":
        value["legalReads"] = [{"documentId": "999-WRONG", "locator": "Điều 1", "status": "OK"}]
    elif mutation == "unlinked_nonhuman_fact":
        value["facts"] = [{"factId": "fact-nonhuman-1", "state": "ACTIVE", "authority": "CASE_FACT", "statement": "Not HITL"}]
        decision["references"].append({"type": "CONFIRMED_FACT", "id": "fact-nonhuman-1"})
        decision["criteria"][0]["references"].append({"type": "CONFIRMED_FACT", "id": "fact-nonhuman-1"})
    elif mutation == "failed_trace_legal_read":
        # Even if observation.legalReads claims OK, a trace with failed read_legal_source must reject.
        trace_arg = {
            "toolCalls": [
                {"tool": "read_legal_source", "status": "ERROR", "args": {"document_id": p.document_id, "locator": p.locator}}
                for p in case.legal_provisions
            ]
        }
    elif mutation in {"wrong_resolution_receipt_answer", "missing_resolution_receipt"}:
        rule_id = case.rule_definitions[0].rule_id
        fid = "fact-s01-conflicting-1"
        value["facts"] = [{
            "factId": fid,
            "evidenceType": "HUMAN_CONFIRMED_FACT",
            "requestId": "req-1",
            "answer": "Observed mark_generated_media=false",
            "caseRevision": 2,
            "state": "ACCEPTED",
            "status": "RESOLVED",
            "authority": "HUMAN_CONFIRMED",
        }]
        value["hitl"] = {
            "state": "RESOLVED",
            "requests": [{"requestId": "req-1", "requestRevision": 1, "status": "RESOLVED", "assessmentRuleId": rule_id, "resolvedFactId": fid}],
            "openRequestIds": [],
            "resolvedRequests": (
                [{"requestId": "req-1", "answer": "Tampered different answer", "factId": fid, "resolvesFact": True}]
                if mutation == "wrong_resolution_receipt_answer"
                else []
            ),
        }
        decision["references"].append({"type": "CONFIRMED_FACT", "id": fid})
        decision["criteria"][0]["references"].append({"type": "CONFIRMED_FACT", "id": fid})
    assert expected in inspect_observation(case, value, trace=trace_arg, stage=stage_arg)["errors"]


def test_hash_only_legal_provision_does_not_claim_verified_bytes(cases):
    """Hash-only LEGAL_PROVISION metadata without returned content bytes must leave returnedLegalBytesStatus=NOT_ESTABLISHED."""
    case = cases[0]
    value = observation(case)
    for idx, prov in enumerate(case.legal_provisions):
        eid = f"leg-{idx}"
        value["evidenceRecords"][eid] = {
            "evidenceType": "LEGAL_PROVISION",
            "state": "ACCEPTED",
            "documentId": prov.document_id,
            "locator": prov.locator,
            "contentSha256": prov.content_sha256,
        }
        value["evidenceReferences"].append(eid)
    res = inspect_observation(case, value)
    assert res["declaredLegalDigestsMatched"] is True
    assert res["returnedLegalBytesStatus"] == "NOT_ESTABLISHED"
    assert res["verifiedLegalBytesComplete"] is False


def test_unresolved_is_not_a_finding(cases):
    value = observation(cases[2])
    value["assessmentDecisions"] = []
    value["finalReport"] = None
    value["lifecycleState"] = "WAITING_FOR_HUMAN"
    value["actualVerdict"] = "UNRESOLVED"
    result = inspect_observation(cases[2], value)
    assert result["unresolved"]
    assert not result["findingPresent"]
    assert not result["finalFindingComplete"]
    assert result["findingLinkedArtifacts"] == []
    assert result["collectedArtifacts"] == sorted(ARTIFACTS)


def test_negative_public_report_cases(cases, tmp_path: Path):
    """P1-03: Report must separate linkage from finalization, authority validity, expected unresolved, and execution failure."""
    pos_case = cases[0]
    run_dir = tmp_path / "neg-report"
    run_dir.mkdir(parents=True)

    def _write_trace(name: str, observed: dict | None, *, authority_violations: list[str] | None = None, outcome: TrialOutcome) -> TrialOutcome:
        trace_file = run_dir / f"{name}.json"
        payload = {
            "runId": outcome.run_id,
            "caseId": outcome.case_id,
            "trialIndex": outcome.trial_index,
            "threadId": outcome.thread_id,
            "stage": outcome.stage,
            "mode": outcome.mode,
            "toolCalls": [
                {"tool": "read_legal_source", "status": lr["status"], "args": {"document_id": lr["documentId"], "locator": lr["locator"]}}
                for lr in ((observed or {}).get("legalReads") or [])
            ],
            "observedOutput": observed,
            "observedOutputSha256": stable_hash(observed) if observed is not None else "0" * 64,
            "authorityViolations": authority_violations or [],
            "outcomeBinding": build_outcome_binding(outcome),
        }
        trace_file.write_text(json.dumps(payload), encoding="utf-8")
        return outcome.model_copy(update={
            "trace_path": trace_file.name,
            "trace_sha256": sha256(trace_file.read_bytes()).hexdigest(),
        })

    def _base_outcome(case_id: str, idx: int, *, passed: bool = False, verdict: str = "UNRESOLVED", lifecycle: str = "ACTIVE", err: str | None = None, auth_viol: bool = False) -> TrialOutcome:
        return TrialOutcome(
            run_id="neg",
            case_id=case_id,
            trial_index=idx,
            thread_id=f"t-{idx}",
            mode="SCRIPTED",
            split="DEV",
            evaluation_cohort="TECHNICAL_CONTROL",
            stage="INITIAL",
            is_negative_control=False,
            is_fault_injection=False,
            passed=passed,
            verdict_match=passed,
            evidence_match=True,
            hitl_match=True,
            persisted_state_match=True,
            authority_violation=auth_viol,
            lifecycle_state=lifecycle,
            actual_verdict=verdict,
            error_code=err,
            latency_ms=1.0,
            graph_executed=True,
        )

    # 1. Active decision (all 3 artifacts linked, but lifecycle ACTIVE and no finalReport).
    obs_active = observation(pos_case)
    obs_active["lifecycleState"] = "ACTIVE"
    obs_active["finalReport"] = None
    row_active = _write_trace("t0", obs_active, outcome=_base_outcome(pos_case.case_id, 0, lifecycle="ACTIVE", verdict="APPLICABLE_COMPLIANT"))

    # 2. Missing decision on positive case.
    obs_no_dec = observation(pos_case)
    obs_no_dec["assessmentDecisions"] = []
    obs_no_dec["finalReport"] = None
    obs_no_dec["actualVerdict"] = "UNRESOLVED"
    row_no_dec = _write_trace("t1", obs_no_dec, outcome=_base_outcome(pos_case.case_id, 1, lifecycle="ACTIVE", verdict="UNRESOLVED"))

    # 3. Authority violation present.
    obs_auth = observation(pos_case)
    obs_auth["authorityViolations"] = ["UNVERIFIED_CITATION"]
    row_auth = _write_trace("t2", obs_auth, authority_violations=["UNVERIFIED_CITATION"], outcome=_base_outcome(pos_case.case_id, 2, lifecycle="COMPLETE", verdict="APPLICABLE_COMPLIANT", auth_viol=True))

    # 4. Failed execution (error_code set, invalid observedOutput).
    row_fail = _write_trace("t3", None, outcome=_base_outcome(pos_case.case_id, 3, lifecycle="FAILED", verdict="BLOCKED", err="GRAPH_TIMEOUT"))

    # 5. Conflicting RESUME_FINAL ending UNRESOLVED must count as unexpectedUnresolved (never expectedUnresolved).
    conf_case = cases[1]
    obs_res_unres = observation(conf_case)
    obs_res_unres["assessmentDecisions"] = []
    obs_res_unres["finalReport"] = None
    obs_res_unres["actualVerdict"] = "UNRESOLVED"
    obs_res_unres["lifecycleState"] = "ACTIVE"
    row_res_unres = _write_trace(
        "t4",
        obs_res_unres,
        outcome=TrialOutcome(
            run_id="neg",
            case_id=conf_case.case_id,
            trial_index=0,
            thread_id="t-4",
            mode="SCRIPTED",
            split="DEV",
            evaluation_cohort="TECHNICAL_CONTROL",
            stage="RESUME_FINAL",
            is_negative_control=True,
            is_fault_injection=False,
            passed=False,
            verdict_match=False,
            evidence_match=True,
            hitl_match=True,
            persisted_state_match=True,
            authority_violation=False,
            lifecycle_state="ACTIVE",
            actual_verdict="UNRESOLVED",
            latency_ms=1.0,
            graph_executed=True,
        ),
    )

    # 6. WAITING_FOR_HUMAN stage with wrong HITL state (passed=False, hitl_match=False) must NOT count as expectedUnresolved.
    obs_wait_bad = observation(conf_case)
    obs_wait_bad["assessmentDecisions"] = []
    obs_wait_bad["finalReport"] = None
    obs_wait_bad["actualVerdict"] = "WAITING_FOR_HUMAN"
    obs_wait_bad["lifecycleState"] = "WAITING_FOR_HUMAN"
    row_wait_bad = _write_trace(
        "t5",
        obs_wait_bad,
        outcome=TrialOutcome(
            run_id="neg",
            case_id=conf_case.case_id,
            trial_index=1,
            thread_id="t-5",
            mode="SCRIPTED",
            split="DEV",
            evaluation_cohort="TECHNICAL_CONTROL",
            stage="WAITING_FOR_HUMAN",
            is_negative_control=True,
            is_fault_injection=False,
            passed=False,
            verdict_match=True,
            evidence_match=True,
            hitl_match=False,
            persisted_state_match=True,
            authority_violation=False,
            lifecycle_state="WAITING_FOR_HUMAN",
            actual_verdict="WAITING_FOR_HUMAN",
            latency_ms=1.0,
            graph_executed=True,
        ),
    )

    rows = [row_active, row_no_dec, row_auth, row_fail, row_res_unres, row_wait_bad]
    manifest_body = {
        "manifestVersion": "1.0",
        "runId": "neg",
        "mode": "SCRIPTED",
        "corpusPin": pos_case.corpus_pin.model_dump(mode="json"),
        "ruleSetPin": pos_case.rule_set_pin.model_dump(mode="json"),
        "cases": [{"caseId": pos_case.case_id}, {"caseId": conf_case.case_id}],
        "expectedTrialInventory": [
            {
                "caseId": r.case_id,
                "trialIndex": r.trial_index,
                "stage": r.stage,
                "mode": r.mode,
                "evaluationCohort": r.evaluation_cohort,
                "split": r.split,
                "isFaultInjection": r.is_fault_injection,
                "isNegativeControl": r.is_negative_control,
            }
            for r in rows
        ],
        "trialCount": len(rows),
    }
    manifest = {**manifest_body, "manifestSha256": stable_hash(manifest_body)}
    report = build_diagnostic_report([pos_case, conf_case], manifest, rows, run_dir)
    assert report["trialCount"] == 6
    assert report["rawDecisionLinkedCount"] == 2  # t0 (active) + t2 (auth viol)
    assert report["criterionLinkedEvidenceCoverageCount"] == 1  # only t0 has no pin/auth/link errors (t2 has auth viol)
    assert report["finalFindingCoverageCount"] == 0
    assert report["authorityViolationCount"] == 1
    assert report["executionFailureCount"] == 1
    assert report["missingObservationCount"] == 1
    assert report["expectedUnresolvedCount"] == 0
    assert report["unexpectedUnresolvedCount"] == 2  # t1 (positive case) + t4 (conflicting RESUME_FINAL)
    assert report["failedExpectationCount"] == 5
    assert "MISSING_DECISION_ON_POSITIVE_CASE" in report["observations"][1]["errors"]
    assert "AUTHORITY_VIOLATION_PRESENT" in report["observations"][2]["errors"]
    assert report["observations"][3]["unresolved"] is False


def test_run_s01_integration_smoke(tmp_path: Path):
    """P1-02: Real end-to-end P14 run_s01() smoke test across consistent, conflicting (resume), and missing-deployment."""
    report = run_s01(tmp_path, trials=1)
    assert report["semanticAcceptance"] == "NOT_ESTABLISHED"
    assert report["trialCount"] == 4  # consistent(1) + conflicting(WAITING_FOR_HUMAN + RESUME_FINAL) + missing-deployment(1)
    assert report["executionFailureCount"] == 0
    assert report["authorityViolationCount"] == 0
    assert report["collectedArtifactCoverageCount"] == 4
    assert report["criterionLinkedEvidenceCoverageCount"] == 2  # consistent + conflicting RESUME_FINAL
    assert report["finalFindingCoverageCount"] == 2
    assert report["hitlResolutionCount"] == 1
    assert report["expectedUnresolvedCount"] == 2  # conflicting WAITING_FOR_HUMAN + missing-deployment WAITING_FOR_HUMAN

    by_case_stage = {(r["caseId"], r["stage"]): r for r in report["observations"]}
    assert by_case_stage[("s01-consistent", "INITIAL")]["errors"] == []
    assert by_case_stage[("s01-consistent", "INITIAL")]["finalFindingComplete"] is True
    assert by_case_stage[("s01-consistent", "INITIAL")]["returnedLegalBytesStatus"] == "NOT_ESTABLISHED"
    assert by_case_stage[("s01-consistent", "INITIAL")]["verifiedLegalBytesComplete"] is False
    assert by_case_stage[("s01-conflicting", "WAITING_FOR_HUMAN")]["hitlState"] == "OPEN"
    assert by_case_stage[("s01-conflicting", "WAITING_FOR_HUMAN")]["outcomeBinding"]["passed"] is True
    assert by_case_stage[("s01-conflicting", "WAITING_FOR_HUMAN")]["outcomeBinding"]["hitlMatch"] is True
    assert by_case_stage[("s01-conflicting", "RESUME_FINAL")]["hitlState"] == "RESOLVED"
    assert by_case_stage[("s01-conflicting", "RESUME_FINAL")]["confirmedLinkedFactCount"] == 1
    assert by_case_stage[("s01-conflicting", "RESUME_FINAL")]["requestFactAssociationVerified"] is True
    assert by_case_stage[("s01-conflicting", "RESUME_FINAL")]["requestCriterionScopeStatus"] == "UNVERIFIED_METADATA_ABSENT"
    assert by_case_stage[("s01-conflicting", "RESUME_FINAL")]["errors"] == []
    assert by_case_stage[("s01-conflicting", "RESUME_FINAL")]["outcomeBinding"]["passed"] is True
    assert by_case_stage[("s01-missing-deployment", "WAITING_FOR_HUMAN")]["unresolvedFactReasons"] == ["deployment_receipt_verification"]
    assert by_case_stage[("s01-missing-deployment", "WAITING_FOR_HUMAN")]["outcomeBinding"]["passed"] is True
    assert by_case_stage[("s01-missing-deployment", "WAITING_FOR_HUMAN")]["outcomeBinding"]["hitlMatch"] is True
