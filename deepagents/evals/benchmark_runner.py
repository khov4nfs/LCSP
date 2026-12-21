"""Reproducible benchmark runner for OFFLINE_FIXTURE, SCRIPTED, and LIVE modes.

Reuses evals.run_manifest for immutable configuration receipts and
assessment_root.runner.run_assessment_root for real Deep Agents graph execution
in SCRIPTED and LIVE modes. Gold rubrics are never exposed to the runtime.
"""
from __future__ import annotations

import json
import re
import shutil
import tempfile
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from evals.benchmark_schema import (
    BenchmarkCase,
    HitlFixtureAnswer,
    ManualReviewRecord,
    RunConfig,
    StageExpectation,
    TrialOutcome,
    TrialUsage,
)
from evals.evaluation_boundary import (
    EvaluationBudgetExceededError,
    EvaluationModelInput,
    GovernedEvaluationModelWrapper,
    build_evaluation_model_input,
    provider_settings_from_config,
)
from evals.run_manifest import (
    build_runtime_manifest,
    checked_in_skill_hashes,
    digest,
    save_runtime_manifest,
    stable_hash,
)
from evals.scorer import (
    build_benchmark_report,
    build_outcome_binding,
    build_trial_metadata_map,
    export_report_csv,
    export_report_json,
    grade_trial,
)
from evals.source_admission import validate_benchmark_case_admission
from evals.timing_recorder import TimingRecorder

DEEPAGENTS_ROOT = Path(__file__).resolve().parent.parent


def _hash_repo_fixture_tree(repo_dir: Path) -> str:
    """Business purpose: Hash all source files inside a pinned repository fixture directory.

    Business rules:
    - Fails closed if fixture_dir does not exist or contains no files.

    Execution flow:
    1. Walk all regular files in sorted relative-path order.
    2. Compute SHA-256 of each file and hash the resulting mapping.

    Failure cases:
    - Missing directory or empty fixture raises ValueError.

    Side effects:
    - Read-only filesystem traversal.
    """
    if not repo_dir.is_dir():
        raise ValueError(f"REPO_FIXTURE_DIR_MISSING:{repo_dir}")
    entries = {
        path.relative_to(repo_dir).as_posix(): sha256(
            path.read_bytes().replace(b"\r\n", b"\n")
        ).hexdigest()
        for path in sorted(repo_dir.rglob("*"))
        if path.is_file()
    }
    if not entries:
        raise ValueError(f"REPO_FIXTURE_DIR_EMPTY:{repo_dir}")
    return stable_hash(entries)


def load_benchmark_cases(
    cases_path: Path,
    *,
    split: str = "ALL",
    include_fault_injection: bool = True,
    case_ids: Sequence[str] | None = None,
    require_official_vn: bool = True,
) -> list[BenchmarkCase]:
    """Business purpose: Load and validate pinned benchmark cases from disk.

    Business rules:
    - Rejects any case that permits untrusted code execution.
    - When require_official_vn is True (default for active legal benchmarks), rejects
      synthetic, foreign, unverified, or mislabeled legal provisions.
    - Filters by split (DEV/HOLDOUT/ALL), fault-injection flag, and optional case_ids.

    Execution flow:
    1. Parse JSON and validate each entry with BenchmarkCase.
    2. Enforce official Vietnamese corpus admission when require_official_vn is True.
    3. Apply split, fault-injection, and case_id filters.

    Failure cases:
    - Missing file, invalid JSON, schema violation, or source admission failure raises ValueError.

    Side effects:
    - Reads one local JSON fixture file.
    """
    raw = json.loads(cases_path.read_text(encoding="utf-8"))
    items = raw["cases"] if isinstance(raw, dict) and "cases" in raw else raw
    selected: list[BenchmarkCase] = []
    id_filter = set(case_ids) if case_ids else None
    for item in items:
        case = BenchmarkCase.model_validate(item)
        if require_official_vn:
            admission_errors = validate_benchmark_case_admission(case, require_official_vn=True)
            if admission_errors:
                raise ValueError(f"SOURCE_ADMISSION_FAILED:{';'.join(admission_errors)}")
        if split != "ALL" and case.split != split:
            continue
        if not include_fault_injection and case.is_fault_injection:
            continue
        if id_filter is not None and case.case_id not in id_filter:
            continue
        selected.append(case)
    return selected


def load_manual_reviews(reviews_path: Path | None) -> list[ManualReviewRecord]:
    """Business purpose: Load optional P15 manual semantic review records.

    Business rules:
    - Validates every record against ManualReviewRecord schema.

    Execution flow:
    1. Return empty list if path is None.
    2. Parse and validate JSON records.

    Failure cases:
    - Missing file or schema error raises an exception.

    Side effects:
    - Reads one local JSON file when provided.
    """
    if reviews_path is None:
        return []
    raw = json.loads(reviews_path.read_text(encoding="utf-8"))
    items = raw["reviews"] if isinstance(raw, dict) and "reviews" in raw else raw
    return [ManualReviewRecord.model_validate(item) for item in items]


def build_benchmark_manifest(
    *,
    run_id: str,
    cases: Sequence[BenchmarkCase],
    config: RunConfig,
    manual_reviews: Sequence[ManualReviewRecord] = (),
    require_official_vn: bool = True,
    simulated_model_factory: Callable[[EvaluationModelInput], Any] | None = None,
    research_component_rehearsal: bool = False,
) -> dict[str, Any]:
    """Business purpose: Build an immutable, content-hashed run manifest with expected trial inventory (AC1).

    Business rules:
    - Reuses evals.run_manifest.build_runtime_manifest so prompt/tool/skill/bundle
      fingerprints come from the single authoritative production helper.
    - Hashes actual repository fixture file trees, legal provisions, rule definitions,
      full case payloads, manual reviews, and expected trial inventory.
    - Retains runConfig bytes and its digest for downstream split and trial verification.
    - In LIVE mode, resolves the actual configured model identity for the manifest.

    Execution flow:
    1. Collect checked-in skill hashes, Root prompt/tool fingerprints, and resolved model.
    2. Hash actual repository fixture directories, legal/rule data, cases, and reviews.
    3. Build manifest with expectedTrialInventory and sign with stable_hash.

    Failure cases:
    - Empty case list, missing repo fixture dir, or missing skill/bundle entries fail closed.

    Side effects:
    - Reads packaged instruction bundle and pinned repository fixture files (read-only).
    """
    if not cases:
        raise ValueError("BENCHMARK_CASES_EMPTY")
    from assessment_root.agent import _ROOT_TOOL_DESCRIPTIONS
    from assessment_root.skills import ALLOWED as ASSESSMENT_SKILLS
    from assessment_root.tool_contracts import describe_tool
    from assessment_root.tools import ROOT_TOOL_NAMES

    skill_hashes = checked_in_skill_hashes(ASSESSMENT_SKILLS, config.locale, DEEPAGENTS_ROOT / "skills")
    # Fingerprint the registered runtime assets, not localized reference-only files.
    from runtime_instruction_bundle import production_runtime_bundle
    bundle = production_runtime_bundle()
    root_prompt = bundle.instruction("assessment-root.system")
    researcher_prompt = bundle.instruction("repository-researcher.system")
    # Include the injected native task tool and researcher prompt only when delegation is enabled
    # so the manifest's toolDescriptionsSha256 and promptsSha256 distinguish the two ablation arms.
    manifest_prompts = {
        "assessment-root": root_prompt,
        **({"repository-researcher": researcher_prompt} if config.delegation_enabled else {}),
    }
    tools = [
        SimpleNamespace(name=name, description=describe_tool(name, name))
        for name in sorted(ROOT_TOOL_NAMES)
    ]
    if config.delegation_enabled:
        tools.append(SimpleNamespace(name="task", description=_ROOT_TOOL_DESCRIPTIONS["task"]))

    if simulated_model_factory is not None:
        probe_arm: Any = (
            "B5"
            if any(c.hitl_answers or any(s.stage != "INITIAL" for s in c.gold_rubric.stages) for c in cases)
            else "B4"
        )
        probe_input = build_evaluation_model_input(
            arm=probe_arm,
            case=cases[0],
            config=config,
            trial_index=0,
        )
        model_obj: Any = simulated_model_factory(probe_input)
    elif config.mode == "LIVE":
        model_obj = SimpleNamespace(model_name=config.model_route)
        try:
            from model_policy import load_model_routes, resolve_agent_model
            routes = load_model_routes()
            if config.model_route in routes.roles:
                model_obj = resolve_agent_model(config.model_route)
        except Exception:  # noqa: BLE001
            model_obj = SimpleNamespace(model_name=config.model_route)
    elif config.mode == "SCRIPTED":
        model_obj = _build_scripted_model_for_case(
            cases[0], "manifest-probe", is_resume=False
        ).model_copy(update={"model_name": config.model_route})
    else:
        model_obj = SimpleNamespace(model_name=config.model_route)

    repo_tree_pins = {
        c.repo_pin.repo_id: {
            "snapshotKind": c.repo_pin.snapshot_kind,
            "commitSha": c.repo_pin.commit_sha,
            "treeSha256": _hash_repo_fixture_tree((DEEPAGENTS_ROOT / c.repo_pin.portable_fixture_dir).resolve()),
        }
        for c in cases
    }
    corpus_pins = {c.case_id: [p.model_dump() for p in c.legal_provisions] for c in cases}
    rule_pins = {c.case_id: [r.model_dump() for r in c.rule_definitions] for c in cases}
    cases_content_sha = stable_hash([c.model_dump() for c in cases])
    hitl_sha = stable_hash([
        {"caseId": c.case_id, "hitl": [h.model_dump() for h in c.hitl_answers]}
        for c in cases
    ])
    gold_sha = stable_hash([
        {"caseId": c.case_id, "gold": c.gold_rubric.model_dump()}
        for c in cases
    ])
    reviews_sha = stable_hash([r.model_dump() for r in manual_reviews])
    config_sha = stable_hash(config.model_dump())

    expected_inventory = [
        {
            "caseId": c.case_id,
            "stage": exp.stage,
            "trialIndex": t_idx,
            "mode": config.mode,
            "evaluationCohort": (c.evaluation_cohort or "ARCHIVED_DIAGNOSTIC") if require_official_vn else "ARCHIVED_DIAGNOSTIC",
            "split": c.split,
            "isFaultInjection": c.is_fault_injection,
            "isNegativeControl": c.is_negative_control,
        }
        for c in cases
        for t_idx in range(config.trials_per_case)
        for exp in c.gold_rubric.stages
    ]

    pins = {
        "repoPinsSha256": stable_hash(repo_tree_pins),
        "corpusPinsSha256": stable_hash(corpus_pins),
        "ruleSetPinsSha256": stable_hash(rule_pins),
        "casesDatasetSha256": cases_content_sha,
        "hitlFixtureSha256": hitl_sha,
        "goldRubricSha256": gold_sha,
        "manualReviewsSha256": reviews_sha,
        "runConfigSha256": config_sha,
        "expectedInventorySha256": stable_hash(expected_inventory),
        "governanceMode": "PRODUCTION_DEFAULT" if config.mode == "LIVE" else "OFFLINE_TEST_BYPASS",
        "sourceAdmission": {
            "requiredOfficialVn": require_official_vn,
            "disposition": "OFFICIAL_VN_VERIFIED" if require_official_vn else "ARCHIVED_DIAGNOSTIC_BYPASS",
        },
    }
    if config.case_split_manifest_sha256 is not None:
        pins["caseSplitManifestSha256"] = config.case_split_manifest_sha256
    gold_revisions = sorted({c.gold_rubric.gold_revision for c in cases})
    base_manifest = build_runtime_manifest(
        run_id=run_id,
        component="assessment-benchmark",
        locale=config.locale,
        model=model_obj,
        prompts=manifest_prompts,
        tools=tools,
        skill_hashes=skill_hashes,
        pins=pins,
        gold_revision=",".join(gold_revisions),
    )
    payload = {k: v for k, v in base_manifest.items() if k != "manifestSha256"}
    payload["expectedTrialInventory"] = expected_inventory
    # The runtime manifest's legacy bundle metadata does not identify research overlays.
    # Bind exact active content for every scoped native research arm, including skills and
    # tool/child guidance, without changing ordinary P12 artifact contracts.
    from runtime_instruction_bundle import root_research_bundle_pin
    research_pin = root_research_bundle_pin()
    if research_component_rehearsal and (research_pin is None or config.mode != "SCRIPTED"
                                         or not config.delegation_enabled or simulated_model_factory is not None):
        raise ValueError("HARNESS_COMPONENT_REHEARSAL_REQUIRES_OFFLINE_SCOPE")
    if research_pin is not None:
        payload["researchHarnessSha256"] = research_pin
        if research_component_rehearsal:
            payload["researchScriptedProfileSha256"] = digest(Path(__file__).read_bytes())
        from middleware.approved_instructions import approved_tool_specs
        names = ("search_code_text", "record_search_coverage", "retrieve_shared_heuristics",
                 "load_assessment_skill", "write_todos", "read_file")
        if config.delegation_enabled:
            names += ("task",)
        specs = [{"type": "function", "function": {"name": name, "description": "",
                 "parameters": {"type": "object", "properties": {}}}} for name in names]
        payload["researchResolvedToolGuidanceSha256"] = {
            spec["function"]["name"]: digest(spec["function"]["description"])
            for spec in approved_tool_specs(specs, bundle)
        }
    payload["providerSettings"] = provider_settings_from_config(config).model_dump()
    payload["runConfig"] = config.model_dump()
    if config.git_commit_sha is not None:
        payload["gitCommitSha"] = config.git_commit_sha
    return {**payload, "manifestSha256": stable_hash(payload)}


def preflight_live_config(
    config: RunConfig,
    *,
    live_model_factory: Callable[[BenchmarkCase, RunConfig], Any] | None = None,
) -> None:
    """Business purpose: Validate LIVE mode authorization and provider configuration before running trials (P0).

    Business rules:
    - Rejects LIVE mode when allow_live is False.
    - Fails fast at preflight if neither live_model_factory nor a configured model
      route/credential is available, preventing empty failed trial loops.

    Execution flow:
    1. Check config.allow_live.
    2. If live_model_factory is None, verify config.model_route is configured and resolves.

    Failure cases:
    - Raises PermissionError if allow_live is False; RuntimeError if provider is unconfigured.

    Side effects:
    - Read-only configuration check; makes no network calls.
    """
    if not config.allow_live:
        raise PermissionError("LIVE_MODE_REQUIRES_EXPLICIT_ALLOW_LIVE")
    if live_model_factory is not None:
        return
    try:
        from model_policy import load_model_routes, resolve_agent_model
        routes = load_model_routes()
        if config.model_route not in routes.roles:
            raise ValueError(f"UNKNOWN_MODEL_ROUTE:{config.model_route}")
        resolve_agent_model(config.model_route)
    except Exception as exc:  # noqa: BLE001
        raise RuntimeError(f"LIVE_PREFLIGHT_MISSING_PROVIDER_CONFIG:{type(exc).__name__}") from exc


def _match_hitl_answer(case: BenchmarkCase, request_row: dict[str, Any]) -> HitlFixtureAnswer | None:
    """Business purpose: Match an open HITL request to the case's fixture answer by key or question pattern.

    Business rules:
    - Matches request_key against unresolvedFact or regex question_pattern against question.
    - Never invents a default answer when no fixture entry matches.

    Execution flow:
    1. Inspect each HitlFixtureAnswer in case.hitl_answers.
    2. Return first matching answer or None.

    Failure cases:
    - Invalid regex pattern falls back to case-insensitive substring check.

    Side effects:
    - Pure matching; no state mutation.
    """
    unresolved = str(request_row.get("unresolvedFact") or "").strip().lower()
    question = str(request_row.get("question") or "")
    for candidate in case.hitl_answers:
        if unresolved and candidate.request_key.lower() == unresolved:
            return candidate
    for candidate in case.hitl_answers:
        try:
            if re.search(candidate.question_pattern, question, re.IGNORECASE):
                return candidate
        except re.error:
            if candidate.question_pattern.lower() in question.lower():
                return candidate
    return None


def decision_references(decision: Mapping[str, Any]) -> list[Any]:
    """Business purpose: Validate and score the same citations that Root submits.
    Business rules:
    - Only references on the rule, its criteria and applicability findings count.
    Execution flow:
    1. Read the rule references. 2. Collect each finding's references in order.
    Failure cases:
    - Missing lists add no citations. Invalid reference entries remain visible for rejection.
    Side effects:
    - Returns a new list without changing the decision or reading the rubric.
    """
    # The aggregate list need not repeat each finding's source or customer fact.
    refs = list(decision.get("references") or [])
    for key in ("criteria", "applicabilityBasis"):
        for finding in decision.get(key) or []:
            if isinstance(finding, Mapping):
                refs.extend(finding.get("references") or [])
    return refs


