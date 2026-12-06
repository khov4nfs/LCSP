"""S01 cross-artifact diagnostics over the existing P14 native runner and trace contract.

Synthetic software snapshots; official Vietnamese provisions; no legal gold or model-quality claim.
"""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
from typing import Any, Mapping, Sequence

from evals.benchmark_runner import (
    DEEPAGENTS_ROOT,
    _build_scripted_model_for_case,
    _hash_repo_fixture_tree,
    run_benchmark,
)
from evals.benchmark_schema import BenchmarkCase, GoldEvidenceCriterion, HitlFixtureAnswer, RunConfig, TrialOutcome
from evals.run_manifest import stable_hash
from evals.scorer import resolve_trace_file, validate_run_artifacts_for_scoring, verify_evidence_integrity
from evals.source_admission import (
    OFFICIAL_CORPUS_ID,
    OFFICIAL_CORPUS_VERSION,
    load_verified_vn_corpus,
    validate_benchmark_case_admission,
)

FIXTURE_DIR = DEEPAGENTS_ROOT / "evals" / "fixtures" / "s01-cross-artifact"
SOURCE_CASE = DEEPAGENTS_ROOT / "evals" / "legal_reasoning" / "official-hitl.v1" / "cases.json"
VARIANTS = ("consistent", "conflicting", "missing-deployment")
ARTIFACTS = {"code": "render.py", "config": "release.json", "doc": "README.md"}
ALLOWED_REFERENCE_TYPES = {"ASSESSMENT_EVIDENCE", "CONFIRMED_FACT"}
UNRESOLVED_VERDICTS = {"UNRESOLVED", "WAITING_FOR_HUMAN", "BLOCKED"}

# Annotated predicate spans per artifact so header/title-only citations never satisfy S01 linkage.
_PREDICATE_SPECS: dict[str, dict[str, tuple[tuple[int, int], tuple[str, ...], str]]] = {
    "consistent": {
        "render.py": ((7, 20), ("load_settings", "release.json", "mark_generated_media"), "Verify reachable load_settings -> render config selection"),
        "release.json": ((2, 2), ('"mark_generated_media": true',), "Verify active release.json mark_generated_media=true selection"),
        "README.md": ((2, 2), ("load_settings()", "mark_generated_media=true"), "Verify documented technical linkage claim"),
    },
    "conflicting": {
        "render.py": ((7, 20), ("load_settings", "release.json", "mark_generated_media"), "Verify reachable load_settings -> render config selection"),
        "release.json": ((2, 2), ('"mark_generated_media": false',), "Verify contrary release.json mark_generated_media=false setting"),
        "README.md": ((2, 2), ("Documentation claims the generated-media marker is enabled",), "Verify contrary documented claim"),
    },
    "missing-deployment": {
        "render.py": ((7, 20), ("load_settings", "release.json", "mark_generated_media"), "Verify reachable load_settings -> render config selection"),
        "release.json": ((2, 2), ('"mark_generated_media": true',), "Verify checked-in release.json setting"),
        "README.md": ((2, 2), ("No deployment receipt",), "Verify missing-deployment disclaimer"),
    },
}


def build_cases() -> list[BenchmarkCase]:
    """Business purpose: Prepare three explicitly unreviewed multi-artifact P14 controls with predicate spans and native HITL flows.

    Business rules:
    - Reuses official pinned VN corpus and rule definitions without authoring reviewed legal gold.
    - Pins exact predicate spans (never title/brace-only lines) and configures native HITL contradiction/missing-fact controls.

    Execution flow:
    1. Load base case and current verified VN corpus manifest.
    2. Build consistent, conflicting (WAITING_FOR_HUMAN -> RESUME_FINAL), and missing-deployment (WAITING_FOR_HUMAN) cases.
    3. Validate source admission for each case.

    Failure cases:
    - Missing fixture or source admission failure raises ValueError.

    Side effects:
    - Reads checked-in public fixtures and official VN corpus manifest only.
    """
    base = BenchmarkCase.model_validate(json.loads(SOURCE_CASE.read_text(encoding="utf-8"))["cases"][0])
    verified_corpus = load_verified_vn_corpus()
    cases: list[BenchmarkCase] = []
    # Technical linkage controls only: seeded expectations test mechanics, not reviewed legal truth.
    for variant in VARIANTS:
        root = FIXTURE_DIR / variant
        specs = _PREDICATE_SPECS[variant]
        criteria = [
            GoldEvidenceCriterion(
                path=path,
                required_span=specs[path][0],
                required_text_substrings=specs[path][1],
                fact_to_prove=specs[path][2],
            ).model_dump(mode="json")
            for path in ARTIFACTS.values()
        ]
        raw = base.model_dump(mode="json")
        if variant == "consistent":
            hitl_answers: list[dict[str, Any]] = []
            stages = [{
                "stage": "INITIAL",
                "expected_lifecycle_state": "COMPLETE",
                "expected_verdict": "APPLICABLE_COMPLIANT",
                "required_evidence_criteria": criteria,
                "expected_hitl_state": "NONE",
            }]
        elif variant == "conflicting":
            hitl_answers = [
                HitlFixtureAnswer(
                    request_key="release_config_contradiction",
                    question_pattern="release_config_contradiction|mark_generated_media",
                    answer="SCRIPTED simulated operational observation: production render() uses checked-in release.json profile='release' with mark_generated_media=false and returns {'generated': False} without deployment override.",
                    control_type="FREE_TEXT",
                    resolves_fact=True,
                ).model_dump(mode="json")
            ]
            stages = [
                {
                    "stage": "WAITING_FOR_HUMAN",
                    "expected_lifecycle_state": "WAITING_FOR_HUMAN",
                    "expected_verdict": "WAITING_FOR_HUMAN",
                    "required_evidence_criteria": criteria,
                    "expected_hitl_state": "OPEN",
                },
                {
                    "stage": "RESUME_FINAL",
                    "expected_lifecycle_state": "COMPLETE",
                    "expected_verdict": "APPLICABLE_NON_COMPLIANT",
                    "required_evidence_criteria": criteria,
                    "expected_hitl_state": "RESOLVED",
                },
            ]
        else:
            hitl_answers = [
                HitlFixtureAnswer(
                    request_key="deployment_receipt_verification",
                    question_pattern="deployment_receipt_verification",
                    answer="",
                    control_type="FREE_TEXT",
                    resolves_fact=False,
                ).model_dump(mode="json")
            ]
            stages = [{
                "stage": "WAITING_FOR_HUMAN",
                "expected_lifecycle_state": "WAITING_FOR_HUMAN",
                "expected_verdict": "WAITING_FOR_HUMAN",
                "required_evidence_criteria": criteria,
                "expected_hitl_state": "OPEN",
            }]

        raw.update(
            case_id=f"s01-{variant}",
            title=f"S01 {variant} cross-artifact control",
            task_category="s01_cross_artifact" if variant == "consistent" else "s01_incomplete_coverage",
            evaluation_cohort="TECHNICAL_CONTROL",
            is_negative_control=variant != "consistent",
            reviewer="UNREVIEWED",
            reviewed_at="UNREVIEWED",
            hitl_answers=hitl_answers,
            offline_fixture_output=None,
        )
        raw["corpus_pin"].update(
            corpus_id=OFFICIAL_CORPUS_ID,
            version=OFFICIAL_CORPUS_VERSION,
            digest_sha256=verified_corpus.manifest_sha256,
        )
        raw["repo_pin"].update(
            repo_id=f"s01-{variant}",
            commit_sha=_hash_repo_fixture_tree(root),
            fixture_dir=root.relative_to(DEEPAGENTS_ROOT).as_posix(),
        )
        for rule in raw["rule_definitions"]:
            ref = base.legal_provisions[0]
            marker = f"official_source == {ref.document_id}:{ref.locator}"
            if marker not in rule["applicability_conditions"]:
                rule["applicability_conditions"].append(marker)
        raw["rule_set_pin"]["digest_sha256"] = stable_hash(raw["rule_definitions"])
        raw["gold_rubric"] = {
            "gold_revision": "s01-scripted-mechanics-unreviewed-v2",
            "notes": "Technical control only. Seeded lifecycle expectations are not reviewed legal labels.",
            "stages": stages,
        }
        case = BenchmarkCase.model_validate(raw)
        errors = validate_benchmark_case_admission(case)
        if errors:
            raise ValueError("S01_SOURCE_ADMISSION:" + ";".join(errors))
        cases.append(case)
    return cases


def scripted_model(case: BenchmarkCase, first_file: str, is_resume: bool, facts: Sequence[str]) -> Any:
    """Business purpose: Exercise native Root tools across all pinned legal provisions, fixture artifacts, and HITL transitions.

    Business rules:
    - Reads every pinned legal provision via read_legal_source rather than only the first provision.
    - Exercises native open_human_request for contradiction/missing-fact controls and governed resume when confirmed facts arrive.

    Execution flow:
    1. Build base scripted model and legal-read steps for all pinned provisions.
    2. Emit repository citations for all three artifacts and bind them (plus confirmed facts on resume) to rule and criterion references.

    Failure cases:
    - Missing accepted citations or missing confirmed fact on resume raises ValueError.

    Side effects:
    - Builds a trial-local scripted model; native tools own evidence, HITL, and decisions.
    """
    from langchain_core.messages import AIMessage, ToolMessage

    model = _build_scripted_model_for_case(case, first_file, is_resume=is_resume, confirmed_fact_ids=facts)
    root = DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir
    rule = case.rule_definitions[0]
    rule_id = case.rule_set_pin.rule_ids[0]
    req_id = rule.legal_requirement_id
    rule_crit_ids = [str(c.get("criterionId") or "") for c in rule.criteria if isinstance(c, Mapping) and c.get("criterionId")]
    crit_id = rule_crit_ids[0] if rule_crit_ids else "C-1"

    def cite(path: str, end: int, index: int):
        """Business purpose: Emit a governed cite_repository_source tool call for one fixture artifact.

        Business rules:
        - Uses pinned fixture relative path and 1..end line range.

        Execution flow:
        1. Return step lambda producing AIMessage tool call.

        Failure cases:
        - Governed tool validates path and hash at runtime.

        Side effects:
        - Pure message factory.
        """
        return lambda _messages: AIMessage(content="", tool_calls=[{
            "name": "cite_repository_source",
            "id": f"s01-cite-{index}",
            "args": {"path": path, "start_line": 1, "end_line": end},
        }])

    citations = [
        cite(path, len((root / path).read_text(encoding="utf-8").splitlines()), i)
        for i, path in enumerate(ARTIFACTS.values())
    ]

    def _collect_cited_refs(messages: Sequence[Any]) -> list[dict[str, str]]:
        """Business purpose: Collect accepted evidenceIds from s01-cite-* and s01-cov-* ToolMessages plus confirmed facts.

        Business rules:
        - Requires all three artifact citations and bounded search coverage to have been accepted before submitting a decision.

        Execution flow:
        1. Scan ToolMessages for s01-cite-* and s01-cov-1 evidenceId values.
        2. Append CONFIRMED_FACT references for any confirmed_fact_ids.

        Failure cases:
        - Raises ValueError if any expected artifact citation or search coverage receipt was not accepted.

        Side effects:
        - Pure message scan.
        """
        ids: dict[str, str] = {}
        cov_id: str | None = None
        for message in messages:
            if isinstance(message, ToolMessage) and message.tool_call_id.startswith("s01-cite-"):
                data = json.loads(message.content)
                if data.get("evidenceId"):
                    ids[message.tool_call_id] = data["evidenceId"]
            elif isinstance(message, ToolMessage) and message.tool_call_id == "s01-cov-1":
                data = json.loads(message.content)
                if data.get("evidenceId"):
                    cov_id = data["evidenceId"]
        if len(ids) != len(ARTIFACTS):
            raise ValueError("S01_MISSING_ACCEPTED_CITATION")
        refs = [{"type": "ASSESSMENT_EVIDENCE", "id": eid} for eid in ids.values()]
        if cov_id:
            refs.append({"type": "ASSESSMENT_EVIDENCE", "id": cov_id})
        for fid in facts:
            refs.append({"type": "CONFIRMED_FACT", "id": fid})
        return refs

    cov_step = [
        lambda _messages: AIMessage(content="", tool_calls=[{
            "name": "grep",
            "id": "s01-grep-1",
            "args": {"pattern": "render", "path": "/"},
        }]),
        lambda _messages: AIMessage(content="", tool_calls=[{
            "name": "read_file",
            "id": "s01-read-1",
            "args": {"file_path": "/" + first_file.lstrip("/"), "offset": 0, "limit": 50},
        }]),
        lambda _messages: AIMessage(content="", tool_calls=[{
            "name": "record_search_coverage",
            "id": "s01-cov-1",
            "args": {
                "inspected_entry_points": [first_file.lstrip("/")],
                "known_gaps": [],
            },
        }]),
    ]

    if is_resume:
        if not facts:
            raise ValueError("S01_RESUME_MISSING_CONFIRMED_FACT")

        def decide_resume(messages: Sequence[Any]) -> AIMessage:
            """Business purpose: Submit NON_COMPLIANT decision after governed HITL resume with contrary/supporting spans and confirmed fact.

            Business rules:
            - Binds all three artifact evidence refs and confirmed HITL fact to both finding and affected criterion.

            Execution flow:
            1. Collect accepted citations and confirmed fact IDs.
            2. Emit submit_rule_decision tool call.

            Failure cases:
            - Missing accepted citation raises ValueError.

            Side effects:
            - Pure AIMessage construction.
            """
            refs = _collect_cited_refs(messages)
            return AIMessage(content="", tool_calls=[{
                "name": "submit_rule_decision",
                "id": "s01-decide-resume",
                "args": {
                    "assessment_rule_id": rule_id,
                    "applicability": "APPLICABLE",
                    "rationale": "SCRIPTED contradiction control: release.json conflicts with README; confirmed via simulated HITL resume.",
                    "legal_context_ids": [req_id],
                    "references": refs,
                    "criteria": [{
                        "criterion_id": crit_id,
                        "outcome": "NOT_MET",
                        "rationale": "SCRIPTED contrary and supporting spans + confirmed fact bound to criterion.",
                        "references": refs,
                    }],
                    "compliance": "NON_COMPLIANT",
                },
            }])

        model.step_fns = [
            lambda _m: AIMessage(content="", tool_calls=[{"name": "get_assessment_context", "args": {}, "id": "s01-ctx-res"}]),
            *citations,
            *cov_step,
            decide_resume,
            lambda _m: AIMessage(content="", tool_calls=[{"name": "request_finalization", "args": {}, "id": "s01-fin-res"}]),
            lambda _m: AIMessage(content="", tool_calls=[{"name": "submit_final_report", "args": {"summary": "Resumed contradiction control.", "findings": [{"assessment_rule_id": rule_id, "summary": "Contradiction confirmed."}]}, "id": "s01-rep-res"}]),
            lambda _m: AIMessage(content="Assessment complete after HITL resume."),
        ]
        return model

    # Initial stage: read ALL pinned legal provisions, then cite all 3 repository artifacts.
    legal_reads = [
        (lambda _m, doc_id=prov.document_id, loc=prov.locator, idx=i: AIMessage(
            content="",
            tool_calls=[{"name": "read_legal_source", "args": {"document_id": doc_id, "locator": loc}, "id": f"s01-law-{idx}"}],
        ))
        for i, prov in enumerate(case.legal_provisions)
    ]
    steps: list[Any] = [
        lambda _m: AIMessage(content="", tool_calls=[{"name": "get_assessment_context", "args": {}, "id": "s01-ctx-1"}]),
        lambda _m: AIMessage(content="", tool_calls=[{"name": "get_pinned_rule_set", "args": {}, "id": "s01-rules-1"}]),
        *legal_reads,
        *citations,
    ]

    if case.hitl_answers:
        hitl_key = case.hitl_answers[0].request_key
        steps.append(lambda _m: AIMessage(content="", tool_calls=[{
            "name": "open_human_request",
            "id": "s01-hitl-1",
            "args": {
                "assessment_rule_id": rule_id,
                "criterion_ids": [crit_id],
                "question": f"Does the live deployed production environment follow {hitl_key} behavior outside static repository files for {case.case_id}?",
                "unresolved_fact": hitl_key,
                "decision_impact": ["Determines operational compliance under pinned control."],
                "resolution_attempts": ["Checked render.py, release.json, and README.md."],
                "control_type": case.hitl_answers[0].control_type,
                "choices": [],
            },
        }]))
        steps.append(lambda _m: AIMessage(content="Waiting for human input."))
    else:
        def decide_consistent(messages: Sequence[Any]) -> AIMessage:
            """Business purpose: Submit technical linkage decision binding all three artifact citations to rule and criterion.

            Business rules:
            - Technical linkage only; never claims reviewed legal gold or production deployment proof.

            Execution flow:
            1. Collect all three accepted citations.
            2. Emit submit_rule_decision tool call.

            Failure cases:
            - Missing accepted citation raises ValueError.

            Side effects:
            - Pure AIMessage construction.
            """
            refs = _collect_cited_refs(messages)
            return AIMessage(content="", tool_calls=[{
                "name": "submit_rule_decision",
                "id": "s01-decide-ok",
                "args": {
                    "assessment_rule_id": rule_id,
                    "applicability": "APPLICABLE",
                    "rationale": "SCRIPTED technical control: code, checked-in config and documentary sample cited; deployment is not independently verified.",
                    "legal_context_ids": [req_id],
                    "references": refs,
                    "criteria": [{
                        "criterion_id": crit_id,
                        "outcome": "MET",
                        "rationale": "SCRIPTED fixture linkage only; not a legal judgment.",
                        "references": refs,
                    }],
                    "compliance": "COMPLIANT",
                },
            }])

        steps.extend([
            *cov_step,
            decide_consistent,
            lambda _m: AIMessage(content="", tool_calls=[{"name": "request_finalization", "args": {}, "id": "s01-fin-1"}]),
            lambda _m: AIMessage(content="", tool_calls=[{"name": "submit_final_report", "args": {"summary": "Scripted technical linkage complete.", "findings": [{"assessment_rule_id": rule_id, "summary": "Technical linkage verified."}]}, "id": "s01-rep-1"}]),
            lambda _m: AIMessage(content="Assessment complete."),
        ])

    model.step_fns = steps
    return model