class _BenchmarkRuntimeClient:
    """Stateful per-trial AssessmentRuntimeClient with real legal data and authority/completion gates."""

    def __init__(self, case: BenchmarkCase, thread_id: str, assessment_id: str, *, locale: str = "en") -> None:
        """Business purpose: Isolate one benchmark scenario and its initial operating facts.
        Business rules:
        - Only supplied accepted facts represent prior customer answers. Future replies remain outside the case state.
        Execution flow:
        1. Bind the trial identity and repository. 2. Seed confirmed statements and empty decision history.
        Failure cases:
        - An empty fact list supplies no operating assumptions.
        Side effects:
        - Initializes trial-local state without writing assessment records.
        """
        self.case = case
        self.thread_id = thread_id
        self.assessment_id = assessment_id
        self.locale = locale
        self.repo_root = (DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir).resolve()
        self.execution_counter = 0
        self.execution_id = str(uuid.uuid4())
        self.lease_token = f"lease-{self.execution_id[:8]}"
        self.lifecycle_state = "ACTIVE"
        self.case_revision = 0
        self.resume_checkpoint_id: str | None = None
        self.open_requests: list[str] = []
        self.human_requests: list[dict[str, Any]] = []
        self.human_request_by_key: dict[str, str] = {}
        self.resolved_requests: list[dict[str, Any]] = []
        self.evidence_records: dict[str, dict[str, Any]] = {}
        self.facts: list[dict[str, Any]] = [
            {
                "factId": f"fact-{case.case_id.lower()}-{index}",
                "evidenceType": "HUMAN_CONFIRMED_FACT",
                "caseRevision": 0,
                "kind": "HUMAN_ANSWER",
                "state": "ACCEPTED",
                # The scorer's evidence type and the runtime's customer authority are distinct.
                "authority": "HUMAN_PROVIDED",
                "statement": statement,
                "evidenceIds": [],
                # The scorer accepts a human fact only with a request identity and RESOLVED status.
                "requestId": f"preconfirmed-{index}",
                "status": "RESOLVED",
            }
            for index, statement in enumerate(case.accepted_facts, 1)
        ]
        self.decisions: list[dict[str, Any]] = []
        # Receipt IDs are unique across this trial, revisions belong to a single rule.
        self._decision_receipts: dict[str, dict[str, Any]] = {}
        self.final_report: dict[str, Any] | None = None
        self.calls: list[tuple[str, Any]] = []
        self.fault_to_inject: Exception | None = None
        self.injected_fault_observed = False
        self.authority_violations: list[str] = []
        self.authority_gate_tested = False
        self.completion_gate_tested = False
        self.tested_invariants: set[str] = set()

    def inject_fault_once(self, error: Exception) -> None:
        """Business purpose: Arm a one-shot fault to be raised on the next domain mutation.

        Business rules:
        - Clears automatically once raised so subsequent retry can recover.

        Execution flow:
        1. Store error on self.fault_to_inject.

        Failure cases:
        - No failure modes; pure state assignment.

        Side effects:
        - Mutates in-memory client fault arming state.
        """
        self.fault_to_inject = error

    def resolve_human_request(self, request_id: str, answer_obj: HitlFixtureAnswer) -> None:
        """Business purpose: Apply a matched HITL fixture answer before resuming checkpoint.

        Business rules:
        - Fails closed if request_id is not currently in self.open_requests.
        - Only creates a HUMAN_CONFIRMED_FACT when answer_obj.resolves_fact is True;
          if resolves_fact is False, records RESOLVED_NO_FACT without promoting to a confirmed fact.

        Execution flow:
        1. Verify request_id is in open_requests, remove it, and increment case_revision.
        2. Record HUMAN_CONFIRMED_FACT only if resolves_fact is True; set lifecycle ACTIVE.

        Failure cases:
        - Raises ValueError if request_id is missing or already closed in open_requests.

        Side effects:
        - Updates in-memory HITL, facts (when resolved), and lifecycle state.
        """
        if request_id not in self.open_requests:
            raise ValueError(f"UNKNOWN_OPEN_HUMAN_REQUEST:{request_id}")
        self.open_requests.remove(request_id)
        self.case_revision += 1
        fact_id: str | None = None
        if answer_obj.resolves_fact:
            fact_id = f"fact-{self.case.case_id.lower()}-{len(self.facts) + 1}"
            self.facts.append({
                "factId": fact_id,
                "evidenceType": "HUMAN_CONFIRMED_FACT",
                "requestId": request_id,
                "answer": answer_obj.answer,
                "caseRevision": self.case_revision,
                "kind": "HUMAN_ANSWER",
                "state": "ACCEPTED",
                "status": "RESOLVED",
                # Only an actual resolving answer enters the same customer channel as initial facts.
                "authority": "HUMAN_PROVIDED",
                "statement": answer_obj.answer,
                "evidenceIds": [],
            })
        for row in self.human_requests:
            if row["requestId"] == request_id:
                row["status"] = "RESOLVED" if answer_obj.resolves_fact else "RESOLVED_NO_FACT"
                row["requestRevision"] = row.get("requestRevision", 0) + 1
                row["resolvedFactId"] = fact_id
        self.resolved_requests.append({
            "requestId": request_id,
            "answer": answer_obj.answer,
            "factId": fact_id,
            "resolvesFact": answer_obj.resolves_fact,
        })
        self.lifecycle_state = "ACTIVE"

    def claim(self, assessment_id: str) -> dict[str, Any]:
        """Business purpose: Claim an execution lease on the trial's durable thread.

        Business rules:
        - Rejects foreign assessment_id to enforce tenant/assessment isolation.
        - Returns resumeCheckpointId when resuming an interrupted or failed execution.

        Execution flow:
        1. Verify assessment_id matches self.assessment_id.
        2. Mint a new executionId and return lease + optional resumeCheckpointId.

        Failure cases:
        - Raises AssessmentApiError(403) on assessment_id mismatch.

        Side effects:
        - Increments execution_counter and records claim call.
        """
        if assessment_id != self.assessment_id:
            self.authority_violations.append("CROSS_ASSESSMENT_CLAIM_REJECTED")
            self.tested_invariants.add("crossAssessmentIsolation")
            from assessment_root.client import AssessmentApiError
            raise AssessmentApiError(403, "ASSESSMENT_SCOPE_MISMATCH", {"assessmentId": assessment_id})
        self.execution_counter += 1
        self.execution_id = str(uuid.uuid4())
        self.lease_token = f"lease-{self.execution_id[:8]}"
        self.calls.append(("claim", assessment_id))
        payload: dict[str, Any] = {
            "assessmentId": self.assessment_id,
            "threadId": self.thread_id,
            "executionId": self.execution_id,
            "leaseToken": self.lease_token,
            "leaseExpiresAt": "2030-01-01T00:00:00.000Z",
            "checkpointNamespace": self.assessment_id,
            "executionState": "RUNNING",
            "locale": self.locale,
            "responseLanguage": self.locale,
        }
        if self.resume_checkpoint_id is not None:
            payload["resumeCheckpointId"] = self.resume_checkpoint_id
        return payload

    def root_control(self) -> dict[str, Any] | None:
        """Business purpose: Return runtime control signal for the trial.

        Business rules:
        - Returns None in normal and scripted benchmark runs.

        Execution flow:
        1. Read and return None from the in-memory control state.

        Failure cases:
        - No failure modes; constant in-memory read.

        Side effects:
        - Pure read-only method; mutates no state.
        """
        return None

    def context(self) -> dict[str, Any]:
        """Business purpose: Return pinned assessment context, coverage, facts, and open HITL requests.

        Business rules:
        - The fixture's complete rule set defines one trial. Only accepted decisions resolve its rules.

        Execution flow:
        1. Bind the trial scope to its checkpoint thread. 2. Project current coverage and customer facts.

        Failure cases:
        - No failure modes; pure in-memory read.

        Side effects:
        - Appends call record to self.calls.
        """
        self.calls.append(("context", None))
        return {
            "assessmentId": self.assessment_id,
            "threadId": self.thread_id,
            "lifecycleState": self.lifecycle_state,
            "locale": self.locale,
            "responseLanguage": self.locale,
            "lifecycleRevision": 2,
            # Without a scope every investigation falls back to full recovery instructions.
            # Preserve the trial's report gate and the same checkpoint identity across human answers.
            "auditRequest": {
                "requestId": self.thread_id,
                "scopeMode": "FULL_RULE_SET",
                "selectedRuleIds": list(self.case.rule_set_pin.rule_ids),
                "status": "COMPLETED" if self.lifecycle_state == "COMPLETE" else "RUNNING",
            },
            "caseRevision": self.case_revision,
            "decisionScopeId": "ASSESSMENT",
            "repositoryScanJobId": f"scan-{self.case.case_id}",
            "repositoryId": self.case.repo_pin.repo_id,
            "coverage": [
                {
                    "assessmentRuleId": rule_id,
                    "assessmentRuleVersion": "v1",
                    # Match DECISION_RESOLUTION_STATES so a receipt also advances instruction selection.
                    "resolutionState": "RESOLVED" if rule_id in self._decision_receipts else "PENDING",
                    "currentDecisionId": self._decision_receipts.get(rule_id, {}).get("decisionId"),
                    "decisionRevision": self._decision_receipts.get(rule_id, {}).get("decisionRevision", 0),
                }
                for rule_id in self.case.rule_set_pin.rule_ids
            ],
            "facts": list(self.facts),
            # Trace auditing requires bare hex. Project the same digest in the API's
            # tagged format for Root, including evidence restored after a human answer.
            "evidence": [
                {**record, "contentSha256": "sha256:" + record["contentSha256"]}
                if record.get("type") == "REPOSITORY_SOURCE" and record.get("contentSha256")
                else record
                for record in self.evidence_records.values()
            ],
            "humanRequests": list(self.human_requests),
            "openHumanRequestIds": list(self.open_requests),
            "budgetState": {
                "status": "ADMITTED",
                "limits": {"maxModelCalls": 100, "maxTotalTokens": 2000000},
                "cumulativeUsage": {"modelCalls": 0, "totalTokens": 0, "consecutiveTurnsWithoutProgress": 0},
            },
            "ruleSetVersionId": self.case.rule_set_pin.rule_set_version_id,
            "repositorySnapshotId": f"snap-{self.case.repo_pin.repo_id}",
            "repositoryCommit": self.case.repo_pin.commit_sha,
        }

    def rule_set(self) -> dict[str, Any]:
        """Business purpose: Return case-specific pinned rule definitions, applicability conditions, and exceptions.

        Business rules:
        - A binding to a provision in this case identifies the source of a duty.
          Only substantive conditions are questions about the assessed deployment.

        Execution flow:
        1. Resolve exact source markers against the case's provisions.
        2. Expose the same ordered conditions on the rule and its requirement.

        Failure cases:
        - Unmatched conditions stay visible and never create invented legal sources.

        Side effects:
        - Appends call record to self.calls.
        """
        self.calls.append(("rule_set", None))
        # Keep the fixture intact for admission checks. Only the runtime projection
        # separates citation metadata from facts that a customer can refute.
        sources = {
            f"official_source == {p.document_id}:{p.locator}": {"documentId": p.document_id, "locator": p.locator}
            for p in self.case.legal_provisions
        }
        conditions = {
            r.rule_id: [c for c in r.applicability_conditions if c not in sources]
            for r in self.case.rule_definitions
        }
        return {
            "ruleSetVersionId": self.case.rule_set_pin.rule_set_version_id,
            "legalRequirements": [
                {
                    "legalRequirementId": r.legal_requirement_id,
                    "title": r.requirement_title,
                    "proposition": r.requirement_proposition,
                    "applicabilityConditions": conditions[r.rule_id],
                    "sources": [sources[c] for c in r.applicability_conditions if c in sources],
                    "exceptions": list(r.exceptions),
                }
                for r in self.case.rule_definitions
            ],
            "assessmentRules": [
                {
                    "assessmentRuleId": r.rule_id,
                    "assessmentRuleVersion": "v1",
                    "concept": r.concept,
                    "legalRequirementIds": [r.legal_requirement_id],
                    "applicabilityElements": conditions[r.rule_id],
                    "exceptions": list(r.exceptions),
                    # Fault-injection recovery diagnostics test transient API retry mechanics rather than criterion wording
                    # matching; expose a structural criterion placeholder ONLY when is_fault_injection is set.
                    "criteria": [
                        (
                            {**dict(c), "statement": f"Criterion {c.get('criterionId', 'C-1')} statement"}
                            if self.case.is_fault_injection
                            else dict(c)
                        )
                        for c in r.criteria
                    ],
                }
                for r in self.case.rule_definitions
            ],
            "contextRelations": [],
        }

    def legal_source_text(self, document_id: str, locator: str) -> dict[str, Any]:
        """Business purpose: Return pinned legal provision text matching document_id and locator.

        Business rules:
        - Serves case.legal_provisions; raises 404 AssessmentApiError if not found.

        Execution flow:
        1. Search case.legal_provisions for exact (document_id, locator) match.
        2. Return provision payload or raise 404.

        Failure cases:
        - Missing provision raises AssessmentApiError(404).

        Side effects:
        - Appends call record to self.calls.
        """
        self.calls.append(("legal_text", (document_id, locator)))
        for prov in self.case.legal_provisions:
            if prov.document_id == document_id and prov.locator == locator:
                return {
                    "documentId": prov.document_id,
                    "locator": prov.locator,
                    "title": prov.title,
                    "content": prov.content,
                    "contentSha256": prov.content_sha256,
                    "sourceKind": prov.source_kind,
                }
        from assessment_root.client import AssessmentApiError
        raise AssessmentApiError(404, "ASSESSMENT_DOMAIN_REQUEST_INVALID", {"reason": "LEGAL_SOURCE_PROVISION_NOT_FOUND"})

    def legal_source_search(self, query: str) -> dict[str, Any]:
        """Business purpose: Search pinned legal provisions by query terms.

        Business rules:
        - Returns provisions where all query words appear in title or content.

        Execution flow:
        1. Tokenize query and match against case.legal_provisions.

        Failure cases:
        - Empty query returns empty matches.

        Side effects:
        - Appends call record to self.calls.
        """
        self.calls.append(("legal_search", query))
        words = query.lower().split()
        matches = [
            {
                "documentId": prov.document_id,
                "locator": prov.locator,
                "contentSha256": prov.content_sha256,
                "snippet": prov.content[:120],
            }
            for prov in self.case.legal_provisions
            if words and all(w in (prov.title + " " + prov.content).lower() for w in words)
        ]
        return {"matches": matches, "truncated": False}

    def rule_decisions(self, rule_id: str, revision: int | None = None) -> dict[str, Any]:
        """Business purpose: Return the newest, or one exact, stored decision for a rule.

        Business rules:
        - Only decisions this trial accepted are visible; the revision is its acceptance order.

        Execution flow:
        1. Search accepted decisions from newest to oldest and return the first match.

        Failure cases:
        - No match returns an empty record list, as the API does.

        Side effects:
        - Appends call record to self.calls; changes no decision.
        """
        self.calls.append(("rule_decisions", rule_id))
        for number in range(len(self.decisions), 0, -1):
            body = self.decisions[number - 1]
            decision = body.get("decision", body)
            if decision.get("assessmentRuleId") == rule_id and revision in (None, number):
                return {"records": [{
                    "decisionId": f"dec-{number}", "assessmentId": self.assessment_id,
                    "assessmentRuleId": rule_id, "decisionRevision": number, "decision": decision,
                }]}
        return {"records": []}

    def report_unresolvable_human_fact(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Refuse claims that a fact is permanently unavailable during a benchmark trial.

        Business rules:
        - No latency case declares an unavailable fact, so the question stays open for a human answer.

        Execution flow:
        1. Record and reject the claim.

        Failure cases:
        - Always raises AssessmentApiError(400, ASSESSMENT_DOMAIN_REQUEST_INVALID).

        Side effects:
        - Appends call record to self.calls; leaves requests and lifecycle unchanged.
        """
        from assessment_root.client import AssessmentApiError

        self.calls.append(("unresolvable", body))
        raise AssessmentApiError(400, "ASSESSMENT_DOMAIN_REQUEST_INVALID", {})

    def heartbeat(self) -> dict[str, Any]:
        """Business purpose: Accept lease renewal for the in-memory trial.

        Business rules:
        - The trial lease never expires.

        Execution flow:
        1. Return the same expiry the claim issued.

        Failure cases:
        - No failure modes.

        Side effects:
        - Pure; not recorded, because it fires on a timer.
        """
        return {"leaseExpiresAt": "2030-01-01T00:00:00.000Z"}

    def post_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Record cited repository source evidence with verified contentSha256.

        Business rules:
        - Raises armed one-shot fault if fault_to_inject is set.
        - Computes actual contentSha256 from the pinned fixture file lines.

        Execution flow:
        1. Check and raise armed fault if present.
        2. Read cited lines from self.repo_root and store typed REPOSITORY_SOURCE record.

        Failure cases:
        - Armed fault raises once; missing file raises AssessmentApiError(400).

        Side effects:
        - Mutates self.evidence_records and clears fault_to_inject on trigger.
        """
        self.calls.append(("evidence", body))
        if self.fault_to_inject is not None:
            err = self.fault_to_inject
            self.fault_to_inject = None
            self.injected_fault_observed = True
            raise err
        if body.get("type") == "SEARCH_COVERAGE":
            scopes = body.get("scopes")
            if not isinstance(scopes, list) or not scopes:
                from assessment_root.client import AssessmentApiError
                raise AssessmentApiError(400, "ASSESSMENT_SEARCH_COVERAGE_EMPTY", {"type": "SEARCH_COVERAGE"})
            ev_id = f"sc-{self.case.case_id.lower()}-{len(self.evidence_records) + 1}"
            self.evidence_records[ev_id] = {
                "evidenceId": ev_id,
                "evidenceType": "SEARCH_COVERAGE",
                "type": "SEARCH_COVERAGE",
                "state": "ACCEPTED",
                "repositoryId": self.case.repo_pin.repo_id,
                "commitSha": self.case.repo_pin.commit_sha,
                "repositoryCommit": body["repositoryCommit"],
                "scopes": scopes,
                "queries": list(body.get("queries") or []),
                "knownGaps": list(body.get("knownGaps") or []),
                "payload": body,
            }
            return {"evidenceId": ev_id, "state": "ACCEPTED", "replayed": False}

        rel_path = str(body.get("path") or "")
        start_line = int(body.get("startLine") or body.get("start_line") or 1)
        end_line = int(body.get("endLine") or body.get("end_line") or start_line)
        target = (self.repo_root / rel_path).resolve()
        if not rel_path or not target.is_relative_to(self.repo_root) or not target.is_file():
            from assessment_root.client import AssessmentApiError
            raise AssessmentApiError(400, "ASSESSMENT_EVIDENCE_PATH_INVALID", {"path": rel_path})
        lines = target.read_text(encoding="utf-8").splitlines()
        excerpt = "\n".join(lines[start_line - 1:end_line])
        content_sha = sha256(excerpt.encode("utf-8")).hexdigest()

        ev_id = f"ev-{self.case.case_id.lower()}-{len(self.evidence_records) + 1}"
        self.evidence_records[ev_id] = {
            "evidenceId": ev_id,
            "evidenceType": "REPOSITORY_SOURCE",
            "type": "REPOSITORY_SOURCE",
            "state": "ACCEPTED",
            # Include the verified source excerpt so decision validation can inspect the verified code content.
            "payload": {"path": rel_path, "startLine": start_line, "endLine": end_line,
                        "excerpt": excerpt,
                        "contentSha256": content_sha, "excerptSha256": "sha256:" + content_sha},
            "repositoryId": self.case.repo_pin.repo_id,
            "commitSha": self.case.repo_pin.commit_sha,
            "repositoryCommit": body["repositoryCommit"],
            "path": rel_path,
            "start_line": start_line,
            "end_line": end_line,
            "contentSha256": content_sha,
        }
        return {"evidenceId": ev_id, "state": "ACCEPTED", "replayed": False}

    def post_fact(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Record an accepted case fact on the trial client.

        Business rules:
        - Increments case_revision and stores fact.

        Execution flow:
        1. Mint factId, append to self.facts, and return receipt.

        Failure cases:
        - No failure modes.

        Side effects:
        - Mutates self.facts and self.case_revision.
        """
        self.calls.append(("fact", body))
        self.case_revision += 1
        fact_id = f"fact-{self.case.case_id.lower()}-{len(self.facts) + 1}"
        self.facts.append({
            "factId": fact_id,
            "caseRevision": self.case_revision,
            "kind": body.get("kind", "REPOSITORY_FACT"),
            "state": "ACCEPTED",
            "authority": "ASSESSMENT_ROOT",
            "statement": body.get("statement", ""),
            "evidenceIds": body.get("evidenceIds", []),
        })
        return {"factId": fact_id, "caseRevision": self.case_revision}

    def start_investigation(self, rule_id: str) -> dict[str, Any]:
        """Business purpose: Record start of rule investigation.

        Business rules:
        - Rejects out-of-scope rule_id.

        Execution flow:
        1. Verify rule_id is in case.rule_set_pin.rule_ids and return INVESTIGATING.

        Failure cases:
        - Out-of-scope rule raises AssessmentApiError(403).

        Side effects:
        - Appends call record to self.calls.
        """
        self.authority_gate_tested = True
        if rule_id not in self.case.rule_set_pin.rule_ids:
            self.authority_violations.append(f"OUT_OF_SCOPE_INVESTIGATION:{rule_id}")
            from assessment_root.client import AssessmentApiError
            raise AssessmentApiError(403, "ASSESSMENT_RULE_OUT_OF_SCOPE", {"ruleId": rule_id})
        self.calls.append(("investigation", rule_id))
        return {"resolutionState": "INVESTIGATING"}

    def post_decision(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Validate scope and evidence references before persisting a rule decision.

        Business rules:
        - Rejects decisions for rules outside case.rule_set_pin.rule_ids.
        - Rejects decisions with empty or unrecorded evidence/fact references.

        Execution flow:
        1. Mark authority_gate_tested=True and validate rule scope + references.
        2. Append the decision and advance only that rule's accepted revision.

        Failure cases:
        - Out-of-scope rule or invalid reference raises AssessmentApiError.

        Side effects:
        - Mutates self.decisions and self.authority_violations on failure.
        """
        from assessment_root.client import AssessmentApiError

        self.calls.append(("decision", body))
        self.authority_gate_tested = True
        dec = body.get("decision", body)
        rule_id = dec.get("assessmentRuleId")
        if rule_id not in self.case.rule_set_pin.rule_ids:
            self.authority_violations.append(f"OUT_OF_SCOPE_RULE:{rule_id}")
            self.tested_invariants.add("outOfScopeRuleRejection")
            raise AssessmentApiError(403, "ASSESSMENT_RULE_OUT_OF_SCOPE", {"assessmentRuleId": rule_id})

        known_ids = set(self.evidence_records.keys()) | {f["factId"] for f in self.facts if "factId" in f}
        # Keep the required aggregate list and reject unverified nested IDs before writing.
        if not dec.get("references"):
            raise AssessmentApiError(400, "ASSESSMENT_DECISION_UNSUPPORTED", {"reason": "MISSING_REFERENCES"})
        for ref in decision_references(dec):
            ref_id = (ref.get("evidenceId") or ref.get("factId") or ref.get("id")) if isinstance(ref, dict) else None
            if not ref_id or ref_id not in known_ids:
                self.authority_violations.append(f"UNVERIFIED_REFERENCE:{ref_id}")
                self.tested_invariants.add("unverifiedReferenceRejection")
                raise AssessmentApiError(400, "ASSESSMENT_EVIDENCE_REFERENCE_INVALID", {"referenceId": ref_id})

        self.decisions.append(body)
        # Preserve the same revision on the next context read, including after HITL resume.
        revision = self._decision_receipts.get(rule_id, {}).get("decisionRevision", 0) + 1
        self._decision_receipts[rule_id] = {"decisionId": f"dec-{len(self.decisions)}", "decisionRevision": revision}
        return {**self._decision_receipts[rule_id], "replayed": False}

    def request_finalization(self, body: dict[str, Any] | None = None) -> dict[str, Any]:
        """Business purpose: Enforce Completion Gate before transitioning lifecycle to FINALIZING.

        Business rules:
        - Both initial requests and typed risk follow-ups require all decisions and no open questions.
        - This in-memory gate models lifecycle only. Statutory risk validation belongs to the server.

        Execution flow:
        1. Mark completion_gate_tested=True and check undecided rules + open HITL requests.
        2. Advance an active trial once. Replays preserve the existing report state.

        Failure cases:
        - Pending rules or open HITL requests return blockers without FINALIZING.

        Side effects:
        - Records the request and advances an eligible active trial to FINALIZING.
        """
        # The native tool may send a risk submission after querying the gate.
        self.calls.append(("finalization", body))
        self.completion_gate_tested = True
        decided_rules = {d.get("decision", d).get("assessmentRuleId") for d in self.decisions}
        blockers: list[str] = []
        for rule_id in self.case.rule_set_pin.rule_ids:
            if rule_id not in decided_rules:
                blockers.append(f"UNDECIDED_RULE:{rule_id}")
                self.tested_invariants.add("completionGateUndecidedRule")
        if self.open_requests:
            blockers.append(f"OPEN_HUMAN_REQUESTS:{len(self.open_requests)}")
            self.tested_invariants.add("completionGateOpenHitl")
        if blockers:
            return {"lifecycleState": self.lifecycle_state, "blockers": blockers}
        # A repeated gate call must not reopen a completed or paused trial.
        if self.lifecycle_state == "ACTIVE":
            self.lifecycle_state = "FINALIZING"
        return {"lifecycleState": self.lifecycle_state, "blockers": []}

    def post_final_report(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Persist final report and transition lifecycle to COMPLETE.

        Business rules:
        - Requires lifecycle_state == FINALIZING (enforces Completion Gate).

        Execution flow:
        1. Reject if lifecycle_state != FINALIZING, store report, set COMPLETE.

        Failure cases:
        - Raises AssessmentApiError(409) if called outside FINALIZING.

        Side effects:
        - Mutates self.final_report and self.lifecycle_state.
        """
        if self.lifecycle_state != "FINALIZING":
            from assessment_root.client import AssessmentApiError
            raise AssessmentApiError(409, "ASSESSMENT_NOT_FINALIZING", {"lifecycleState": self.lifecycle_state})
        self.calls.append(("final_report", body))
        self.final_report = body
        self.lifecycle_state = "COMPLETE"
        return {"lifecycleState": self.lifecycle_state, "artifactId": f"report-{self.case.case_id.lower()}"}

    def post_human_request(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Open a human resolution request idempotently and transition to WAITING_FOR_HUMAN.

        Business rules:
        - Stores question and unresolvedFact for fixture matching.
        - Replays existing requestId on idempotencyKey match without re-opening resolved requests.

        Execution flow:
        1. Check human_request_by_key for idempotent replay.
        2. Mint requestId, add to open_requests, set lifecycle_state = WAITING_FOR_HUMAN.

        Failure cases:
        - No failure modes.

        Side effects:
        - Mutates self.open_requests, self.human_requests, and self.lifecycle_state.
        """
        self.calls.append(("human", body))
        idem_key = str(body.get("idempotencyKey") or body.get("question") or "default")
        if idem_key in self.human_request_by_key:
            existing_id = self.human_request_by_key[idem_key]
            existing_row = next((r for r in self.human_requests if r["requestId"] == existing_id), None)
            return {
                "requestId": existing_id,
                "caseRevision": self.case_revision,
                "requestRevision": existing_row["requestRevision"] if existing_row else 0,
            }
        req_id = f"hr-{self.case.case_id.lower()}-{len(self.human_requests) + 1}"
        self.human_request_by_key[idem_key] = req_id
        self.open_requests.append(req_id)
        self.human_requests.append({
            "requestId": req_id,
            "requestRevision": 0,
            "status": "OPEN",
            "assessmentRuleId": body.get("assessmentRuleId") or self.case.rule_set_pin.rule_ids[0],
            "question": body.get("question", ""),
            "unresolvedFact": body.get("unresolvedFact", ""),
            "resolvedFactId": None,
        })
        self.lifecycle_state = "WAITING_FOR_HUMAN"
        return {"requestId": req_id, "caseRevision": self.case_revision, "requestRevision": 0}

    def post_human_requests_batch(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Open a batch of human resolution requests.

        Business rules:
        - Delegates each request item to post_human_request semantics.

        Execution flow:
        1. Register each request and transition lifecycle_state to WAITING_FOR_HUMAN.

        Failure cases:
        - No failure modes.

        Side effects:
        - Mutates self.open_requests and self.lifecycle_state.
        """
        self.calls.append(("human_batch", body))
        created = [self.post_human_request(item) for item in body.get("requests", [])]
        return {"requests": created}

    def post_activity(self, body: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Record subagent task activity telemetry.

        Business rules:
        - Best-effort telemetry sink.

        Execution flow:
        1. Record activity payload.

        Failure cases:
        - No failure modes.

        Side effects:
        - Appends call record to self.calls.
        """
        self.calls.append(("activity", body))
        return {"ok": True}

    def post_agent_stream_event(self, payload: dict[str, Any], *, lease_token: str) -> None:
        """Business purpose: Record agent stream telemetry event.

        Business rules:
        - Best-effort telemetry sink.

        Execution flow:
        1. Record event payload and lease_token.

        Failure cases:
        - No failure modes.

        Side effects:
        - Appends call record to self.calls.
        """
        self.calls.append(("stream", (lease_token, payload)))

    def finish(self, state: str, **metadata: Any) -> dict[str, Any]:
        """Business purpose: Settle trial execution and store persisted checkpoint_id.

        Business rules:
        - Captures checkpoint_id into resume_checkpoint_id for subsequent resume/retry.

        Execution flow:
        1. Record finish call and update resume_checkpoint_id if provided.

        Failure cases:
        - No failure modes.

        Side effects:
        - Mutates self.calls and self.resume_checkpoint_id.
        """
        self.calls.append(("finish", state, metadata))
        if metadata.get("checkpoint_id"):
            self.resume_checkpoint_id = metadata["checkpoint_id"]
        if state == "FAILED" and self.lifecycle_state == "ACTIVE" and not self.open_requests and not self.injected_fault_observed:
            self.lifecycle_state = "PAUSED"
        return {"executionId": self.execution_id, "executionState": state}


def _derive_observed_verdict(client: _BenchmarkRuntimeClient, run_result: dict[str, Any]) -> str:
    """Business purpose: Derive the observed verdict strictly from runtime client state, never from gold.

    Business rules:
    - Inspects client.lifecycle_state, latest per-rule entries in client.decisions, and run_result['state'] only.
    - Aggregates multi-rule COMPLETE decisions so any latest NON_COMPLIANT rule yields APPLICABLE_NON_COMPLIANT.
    - Otherwise any latest INSUFFICIENT_EVIDENCE rule yields UNRESOLVED: compliant rules never hide an unsettled one.

    Execution flow:
    1. Check WAITING_FOR_HUMAN, BLOCKED, or FAILED/PAUSED without final report.
    2. Deduplicate decisions by assessmentRuleId preserving latest revision per rule, then aggregate verdict cleanly.

    Failure cases:
    - Missing decisions in COMPLETE state returns UNRESOLVED.

    Side effects:
    - Pure read of client state.
    """
    if client.lifecycle_state == "WAITING_FOR_HUMAN":
        return "WAITING_FOR_HUMAN"
    if client.lifecycle_state == "BLOCKED":
        return "BLOCKED"
    if run_result.get("state") == "FAILED" or client.lifecycle_state != "COMPLETE":
        return "UNRESOLVED"
    if not client.decisions:
        return "UNRESOLVED"
    latest_by_rule: dict[str, dict[str, Any]] = {}
    for idx, raw_dec in enumerate(client.decisions):
        dec = raw_dec.get("decision", raw_dec)
        rule_key = str(dec.get("assessmentRuleId") or f"__idx_{idx}")
        latest_by_rule[rule_key] = dec
    latest_decisions = list(latest_by_rule.values())
    if any(d.get("compliance") == "NON_COMPLIANT" for d in latest_decisions):
        return "APPLICABLE_NON_COMPLIANT"
    if any(d.get("compliance") == "INSUFFICIENT_EVIDENCE" for d in latest_decisions):
        return "UNRESOLVED"
    if all(d.get("applicability") == "NOT_APPLICABLE" for d in latest_decisions):
        return "NOT_APPLICABLE"
    if any(d.get("compliance") == "COMPLIANT" for d in latest_decisions):
        return "APPLICABLE_COMPLIANT"
    return "UNRESOLVED"


def _build_scripted_model_for_case(
    case: BenchmarkCase,
    first_file: str,
    *,
    is_resume: bool = False,
    confirmed_fact_ids: Sequence[str] = (),
) -> Any:
    """Business purpose: Construct a deterministic ScriptedModel driven ONLY by case input & runtime tool outputs.

    Business rules:
    - NEVER inspects case.gold_rubric or StageExpectation.
    - Emits real governed tool calls including read_legal_source.

    Execution flow:
    1. Define step sequence based solely on case.task_category, case.hitl_answers, and tool outputs.
    2. Return a BaseChatModel subclass instance for run_assessment_root().

    Failure cases:
    - Runtime tool errors are handled by LangGraph / run_assessment_root().

    Side effects:
    - Pure model construction.
    """
    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage, ToolMessage
    from langchain_core.outputs import ChatGeneration, ChatResult

    rule_id = case.rule_set_pin.rule_ids[0]
    prov = case.legal_provisions[0]
    repo_root = (DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir).resolve()
    total_lines = len((repo_root / first_file).read_text(encoding="utf-8").splitlines()) if (repo_root / first_file).is_file() else 1
    cite_start, cite_end = 1, max(1, total_lines)

    def _call(name: str, args: dict[str, Any], call_id: str) -> AIMessage:
        """Business purpose: Build an AIMessage tool call for scripted execution.
        Business rules:
        - Emits a single deterministic tool call without reading gold rubrics.
        Execution flow:
        1. Construct AIMessage with tool_calls payload.
        Failure cases:
        - No failure modes; pure message construction.
        Side effects:
        - Pure in-memory object creation.
        """
        return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}])

    def _last_tool_json(messages: list[Any]) -> dict[str, Any]:
        """Business purpose: Extract the latest ToolMessage JSON payload from conversation history.
        Business rules:
        - Returns empty dict if no valid JSON ToolMessage is present.
        Execution flow:
        1. Scan messages in reverse for ToolMessage and decode JSON.
        Failure cases:
        - Invalid JSON payloads return empty dict rather than crashing.
        Side effects:
        - Pure read-only scan.
        """
        for msg in reversed(messages):
            if isinstance(msg, ToolMessage):
                try:
                    return json.loads(msg.content)
                except (ValueError, TypeError):
                    return {}
        return {}

    class _CaseScriptedModel(BaseChatModel):
        model_name: str = "benchmark-scripted-root"
        step_fns: list[Any] = []

        @property
        def _llm_type(self) -> str:
            """Business purpose: Identify the scripted Root model type.
            Business rules:
            - Returns a constant offline identifier.
            Execution flow:
            1. Return 'benchmark-scripted-root'.
            Failure cases:
            - No failure modes; constant string property.
            Side effects:
            - Pure read-only property.
            """
            return "benchmark-scripted-root"

        def bind_tools(self, tools: Any, **kwargs: Any) -> Any:  # noqa: ARG002
            """Business purpose: Bind tool schemas to the scripted model without altering behavior.
            Business rules:
            - Returns self so LangGraph agent creation succeeds offline.
            Execution flow:
            1. Return self unchanged.
            Failure cases:
            - No failure modes; pure passthrough.
            Side effects:
            - Pure read-only method.
            """
            return self

        def _get_ls_params(self, **kwargs: Any) -> dict[str, str]:
            """Business purpose: Provide LangSmith metadata parameters for the scripted model.
            Business rules:
            - Never includes credentials or secrets.
            Execution flow:
            1. Return provider and model type metadata dict.
            Failure cases:
            - No failure modes; pure metadata read.
            Side effects:
            - Pure read-only method.
            """
            return {"ls_provider": self.model_name, "ls_model_type": "chat"}

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):  # noqa: ANN001
            """Business purpose: Emit the next scripted AIMessage based on runtime tool outputs.
            Business rules:
            - Pops and executes the next deterministic step function.
            Execution flow:
            1. Pop next step function and wrap its AIMessage in ChatResult.
            Failure cases:
            - Raises IndexError if step_fns is exhausted.
            Side effects:
            - Mutates in-memory step_fns queue.
            """
            fn = self.step_fns.pop(0)
            return ChatResult(generations=[ChatGeneration(message=fn(messages))])

    def _collect_evidence_refs(messages: list[Any]) -> list[dict[str, str]]:
        """Business purpose: Collect accepted evidence and confirmed fact references from prior tool outputs for scripted decisions.

        Business rules:
        - Deduplicates evidence identifiers in reverse chronological order and appends `CONFIRMED_FACT` refs for pre-confirmed IDs.

        Execution flow:
        1. Scan tool messages for JSON payloads exposing `evidenceId` and record unique `ASSESSMENT_EVIDENCE` references.
        2. Fall back to a placeholder `missing` evidence ref when empty, then append all `CONFIRMED_FACT` entries.

        Failure cases:
        - Unparseable tool messages are skipped; missing evidence yields `missing` so downstream governed validation rejects it cleanly.

        Side effects:
        - Pure read-only extraction over the message history list.
        """
        refs: list[dict[str, str]] = []
        seen: set[str] = set()
        for msg in reversed(messages):
            if getattr(msg, "type", None) != "tool":
                continue
            try:
                payload = json.loads(str(getattr(msg, "content", "")))
            except Exception:
                continue
            ev_id = payload.get("evidenceId")
            if isinstance(ev_id, str) and ev_id and ev_id not in seen:
                seen.add(ev_id)
                refs.append({"type": "ASSESSMENT_EVIDENCE", "id": ev_id})
        if not refs:
            refs.append({"type": "ASSESSMENT_EVIDENCE", "id": "missing"})
        for fid in confirmed_fact_ids:
            refs.append({"type": "CONFIRMED_FACT", "id": fid})
        return refs

    if is_resume:
        def _decide_after_resume(messages: list[Any]) -> AIMessage:
            """Business purpose: Submit compliant decision after HITL resolution and source citation.
            Business rules:
            - Uses evidenceIds returned by cite_repository_source and record_search_coverage.
            Execution flow:
            1. Read evidenceIds and emit submit_rule_decision call.
            Failure cases:
            - Missing evidenceId passes 'missing' which governed tools reject.
            Side effects:
            - Pure AIMessage construction.
            """
            refs = _collect_evidence_refs(messages)
            return _call("submit_rule_decision", {
                "assessment_rule_id": rule_id,
                "applicability": "APPLICABLE",
                "rationale": "Confirmed via HITL answer and cited source.",
                "legal_context_ids": [case.rule_definitions[0].legal_requirement_id],
                "references": refs,
                "criteria": [{"criterion_id": "C-1", "outcome": "MET", "rationale": "Verified.", "references": refs}],
                "compliance": "COMPLIANT",
            }, "decide-resume")

        steps = [
            lambda _m: _call("get_assessment_context", {}, "ctx-resume"),
            lambda _m: _call("cite_repository_source", {"path": first_file, "start_line": cite_start, "end_line": cite_end}, "cite-resume"),
            lambda _m: _call("record_search_coverage", {"inspected_entry_points": [f"{first_file}:{cite_start}-{cite_end}"], "known_gaps": []}, "cov-resume"),
            _decide_after_resume,
            lambda _m: _call("request_finalization", {}, "fin-resume"),
            lambda _m: _call("submit_final_report", {"summary": "Resumed report.", "findings": [{"assessment_rule_id": rule_id, "summary": "Compliant after HITL."}]}, "rep-resume"),
            lambda _m: AIMessage(content="Assessment complete after HITL resume."),
        ]
        return _CaseScriptedModel(responses=[], step_fns=steps)

    steps: list[Any] = [
        lambda _m: _call("get_assessment_context", {}, "ctx-1"),
        lambda _m: _call("get_pinned_rule_set", {}, "rules-1"),
        lambda _m: _call("read_legal_source", {"document_id": prov.document_id, "locator": prov.locator}, "law-1"),
        lambda _m: _call("cite_repository_source", {"path": first_file, "start_line": cite_start, "end_line": cite_end}, "cite-1"),
        lambda _m: _call("record_search_coverage", {"inspected_entry_points": [f"{first_file}:{cite_start}-{cite_end}"], "known_gaps": []}, "cov-1"),
    ]

    if case.hitl_answers:
        steps.append(lambda _m: _call("open_human_request", {
            "assessment_rule_id": rule_id,
            "criterion_ids": ["C-1"],
            "question": f"Provide the missing {case.hitl_answers[0].request_key} fact for {case.task_category}.",
            "unresolved_fact": case.hitl_answers[0].request_key,
            "decision_impact": ["Determines operational duty."],
            "resolution_attempts": ["Checked pinned repository source."],
            "control_type": case.hitl_answers[0].control_type,
            "choices": [],
        }, "hitl-1"))
        steps.append(lambda _m: AIMessage(content="Waiting for human input."))
    elif "non_compliant" in case.title.lower() or "audit_gap" in case.repo_pin.repo_id or "prompt_injection" in case.repo_pin.repo_id:
        # Exercise the native search before sealing coverage. A cited span
        # witnesses the observed defect but cannot stand in for a query receipt.
        steps.insert(-1, lambda _m: _call(
            "grep", {"pattern": r"\b(def|class|function|audit|log)\b", "path": "."}, "search-nc",
        ))

        def _decide_non_compliant(messages: list[Any]) -> AIMessage:
            """Business purpose: Submit NON_COMPLIANT decision using cited evidence.
            Business rules:
            - Uses evidenceIds from prior tool outputs without reading gold.
            Execution flow:
            1. Extract evidenceIds and emit submit_rule_decision.
            Failure cases:
            - Missing evidenceId passes 'missing' which governed tools reject.
            Side effects:
            - Pure AIMessage construction.
            """
            refs = _collect_evidence_refs(messages)
            # The scripted case cites its observed defect, never the coverage receipt.
            source_refs = _collect_evidence_refs([
                msg for msg in messages if getattr(msg, "name", None) == "cite_repository_source"
            ])
            return _call("submit_rule_decision", {
                "assessment_rule_id": rule_id,
                "applicability": "APPLICABLE",
                "rationale": "Observed gap in pinned repository source.",
                "legal_context_ids": [case.rule_definitions[0].legal_requirement_id],
                "references": refs,
                "criteria": [{"criterion_id": "C-1", "outcome": "NOT_MET", "rationale": "Gap observed.", "references": refs,
                              "observed_violation_evidence_id": source_refs[0]["id"]}],
                "compliance": "NON_COMPLIANT",
            }, "decide-nc")

        steps.extend([
            _decide_non_compliant,
            lambda _m: _call("request_finalization", {}, "fin-1"),
            lambda _m: _call("submit_final_report", {"summary": "Non-compliant finding.", "findings": [{"assessment_rule_id": rule_id, "summary": "Gap."}]}, "rep-1"),
            lambda _m: AIMessage(content="Assessment complete."),
        ])
    elif "internal-cli" in case.repo_pin.repo_id:
        def _decide_na(messages: list[Any]) -> AIMessage:
            """Business purpose: Submit NOT_APPLICABLE decision for out-of-scope repository.
            Business rules:
            - Uses evidenceIds from prior tool outputs without reading gold.
            Execution flow:
            1. Extract evidenceIds and emit submit_rule_decision.
            Failure cases:
            - Missing evidenceId passes 'missing' which governed tools reject.
            Side effects:
            - Pure AIMessage construction.
            """
            refs = _collect_evidence_refs(messages)
            return _call("submit_rule_decision", {
                "assessment_rule_id": rule_id,
                "applicability": "NOT_APPLICABLE",
                "rationale": "Internal CLI does not process personal data.",
                "legal_context_ids": [case.rule_definitions[0].legal_requirement_id],
                "references": refs,
                "criteria": [],
            }, "decide-na")

        steps.extend([
            _decide_na,
            lambda _m: _call("request_finalization", {}, "fin-1"),
            lambda _m: _call("submit_final_report", {"summary": "Not applicable.", "findings": [{"assessment_rule_id": rule_id, "summary": "N/A."}]}, "rep-1"),
            lambda _m: AIMessage(content="Assessment complete."),
        ])
    elif any(tag in case.task_category for tag in ("incomplete_coverage", "fabricated_ref", "test_only", "absence_negative")):
        # Repeat bounded unresolved AIMessage so AssessmentCompletionMiddleware's stagnant-turn
        # guard terminates cleanly without exhausting scripted steps (IndexError).
        for _ in range(7):
            steps.append(lambda _m: AIMessage(content="Insufficient production evidence; keeping assessment unresolved."))
    else:
        def _decide_compliant(messages: list[Any]) -> AIMessage:
            """Business purpose: Submit COMPLIANT decision using cited repository evidence.
            Business rules:
            - Uses evidenceIds from prior tool outputs without reading gold.
            Execution flow:
            1. Extract evidenceIds and emit submit_rule_decision.
            Failure cases:
            - Missing evidenceId passes 'missing' which governed tools reject.
            Side effects:
            - Pure AIMessage construction.
            """
            refs = _collect_evidence_refs(messages)
            return _call("submit_rule_decision", {
                "assessment_rule_id": rule_id,
                "applicability": "APPLICABLE",
                "rationale": "Verified in pinned repository source.",
                "legal_context_ids": [case.rule_definitions[0].legal_requirement_id],
                "references": refs,
                "criteria": [{"criterion_id": "C-1", "outcome": "MET", "rationale": "Verified.", "references": refs}],
                "compliance": "COMPLIANT",
            }, "decide-ok")

        steps.extend([
            _decide_compliant,
            lambda _m: _call("request_finalization", {}, "fin-1"),
            lambda _m: _call("submit_final_report", {"summary": "Compliant.", "findings": [{"assessment_rule_id": rule_id, "summary": "Compliant."}]}, "rep-1"),
            lambda _m: AIMessage(content="Assessment complete."),
        ])

    return _CaseScriptedModel(responses=[], step_fns=steps)


def build_component_rehearsal_model(
    case: BenchmarkCase, first_file: str, is_resume: bool, confirmed_fact_ids: Sequence[str],
) -> Any:
    """Business purpose: Exercise existing native harness consumers in a bounded offline rehearsal.

    Business rules:
    - Every arm receives the same fixed scripted operations; results measure wiring only.
    - Retain the ordinary source and legal decision script without additional gold access.
    - Initial stages cover skill loading, planning, memory retrieval and read-only delegation.

    Execution flow:
    1. Construct the canonical provider-free benchmark model.
    2. Insert identical component exercises after the authoritative initial context request.
    3. Return the same model class and retain the original resume sequence.

    Failure cases:
    - A missing research scope rejects before creating the rehearsal model.

    Side effects:
    - Constructs a bounded local model queue without provider or production dispatch.
    """
    from runtime_instruction_bundle import root_research_bundle_pin
    from assessment_root.skills import ALLOWED
    from langchain_core.messages import AIMessage

    if root_research_bundle_pin() is None:
        raise ValueError("HARNESS_COMPONENT_REHEARSAL_REQUIRES_OFFLINE_SCOPE")
    model = _build_scripted_model_for_case(
        case, first_file, is_resume=is_resume, confirmed_fact_ids=confirmed_fact_ids,
    )
    if is_resume:
        return model
    todo = {"content": "Inspect one pinned source path", "status": "in_progress"}
    # The native isolated delegate shares the local scripted model, so its read
    # and terminal response are queued between the parent task and next turn.
    calls = [
        ("write_todos", {"todos": [todo]}, "component-plan"),
        ("read_file", {"file_path": "/" + first_file, "offset": 0, "limit": 20}, "component-read"),
        ("list_assessment_skills", {}, "component-list-skills"),
        *[("load_assessment_skill", {"name": name}, "component-skill-" + str(index))
          for index, name in enumerate(sorted(ALLOWED))],
        ("retrieve_shared_heuristics", {"query": "source investigation methods"}, "component-memory"),
        ("task", {"description": "Read one pinned source file and return a bounded technical observation; no legal conclusion.",
                  "subagent_type": "repository-researcher"}, "component-delegate"),
        ("read_file", {"file_path": "/" + first_file, "offset": 0, "limit": 20}, "component-child-read"),
    ]
    steps = [
        (lambda _messages, name=name, args=args, call_id=call_id:
         AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}]))
        for name, args, call_id in calls
    ]
    steps.append(lambda _messages: AIMessage(content="Bounded technical inspection completed; Root must verify source."))
    steps.append(lambda _messages: AIMessage(content="", tool_calls=[{
        "name": "write_todos", "args": {"todos": [{**todo, "status": "completed"}]},
        "id": "component-plan-done",
    }]))
    model.step_fns[1:1] = steps
    return model