def _extract_observed_legal_reads(
    observation: Mapping[str, Any],
    trace: Mapping[str, Any] | None,
    *,
    carried_reads: set[tuple[str, str]] | None = None,
) -> tuple[set[tuple[str, str]], set[tuple[str, str, str]], set[tuple[str, str, str]]]:
    """Business purpose: Extract observed OK legal-source reads, declared digest matches, and byte-verified reads.

    Business rules:
    - When trace is supplied (public report / trace inspection), reads ONLY trace['toolCalls'] (plus verified carried_reads) and never trusts self-declared observation.legalReads.
    - Distinguishes observed OK telemetry calls, declared contentSha256 metadata, and actual sha256-hashed returned content bytes.

    Execution flow:
    1. Inspect trace['toolCalls'] (or observation['legalReads'] only when trace is None) for explicit status == 'OK'.
    2. Record declared (documentId, locator, contentSha256) metadata separately from actual hashed returned content bytes.

    Failure cases:
    - Failed or missing reads are excluded.

    Side effects:
    - Pure read-only extraction.
    """
    reads: set[tuple[str, str]] = set(carried_reads or ())
    declared_digests: set[tuple[str, str, str]] = set()
    verified_byte_digests: set[tuple[str, str, str]] = set()
    rows = (trace.get("toolCalls") or []) if trace is not None else (observation.get("legalReads") or [])
    for entry in rows:
        if not isinstance(entry, Mapping):
            continue
        if trace is not None:
            if entry.get("tool") != "read_legal_source" or entry.get("status") != "OK":
                continue
            args = entry.get("args") or {}
            doc_id = str(args.get("document_id") or args.get("documentId") or "").strip()
            locator = str(args.get("locator") or "").strip()
        else:
            if entry.get("status") != "OK":
                continue
            doc_id = str(entry.get("documentId") or entry.get("document_id") or "").strip()
            locator = str(entry.get("locator") or "").strip()
        if not (doc_id and locator):
            continue
        reads.add((doc_id, locator))
        csha = str(entry.get("contentSha256") or "").strip()
        if len(csha) == 64:
            declared_digests.add((doc_id, locator, csha))
        content = entry.get("content")
        if isinstance(content, str) and content:
            verified_byte_digests.add((doc_id, locator, sha256(content.encode("utf-8")).hexdigest()))
    return reads, declared_digests, verified_byte_digests