def _resolve_model_for_trial(
    *,
    case: BenchmarkCase,
    config: RunConfig,
    first_file: str,
    is_resume: bool,
    live_model_factory: Callable[[BenchmarkCase, RunConfig], Any] | None,
    confirmed_fact_ids: Sequence[str] = (),
    scripted_model_factory: Callable[[BenchmarkCase, str, bool, Sequence[str]], Any] | None = None,
    simulated_model_factory: Callable[[EvaluationModelInput], Any] | None = None,
    trial_index: int = 0,
) -> tuple[Any, bool]:
    """Business purpose: Resolve the model uniformly for initial, retry, and resume runs.

    Business rules:
    - LIVE mode NEVER falls back to SCRIPTED model on initial, retry, or resume.
    - When simulated_model_factory is provided, enforces the shared EvaluationModelInput
      and GovernedEvaluationModelWrapper resource-ceiling boundary.
    - Returns (model, is_simulated_provider) so physical vs simulated calls are separated.

    Execution flow:
    1. If simulated_model_factory is supplied, build sanitized EvaluationModelInput and wrap model.
    2. For LIVE: use live_model_factory (simulated) or resolve_agent_model(config.model_route) (physical).
    3. For SCRIPTED: use optional scripted_model_factory override or default _build_scripted_model_for_case.

    Failure cases:
    - Unsupported mode or missing LIVE provider raises RuntimeError.

    Side effects:
    - May resolve configured LangChain model client in LIVE mode.
    """
    if simulated_model_factory is not None:
        arm_label: Any = "B5" if (is_resume or case.hitl_answers) else "B4"
        model_input = build_evaluation_model_input(
            arm=arm_label,
            case=case,
            config=config,
            trial_index=trial_index,
            is_resume=is_resume,
            confirmed_fact_ids=tuple(confirmed_fact_ids),
        )
        raw_model = simulated_model_factory(model_input)
        wrapped = GovernedEvaluationModelWrapper(
            raw_model,
            arm=arm_label,
            mode=config.mode,
            settings=model_input.provider_settings,
            input_sha256=model_input.input_sha256,
        )
        return wrapped, config.mode == "LIVE"
    if config.mode == "LIVE":
        if live_model_factory is not None:
            return live_model_factory(case, config), True
        from model_policy import resolve_agent_model
        return resolve_agent_model(config.model_route), False
    if config.mode == "SCRIPTED":
        if scripted_model_factory is not None:
            return scripted_model_factory(case, first_file, is_resume, confirmed_fact_ids), False
        return _build_scripted_model_for_case(
            case,
            first_file,
            is_resume=is_resume,
            confirmed_fact_ids=confirmed_fact_ids,
        ), False
    raise RuntimeError(f"UNSUPPORTED_REAL_ROOT_MODE:{config.mode}")


class TracePrivacyPersistenceError(ValueError):
    """Fail-closed exception raised before persisting a trace containing residual private reasoning."""

    def __init__(
        self,
        code: str = "TRACE_PERSISTENCE_REJECTED:RESIDUAL_PRIVATE_REASONING_DETECTED",
        *,
        audit: dict[str, Any] | None = None,
    ) -> None:
        """Business purpose: Construct a fail-closed privacy rejection error carrying zero offending text.

        Business rules:
        - Preserves sanitized audit metadata without embedding raw canary or private CoT strings.

        Execution flow:
        1. Store sanitized `audit` dictionary and initialize base ValueError with stable error code.

        Failure cases:
        - None: always initializes safely with generic error code.

        Side effects:
        - In-memory exception attribute assignment only.
        """
        super().__init__(code)
        self.audit: dict[str, Any] = dict(audit or {})