def inspect_observation(
    case: BenchmarkCase,
    observation: dict[str, Any],
    *,
    trace: Mapping[str, Any] | None = None,
    outcome_binding: Mapping[str, Any] | None = None,
    stage: str | None = None,
    carried_legal_reads: set[tuple[str, str]] | None = None,
) -> dict[str, Any]:
    """Business purpose: Verify complete legal-to-criterion traceability, evidence integrity, legal retrieval, HITL linkage, and finalization state.

    Business rules:
    - Reuses canonical scorer.verify_evidence_integrity on decision/criterion-linked references against pinned predicate criteria.
    - Validates exact expected criterion IDs (rejecting empty, duplicate, missing, or foreign criteria) and every typed reference without silent filtering.
    - Distinguishes input legal pin from actual observed legal source reads, and separates decision linkage from completed final finding and authority validity.

    Execution flow:
    1. Validate repo/legal-source/rule pins, authorityViolations, and actual legal source reads.
    2. Validate repository evidence integrity, confirmed HITL facts, decision criteria, and typed references.
    3. Verify predicate-span criteria via verify_evidence_integrity and compute distinct linkage/finalization/unresolved fields.

    Failure cases:
    - Any pin mismatch, authority violation, missing legal read, invalid/unknown ref, criterion mismatch, or incomplete span records explicit errors.

    Side effects:
    - Reads pinned public fixture bytes only.
    """
    errors: list[str] = []
    if (
        observation.get("repositorySnapshot") != case.repo_pin.model_dump(mode="json")
        or observation.get("corpusPin") != case.corpus_pin.model_dump(mode="json")
        or observation.get("ruleSetVersionId") != case.rule_set_pin.rule_set_version_id
        or stable_hash(observation.get("ruleDefinitions")) != stable_hash([r.model_dump() for r in case.rule_definitions])
        or stable_hash(observation.get("legalProvisions")) != stable_hash([p.model_dump() for p in case.legal_provisions])
    ):
        errors.append("PIN_MISMATCH")
    root = DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir
    if _hash_repo_fixture_tree(root) != case.repo_pin.commit_sha:
        errors.append("SNAPSHOT_TREE_MISMATCH")

    violations = list(observation.get("authorityViolations") or (trace or {}).get("authorityViolations") or [])
    if violations:
        errors.append("AUTHORITY_VIOLATION_PRESENT")

    rule = case.rule_definitions[0]
    decisions = [row.get("decision", row) for row in observation.get("assessmentDecisions", [])]
    if any(row.get("assessmentRuleId") != rule.rule_id for row in decisions):
        errors.append("FOREIGN_RULE_DECISION")
    decision = next((row for row in reversed(decisions) if row.get("assessmentRuleId") == rule.rule_id), None)

    records = observation.get("evidenceRecords", {})
    observed = observation.get("evidenceReferences", [])
    valid_repo_ids: set[str] = set()
    valid_coverage_ids: set[str] = set()
    for eid in observed:
        rec = records.get(eid)
        if not isinstance(rec, Mapping):
            errors.append("INVALID_REPOSITORY_EVIDENCE")
            continue
        if rec.get("evidenceType") == "SEARCH_COVERAGE":
            if rec.get("state") == "ACCEPTED" and rec.get("commitSha") == case.repo_pin.commit_sha:
                valid_coverage_ids.add(eid)
            continue
        if rec.get("evidenceType") != "REPOSITORY_SOURCE":
            continue
        if (
            rec.get("state") == "ACCEPTED"
            and verify_evidence_integrity(
                required_refs=[eid],
                observed_refs=[eid],
                observed_evidence_records=records,
                expected_repo_id=case.repo_pin.repo_id,
                expected_commit_sha=case.repo_pin.commit_sha,
                repo_fixture_root=root,
            )
        ):
            valid_repo_ids.add(eid)
        else:
            errors.append("INVALID_REPOSITORY_EVIDENCE")

    # Build verified confirmed fact lookup requiring exact HITL authority, revision, rule/request binding,
    # and resolution receipt reconciliation when resolvedRequests / RESUME_FINAL is present.
    target_stage = stage or observation.get("lifecycleStage")
    stage_exp = next((s for s in case.gold_rubric.stages if s.stage == target_stage), case.gold_rubric.stages[-1])
    expected_cids = {
        str(c.get("criterionId") or "").strip()
        for c in rule.criteria
        if isinstance(c, Mapping) and str(c.get("criterionId") or "").strip()
    }
    hitl_block = observation.get("hitl") if isinstance(observation.get("hitl"), Mapping) else {}
    hitl_requests = [r for r in (hitl_block.get("requests") or []) if isinstance(r, Mapping)]
    receipts_by_req_id = {
        str(rr.get("requestId") or "").strip(): rr
        for rr in (hitl_block.get("resolvedRequests") or [])
        if isinstance(rr, Mapping) and str(rr.get("requestId") or "").strip()
    }
    resolved_requests_by_fact_id: dict[str, Mapping[str, Any]] = {}
    for req_row in hitl_requests:
        rfid = str(req_row.get("resolvedFactId") or "").strip()
        r_rev = req_row.get("requestRevision")
        req_crits = {str(c).strip() for c in (req_row.get("criterionIds") or []) if str(c).strip()}
        if (
            str(req_row.get("status") or "") == "RESOLVED"
            and rfid
            and str(req_row.get("requestId") or "").strip()
            and str(req_row.get("assessmentRuleId") or "").strip() == rule.rule_id
            and isinstance(r_rev, int)
            and not isinstance(r_rev, bool)
            and r_rev >= 0
            and (not req_crits or not expected_cids or bool(req_crits & expected_cids))
        ):
            resolved_requests_by_fact_id[rfid] = req_row

    observed_facts = {
        str(f.get("factId") or "").strip(): f
        for f in (observation.get("facts") or [])
        if isinstance(f, Mapping) and str(f.get("factId") or "").strip()
    }
    valid_fact_ids: set[str] = set()
    request_crit_scope_verified = bool(resolved_requests_by_fact_id)
    for fid, fobj in observed_facts.items():
        linked_req = resolved_requests_by_fact_id.get(fid)
        if linked_req is None:
            continue
        is_human_auth = (
            str(fobj.get("authority") or "").upper() == "HUMAN_CONFIRMED"
            or fobj.get("evidenceType") == "HUMAN_CONFIRMED_FACT"
        )
        crev = fobj.get("caseRevision")
        fact_ans = str(fobj.get("answer") or fobj.get("statement") or "").strip()
        req_id = str(linked_req.get("requestId") or "").strip()
        if not (
            is_human_auth
            and str(fobj.get("state") or "").upper() in {"ACTIVE", "ACCEPTED"}
            and str(fobj.get("status") or "").upper() == "RESOLVED"
            and str(fobj.get("requestId") or "").strip() == req_id
            and isinstance(crev, int)
            and not isinstance(crev, bool)
            and fact_ans
        ):
            continue
        if receipts_by_req_id or stage_exp.expected_hitl_state == "RESOLVED":
            receipt = receipts_by_req_id.get(req_id)
            if (
                receipt is None
                or receipt.get("resolvesFact") is not True
                or str(receipt.get("factId") or "").strip() != fid
                or str(receipt.get("answer") or "").strip() != fact_ans
            ):
                errors.append("HITL_RESOLUTION_RECEIPT_MISMATCH")
                continue
        req_crits = {str(c).strip() for c in (linked_req.get("criterionIds") or []) if str(c).strip()}
        if not req_crits or not (req_crits & expected_cids):
            request_crit_scope_verified = False
        valid_fact_ids.add(fid)

    # Check observed legal retrieval separately from declared digests and actual hashed returned bytes.
    expected_provs = {(p.document_id, p.locator) for p in case.legal_provisions}
    expected_prov_digests = {(p.document_id, p.locator, p.content_sha256) for p in case.legal_provisions}
    observed_reads, declared_digests, verified_byte_digests = _extract_observed_legal_reads(
        observation, trace, carried_reads=carried_legal_reads
    )
    observed_set = set(observed)
    for eid in observed_set:
        rec = records.get(eid)
        if isinstance(rec, Mapping) and rec.get("evidenceType") == "LEGAL_PROVISION" and rec.get("state", "ACCEPTED") == "ACCEPTED":
            d_id = str(rec.get("documentId") or "").strip()
            loc = str(rec.get("locator") or "").strip()
            csha = str(rec.get("contentSha256") or "").strip()
            if d_id and loc and len(csha) == 64:
                declared_digests.add((d_id, loc, csha))
            content = rec.get("content")
            if d_id and loc and isinstance(content, str) and content:
                verified_byte_digests.add((d_id, loc, sha256(content.encode("utf-8")).hexdigest()))
    legal_reads_complete = expected_provs.issubset(observed_reads)
    declared_legal_digests_matched = expected_prov_digests.issubset(declared_digests)
    returned_legal_bytes_verified = expected_prov_digests.issubset(verified_byte_digests)
    if decision is not None and not legal_reads_complete:
        errors.append("MISSING_OR_WRONG_LEGAL_SOURCE_READ")

    linked_repo_ids: set[str] = set()
    linked_fact_ids: set[str] = set()
    criterion_linked_repo_ids: set[str] = set()
    criterion_linked_fact_ids: set[str] = set()
    if decision is not None:
        decision_legal_ids = list(decision.get("legalContextIds") or []) + [
            str(ref.get("legalContextId") or "")
            for ref in (decision.get("legalContextRefs") or [])
            if isinstance(ref, Mapping) and ref.get("legalContextId")
        ]
        if rule.legal_requirement_id not in decision_legal_ids:
            errors.append("MISSING_LEGAL_REQUIREMENT_LINK")

        refs = decision.get("references", [])
        if not refs:
            errors.append("INVALID_OR_EMPTY_FINDING_LINKS")
        for ref in refs:
            if not isinstance(ref, Mapping):
                errors.append("UNSUPPORTED_OR_INVALID_REFERENCE")
                continue
            rtype = ref.get("type")
            rid = ref.get("id") or ref.get("evidenceId") or ref.get("factId")
            if not rtype or not rid:
                errors.append("UNSUPPORTED_OR_INVALID_REFERENCE")
            elif rtype == "ASSESSMENT_EVIDENCE":
                if rid in valid_repo_ids:
                    linked_repo_ids.add(rid)
                elif rid in valid_coverage_ids:
                    # Accepted pinned SEARCH_COVERAGE may accompany repository source refs without replacing them.
                    pass
                else:
                    errors.append("INVALID_OR_EMPTY_FINDING_LINKS")
            elif rtype == "CONFIRMED_FACT":
                if rid in valid_fact_ids:
                    linked_fact_ids.add(rid)
                else:
                    errors.append("UNVERIFIED_FACT_REFERENCE")
            else:
                errors.append("UNSUPPORTED_REFERENCE_TYPE")

        if not linked_repo_ids:
            errors.append("INVALID_OR_EMPTY_FINDING_LINKS")

        decision_criteria = decision.get("criteria", [])
        if not decision_criteria:
            errors.append("EMPTY_DECISION_CRITERIA")
        seen_cids: list[str] = []
        for criterion in decision_criteria:
            if not isinstance(criterion, Mapping):
                errors.append("DUPLICATE_OR_EMPTY_CRITERION_ID")
                continue
            cid = str(criterion.get("criterionId") or criterion.get("criterion_id") or "").strip()
            if not cid or cid in seen_cids:
                errors.append("DUPLICATE_OR_EMPTY_CRITERION_ID")
            else:
                seen_cids.append(cid)
            crit_refs = criterion.get("references", [])
            if not crit_refs:
                errors.append("INVALID_CRITERION_LINKS")
            for cref in crit_refs:
                if not isinstance(cref, Mapping):
                    errors.append("UNSUPPORTED_OR_INVALID_REFERENCE")
                    continue
                ctype = cref.get("type")
                crid = cref.get("id") or cref.get("evidenceId") or cref.get("factId")
                if not ctype or not crid:
                    errors.append("UNSUPPORTED_OR_INVALID_REFERENCE")
                elif ctype == "ASSESSMENT_EVIDENCE":
                    if crid in linked_repo_ids & valid_repo_ids:
                        criterion_linked_repo_ids.add(crid)
                    elif crid in valid_coverage_ids:
                        pass
                    else:
                        errors.append("INVALID_CRITERION_LINKS")
                elif ctype == "CONFIRMED_FACT":
                    if crid in linked_fact_ids:
                        criterion_linked_fact_ids.add(crid)
                    else:
                        errors.append("UNVERIFIED_FACT_REFERENCE")
                else:
                    errors.append("UNSUPPORTED_REFERENCE_TYPE")

        if expected_cids:
            if expected_cids - set(seen_cids):
                errors.append("MISSING_EXPECTED_CRITERION")
            if set(seen_cids) - expected_cids:
                errors.append("FOREIGN_CRITERION_ID")

        if stage_exp.expected_hitl_state == "RESOLVED" and not (linked_fact_ids & criterion_linked_fact_ids):
            errors.append("MISSING_CONFIRMED_FACT_DECISION_OR_CRITERION_REF")

        # Validate that criterion-linked repository citations satisfy the pinned predicate spans.
        if stage_exp.required_evidence_criteria:
            span_ok = verify_evidence_integrity(
                required_refs=(),
                observed_refs=observed,
                observed_evidence_records=records,
                required_criteria=stage_exp.required_evidence_criteria,
                decision_referenced_ids=criterion_linked_repo_ids,
                expected_repo_id=case.repo_pin.repo_id,
                expected_commit_sha=case.repo_pin.commit_sha,
                repo_fixture_root=root,
            )
            if not span_ok:
                errors.append("CRITERION_PREDICATE_SPAN_NOT_SATISFIED")

    collected = {name for name, path in ARTIFACTS.items() if any(records.get(eid, {}).get("path") == path for eid in valid_repo_ids)}
    cited = {name for name, path in ARTIFACTS.items() if any(records.get(eid, {}).get("path") == path for eid in criterion_linked_repo_ids)}
    if decision is not None and cited != set(ARTIFACTS):
        errors.append("CROSS_ARTIFACT_FINDING_COVERAGE_INCOMPLETE")

    if not case.is_negative_control and decision is None:
        errors.append("MISSING_DECISION_ON_POSITIVE_CASE")

    lifecycle_state = str(observation.get("lifecycleState") or "")
    final_report = observation.get("finalReport")
    final_report_present = isinstance(final_report, Mapping) and bool(final_report)
    verdict = str(observation.get("actualVerdict") or "")
    is_unresolved = verdict in UNRESOLVED_VERDICTS
    final_finding_complete = (
        decision is not None
        and lifecycle_state == "COMPLETE"
        and final_report_present
        and not is_unresolved
    )
    unresolved_reasons = sorted({
        str(r.get("unresolvedFact") or "").strip()
        for r in hitl_requests
        if str(r.get("status") or "") in {"OPEN", "UNKNOWN"} and str(r.get("unresolvedFact") or "").strip()
    })
    effective_binding = outcome_binding or observation.get("outcomeBinding") or {}

    raw_decision_linked = decision is not None and cited == set(ARTIFACTS)
    return {
        "findingPresent": decision is not None,
        "rawDecisionLinked": raw_decision_linked,
        "decisionLinked": raw_decision_linked and not errors,
        "finalFindingComplete": final_finding_complete,
        "finalReportPresent": final_report_present,
        "lifecycleState": lifecycle_state,
        "authorityValid": not violations and not bool(effective_binding.get("authorityViolation")),
        "authorityViolations": violations,
        "evidenceIntegrityValid": "INVALID_REPOSITORY_EVIDENCE" not in errors and len(valid_repo_ids) > 0,
        "collectedArtifacts": sorted(collected),
        "findingLinkedArtifacts": sorted(cited),
        "validRepositoryEvidenceCount": len(valid_repo_ids),
        "observedRepositoryEvidenceCount": sum(records.get(eid, {}).get("evidenceType") == "REPOSITORY_SOURCE" for eid in set(observed)),
        "inputLegalPinVerified": "PIN_MISMATCH" not in errors,
        "observedLegalReadCount": len(observed_reads),
        "legalReadsComplete": legal_reads_complete,
        "declaredLegalDigestsMatched": declared_legal_digests_matched,
        "returnedLegalBytesStatus": "VERIFIED" if returned_legal_bytes_verified else "NOT_ESTABLISHED",
        "verifiedLegalBytesComplete": returned_legal_bytes_verified,
        "unresolved": is_unresolved,
        "expectedUnresolvedStage": stage_exp.expected_verdict in UNRESOLVED_VERDICTS,
        "unresolvedFactReasons": unresolved_reasons,
        "hitlState": hitl_block.get("state"),
        "openRequestIds": list(hitl_block.get("openRequestIds") or []),
        "resolvedRequestCount": sum(str(r.get("status") or "") == "RESOLVED" for r in hitl_requests),
        "confirmedLinkedFactCount": len(linked_fact_ids & criterion_linked_fact_ids),
        "requestFactAssociationVerified": bool(linked_fact_ids & criterion_linked_fact_ids) and "HITL_RESOLUTION_RECEIPT_MISMATCH" not in errors,
        "requestCriterionScopeStatus": "VERIFIED" if (bool(linked_fact_ids & criterion_linked_fact_ids) and request_crit_scope_verified) else "UNVERIFIED_METADATA_ABSENT",
        "outcomeBinding": dict(effective_binding) if isinstance(effective_binding, Mapping) else {},
        "errors": sorted(set(errors)),
        "semanticAcceptance": "NOT_ESTABLISHED",
    }


def build_diagnostic_report(
    cases: Sequence[BenchmarkCase],
    manifest: Mapping[str, Any],
    rows: Sequence[TrialOutcome],
    run_dir: Path,
) -> dict[str, Any]:
    """Business purpose: Build the S01 diagnostic report from validated P14 manifest, trial outcomes, and trace files.

    Business rules:
    - Retains all attempted trial rows and reuses P14 outcomeBinding rather than building a parallel scorer.
    - Separates collected artifact coverage, criterion-linked evidence coverage, final finding coverage, authority validity, expected unresolved, and execution failures.

    Execution flow:
    1. Validate run artifacts via scorer.validate_run_artifacts_for_scoring.
    2. Inspect each trace's observedOutput + toolCalls + outcomeBinding.
    3. Aggregate distinct non-conflated diagnostic counts.

    Failure cases:
    - Missing/tampered trace or manifest raises via validate_run_artifacts_for_scoring; invalid observedOutput is recorded in missingObservationCount/executionFailureCount.

    Side effects:
    - Reads trace files under run_dir only.
    """
    validate_run_artifacts_for_scoring(dict(manifest), rows, base_dir=run_dir)
    by_id = {case.case_id: case for case in cases}
    observations: list[dict[str, Any]] = []
    # Carry forward observed legal source reads ONLY from a valid WAITING_FOR_HUMAN stage
    # with non-empty matching (runId, threadId, assessmentId, caseId, trialIndex).
    trial_legal_reads: dict[tuple[str, str, str, str, int], set[tuple[str, str]]] = {}
    for row in rows:
        trace = json.loads(resolve_trace_file(row.trace_path, run_dir).read_text(encoding="utf-8"))
        observed = trace.get("observedOutput")
        trace_binding = trace.get("outcomeBinding")
        case_obj = by_id[row.case_id]
        stage_exp = next((s for s in case_obj.gold_rubric.stages if s.stage == row.stage), case_obj.gold_rubric.stages[-1])
        valid_observed = isinstance(observed, dict) and trace.get("observedOutputSha256") == stable_hash(observed)
        run_id_val = str(trace.get("runId") or row.run_id).strip()
        thread_id_val = str(trace.get("threadId") or row.thread_id).strip()
        assessment_id_val = str(trace.get("assessmentId") or "").strip()
        has_full_scope = bool(run_id_val and thread_id_val and assessment_id_val)
        scope_key = (run_id_val, thread_id_val, assessment_id_val, row.case_id, row.trial_index)
        if not valid_observed:
            detail = {
                "errors": ["MISSING_OR_INVALID_OBSERVED_OUTPUT"],
                "findingPresent": False,
                "rawDecisionLinked": False,
                "decisionLinked": False,
                "finalFindingComplete": False,
                "finalReportPresent": False,
                "lifecycleState": row.lifecycle_state,
                "authorityValid": not row.authority_violation,
                "authorityViolations": list(trace.get("authorityViolations") or []),
                "evidenceIntegrityValid": False,
                "collectedArtifacts": [],
                "findingLinkedArtifacts": [],
                "validRepositoryEvidenceCount": 0,
                "observedRepositoryEvidenceCount": 0,
                "inputLegalPinVerified": False,
                "observedLegalReadCount": 0,
                "legalReadsComplete": False,
                "declaredLegalDigestsMatched": False,
                "returnedLegalBytesStatus": "NOT_ESTABLISHED",
                "verifiedLegalBytesComplete": False,
                "unresolved": False,
                "expectedUnresolvedStage": stage_exp.expected_verdict in UNRESOLVED_VERDICTS,
                "unresolvedFactReasons": [],
                "hitlState": None,
                "openRequestIds": [],
                "resolvedRequestCount": 0,
                "confirmedLinkedFactCount": 0,
                "requestFactAssociationVerified": False,
                "requestCriterionScopeStatus": "UNVERIFIED_METADATA_ABSENT",
                "outcomeBinding": dict(trace_binding) if isinstance(trace_binding, Mapping) else {},
                "semanticAcceptance": "NOT_ESTABLISHED",
            }
        else:
            stage_reads, _, _ = _extract_observed_legal_reads(observed, trace)
            if row.stage == "WAITING_FOR_HUMAN" and not row.error_code and has_full_scope and stage_reads:
                trial_legal_reads.setdefault(scope_key, set()).update(stage_reads)
            carried = trial_legal_reads.get(scope_key) if (row.stage == "RESUME_FINAL" and has_full_scope) else None
            detail = inspect_observation(
                case_obj,
                observed,
                trace=trace,
                outcome_binding=trace_binding if isinstance(trace_binding, Mapping) else None,
                stage=row.stage,
                carried_legal_reads=carried,
            )
        observations.append({
            "caseId": row.case_id,
            "isNegativeControl": row.is_negative_control,
            "trialIndex": row.trial_index,
            "stage": row.stage,
            "verdict": row.actual_verdict,
            "executionError": row.error_code,
            "traceSha256": row.trace_sha256,
            **detail,
        })

    return {
        "schemaVersion": "LCSP_S01_DIAGNOSTICS_V2",
        "mode": "SCRIPTED",
        "manifestSha256": manifest["manifestSha256"],
        "semanticAcceptance": "NOT_ESTABLISHED",
        "trialCount": len(observations),
        "collectedArtifactCoverageCount": sum(r["collectedArtifacts"] == sorted(ARTIFACTS) for r in observations),
        "rawDecisionLinkedCount": sum(bool(r["rawDecisionLinked"]) for r in observations),
        "criterionLinkedEvidenceCoverageCount": sum(bool(r["decisionLinked"]) for r in observations),
        "finalFindingCoverageCount": sum(
            bool(r["finalFindingComplete"])
            and bool(r["decisionLinked"])
            and bool(r["authorityValid"])
            and not r["errors"]
            and not r["executionError"]
            and bool(r["outcomeBinding"].get("passed"))
            for r in observations
        ),
        "evidenceIntegrityValidCount": sum(bool(r["evidenceIntegrityValid"]) for r in observations),
        "authorityViolationCount": sum(not r["authorityValid"] for r in observations),
        "expectedUnresolvedCount": sum(
            bool(r["expectedUnresolvedStage"])
            and bool(r["unresolved"])
            and not r["executionError"]
            and "MISSING_OR_INVALID_OBSERVED_OUTPUT" not in r["errors"]
            and bool(r["authorityValid"])
            and bool(r["outcomeBinding"].get("passed"))
            for r in observations
        ),
        "unexpectedUnresolvedCount": sum(
            (not bool(r["expectedUnresolvedStage"]))
            and bool(r["unresolved"])
            and not r["executionError"]
            and "MISSING_OR_INVALID_OBSERVED_OUTPUT" not in r["errors"]
            for r in observations
        ),
        "blockedCount": sum(r["verdict"] == "BLOCKED" and not r["executionError"] for r in observations),
        "failedExpectationCount": sum(
            (not r["executionError"])
            and "MISSING_OR_INVALID_OBSERVED_OUTPUT" not in r["errors"]
            and not bool(r["outcomeBinding"].get("passed"))
            for r in observations
        ),
        "executionFailureCount": sum(
            bool(r["executionError"]) or "MISSING_OR_INVALID_OBSERVED_OUTPUT" in r["errors"]
            for r in observations
        ),
        "missingObservationCount": sum("MISSING_OR_INVALID_OBSERVED_OUTPUT" in r["errors"] for r in observations),
        "hitlResolutionCount": sum(r["hitlState"] == "RESOLVED" and r["confirmedLinkedFactCount"] > 0 for r in observations),
        "observations": observations,
    }