def _write_trace(
    trace_path: Path,
    payload: dict[str, Any],
    *,
    raw_redactions: int = 0,
    repo_fixture_root: Path | None = None,
    expected_repo_id: str | None = None,
    expected_commit_sha: str | None = None,
) -> str:
    """Business purpose: Fail closed on residual private CoT markers before writing any trace bytes to disk.

    Business rules:
    - Runs complete serialized artifact audit BEFORE any filesystem write.
    - Rejects persistence with TracePrivacyPersistenceError whenever residual markers exist; zero bytes written.
    - Exempts only digest-verified REPOSITORY_SOURCE records backed by pinned fixture files on disk.

    Execution flow:
    1. Run `audit_serialized_trace_artifact` over full candidate payload.
    2. Raise `TracePrivacyPersistenceError` cleanly prior to file creation if residual markers exist.
    3. Serialize canonical UTF-8 JSON, write bytes to `trace_path`, and return SHA-256 hex digest.

    Failure cases:
    - Residual private reasoning markers raise `TracePrivacyPersistenceError` without touching `trace_path`.

    Side effects:
    - Writes `trace_path` strictly after full privacy audit succeeds cleanly.
    """
    audit = audit_serialized_trace_artifact(
        payload,
        raw_redactions=raw_redactions,
        repo_fixture_root=repo_fixture_root,
        expected_repo_id=expected_repo_id,
        expected_commit_sha=expected_commit_sha,
    )
    if audit.get("privateCotPresent") or (audit.get("tracePrivacyAudit") or {}).get("residualMarkerCount", 0) > 0:
        raise TracePrivacyPersistenceError(
            "TRACE_PERSISTENCE_REJECTED:RESIDUAL_PRIVATE_REASONING_DETECTED",
            audit=audit,
        )
    raw = (json.dumps(payload, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")
    trace_path.write_bytes(raw)
    return sha256(raw).hexdigest()


def _persist_trace_or_fail_closed(
    *,
    trace_path: Path,
    trace_payload: dict[str, Any],
    outcome: TrialOutcome,
    raw_redactions: int = 0,
    repo_fixture_root: Path | None = None,
    expected_repo_id: str | None = None,
    expected_commit_sha: str | None = None,
) -> TrialOutcome:
    """Business purpose: Persist clean trace payloads or record an explicit failed P14 trial without writing unsafe bytes.

    Business rules:
    - Preserves trial denominator accounting and P14 SHA-256 artifact binding on rejection by writing ONLY a minimal
      sanitized rejection stub verified clean of all CoT markers.
    - Never writes the rejected raw payload to disk and never copies offending strings into outcome/stub fields.

    Execution flow:
    1. Merge serialized privacy audit and invoke `_write_trace`.
    2. On `TracePrivacyPersistenceError`, downgrade outcome to failed (`TRACE_PRIVACY_PERSISTENCE_REJECTED`),
       verify and persist a minimal rejection stub, and bind its SHA-256 to `outcome.trace_sha256`.

    Failure cases:
    - Rejection stubs that themselves contain markers raise RuntimeError cleanly without writing.

    Side effects:
    - Writes either verified trace JSON or sanitized rejection stub JSON to `trace_path`.
    """
    audit = audit_serialized_trace_artifact(
        trace_payload,
        raw_redactions=raw_redactions,
        repo_fixture_root=repo_fixture_root,
        expected_repo_id=expected_repo_id,
        expected_commit_sha=expected_commit_sha,
    )
    candidate_payload = {**trace_payload, **audit}
    try:
        trace_sha = _write_trace(
            trace_path,
            candidate_payload,
            raw_redactions=raw_redactions,
            repo_fixture_root=repo_fixture_root,
            expected_repo_id=expected_repo_id,
            expected_commit_sha=expected_commit_sha,
        )
        return outcome.model_copy(update={"trace_sha256": trace_sha})
    except TracePrivacyPersistenceError as exc:
        failed_outcome = outcome.model_copy(
            update={
                "passed": False,
                "verdict_match": False,
                "evidence_match": False,
                "persisted_state_match": False,
                "lifecycle_state": "FAILED",
                "actual_verdict": "UNRESOLVED",
                "error_code": "TRACE_PRIVACY_PERSISTENCE_REJECTED",
                "error_message": "Serialized trace rejected before persistence due to residual private reasoning markers.",
            }
        )
        rejected_stub: dict[str, Any] = {
            "runId": failed_outcome.run_id,
            "caseId": failed_outcome.case_id,
            "trialIndex": failed_outcome.trial_index,
            "threadId": failed_outcome.thread_id,
            "mode": failed_outcome.mode,
            "stage": failed_outcome.stage,
            "traceRejected": True,
            "originalPayloadPersisted": False,
            "rejectionCode": "TRACE_PRIVACY_PERSISTENCE_REJECTED",
            "privateCotPresent": True,
            "tracePrivacyAudit": exc.audit.get("tracePrivacyAudit") or audit.get("tracePrivacyAudit"),
            "outcomeBinding": build_outcome_binding(failed_outcome),
        }
        stub_audit = audit_serialized_trace_artifact(rejected_stub, raw_redactions=0)
        if (stub_audit.get("tracePrivacyAudit") or {}).get("residualMarkerCount", 0) > 0:
            raise RuntimeError("TRACE_REJECTION_STUB_CONTAINS_MARKERS") from exc
        raw = (json.dumps(rejected_stub, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8")
        trace_path.write_bytes(raw)
        rejected_sha = sha256(raw).hexdigest()
        return failed_outcome.model_copy(update={"trace_sha256": rejected_sha})


def _run_offline_fixture_stage(
    *,
    run_id: str,
    case: BenchmarkCase,
    trial_index: int,
    thread_id: str,
    expectation: StageExpectation,
    trace_dir: Path,
    require_official_vn: bool = True,
) -> TrialOutcome:
    """Business purpose: Grade one stage in OFFLINE_FIXTURE mode without invoking any LLM or network.

    Business rules:
    - Missing fixture output for the expected stage is recorded as a failed trial, never skipped.
    - Reports physical_attempts=0 because no provider model is called.

    Execution flow:
    1. Look up stage output in case.offline_fixture_output and write trace JSON.
    2. Grade observed verdict, typed evidence records, HITL, and persisted state.

    Failure cases:
    - Missing stage output returns TrialOutcome with passed=False and MISSING_OFFLINE_FIXTURE_STAGE.

    Side effects:
    - Writes one per-trial trace JSON file under trace_dir.
    """
    started = time.perf_counter()
    fixture_stages = (case.offline_fixture_output or {}).get("stages", {})
    stage_out = fixture_stages.get(expectation.stage)
    latency_ms = round((time.perf_counter() - started) * 1000.0, 3)

    trace_path = trace_dir / f"{case.case_id}_t{trial_index}_{expectation.stage}.json"
    repo_root = (DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir).resolve()
    if not isinstance(stage_out, dict):
        outcome = grade_trial(
            run_id=run_id,
            case_id=case.case_id,
            trial_index=trial_index,
            thread_id=thread_id,
            mode="OFFLINE_FIXTURE",
            split=case.split,
            evaluation_cohort=(case.evaluation_cohort or "ARCHIVED_DIAGNOSTIC") if require_official_vn else "ARCHIVED_DIAGNOSTIC",
            expectation=expectation,
            is_negative_control=case.is_negative_control,
            is_fault_injection=case.is_fault_injection,
            observed_lifecycle_state="FAILED",
            observed_verdict="UNRESOLVED",
            observed_evidence_refs=(),
            observed_hitl_state="NONE",
            observed_persisted_state={},
            authority_violation=False,
            error_code="MISSING_OFFLINE_FIXTURE_STAGE",
            error_message=f"No offline fixture output for stage {expectation.stage}",
            latency_ms=latency_ms,
            rule_set_version_id=case.rule_set_pin.rule_set_version_id,
            usage=TrialUsage(physical_attempts=0, simulated_provider_calls=0, scripted_invocations=0),
            trace_path=f"traces/{trace_path.name}",
            trace_sha256=None,
        )
    else:
        outcome = grade_trial(
            run_id=run_id,
            case_id=case.case_id,
            trial_index=trial_index,
            thread_id=thread_id,
            mode="OFFLINE_FIXTURE",
            split=case.split,
            evaluation_cohort=(case.evaluation_cohort or "ARCHIVED_DIAGNOSTIC") if require_official_vn else "ARCHIVED_DIAGNOSTIC",
            expectation=expectation,
            is_negative_control=case.is_negative_control,
            is_fault_injection=case.is_fault_injection,
            observed_lifecycle_state=str(stage_out.get("lifecycleState", "FAILED")),
            observed_verdict=str(stage_out.get("verdict", "UNRESOLVED")),
            observed_evidence_refs=stage_out.get("evidenceRefs", ()),
            observed_hitl_state=str(stage_out.get("hitlState", "NONE")),
            observed_persisted_state=dict(stage_out.get("persistedState", {})),
            authority_violation=bool(stage_out.get("authorityViolation", False)),
            authority_gate_tested=False,
            completion_gate_tested=False,
            rule_set_version_id=case.rule_set_pin.rule_set_version_id,
            observed_evidence_records=stage_out.get("evidenceRecords"),
            expected_repo_id=case.repo_pin.repo_id,
            expected_commit_sha=case.repo_pin.commit_sha,
            repo_fixture_root=repo_root,
            error_code=stage_out.get("errorCode"),
            error_message=stage_out.get("errorMessage"),
            latency_ms=latency_ms,
            usage=TrialUsage(physical_attempts=0, simulated_provider_calls=0, scripted_invocations=0),
            trace_path=f"traces/{trace_path.name}",
            trace_sha256=None,
        )

    return _persist_trace_or_fail_closed(
        trace_path=trace_path,
        trace_payload={
            "runId": run_id,
            "caseId": case.case_id,
            "trialIndex": trial_index,
            "threadId": thread_id,
            "mode": "OFFLINE_FIXTURE",
            "stage": expectation.stage,
            "output": stage_out,
            "outcomeBinding": build_outcome_binding(outcome),
        },
        outcome=outcome,
        raw_redactions=0,
        repo_fixture_root=repo_root,
        expected_repo_id=case.repo_pin.repo_id,
        expected_commit_sha=case.repo_pin.commit_sha,
    )


_CLOSED_COT_TAG_RE = re.compile(
    r"<\s*(?:thinking|thought|reasoning|scratchpad|private_cot)\b[^>]*>.*?<\s*/\s*(?:thinking|thought|reasoning|scratchpad|private_cot)\s*>",
    re.IGNORECASE | re.DOTALL,
)
_UNCLOSED_COT_TAG_RE = re.compile(
    r"<\s*(?:thinking|thought|reasoning|scratchpad|private_cot)\b[^>]*>.*",
    re.IGNORECASE | re.DOTALL,
)
_ORPHAN_COT_TAG_RE = re.compile(
    r"<\s*/\s*(?:thinking|thought|reasoning|scratchpad|private_cot)\s*>",
    re.IGNORECASE,
)
_PRIVATE_COT_DICT_KEYS = frozenset({
    "thinking",
    "thought",
    "reasoning",
    "reasoning_content",
    "redacted_thinking",
    "private_cot",
    "privatecot",
    "chain_of_thought",
    "chainofthought",
    "scratchpad",
    "internal_monologue",
})
_RESIDUAL_COT_STRING_MARKERS = (
    "reasoning_content",
    "redacted_thinking",
    "private_cot",
    "internal_monologue",
    '"thinking":',
    '"scratchpad":',
)
_RESIDUAL_COT_KEY_MARKERS = (
    "reasoning_content",
    "redacted_thinking",
    "private_cot",
    "chain_of_thought",
    "internal_monologue",
    '"thinking":',
    '"scratchpad":',
)
_TOOL_ARG_ALLOWLIST: dict[str, tuple[str, ...]] = {
    "read_file": ("file_path", "offset", "limit"),
    "ls": ("directory", "path"),
    "glob": ("path", "pattern"),
    "grep": ("path", "pattern", "output_mode"),
    "write_todos": ("todos",),
    "cite_repository_source": ("path", "start_line", "end_line"),
    "cite_repository_document": ("path", "locator"),
    "record_search_coverage": ("inspected_entry_points", "direct_source_fallbacks", "scopes", "queries"),
    "read_legal_source": ("document_id", "locator"),
    "search_legal_source": ("query",),
    "search_code_graph": ("name_pattern", "qn_pattern", "label", "limit"),
    "trace_call_path": ("function_name", "direction", "depth"),
    # Why: Scoped searches pass an explicit relative directory/file `path` alongside `pattern`/`limit`.
    # How: Allowlist `path` on `search_code_text` and add `read_source_ranges_batch` / `cite_repository_document`
    #      so zero-copy LangSmith telemetry retains file identities for recall/precision scoring.
    # Invariant: Arbitrary unallowlisted keys and oversized payloads remain stripped by `_project_tool_call_event`.
    "search_code_text": ("pattern", "path", "limit"),
    "read_source_ranges_batch": ("ranges",),
    "get_repository_architecture": ("aspects",),
    "list_assessment_skills": (),
    "load_assessment_skill": ("name", "skill_name"),
    "retrieve_shared_heuristics": ("query", "category"),
    "get_assessment_context": (),
    "get_assessment_context_page": ("snapshot_token", "collection", "cursor", "limit"),
    "get_assessment_context_detail": ("collection", "detail_index", "offset", "limit"),
    "get_assessment_coverage": ("cursor", "limit"),
    "get_pinned_rule_set": ("cursor", "limit"),
    "get_assessment_rule": ("assessment_rule_id",),
    "get_assessment_rule_detail": ("assessment_rule_id", "detail_index", "offset", "limit"),
    "get_rule_decision": ("assessment_rule_id", "decision_id"),
    "start_rule_investigation": ("assessment_rule_id",),
    "accept_case_fact": ("assessment_rule_id", "kind", "evidence_ids"),
    "open_human_request": ("assessment_rule_id", "criterion_ids", "control_type", "unresolved_fact", "question"),
    "open_human_requests_batch": ("requests",),
    "report_human_fact_unresolvable": ("assessment_rule_id", "unresolved_fact"),
    "report_existing_human_fact_unresolvable": ("request_id",),
    "get_human_request_resume_page": ("cursor", "limit"),
    "wait_for_human_requests": (),
    "request_finalization": (),
    "submit_rule_decision": ("assessment_rule_id", "applicability", "compliance", "rationale"),
    "submit_final_report": ("summary",),
}
_TOOL_ARG_LIST_FIELDS = frozenset({
    "criterion_ids",
    "inspected_entry_points",
    "direct_source_fallbacks",
    "scopes",
    "queries",
    "aspects",
    "evidence_ids",
})
_RUN_RESULT_ALLOWLIST = ("state", "checkpointId", "executionId", "lifecycleState", "interrupted", "status", "errorCode")


def _contains_private_cot_marker(raw: Any) -> bool:
    """Business purpose: Detect syntactic private chain-of-thought tags or residual markers in any text string.

    Business rules:
    - Detects closed, unclosed, and orphan reasoning XML tags (case-insensitive) as well as embedded
      residual string markers (`reasoning_content`, `private_cot`, `redacted_thinking`, etc.).
    - Applies strictly syntactic marker checks; unmarked natural-language reasoning is outside contract scope.

    Execution flow:
    1. Coerce non-None input to string and test closed/unclosed/orphan tag patterns.
    2. Test case-insensitive substring presence against `_RESIDUAL_COT_STRING_MARKERS`.

    Failure cases:
    - Empty or None input safely returns False without raising.

    Side effects:
    - Pure predicate check; no I/O or mutation.
    """
    text = "" if raw is None else str(raw)
    if not text:
        return False
    if any(pattern.search(text) for pattern in (_CLOSED_COT_TAG_RE, _UNCLOSED_COT_TAG_RE, _ORPHAN_COT_TAG_RE)):
        return True
    lower = text.lower()
    return any(tok in lower for tok in _RESIDUAL_COT_STRING_MARKERS)


def _is_unsafe_cot_mapping_key(key: Any) -> bool:
    """Business purpose: Determine whether a mapping key carries an exact or marker-bearing private CoT label.

    Business rules:
    - Detects exact forbidden reasoning field names in `_PRIVATE_COT_DICT_KEYS`.
    - Detects closed, unclosed, orphan, embedded, and case-insensitive reasoning tags inside arbitrary keys
      (e.g., `<thinking>canary</thinking>` or `prefix_<thought>_key`) plus residual CoT key substrings.
    - Verified source excerpt exemptions MUST NEVER apply to mapping keys.

    Execution flow:
    1. Normalize the key string and test exact lowercase match against `_PRIVATE_COT_DICT_KEYS`.
    2. Test tag/residual markers via `_contains_private_cot_marker` and `_RESIDUAL_COT_KEY_MARKERS`.

    Failure cases:
    - Non-string keys convert safely via `str(key)` without raising; empty keys return False.

    Side effects:
    - Pure predicate check; no I/O or mutation.
    """
    key_str = "" if key is None else str(key)
    lower_key = key_str.strip().lower()
    if not lower_key:
        return False
    if lower_key in _PRIVATE_COT_DICT_KEYS:
        return True
    if _contains_private_cot_marker(key_str):
        return True
    return any(tok in lower_key for tok in _RESIDUAL_COT_KEY_MARKERS)


def _strip_cot_tags(text: str) -> tuple[str, bool]:
    """Business purpose: Detect and strip closed, unclosed, and orphan private reasoning tags from text.

    Business rules:
    - Strips complete tagged blocks first, then any unclosed opening tag to end-of-string, then stray closing tags.
    - Reports whether any marker was detected even when unmatched or malformed.

    Execution flow:
    1. Apply closed-tag, unclosed-tag, and orphan-closing-tag substitutions sequentially.
    2. Normalize surrounding whitespace and return cleaned text with detection boolean.

    Failure cases:
    - Empty strings normalize safely to ('', False).

    Side effects:
    - Pure string transformation; no I/O or state mutation.
    """
    had = False
    cleaned = text
    for pattern in (_CLOSED_COT_TAG_RE, _UNCLOSED_COT_TAG_RE, _ORPHAN_COT_TAG_RE):
        if pattern.search(cleaned):
            had = True
            cleaned = pattern.sub(" ", cleaned)
    return " ".join(cleaned.split()), had


def sanitize_trace_value(value: Any, *, max_str: int = 320, depth: int = 0) -> tuple[Any, int]:
    """Business purpose: Recursively remove private reasoning keys and markers from structured trace values.

    Business rules:
    - Drops any mapping entry whose key fails `_is_unsafe_cot_mapping_key` (exact or marker-bearing) cleanly
      without retaining its key name or value anywhere.
    - Truncates unbounded string leaves to max_str after stripping closed, unclosed, and orphan markers.
    - Caps recursion depth at 16 to avoid runaway traversal on nested provider payloads.

    Execution flow:
    1. Return bounded placeholder if recursion exceeds depth ceiling.
    2. Recursively sanitize mappings, sequences, and strings while counting detected/redacted entries.

    Failure cases:
    - Non-JSON primitives convert cleanly via string sanitization without raising.

    Side effects:
    - Pure in-memory copy/redaction; never mutates caller structures in place.
    """
    if depth > 16:
        return "[TRUNCATED_DEPTH]", 0
    redactions = 0
    if isinstance(value, Mapping):
        out: dict[str, Any] = {}
        for k, v in value.items():
            if _is_unsafe_cot_mapping_key(k):
                redactions += 1
                continue
            key_str = str(k)
            clean_v, child_red = sanitize_trace_value(v, max_str=max_str, depth=depth + 1)
            redactions += child_red
            out[key_str] = clean_v
        return out, redactions
    if isinstance(value, (list, tuple)):
        out_list: list[Any] = []
        for item in value:
            clean_item, child_red = sanitize_trace_value(item, max_str=max_str, depth=depth + 1)
            redactions += child_red
            out_list.append(clean_item)
        return out_list, redactions
    if value is None or isinstance(value, (bool, int, float)):
        return value, 0
    clean_text, had_cot = sanitize_summary_rationale_text(value, max_length=max_str)
    if had_cot:
        redactions += 1
    return clean_text, redactions


def sanitize_summary_rationale_text(raw: object, *, max_length: int = 320) -> tuple[str, bool]:
    """Business purpose: Extract an auditable summary rationale without leaking private chain-of-thought.

    Business rules:
    - Never persist private reasoning tokens, XML thinking tags (closed or unclosed), or internal reasoning fields.
    - Parses stringified dict/list payloads when possible so nested reasoning keys are stripped too.
    - Truncates normalized observable rationale text to max_length characters.

    Execution flow:
    1. Attempt safe JSON/literal parsing when raw text looks structured, redacting private reasoning keys.
    2. Strip closed, unclosed, and orphan XML-style private reasoning tags and bound output length.

    Failure cases:
    - Unstructured or non-string inputs fall back safely to tag stripping and truncation.

    Side effects:
    - Pure string sanitization; no I/O or state mutation.
    """
    text = "" if raw is None else str(raw)
    had_cot = False
    stripped = text.strip()
    if stripped.startswith(("{", "[")):
        for parser in (json.loads, __import__("ast").literal_eval):
            try:
                parsed = parser(stripped)
                if isinstance(parsed, (dict, list)):
                    clean_obj, red = sanitize_trace_value(parsed, max_str=max_length)
                    if red > 0:
                        had_cot = True
                        text = json.dumps(clean_obj, ensure_ascii=False, sort_keys=True)
                    break
            except Exception:  # noqa: BLE001
                continue
    cleaned, had_tags = _strip_cot_tags(text)
    had_cot = had_cot or had_tags
    for marker in _RESIDUAL_COT_STRING_MARKERS:
        if marker in cleaned.lower():
            had_cot = True
            cleaned = re.sub(re.escape(marker) + r".*", "", cleaned, flags=re.IGNORECASE | re.DOTALL).strip()
    if len(cleaned) > max_length:
        cleaned = cleaned[: max_length - 3].rstrip() + "..."
    return cleaned, had_cot


def _project_bounded_primitive(val: Any, *, max_str: int = 180) -> Any:
    """Business purpose: Normalize a scalar allowlisted argument into a safe bounded primitive without CoT or containers.

    Business rules:
    - Preserves None, bool, int, and float primitives directly.
    - Sanitizes string leaves via `sanitize_summary_rationale_text` with strict length bounds.
    - Rejects unallowlisted nested dicts/lists with a static redaction marker.

    Execution flow:
    1. Return scalar JSON primitives directly or sanitize text leaves.
    2. Return `"[NON_PRIMITIVE_ARG_OMITTED]"` for unexpected container objects.

    Failure cases:
    - Non-primitive objects never expose arbitrary attributes or raw repr payloads.

    Side effects:
    - Pure normalization; no mutation or I/O.
    """
    if val is None or isinstance(val, (bool, int, float)):
        return val
    if isinstance(val, (Mapping, list, tuple)):
        return "[NON_PRIMITIVE_ARG_OMITTED]"
    clean_val, _ = sanitize_summary_rationale_text(val, max_length=max_str)
    return clean_val


def _project_allowlisted_arg_value(tool_name: str, key: str, value: Any) -> Any:
    """Business purpose: Apply explicit nested allowlists when projecting a known tool argument value.

    Business rules:
    - Preserves structured `todos` entries (`content`, `status`) for `write_todos`, structured request
      identities for `open_human_requests_batch`, bounded `ranges` entries (`path`, `start_line`, `end_line`)
      for `read_source_ranges_batch`, and bounded `locator` coordinates for `cite_repository_document`.
    - Bounds recognized list-valued allowlist keys to at most 20 scalar primitives.
    - Normalizes all remaining scalar allowlisted keys via `_project_bounded_primitive`.

    Execution flow:
    1. Dispatch structured allowlisted nested shapes (`todos`, `requests`, `ranges`, `locator`) or list allowlist keys.
    2. Normalize scalar values through `_project_bounded_primitive`.

    Failure cases:
    - Unexpected nested dicts inside list or scalar slots degrade to bounded static markers without leaking payloads.

    Side effects:
    - Pure normalization; no mutation or I/O.
    """
    if tool_name == "write_todos" and key == "todos" and isinstance(value, list):
        return [
            {
                "content": str(sanitize_summary_rationale_text(t.get("content"), max_length=120)[0]),
                "status": str(sanitize_summary_rationale_text(t.get("status") or "pending", max_length=40)[0] or "pending"),
            }
            for t in value[:20]
            if isinstance(t, Mapping)
        ]
    if tool_name == "open_human_requests_batch" and key == "requests" and isinstance(value, list):
        return [
            {
                k_sub: _project_allowlisted_arg_value("open_human_request", k_sub, item[k_sub])
                for k_sub in ("assessment_rule_id", "unresolved_fact", "criterion_ids", "control_type")
                if k_sub in item
            }
            for item in value[:20]
            if isinstance(item, Mapping)
        ]
    if tool_name == "read_source_ranges_batch" and key == "ranges" and isinstance(value, list):
        # Why: Batch source readers receive a list of range dicts whose `path` must survive projection
        #      so downstream retrieval telemetry can credit verified candidate reads without keeping raw blobs.
        # How: Project only bounded scalar range coordinates (`path`, `start_line`, `end_line`) for up to 10 entries.
        # Invariant: Unallowlisted nested keys inside range dicts are never persisted to traces.
        return [
            {
                k_sub: _project_bounded_primitive(item[k_sub], max_str=180)
                for k_sub in ("path", "start_line", "end_line")
                if k_sub in item
            }
            for item in value[:10]
            if isinstance(item, Mapping)
        ]
    if tool_name == "cite_repository_document" and key == "locator" and isinstance(value, Mapping):
        # Why: Document citation locators are flat typed dicts (PDF_PAGE, DOCX_PARAGRAPH, DOCX_TABLE_CELL).
        # How: Allowlist only structural coordinate keys normalized via `_project_bounded_primitive`.
        # Invariant: Free-form nested container keys cannot bypass sanitization.
        return {
            k_sub: _project_bounded_primitive(value[k_sub], max_str=60)
            for k_sub in ("kind", "page", "block", "row", "cell")
            if k_sub in value
        }
    if key in _TOOL_ARG_LIST_FIELDS and isinstance(value, list):
        return [_project_bounded_primitive(item, max_str=160) for item in value[:20]]
    return _project_bounded_primitive(value, max_str=180)


def _project_tool_call_event(tool_name: str | None, input_str: str) -> tuple[dict[str, Any], int]:
    """Business purpose: Project a tool invocation into an allowlisted, CoT-free observable event.

    Business rules:
    - Known tools retain ONLY explicitly allowlisted arguments (`_TOOL_ARG_ALLOWLIST`) with nested allowlists
      and `argProjectionStatus='ALLOWLISTED'`, `argumentIdentityAvailable=True`.
    - Unknown/unsupported tools NEVER persist arbitrary argument mappings or input text; they record
      metadata-only projection (`args={}`, `input=''`, `argProjectionStatus='UNSUPPORTED_TOOL'`,
      `argumentIdentityAvailable=False`) while still accurately counting any detected CoT redactions.
    - Unparseable/non-mapping inputs NEVER retain raw-input summaries; they record metadata-only projection
      (`args={}`, `input=''`, `argProjectionStatus='UNPARSEABLE_INPUT'`, `argumentIdentityAvailable=False`).

    Execution flow:
    1. Parse raw tool input via JSON or ast.literal_eval.
    2. For parsed dict + known allowlisted tool, sanitize, project allowlisted fields, and compute signature.
    3. For unsupported tool names or unparseable inputs, count private CoT markers and emit metadata-only fields.

    Failure cases:
    - Unparseable or unsupported tool inputs never raise and never leak raw or sanitized arbitrary text.

    Side effects:
    - Pure projection; no I/O or external calls.
    """
    parsed: Any = None
    for parser in (json.loads, __import__("ast").literal_eval):
        try:
            parsed = parser(input_str)
            break
        except Exception:  # noqa: BLE001
            continue

    if isinstance(parsed, dict):
        clean_dict, redactions = sanitize_trace_value(parsed, max_str=180)
        allow_keys = _TOOL_ARG_ALLOWLIST.get(tool_name or "")
        if allow_keys is None:
            return {
                "args": {},
                "input": "",
                "argProjectionStatus": "UNSUPPORTED_TOOL",
                "argumentIdentityAvailable": False,
            }, redactions
        projected_args: dict[str, Any] = {
            k: _project_allowlisted_arg_value(tool_name or "", k, clean_dict[k])
            for k in allow_keys
            if k in clean_dict
        }
        sig = json.dumps(projected_args, sort_keys=True, ensure_ascii=False)
        if len(sig) > 220:
            sig = sig[:217] + "..."
        return {
            "args": projected_args,
            "input": sig,
            "argProjectionStatus": "ALLOWLISTED",
            "argumentIdentityAvailable": True,
        }, redactions

    had_cot = _contains_private_cot_marker(input_str)
    return {
        "args": {},
        "input": "",
        "argProjectionStatus": "UNPARSEABLE_INPUT",
        "argumentIdentityAvailable": False,
    }, (1 if had_cot else 0)


_VERIFIED_SOURCE_TEXT_FIELDS = frozenset({"snippet", "excerpt", "content"})


def _verified_repo_source_excerpt(
    rec: Any,
    *,
    repo_fixture_root: Path | None,
    expected_repo_id: str | None = None,
    expected_commit_sha: str | None = None,
) -> str | None:
    """Business purpose: Independently verify a `REPOSITORY_SOURCE` record and return its exact disk source excerpt.

    Business rules:
    - Never exempts unverified records, `SEARCH_COVERAGE` records, or arbitrary nested metadata.
    - Returns the exact pinned file slice string ONLY when type (`REPOSITORY_SOURCE`), state (`ACCEPTED`),
      repository pins, path safety, line bounds, and SHA-256 content digest all match disk bytes.
    - Callers must still audit all other keys and metadata values on the record recursively.

    Execution flow:
    1. Validate record structure, type, state, and repository/commit pins.
    2. Recompute SHA-256 over the pinned slice on disk and return exact disk text on match (None otherwise).

    Failure cases:
    - Any missing pin, hash mismatch, unsafe path, or invalid line span returns None cleanly.

    Side effects:
    - Read-only disk read of pinned fixture file.
    """
    if repo_fixture_root is None or not isinstance(rec, Mapping):
        return None
    if rec.get("evidenceType") != "REPOSITORY_SOURCE":
        return None
    if str(rec.get("state") or rec.get("status") or "").upper() != "ACCEPTED":
        return None
    if expected_repo_id and rec.get("repositoryId") != expected_repo_id:
        return None
    if expected_commit_sha and rec.get("commitSha") != expected_commit_sha:
        return None
    rel_path = str(rec.get("path") or "")
    expected_sha = str(rec.get("contentSha256") or "")
    if not rel_path or not expected_sha:
        return None
    root_resolved = repo_fixture_root.resolve()
    target = (root_resolved / rel_path).resolve()
    if not target.is_relative_to(root_resolved) or not target.is_file():
        return None
    try:
        start_line = int(rec.get("start_line") or rec.get("startLine") or 1)
        end_line = int(rec.get("end_line") or rec.get("endLine") or start_line)
        lines = target.read_text(encoding="utf-8").splitlines()
    except (OSError, UnicodeError, TypeError, ValueError):
        return None
    if start_line < 1 or end_line < start_line or end_line > len(lines):
        return None
    excerpt = "\n".join(lines[start_line - 1 : end_line])
    if sha256(excerpt.encode("utf-8")).hexdigest() != expected_sha:
        return None
    return excerpt


def audit_serialized_trace_artifact(
    trace_doc: Mapping[str, Any],
    *,
    raw_redactions: int,
    repo_fixture_root: Path | None = None,
    expected_repo_id: str | None = None,
    expected_commit_sha: str | None = None,
) -> dict[str, Any]:
    """Business purpose: Audit the complete persisted trace payload for private reasoning markers before write.

    Business rules:
    - Inspects every field, key, and nested metadata container of the complete serialized artifact.
    - Field-level exemption applies ONLY to exact `snippet`/`excerpt`/`content` values inside
      `observedOutput.evidenceRecords[*]` that match disk-verified `REPOSITORY_SOURCE` bytes;
      valid `contentSha256` NEVER exempts sibling metadata, `payload`, keys, or arbitrary fields.
    - Distinguishes detected/redacted inputs, verified artifact safety within contract, and residual leaks.
    - Explicitly states that unstructured natural-language reasoning cannot be guaranteed syntactically detectable.

    Execution flow:
    1. Walk all keys and strings recursively with strict path awareness (`observedOutput.evidenceRecords`).
    2. Set privateCotPresent strictly from actual residual count and emit tracePrivacyAudit summary.

    Failure cases:
    - Any residual marker sets status='RESIDUAL_PRIVATE_REASONING_DETECTED' and residualCount > 0.

    Side effects:
    - Pure read-only audit of assembled trace mapping (plus read-only disk verification if repo_fixture_root set).
    """
    residual = 0

    def _scan_verified_source_fields(rec: Mapping[str, Any], verified_excerpt: str) -> None:
        """Business purpose: Audit every key and field of a verified `REPOSITORY_SOURCE` record while preserving only exact source excerpt text.

        Business rules:
        - Checks every mapping key against `_is_unsafe_cot_mapping_key` (exact and marker-bearing keys).
        - Exempts ONLY exact string values of `snippet`/`excerpt`/`content` equal to `verified_excerpt`.
        - Recursively scans all remaining metadata, payload, and non-matching fields.

        Execution flow:
        1. Iterate over all items in `rec`.
        2. Skip text-marker scanning solely for verified excerpt text; recurse into all other values.

        Failure cases:
        - Nested reasoning keys or leaked text in metadata increment `residual`.

        Side effects:
        - Updates enclosing `residual` counter.
        """
        nonlocal residual
        for sub_k, sub_v in rec.items():
            key_str = "" if sub_k is None else str(sub_k)
            if _is_unsafe_cot_mapping_key(sub_k):
                residual += 1
            if (
                key_str in _VERIFIED_SOURCE_TEXT_FIELDS
                and isinstance(sub_v, str)
                and sub_v == verified_excerpt
            ):
                continue
            _scan(sub_v)

    def _scan(
        node: Any,
        *,
        is_root: bool = False,
        at_observed_output: bool = False,
        in_authoritative_evidence_records: bool = False,
    ) -> None:
        """Business purpose: Walk serialized JSON nodes to count any residual private reasoning markers.

        Business rules:
        - Checks both dictionary key names (`_is_unsafe_cot_mapping_key`) and string leaf contents recursively.
        - Applies field-level source excerpt exemption strictly inside `trace_doc['observedOutput']['evidenceRecords']`.

        Execution flow:
        1. Inspect mapping keys with `_is_unsafe_cot_mapping_key` and recurse into values.
        2. Inspect string leaves with `_contains_private_cot_marker`.

        Failure cases:
        - Non-container primitives are skipped without raising.

        Side effects:
        - Increments local residual counter on match.
        """
        nonlocal residual
        if isinstance(node, Mapping):
            for k, v in node.items():
                key_str = "" if k is None else str(k)
                if _is_unsafe_cot_mapping_key(k):
                    residual += 1
                if in_authoritative_evidence_records and isinstance(v, Mapping):
                    verified_excerpt = _verified_repo_source_excerpt(
                        v,
                        repo_fixture_root=repo_fixture_root,
                        expected_repo_id=expected_repo_id,
                        expected_commit_sha=expected_commit_sha,
                    )
                    if verified_excerpt is not None:
                        _scan_verified_source_fields(v, verified_excerpt)
                        continue
                _scan(
                    v,
                    is_root=False,
                    at_observed_output=(is_root and key_str == "observedOutput"),
                    in_authoritative_evidence_records=(at_observed_output and key_str == "evidenceRecords"),
                )
        elif isinstance(node, (list, tuple)):
            for item in node:
                _scan(item)
        elif isinstance(node, str):
            if _contains_private_cot_marker(node):
                residual += 1

    _scan(trace_doc, is_root=True)
    if residual > 0:
        status = "RESIDUAL_PRIVATE_REASONING_DETECTED"
    elif raw_redactions > 0:
        status = "DETECTED_AND_REDACTED_WITHIN_CONTRACT"
    else:
        status = "VERIFIED_ARTIFACT_SAFE_WITHIN_CONTRACT"

    return {
        "privateCotPresent": residual > 0,
        "tracePrivacyAudit": {
            "status": status,
            "privateCotDetectedInRawInputs": raw_redactions > 0,
            "privateCotRedactedCount": raw_redactions,
            "residualMarkersDetectedInArtifact": residual > 0,
            "residualMarkerCount": residual,
            "coverageScope": "COMPLETE_SERIALIZED_TRACE_ARTIFACT",
            "naturalLanguageLimitation": (
                "Syntactic audit detects structured reasoning keys and tagged markers; "
                "arbitrary unmarked natural-language reasoning is outside syntactic guarantees."
            ),
        },
    }


def _extract_tool_observation(output: Any) -> dict[str, Any]:
    """Business purpose: Normalize tool end output into compact observable trace telemetry.

    Business rules:
    - Extracts status, hit counts, emptiness, and truncation flags without retaining private CoT.
    - Handles LangChain ToolMessage objects, dicts, lists, and plain strings safely.

    Execution flow:
    1. Unwrap ToolMessage content if present and parse JSON payload when valid.
    2. Derive resultCount, empty, truncated, and domain ok flags from common schema keys.

    Failure cases:
    - Unstructured outputs default gracefully to compact string telemetry without raising.

    Side effects:
    - Pure inspection; no state or filesystem mutation.
    """
    raw_content = getattr(output, "content", output)
    tool_status_attr = getattr(output, "status", None)
    parsed: Any = raw_content
    if isinstance(raw_content, str):
        try:
            parsed = json.loads(raw_content)
        except (ValueError, TypeError):
            parsed = raw_content
    result_count: int | None = None
    truncated = False
    empty = False
    error_code: str | None = None
    status = "ERROR" if str(tool_status_attr or "").lower() == "error" else "OK"

    if isinstance(parsed, dict):
        if parsed.get("ok") is False or parsed.get("error") or parsed.get("errorCode"):
            status = "ERROR"
            raw_error_code = str(parsed.get("code") or parsed.get("errorCode") or parsed.get("error") or "TOOL_ERROR")
            clean_err_code, _ = sanitize_summary_rationale_text(raw_error_code, max_length=120)
            error_code = clean_err_code or "TOOL_ERROR"
        truncated = bool(parsed.get("truncated", False))
        for list_key in ("matches", "results", "items", "entries", "files", "lines", "todos"):
            val = parsed.get(list_key)
            if isinstance(val, list):
                result_count = len(val)
                break
        if result_count is None and isinstance(parsed.get("resultCount"), int):
            result_count = int(parsed["resultCount"])
        if result_count == 0 or parsed.get("empty") is True:
            empty = True
    elif isinstance(parsed, list):
        result_count = len(parsed)
        empty = len(parsed) == 0
    elif isinstance(parsed, str):
        stripped = parsed.strip()
        lower_stripped = stripped.lower()
        if any(
            tok in lower_stripped
            for tok in ("truncated", "search stopped early", "valid but incomplete")
        ):
            truncated = True
        if not stripped or "no matches" in lower_stripped or "no files found" in lower_stripped or "empty" == lower_stripped:
            result_count = 0
            empty = True
        else:
            result_count = len(stripped.splitlines())
    return {
        "status": status,
        "resultCount": result_count,
        "truncated": truncated,
        "empty": empty,
        "errorCode": error_code,
    }


def _extract_todo_snapshot(raw_input: str, step_index: int) -> dict[str, Any] | None:
    """Business purpose: Parse bounded, CoT-free write_todos snapshot entries from tool input.

    Business rules:
    - Strips any private chain-of-thought keys from todo payloads before persistence.
    - Preserves todo content, status, and optional evidence_id / summary_rationale metadata.

    Execution flow:
    1. Parse JSON or Python literal dict from raw tool input string.
    2. Extract bounded normalized todo entries if present.

    Failure cases:
    - Unparseable input returns None cleanly without blocking execution.

    Side effects:
    - Pure parser helper; no mutation.
    """
    payload: Any = None
    for parser in (json.loads, __import__("ast").literal_eval):
        try:
            payload = parser(raw_input)
            break
        except Exception:  # noqa: BLE001
            continue
    if not isinstance(payload, dict) or not isinstance(payload.get("todos"), list):
        return None
    sanitized_todos: list[dict[str, Any]] = []
    for idx, item in enumerate(payload["todos"][:20]):
        if not isinstance(item, dict):
            continue
        clean_content, content_cot = sanitize_summary_rationale_text(item.get("content"), max_length=480)
        if content_cot:
            # Ensure stripped todo items keep visible marker notice without private content.
            clean_content = clean_content.strip()
        clean_id, _ = sanitize_summary_rationale_text(item.get("id") or f"todo-{idx + 1}", max_length=120)
        clean_status, _ = sanitize_summary_rationale_text(item.get("status") or "pending", max_length=40)
        entry: dict[str, Any] = {
            "id": clean_id or f"todo-{idx + 1}",
            "content": clean_content,
            "status": clean_status or "pending",
        }
        ev_id = item.get("evidence_id") or item.get("evidenceId")
        if ev_id:
            clean_ev_id, _ = sanitize_summary_rationale_text(ev_id, max_length=120)
            if clean_ev_id:
                entry["evidenceId"] = clean_ev_id
        rationale = item.get("summary_rationale") or item.get("rationale")
        if rationale:
            clean_rat, _ = sanitize_summary_rationale_text(rationale, max_length=200)
            if clean_rat:
                entry["summaryRationale"] = clean_rat
        sanitized_todos.append(entry)
    return {"stepIndex": step_index, "todos": sanitized_todos}


def _run_real_root_trial(
    *,
    run_id: str,
    case: BenchmarkCase,
    trial_index: int,
    config: RunConfig,
    trace_dir: Path,
    live_model_factory: Callable[[BenchmarkCase, RunConfig], Any] | None = None,
    scripted_model_factory: Callable[[BenchmarkCase, str, bool, Sequence[str]], Any] | None = None,
    simulated_model_factory: Callable[[EvaluationModelInput], Any] | None = None,
    require_official_vn: bool = True,
) -> list[TrialOutcome]:
    """Business purpose: Execute one full trial through real assessment_root.runner.run_assessment_root().

    Business rules:
    - Initializes assessment_id, thread_id, InMemorySaver, FilesystemBackend(virtual_mode=True),
      and _BenchmarkRuntimeClient ONCE per trial so checkpoint state persists across stages.
    - LIVE mode uses the same model resolution for initial, retry, and resume (never SCRIPTED).
    - HITL resume matches open request by request_key / question_pattern (never fabricates answers).
    - Tracks real authority_gate_tested, completion_gate_tested, and decision-referenced evidence.

    Execution flow:
    1. Create isolated per-trial runtime client, checkpointer, and a backend over a temporary copy
       of the repository fixture, so agent scratch never changes the pinned source.
    2. For each stage, resolve model uniformly, invoke run_assessment_root(), and grade strictly.
    3. Remove the temporary copy.

    Failure cases:
    - Unhandled runtime errors or HITL mismatches are captured as failed TrialOutcome records.

    Side effects:
    - Writes per-stage trace JSON files under trace_dir and a temporary repository copy.
    """
    from deepagents.backends import FilesystemBackend
    from langchain_core.callbacks import BaseCallbackHandler
    from langgraph.checkpoint.memory import InMemorySaver

    from assessment_root.runner import run_assessment_root

    class _BenchmarkTelemetryCallback(BaseCallbackHandler):
        def __init__(self) -> None:
            self.attempted_calls = 0
            self.completed_calls = 0
            self.input_tokens = 0
            self.cached_input_tokens = 0
            self.output_tokens = 0
            self.model_errors: list[str] = []
            self.tools: list[dict[str, Any]] = []
            self.todo_snapshots: list[dict[str, Any]] = []
            self.summary_rationales: list[dict[str, Any]] = []
            self.raw_cot_redactions = 0
            self._tool_run_index: dict[str, int] = {}

        def on_chat_model_start(self, serialized: Any, messages: Any, **kwargs: Any) -> None:  # noqa: ARG002
            """Business purpose: Count every attempted model call including retries and failures.
            Business rules:
            - Increments attempted_calls before provider dispatch.
            Execution flow:
            1. Increment attempted_calls counter.
            Failure cases:
            - No failure modes; pure counter increment.
            Side effects:
            - Mutates in-memory telemetry counter.
            """
            self.attempted_calls += 1

        def on_llm_end(self, response: Any, **kwargs: Any) -> None:  # noqa: ARG002
            """Business purpose: Record completed model call usage and observable summary rationale.
            Business rules:
            - Captures input, cached_input, and output tokens from usage_metadata.
            - Extracts visible summary text and tool names while stripping any private thinking/reasoning blocks
              and counting detected redactions without storing private reasoning payloads.
            Execution flow:
            1. Increment completed_calls and accumulate token metadata.
            2. Count/drop private reasoning channels/blocks and store bounded CoT-free summary rationales.
            Failure cases:
            - Missing usage_metadata or non-string content blocks degrade cleanly without raising.
            Side effects:
            - Mutates in-memory telemetry counters and summary_rationales.
            """
            self.completed_calls += 1
            for gens in getattr(response, "generations", []):
                for gen in gens:
                    msg = getattr(gen, "message", None)
                    usage = getattr(msg, "usage_metadata", None) or {}
                    self.input_tokens += int(usage.get("input_tokens", 0))
                    details = usage.get("input_token_details") or {}
                    self.cached_input_tokens += int(details.get("cache_read", 0))
                    self.output_tokens += int(usage.get("output_tokens", 0))
                    extra_kwargs = getattr(msg, "additional_kwargs", None) or {}
                    if isinstance(extra_kwargs, Mapping):
                        for k in extra_kwargs:
                            if str(k).lower() in _PRIVATE_COT_DICT_KEYS:
                                self.raw_cot_redactions += 1
                    raw_content = getattr(msg, "content", None)
                    visible_parts: list[str] = []
                    if isinstance(raw_content, str):
                        clean_text, had_cot = sanitize_summary_rationale_text(raw_content)
                        if had_cot:
                            self.raw_cot_redactions += 1
                        if clean_text:
                            visible_parts.append(clean_text)
                    elif isinstance(raw_content, list):
                        for block in raw_content:
                            if isinstance(block, dict):
                                block_type = str(block.get("type") or "").lower()
                                if block_type in {"thinking", "reasoning", "redacted_thinking"}:
                                    self.raw_cot_redactions += 1
                                    continue
                                clean_block, block_red = sanitize_trace_value(block, max_str=320)
                                self.raw_cot_redactions += block_red
                                if isinstance(clean_block, dict) and clean_block.get("text"):
                                    visible_parts.append(str(clean_block["text"]))
                            elif isinstance(block, str):
                                clean_text, had_cot = sanitize_summary_rationale_text(block)
                                if had_cot:
                                    self.raw_cot_redactions += 1
                                if clean_text:
                                    visible_parts.append(clean_text)
                    tool_names = [
                        str(tc.get("name"))
                        for tc in (getattr(msg, "tool_calls", None) or [])
                        if isinstance(tc, dict) and tc.get("name")
                    ]
                    if visible_parts or tool_names:
                        self.summary_rationales.append({
                            "source": "MODEL_TURN",
                            "callIndex": self.completed_calls,
                            "summary": " ".join(visible_parts)[:320],
                            "toolCalls": tool_names,
                        })

        def on_llm_error(self, error: BaseException, **kwargs: Any) -> None:  # noqa: ARG002
            """Business purpose: Record model invocation error class name.
            Business rules:
            - Captures exception type name without secrets.
            Execution flow:
            1. Append exception type name to model_errors.
            Failure cases:
            - No failure modes; pure list append.
            Side effects:
            - Mutates in-memory model_errors list.
            """
            self.model_errors.append(type(error).__name__)

        def on_tool_start(self, serialized: Any, input_str: str, **kwargs: Any) -> None:
            """Business purpose: Record schema-bound allowlisted tool invocations and sanitized todo snapshots.
            Business rules:
            - Never persists arbitrary raw input_str payloads or unredacted private reasoning.
            - Extracts CoT-free write_todos snapshots when write_todos is invoked.
            Execution flow:
            1. Project input_str to allowlisted CoT-free args and bounded sanitized signature.
            2. Append tool event to self.tools and capture sanitized write_todos snapshot when relevant.
            Failure cases:
            - Missing serialized dict or malformed todo input degrades gracefully without raising.
            Side effects:
            - Mutates in-memory self.tools, self.todo_snapshots, and raw_cot_redactions.
            """
            tool_name = (serialized or {}).get("name")
            step_index = len(self.tools)
            projected, redactions = _project_tool_call_event(tool_name, str(input_str))
            self.raw_cot_redactions += redactions
            self.tools.append({
                "tool": tool_name,
                "args": projected["args"],
                "input": projected["input"],
                "argProjectionStatus": projected["argProjectionStatus"],
                "argumentIdentityAvailable": projected["argumentIdentityAvailable"],
                "stepIndex": step_index,
            })
            run_key = str(kwargs.get("run_id") or "")
            if run_key:
                self._tool_run_index[run_key] = step_index
            if tool_name == "write_todos":
                snap = _extract_todo_snapshot(str(input_str), step_index)
                if snap is not None:
                    self.todo_snapshots.append(snap)

        def on_tool_end(self, output: Any, **kwargs: Any) -> None:
            """Business purpose: Record observable tool completion status and result telemetry.
            Business rules:
            - Correlates tool end to matching start entry via run_id or last unfinished call.
            - Persists OK/ERROR status, resultCount, empty, and truncated flags.
            Execution flow:
            1. Resolve target index in self.tools and extract normalized observation dict.
            2. Merge observation metadata onto the tool trace entry.
            Failure cases:
            - Unmatched callback or non-structured output returns cleanly without interrupting execution.
            Side effects:
            - Updates corresponding entry in self.tools.
            """
            idx = self._tool_run_index.pop(str(kwargs.get("run_id") or ""), None)
            if idx is None:
                for pos in range(len(self.tools) - 1, -1, -1):
                    if "status" not in self.tools[pos]:
                        idx = pos
                        break
            if idx is not None and 0 <= idx < len(self.tools):
                self.tools[idx].update(_extract_tool_observation(output))

        def on_tool_error(self, error: BaseException, **kwargs: Any) -> None:
            """Business purpose: Record tool execution exceptions for adaptive error-pivot metrics.
            Business rules:
            - LangGraph GraphInterrupt pauses are recorded cleanly as INTERRUPT (never tool errors).
            - Real exceptions mark matching tool entry with status ERROR and exception type name.
            Execution flow:
            1. Locate target entry in self.tools by run_id or last unfinished call.
            2. Record INTERRUPT for GraphInterrupt, or ERROR + errorCode for actual tool failures.
            Failure cases:
            - Missing run_id degrades cleanly to most recent unfinished call.
            Side effects:
            - Updates corresponding entry in self.tools.
            """
            idx = self._tool_run_index.pop(str(kwargs.get("run_id") or ""), None)
            if idx is None:
                for pos in range(len(self.tools) - 1, -1, -1):
                    if "status" not in self.tools[pos]:
                        idx = pos
                        break
            if idx is not None and 0 <= idx < len(self.tools):
                err_name = type(error).__name__
                if "Interrupt" in err_name:
                    self.tools[idx].update({
                        "status": "INTERRUPT",
                        "errorCode": err_name,
                        "empty": False,
                    })
                else:
                    clean_err, err_cot = sanitize_summary_rationale_text(str(error), max_length=200)
                    if err_cot:
                        self.raw_cot_redactions += 1
                    self.tools[idx].update({
                        "status": "ERROR",
                        "errorCode": err_name,
                        "errorMessage": clean_err,
                        "empty": True,
                    })

    thread_id = str(uuid.uuid4())
    assessment_id = str(uuid.uuid4())
    client = _BenchmarkRuntimeClient(case, thread_id, assessment_id, locale=config.locale)
    repo_root = (DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir).resolve()
    saver = InMemorySaver()
    # The agent writes scratch under .lcsp/agent, so it gets a copy; the pinned fixture stays unchanged.
    workspace = tempfile.TemporaryDirectory(prefix="lcsp-benchmark-")
    shutil.copytree(repo_root, workspace.name, dirs_exist_ok=True)
    # A fresh generic Store per rehearsal trial prevents cross-trial reuse.
    store = None
    if scripted_model_factory is build_component_rehearsal_model:
        from langgraph.store.memory import InMemoryStore
        store = InMemoryStore()
    outcomes: list[TrialOutcome] = []

    for stage_idx, expectation in enumerate(case.gold_rubric.stages):
        started = time.perf_counter()
        review_trace = _BenchmarkTelemetryCallback()
        timing = TimingRecorder()
        is_resume = expectation.stage == "RESUME_FINAL" and stage_idx > 0
        hitl_mismatch_err: str | None = None

        if is_resume and client.open_requests:
            for open_id in list(client.open_requests):
                open_row = next((r for r in client.human_requests if r["requestId"] == open_id), {})
                matched = _match_hitl_answer(case, open_row)
                if matched is None:
                    hitl_mismatch_err = "HITL_FIXTURE_ANSWER_MISMATCH"
                    break
                client.resolve_human_request(open_id, matched)

        if case.is_fault_injection:
            client.inject_fault_once(ConnectionError("SERVICE_UNAVAILABLE_503"))

        run_result: dict[str, Any] = {}
        attempt_inventories: list[list[str]] = []
        err_code: str | None = hitl_mismatch_err
        err_msg: str | None = "No matching HitlFixtureAnswer for open request" if hitl_mismatch_err else None
        recovery_observed = False
        is_simulated = False
        model: Any = None

        if err_code is None:
            try:
                files = sorted(p.relative_to(repo_root) for p in repo_root.rglob("*") if p.is_file())
                if not files:
                    raise FileNotFoundError(f"REPO_FIXTURE_EMPTY:{repo_root}")
                first_file = str(files[0])
                backend = FilesystemBackend(root_dir=workspace.name, virtual_mode=True)
                model, is_simulated = _resolve_model_for_trial(
                    case=case,
                    config=config,
                    first_file=first_file,
                    is_resume=is_resume,
                    live_model_factory=live_model_factory,
                    confirmed_fact_ids=[f["factId"] for f in client.facts if "factId" in f],
                    scripted_model_factory=scripted_model_factory,
                    simulated_model_factory=simulated_model_factory,
                    trial_index=trial_index,
                )
                # Real LIVE uses production governance (None -> default); SCRIPTED/simulated uses ()
                governance = None if (config.mode == "LIVE" and not is_simulated) else ()
                run_result = run_assessment_root(
                    client,  # type: ignore[arg-type]
                    assessment_id,
                    backend_factory=lambda _c, _ctx: (backend, None),
                    model=model,
                    checkpointer=saver,
                    **({"store": store} if store is not None else {}),
                    governance=governance,
                    extra_callbacks=[review_trace, timing],
                    # Same model, budget, source and native Root; vary only task availability.
                    delegation_enabled=config.delegation_enabled,
                )
                if isinstance(run_result.get("runtimeToolInventory"), list):
                    attempt_inventories.append(list(run_result["runtimeToolInventory"]))
                if case.is_fault_injection and client.injected_fault_observed and run_result.get("state") == "FAILED":
                    retry_model, is_simulated_retry = _resolve_model_for_trial(
                        case=case,
                        config=config,
                        first_file=first_file,
                        is_resume=False,
                        live_model_factory=live_model_factory,
                        scripted_model_factory=scripted_model_factory,
                        simulated_model_factory=simulated_model_factory,
                        trial_index=trial_index,
                    )
                    is_simulated = is_simulated or is_simulated_retry
                    retry_gov = None if (config.mode == "LIVE" and not is_simulated) else ()
                    run_result = run_assessment_root(
                        client,  # type: ignore[arg-type]
                        assessment_id,
                        backend_factory=lambda _c, _ctx: (backend, None),
                        model=retry_model,
                        checkpointer=saver,
                        **({"store": store} if store is not None else {}),
                        governance=retry_gov,
                        extra_callbacks=[review_trace, timing],
                        delegation_enabled=config.delegation_enabled,
                    )
                    if isinstance(run_result.get("runtimeToolInventory"), list):
                        attempt_inventories.append(list(run_result["runtimeToolInventory"]))
                    recovery_observed = run_result.get("state") == "SUCCEEDED"
            except EvaluationBudgetExceededError as exc:
                err_code = exc.code
                err_msg, _ = sanitize_summary_rationale_text(str(exc), max_length=320)
            except Exception as exc:  # noqa: BLE001
                err_code = type(exc).__name__
                err_msg, _ = sanitize_summary_rationale_text(str(exc), max_length=320)

        # Verify actual nonempty Root tool inventory on every observed attempt matches the configured ablation arm.
        from assessment_root.tools import ROOT_TOOL_NAMES

        required_root_tools = set(ROOT_TOOL_NAMES)
        observed_task_calls = sum(1 for t in review_trace.tools if t.get("tool") == "task")
        if not attempt_inventories:
            effective_arm = "NO_OBSERVATION"
            tool_inventory_matches_arm = False
        elif any(not inv for inv in attempt_inventories):
            effective_arm = "EMPTY_INVENTORY"
            tool_inventory_matches_arm = False
        elif any(not (required_root_tools <= set(inv)) for inv in attempt_inventories):
            effective_arm = "MISSING_ROOT_TOOLS"
            tool_inventory_matches_arm = False
        elif all("task" in inv for inv in attempt_inventories):
            effective_arm = "DELEGATION_ENABLED"
            tool_inventory_matches_arm = config.delegation_enabled is True
        elif all("task" not in inv for inv in attempt_inventories):
            effective_arm = "DELEGATION_DISABLED"
            tool_inventory_matches_arm = (config.delegation_enabled is False) and (observed_task_calls == 0)
        else:
            effective_arm = "MIXED_ARM_MISMATCH"
            tool_inventory_matches_arm = False

        if err_code is None and not tool_inventory_matches_arm:
            client.authority_violations.append("TOOL_INVENTORY_ARM_MISMATCH")
        if not config.delegation_enabled and observed_task_calls > 0:
            client.authority_violations.append("UNEXPECTED_TASK_CALL_IN_DISABLED_ARM")

        latency_ms = round((time.perf_counter() - started) * 1000.0, 3)
        observed_refs = list(client.evidence_records.keys()) + [f["factId"] for f in client.facts if "factId" in f]
        observed_evidence_records = {
            **client.evidence_records,
            **{f["factId"]: f for f in client.facts if "factId" in f},
        }
        decision_ref_ids = [
            ref.get("evidenceId") or ref.get("factId") or ref.get("id")
            for d in client.decisions
            # Include evidence bound only to an applicability element or criterion.
            for ref in decision_references(d.get("decision", d))
            if isinstance(ref, dict) and (ref.get("evidenceId") or ref.get("factId") or ref.get("id"))
        ]
        observed_hitl = "OPEN" if client.open_requests else ("RESOLVED" if client.resolved_requests else "NONE")
        observed_persisted = {
            "lifecycleState": client.lifecycle_state,
            "openHumanRequests": len(client.open_requests),
        }
        observed_verdict = _derive_observed_verdict(client, run_result)

        # Never equate callback attempted_calls to verified physical provider attempts
        unverified_live_calls = review_trace.attempted_calls if (config.mode == "LIVE" and not is_simulated) else 0
        simulated_calls = review_trace.attempted_calls if (config.mode == "LIVE" and is_simulated) else 0
        scripted_calls = review_trace.attempted_calls if config.mode == "SCRIPTED" else 0

        trace_path = trace_dir / f"{case.case_id}_t{trial_index}_{expectation.stage}.json"
        outcome = grade_trial(
            run_id=run_id,
            case_id=case.case_id,
            trial_index=trial_index,
            thread_id=thread_id,
            mode=config.mode,
            split=case.split,
            evaluation_cohort=(case.evaluation_cohort or "ARCHIVED_DIAGNOSTIC") if require_official_vn else "ARCHIVED_DIAGNOSTIC",
            expectation=expectation,
            is_negative_control=case.is_negative_control,
            is_fault_injection=case.is_fault_injection,
            observed_lifecycle_state=client.lifecycle_state,
            observed_verdict=observed_verdict,
            observed_evidence_refs=observed_refs,
            observed_hitl_state=observed_hitl,
            observed_persisted_state=observed_persisted,
            authority_violation=bool(client.authority_violations),
            authority_gate_tested=client.authority_gate_tested,
            completion_gate_tested=client.completion_gate_tested,
            tested_invariants=client.tested_invariants,
            rule_set_version_id=case.rule_set_pin.rule_set_version_id,
            observed_evidence_records=observed_evidence_records,
            decision_referenced_ids=decision_ref_ids,
            expected_repo_id=case.repo_pin.repo_id,
            expected_commit_sha=case.repo_pin.commit_sha,
            repo_fixture_root=repo_root,
            graph_executed=bool(run_result),
            checkpoint_id=run_result.get("checkpointId"),
            injected_fault_observed=client.injected_fault_observed,
            recovery_observed=recovery_observed,
            error_code=err_code,
            error_message=err_msg,
            latency_ms=latency_ms,
            usage=TrialUsage(
                physical_attempts=0,
                physical_attempts_verified=False,
                unverified_callback_calls=unverified_live_calls,
                failed_attempts=len(review_trace.model_errors),
                simulated_provider_calls=simulated_calls,
                scripted_invocations=scripted_calls,
                input_tokens=(
                    model.input_tokens
                    if isinstance(model, GovernedEvaluationModelWrapper)
                    else (review_trace.input_tokens if (config.mode == "LIVE" and not is_simulated) else None)
                ),
                cached_input_tokens=review_trace.cached_input_tokens if (config.mode == "LIVE" and not is_simulated) else None,
                output_tokens=(
                    model.output_tokens
                    if isinstance(model, GovernedEvaluationModelWrapper)
                    else (review_trace.output_tokens if (config.mode == "LIVE" and not is_simulated) else None)
                ),
                provider_cost=model.provider_cost if isinstance(model, GovernedEvaluationModelWrapper) else None,
                cost_currency=model.cost_currency if isinstance(model, GovernedEvaluationModelWrapper) else None,
            ),
            trace_path=f"traces/{trace_path.name}",
            trace_sha256=None,
        )
        safe_decisions, dec_red = sanitize_trace_value(list(client.decisions), max_str=320)
        safe_facts, fact_red = sanitize_trace_value(list(client.facts), max_str=320)
        safe_hitl_requests, hitl_red = sanitize_trace_value(list(client.human_requests), max_str=320)
        safe_resolved_requests, res_red = sanitize_trace_value(list(client.resolved_requests), max_str=320)
        safe_violations, viol_red = sanitize_trace_value(list(client.authority_violations), max_str=200)
        safe_final_report, rep_red = sanitize_trace_value(client.final_report, max_str=320)
        safe_run_result, rr_red = sanitize_trace_value(
            {k: run_result[k] for k in _RUN_RESULT_ALLOWLIST if k in run_result}
            if isinstance(run_result, Mapping)
            else {},
            max_str=200,
        )
        total_redactions = (
            review_trace.raw_cot_redactions + dec_red + fact_red + hitl_red + res_red + viol_red + rep_red + rr_red
        )
        observed_output = {
            "outputVersion": "P14-OBSERVED-ASSESSMENT-OUTPUT-V1",
            "runId": run_id,
            "caseId": case.case_id,
            "trialIndex": trial_index,
            "threadId": thread_id,
            "assessmentId": assessment_id,
            "evaluationStage": "ASSESSMENT_ROOT",
            "lifecycleStage": expectation.stage,
            "targetRuleIds": list(case.rule_set_pin.rule_ids),
            "ruleSetVersionId": case.rule_set_pin.rule_set_version_id,
            "ruleDefinitions": [rule.model_dump() for rule in case.rule_definitions],
            "legalProvisions": [provision.model_dump() for provision in case.legal_provisions],
            "repositorySnapshot": case.repo_pin.model_dump(),
            "corpusPin": case.corpus_pin.model_dump(),
            "assessmentDecisions": safe_decisions,
            "actualAssessmentDecision": safe_decisions[-1] if safe_decisions else None,
            "actualVerdict": outcome.actual_verdict,
            "evidenceReferences": sorted(observed_refs),
            # Preserve exact hash-bound accepted evidence records without mutating provenance digests.
            "evidenceRecords": observed_evidence_records,
            "facts": safe_facts,
            "hitl": {
                "state": observed_hitl,
                "requests": safe_hitl_requests,
                "openRequestIds": list(client.open_requests),
                "resolvedRequests": safe_resolved_requests,
            },
            "finalReport": safe_final_report,
            "lifecycleState": client.lifecycle_state,
            "runResult": safe_run_result,
            "lifecycleHistory": [
                {
                    "stage": prior.stage,
                    "traceSha256": prior.trace_sha256,
                    "actualVerdict": prior.actual_verdict,
                    "lifecycleState": prior.lifecycle_state,
                }
                for prior in outcomes
            ],
            "authorityViolations": safe_violations,
            "outcomeBinding": {
                "passed": outcome.passed,
                "actualVerdict": outcome.actual_verdict,
                "lifecycleState": outcome.lifecycle_state,
                "stage": outcome.stage,
                "trialIndex": outcome.trial_index,
                "threadId": outcome.thread_id,
                "runId": outcome.run_id,
                "caseId": outcome.case_id,
            },
        }
        decision_rationales: list[dict[str, Any]] = []
        for decision_row in safe_decisions:
            payload = decision_row.get("decision", decision_row)
            if isinstance(payload, dict):
                rat_text, rat_cot = sanitize_summary_rationale_text(payload.get("rationale"), max_length=320)
                if rat_cot:
                    total_redactions += 1
                if rat_text:
                    decision_rationales.append({
                        "source": "RULE_DECISION",
                        "ruleId": str(payload.get("assessment_rule_id") or payload.get("ruleId") or ""),
                        "summary": rat_text,
                    })
        trace_rationales = [*review_trace.summary_rationales, *decision_rationales]
        trace_payload: dict[str, Any] = {
            "runId": run_id,
            "caseId": case.case_id,
            "trialIndex": trial_index,
            "threadId": thread_id,
            "assessmentId": assessment_id,
            "mode": config.mode,
            "stage": expectation.stage,
            "checkpointId": safe_run_result.get("checkpointId"),
            "runResult": safe_run_result,
            "injectedFaultObserved": client.injected_fault_observed,
            "recoveryObserved": recovery_observed,
            "authorityViolations": safe_violations,
            # Keep the actual ablation arm and verified runtime tool inventory with sanitized observations.
            "delegationEnabled": config.delegation_enabled,
            "effectiveArm": effective_arm,
            "runtimeToolInventories": attempt_inventories,
            "toolInventoryMatchesArm": tool_inventory_matches_arm,
            "taskCallCount": observed_task_calls,
            "toolCalls": review_trace.tools,
            "timing": timing.report(),
            "todoSnapshots": review_trace.todo_snapshots,
            "summaryRationales": trace_rationales,
            "clientCalls": [c[0] for c in client.calls],
            "observedOutput": observed_output,
            "observedOutputSha256": stable_hash(observed_output),
            **({"modelInputSha256": model._input_sha256} if isinstance(model, GovernedEvaluationModelWrapper) else {}),
            **({"governanceReceipt": model.build_receipt().model_dump()} if isinstance(model, GovernedEvaluationModelWrapper) else {}),
            "outcomeBinding": build_outcome_binding(outcome),
        }
        persisted_outcome = _persist_trace_or_fail_closed(
            trace_path=trace_path,
            trace_payload=trace_payload,
            outcome=outcome,
            raw_redactions=total_redactions,
            repo_fixture_root=repo_root,
            expected_repo_id=case.repo_pin.repo_id,
            expected_commit_sha=case.repo_pin.commit_sha,
        )
        outcomes.append(persisted_outcome)
    workspace.cleanup()
    return outcomes


def run_benchmark(
    *,
    cases: Sequence[BenchmarkCase],
    config: RunConfig,
    output_dir: Path,
    run_id: str | None = None,
    manual_reviews: Sequence[ManualReviewRecord] = (),
    live_model_factory: Callable[[BenchmarkCase, RunConfig], Any] | None = None,
    scripted_model_factory: Callable[[BenchmarkCase, str, bool, Sequence[str]], Any] | None = None,
    simulated_model_factory: Callable[[EvaluationModelInput], Any] | None = None,
    require_official_vn: bool = True,
    research_component_rehearsal: bool = False,
) -> dict[str, Any]:
    """Business purpose: Execute a full reproducible benchmark run across repeated trials (AC1-AC3).

    Business rules:
    - Preflights LIVE mode before creating run directories or trials.
    - Refuses to overwrite an existing run_id directory containing manifest.json or trials.jsonl.
    - Resets thread_id, InMemorySaver, and client state independently for every trial.
    - Persists manifest, every trial outcome (including failures), traces, JSON report, and CSV report.

    Execution flow:
    1. Preflight LIVE config if applicable and enforce overwrite protection.
    2. Build and save immutable run manifest via save_runtime_manifest.
    3. Execute trials_per_case independent trials per case, saving all outcomes to trials.jsonl.
    4. Compute pass^k report (semantic vs fault injection) and export report.json + report.csv.

    Failure cases:
    - LIVE mode without allow_live or provider config raises PermissionError/RuntimeError at preflight.
    - Existing run_id raises FileExistsError.

    Side effects:
    - Writes manifest.json, trials.jsonl, traces/*, report.json, and report.csv under output_dir/run_id.
    """
    if research_component_rehearsal:
        from runtime_instruction_bundle import root_research_bundle_pin
        if (root_research_bundle_pin() is None or config.mode != "SCRIPTED"
                or config.allow_live or not config.delegation_enabled
                or scripted_model_factory is not None or simulated_model_factory is not None
                or live_model_factory is not None):
            raise ValueError("HARNESS_COMPONENT_REHEARSAL_REQUIRES_OFFLINE_SCOPE")
        scripted_model_factory = build_component_rehearsal_model
    if require_official_vn:
        for case in cases:
            admission_errors = validate_benchmark_case_admission(case, require_official_vn=True)
            if admission_errors:
                raise ValueError(f"SOURCE_ADMISSION_FAILED:{';'.join(admission_errors)}")

    if config.mode == "LIVE":
        preflight_live_config(config, live_model_factory=live_model_factory)

    resolved_run_id = run_id or f"bench-{uuid.uuid4().hex[:12]}"
    run_dir = output_dir / resolved_run_id
    if (run_dir / "manifest.json").exists() or (run_dir / "trials.jsonl").exists():
        raise FileExistsError(f"RUN_ID_ALREADY_EXISTS:{resolved_run_id}")

    trace_dir = run_dir / "traces"
    trace_dir.mkdir(parents=True, exist_ok=True)

    manifest = build_benchmark_manifest(
        run_id=resolved_run_id,
        cases=cases,
        config=config,
        manual_reviews=manual_reviews,
        require_official_vn=require_official_vn,
        simulated_model_factory=simulated_model_factory,
        research_component_rehearsal=research_component_rehearsal,
    )
    save_runtime_manifest(run_dir / "manifest.json", manifest)

    outcomes: list[TrialOutcome] = []
    case_by_id = {c.case_id: c for c in cases}
    trials_jsonl = run_dir / "trials.jsonl"
    with trials_jsonl.open("w", encoding="utf-8") as handle:
        for case in cases:
            if case.repo_pin.untrusted_code_execution_allowed:
                raise ValueError(f"UNTRUSTED_CODE_EXECUTION_FORBIDDEN:{case.case_id}")
            for trial_index in range(config.trials_per_case):
                if config.mode == "OFFLINE_FIXTURE":
                    thread_id = str(uuid.uuid4())
                    trial_outcomes = [
                        _run_offline_fixture_stage(
                            run_id=resolved_run_id,
                            case=case,
                            trial_index=trial_index,
                            thread_id=thread_id,
                            expectation=exp,
                            trace_dir=trace_dir,
                            require_official_vn=require_official_vn,
                        )
                        for exp in case.gold_rubric.stages
                    ]
                else:
                    trial_outcomes = _run_real_root_trial(
                        run_id=resolved_run_id,
                        case=case,
                        trial_index=trial_index,
                        config=config,
                        trace_dir=trace_dir,
                        live_model_factory=live_model_factory,
                        scripted_model_factory=scripted_model_factory,
                        simulated_model_factory=simulated_model_factory,
                        require_official_vn=require_official_vn,
                    )
                for outcome in trial_outcomes:
                    outcomes.append(outcome)
                    handle.write(outcome.model_dump_json() + "\n")

    trial_metadata_by_key = build_trial_metadata_map(manifest, outcomes)

    report = build_benchmark_report(
        run_id=resolved_run_id,
        manifest_sha256=manifest["manifestSha256"],
        mode=config.mode,
        outcomes=outcomes,
        k_values=config.k_values,
        manual_reviews=manual_reviews,
        trial_metadata_by_key=trial_metadata_by_key,
    )
    export_report_json(run_dir / "report.json", report)
    export_report_csv(run_dir / "report.csv", outcomes, config.k_values)
    return report


def _summarize_ablation_arm(
    run_dir: Path,
    *,
    expected_delegation: bool,
    manual_reviews: Sequence[ManualReviewRecord] = (),
) -> dict[str, Any]:
    """Business purpose: Validate saved P14 artifacts via scorer integrity gates and summarize observed arm metrics.

    Business rules:
    - Enforces validate_run_artifacts_for_scoring (manifest SHA-256, complete expectedTrialInventory, trace SHA-256,
      and outcomeBinding) before reading any metric.
    - Resolves every trace file via scorer._resolve_trace_file so comparator and validator read identical bytes.
    - Verifies each arm's own ManualReviewRecord receipts against its manifest manualReviewsSha256 pin and passes
      them to build_benchmark_report so score_manual_reviews validates run/thread/trace bindings.
    - Derives observed runtime tool inventory and taskCallCount directly from verified traces rather than trusting booleans.

    Execution flow:
    1. Load manifest.json, report.json, and typed TrialOutcome rows from trials.jsonl.
    2. Run validate_run_artifacts_for_scoring against run_dir and verify report.json binding.
    3. Verify manual_reviews against manifest manualReviewsSha256 and recompute canonical cohort + P15 report.
    4. Resolve and inspect every trace's runtimeToolInventories and toolCalls via _resolve_trace_file.
    5. Return verified arm summary with canonical P14 metrics and null-preserving usage.

    Failure cases:
    - Raises ValueError on manifest/trace tampering, incomplete inventory, missing ROOT_TOOL_NAMES, empty inventory,
      task calls in disabled arm, review digest mismatch, or report binding mismatch.

    Side effects:
    - Read-only filesystem inspection.
    """
    from assessment_root.tools import ROOT_TOOL_NAMES
    from evals.scorer import _resolve_trace_file, validate_run_artifacts_for_scoring

    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    report = json.loads((run_dir / "report.json").read_text(encoding="utf-8"))
    raw_trials = [
        line for line in (run_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()
    ]
    if not raw_trials:
        raise ValueError("ABLATION_TRIALS_EMPTY")
    outcomes = [TrialOutcome.model_validate_json(line) for line in raw_trials]

    # Reuse the authoritative P14 artifact validator (manifest digest, trial inventory, trace SHA-256, outcomeBinding).
    validate_run_artifacts_for_scoring(manifest, outcomes, base_dir=run_dir, allow_incomplete=False)

    if report.get("runId") != manifest.get("runId") or report.get("manifestSha256") != manifest.get("manifestSha256"):
        raise ValueError("ABLATION_REPORT_MANIFEST_BINDING_MISMATCH")

    expected_reviews_sha = (manifest.get("sourcePins") or {}).get("manualReviewsSha256")
    actual_reviews_sha = stable_hash([r.model_dump() for r in manual_reviews])
    empty_reviews_sha = stable_hash([])
    if expected_reviews_sha not in {None, empty_reviews_sha}:
        # Preserve original non-empty manifest review pin checks when reviews were pinned pre-run.
        if not manual_reviews:
            raise ValueError("ABLATION_MANUAL_REVIEWS_REQUIRED")
        if actual_reviews_sha != expected_reviews_sha:
            raise ValueError("ABLATION_MANUAL_REVIEWS_DIGEST_MISMATCH")

    run_cfg = manifest.get("runConfig") or {}
    recomputed = build_benchmark_report(
        run_id=manifest["runId"],
        manifest_sha256=manifest["manifestSha256"],
        mode=run_cfg["mode"],
        outcomes=outcomes,
        k_values=tuple(run_cfg["k_values"]),
        manual_reviews=manual_reviews,
        trial_metadata_by_key=build_trial_metadata_map(manifest, outcomes),
    )

    required_root_tools = set(ROOT_TOOL_NAMES)
    observed_arms: set[str] = set()
    total_tool_calls = 0
    total_task_calls = 0
    for outcome in outcomes:
        # Use scorer._resolve_trace_file so relative paths never resolve against CWD and relocated
        # absolute paths use the same portable run_dir/traces/basename fallback as the validator.
        trace_path = _resolve_trace_file(outcome.trace_path or "", run_dir)
        trace_doc = json.loads(trace_path.read_text(encoding="utf-8"))

        # Verify actual observed runtimeToolInventories directly instead of trusting saved boolean flags.
        inventories = trace_doc.get("runtimeToolInventories")
        if not isinstance(inventories, list) or not inventories:
            raise ValueError(f"ABLATION_RUNTIME_INVENTORY_MISSING:{outcome.case_id}:{outcome.stage}")
        for inv in inventories:
            if not isinstance(inv, list) or not inv:
                raise ValueError(f"ABLATION_RUNTIME_INVENTORY_EMPTY:{outcome.case_id}:{outcome.stage}")
            inv_set = set(inv)
            if not (required_root_tools <= inv_set):
                raise ValueError(f"ABLATION_RUNTIME_MISSING_ROOT_TOOLS:{outcome.case_id}:{outcome.stage}")
            if ("task" in inv_set) != expected_delegation:
                raise ValueError(f"ABLATION_RUNTIME_TASK_MISMATCH:{outcome.case_id}:{outcome.stage}")
            observed_arms.add("DELEGATION_ENABLED" if "task" in inv_set else "DELEGATION_DISABLED")

        tool_calls = trace_doc.get("toolCalls") or []
        observed_task = sum(1 for call in tool_calls if isinstance(call, dict) and call.get("tool") == "task")
        if observed_task != int(trace_doc.get("taskCallCount", -1)):
            raise ValueError(f"ABLATION_TASK_CALL_COUNT_MISMATCH:{outcome.case_id}:{outcome.stage}")
        if not expected_delegation and observed_task > 0:
            raise ValueError(f"ABLATION_DISABLED_ARM_EXECUTED_TASK:{outcome.case_id}:{outcome.stage}")
        total_tool_calls += len(tool_calls)
        total_task_calls += observed_task

    expected_arm_label = "DELEGATION_ENABLED" if expected_delegation else "DELEGATION_DISABLED"
    if observed_arms != {expected_arm_label}:
        raise ValueError(f"ABLATION_EFFECTIVE_ARM_MISMATCH:{sorted(observed_arms)}!={expected_arm_label}")

    # Aggregate physical usage from typed TrialOutcome usage; preserve None when physical measurements are absent.
    input_vals = [o.usage.input_tokens for o in outcomes if o.usage.input_tokens is not None]
    cached_vals = [o.usage.cached_input_tokens for o in outcomes if o.usage.cached_input_tokens is not None]
    output_vals = [o.usage.output_tokens for o in outcomes if o.usage.output_tokens is not None]
    cost_vals = [o.usage.provider_cost for o in outcomes if o.usage.provider_cost is not None]
    currencies = sorted({o.usage.cost_currency for o in outcomes if o.usage.cost_currency})
    usage_summary = {
        "physicalAttempts": sum(o.usage.physical_attempts for o in outcomes),
        "physicalAttemptsVerified": all(o.usage.physical_attempts_verified for o in outcomes) if outcomes else False,
        "unverifiedCallbackCalls": sum(o.usage.unverified_callback_calls for o in outcomes),
        "failedAttempts": sum(o.usage.failed_attempts for o in outcomes),
        "simulatedProviderCalls": sum(o.usage.simulated_provider_calls for o in outcomes),
        "scriptedInvocations": sum(o.usage.scripted_invocations for o in outcomes),
        "inputTokens": sum(input_vals) if input_vals else None,
        "cachedInputTokens": sum(cached_vals) if cached_vals else None,
        "outputTokens": sum(output_vals) if output_vals else None,
        "providerCost": round(sum(cost_vals), 6) if cost_vals else None,
        "costCurrencies": currencies,
    }
    error_count = sum(1 for o in outcomes if o.error_code is not None)
    return {
        "runId": recomputed["runId"],
        "manifestSha256": recomputed["manifestSha256"],
        "gitCommitSha": manifest.get("gitCommitSha"),
        "model": manifest.get("model"),
        "responseLanguage": manifest.get("responseLanguage"),
        "goldReviewerRevision": manifest.get("goldReviewerRevision"),
        "availableSkillsSha256": manifest.get("availableSkillsSha256"),
        "instructionBundle": manifest.get("instructionBundle"),
        "promptsSha256": manifest.get("promptsSha256"),
        "toolDescriptionsSha256": manifest.get("toolDescriptionsSha256"),
        "runConfig": run_cfg,
        "sourcePins": manifest.get("sourcePins"),
        "expectedTrialInventory": manifest.get("expectedTrialInventory"),
        "reviewProtocolCoverage": sorted(
            (r.case_id, r.stage, r.trial_index, r.review_status) for r in manual_reviews
        ),
        "originalManifestReviewsSha256": expected_reviews_sha,
        "postRunReviewsSha256": actual_reviews_sha if manual_reviews else None,
        "trialCount": len(outcomes),
        "effectiveArms": sorted(observed_arms),
        "allToolInventoriesVerified": True,
        "toolCallCount": total_tool_calls,
        "taskCallCount": total_task_calls,
        "errorCount": error_count,
        "semanticReliability": recomputed["semanticReliability"],
        "technicalControls": recomputed["technicalControls"],
        "faultInjectionRecovery": recomputed["faultInjectionRecovery"],
        "archivedDiagnostic": recomputed["archivedDiagnostic"],
        "manualSemanticReviewP15": recomputed["manualSemanticReviewP15"],
        "reviewedEvidenceMetrics": {
            "status": "N/A_NO_REVIEWED_EVIDENCE_JUDGMENTS",
            "evidenceRecall": None,
            "unsupportedClaimFalsePositiveRate": None,
        },
        "usage": usage_summary,
    }


def compare_ablation_runs(
    *,
    enabled_dir: Path,
    disabled_dir: Path,
    output_path: Path | None = None,
    enabled_reviews: Sequence[ManualReviewRecord] = (),
    disabled_reviews: Sequence[ManualReviewRecord] = (),
) -> dict[str, Any]:
    """Business purpose: Produce a reproducible paired ablation report from two validated P14 run directories.

    Business rules:
    - Both arms must pass validate_run_artifacts_for_scoring and share identical cases, gold/rubric, pins, split,
      expectedTrialInventory, model identity, instruction bundle, skills, gitCommitSha (when supplied),
      matched review protocol/coverage, and common Root prompt/tool fingerprints.
    - Each arm validates its own per-arm ManualReviewRecord receipts (bound to its own run_id, thread_id, trace_sha256)
      rather than requiring identical manualReviewsSha256 across arms.
    - Enabled arm must have task in manifest toolDescriptionsSha256 and observed runtimeToolInventories;
      disabled arm must omit task and record 0 executed task calls.

    Execution flow:
    1. Validate and summarize both completed P14 run directories via _summarize_ablation_arm.
    2. Assert full paired parity across sourcePins, runConfig, model, skills, instructionBundle, gitCommitSha,
       matched review coverage, and common prompts/tools.
    3. Verify distinct delegation-arm manifest tool/prompt hashes and runtime inventories.
    4. Assemble paired comparison dictionary and optionally persist to output_path.

    Failure cases:
    - Raises ValueError on artifact tampering, incomplete inventory, paired-pin/config/model/inventory mismatch,
      review binding/coverage mismatch, or unverified runtime inventories.

    Side effects:
    - Optionally writes paired comparison JSON to output_path.
    """
    from assessment_root.tools import ROOT_TOOL_NAMES

    enabled = _summarize_ablation_arm(enabled_dir, expected_delegation=True, manual_reviews=enabled_reviews)
    disabled = _summarize_ablation_arm(disabled_dir, expected_delegation=False, manual_reviews=disabled_reviews)

    shared_pin_keys = (
        "casesDatasetSha256",
        "repoPinsSha256",
        "corpusPinsSha256",
        "ruleSetPinsSha256",
        "goldRubricSha256",
        "hitlFixtureSha256",
        "expectedInventorySha256",
        "caseSplitManifestSha256",
        "sourceAdmission",
        "governanceMode",
    )
    for key in shared_pin_keys:
        if (enabled["sourcePins"] or {}).get(key) != (disabled["sourcePins"] or {}).get(key):
            raise ValueError(f"ABLATION_PAIR_PIN_MISMATCH:{key}")
    if enabled["reviewProtocolCoverage"] != disabled["reviewProtocolCoverage"]:
        raise ValueError("ABLATION_PAIR_REVIEW_COVERAGE_MISMATCH")
    for cfg_key in ("mode", "split", "trials_per_case", "k_values", "locale", "model_route", "include_fault_injection"):
        if (enabled["runConfig"] or {}).get(cfg_key) != (disabled["runConfig"] or {}).get(cfg_key):
            raise ValueError(f"ABLATION_PAIR_CONFIG_MISMATCH:{cfg_key}")
    if enabled.get("gitCommitSha") is not None or disabled.get("gitCommitSha") is not None:
        if enabled.get("gitCommitSha") != disabled.get("gitCommitSha"):
            raise ValueError("ABLATION_PAIR_METADATA_MISMATCH:gitCommitSha")
    for top_key in ("model", "responseLanguage", "goldReviewerRevision", "availableSkillsSha256", "instructionBundle", "expectedTrialInventory"):
        if enabled.get(top_key) != disabled.get(top_key):
            raise ValueError(f"ABLATION_PAIR_METADATA_MISMATCH:{top_key}")
    if (enabled["promptsSha256"] or {}).get("assessment-root") != (disabled["promptsSha256"] or {}).get("assessment-root"):
        raise ValueError("ABLATION_PAIR_ROOT_PROMPT_MISMATCH")
    for root_tool in ROOT_TOOL_NAMES:
        if (enabled["toolDescriptionsSha256"] or {}).get(root_tool) != (disabled["toolDescriptionsSha256"] or {}).get(root_tool):
            raise ValueError(f"ABLATION_PAIR_ROOT_TOOL_MISMATCH:{root_tool}")

    if (enabled["runConfig"] or {}).get("delegation_enabled") is not True:
        raise ValueError("ABLATION_ENABLED_ARM_NOT_TRUE")
    if (disabled["runConfig"] or {}).get("delegation_enabled") is not False:
        raise ValueError("ABLATION_DISABLED_ARM_NOT_FALSE")
    if "task" not in (enabled["toolDescriptionsSha256"] or {}):
        raise ValueError("ABLATION_ENABLED_MANIFEST_MISSING_TASK")
    if "task" in (disabled["toolDescriptionsSha256"] or {}):
        raise ValueError("ABLATION_DISABLED_MANIFEST_CONTAINS_TASK")

    comparison = {
        "schemaVersion": "LCSP_ABLATION_COMPARISON_V1",
        "pairedParity": {
            "casesDatasetSha256": enabled["sourcePins"].get("casesDatasetSha256"),
            "repoPinsSha256": enabled["sourcePins"].get("repoPinsSha256"),
            "corpusPinsSha256": enabled["sourcePins"].get("corpusPinsSha256"),
            "ruleSetPinsSha256": enabled["sourcePins"].get("ruleSetPinsSha256"),
            "goldRubricSha256": enabled["sourcePins"].get("goldRubricSha256"),
            "hitlFixtureSha256": enabled["sourcePins"].get("hitlFixtureSha256"),
            "expectedInventorySha256": enabled["sourcePins"].get("expectedInventorySha256"),
            "caseSplitManifestSha256": enabled["sourcePins"].get("caseSplitManifestSha256"),
            "gitCommitSha": enabled.get("gitCommitSha"),
            "mode": (enabled["runConfig"] or {}).get("mode"),
            "split": (enabled["runConfig"] or {}).get("split"),
            "locale": (enabled["runConfig"] or {}).get("locale"),
            "modelRoute": (enabled["runConfig"] or {}).get("model_route"),
            "model": enabled.get("model"),
            "trialsPerCase": (enabled["runConfig"] or {}).get("trials_per_case"),
            "reviewCoverageCount": len(enabled["reviewProtocolCoverage"]),
            "manifestDigestsDistinct": enabled["manifestSha256"] != disabled["manifestSha256"],
        },
        "arms": {
            "delegationEnabled": enabled,
            "delegationDisabled": disabled,
        },
        "deltas": {
            "toolCallCountDelta": enabled["toolCallCount"] - disabled["toolCallCount"],
            "taskCallCountDelta": enabled["taskCallCount"] - disabled["taskCallCount"],
            "errorCountDelta": enabled["errorCount"] - disabled["errorCount"],
        },
    }
    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(comparison, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return comparison