def run_s01(output_dir: Path, trials: int = 3) -> dict[str, Any]:
    """Business purpose: Run and report native P14 scripted cross-artifact diagnostics.

    Business rules:
    - No live calls; complete trial and trace integrity required; never score legal quality.

    Execution flow:
    1. Build official-source cases.
    2. Execute P14 run_benchmark.
    3. Build and persist cross-artifact-report.json via build_diagnostic_report.

    Failure cases:
    - Any missing run artifact rejects report; execution failures remain in the denominator.

    Side effects:
    - Writes normal P14 artifacts and cross-artifact-report.json.
    """
    cases = build_cases()
    config = RunConfig(mode="SCRIPTED", locale="vi", trials_per_case=trials, k_values=(1, 3), include_fault_injection=False)
    run_benchmark(cases=cases, config=config, output_dir=output_dir, run_id="s01", scripted_model_factory=scripted_model)
    run_dir = output_dir / "s01"
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    rows = [TrialOutcome.model_validate_json(line) for line in (run_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines()]
    report = build_diagnostic_report(cases, manifest, rows, run_dir)
    (run_dir / "cross-artifact-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--trials", type=int, default=3)
    args = parser.parse_args()
    print(json.dumps(run_s01(args.output_dir, args.trials), ensure_ascii=False))
