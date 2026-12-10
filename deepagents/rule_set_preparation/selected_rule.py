"""Selected-item execution within the existing Rule Set Preparation boundary."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any

from anthropic_stream_usage import anthropic_async_client_scope, anthropic_first_output_timeout
from langchain.agents import create_agent
from langchain.agents.structured_output import ToolStrategy
from langgraph.errors import NodeCancelledError
from middleware.agent_run_budget import AgentRunBudgetMiddleware, _positive_env
from middleware.redaction import redact_string
from middleware.model_governance import MODEL_GOVERNANCE_MIDDLEWARE
from middleware.usage_metering import (
    AgentRoleMiddleware,
    AgentRunState,
    _safe_provider_error_code,
    activate_agent_run_state,
)
from model_policy import resolve_agent_model
from provider_credentials import llm_provider_timeout_seconds
from orchestration.graph_execution import agent_graph_config
from orchestration.agent_stream import publish_agent_stream_event
from orchestration.workflow_monitor import workflow_callbacks
from runtime_instruction_bundle import instruction_content_digest, runtime_instruction, runtime_instruction_snapshot
from rule_set_preparation.semantic_verifier import REVIEW_SCHEMA, review_payload, verified_checks
from tools.common.capabilities.platform.api_client import (
    SELECTED_RULE_OUTPUT_REJECTIONS, SELECTED_RULE_SCOPE_REVIEW_REQUIRED, WorkerCallbackError,
)
from tools.common.capabilities.platform.correlation import get_correlationId

logger = logging.getLogger(__name__)


_MIN_REPAIR_SECONDS = 30
_MAX_REPAIRS_CEILING = 3


def _max_repairs() -> int:
    """Business purpose: Bound the paid pre-settlement repair attempts for one selected rule.

    Business rules:
    - Default is one repair; zero disables it; the ceiling prevents an unbounded paid loop.
    Execution flow:
    1. Read LCSP_SELECTED_RULE_MAX_REPAIRS and clamp it to 0..3.
    Failure cases:
    - A non-integer value raises RuntimeError at configuration time.
    Side effects:
    - Pure read of the environment.
    """
    raw = (os.getenv("LCSP_SELECTED_RULE_MAX_REPAIRS") or "").strip()
    if not raw:
        return 1
    try:
        return max(0, min(int(raw), _MAX_REPAIRS_CEILING))
    except ValueError as error:
        raise RuntimeError("LCSP_SELECTED_RULE_MAX_REPAIRS must be an integer") from error


async def _invoke_selected_rule(agent: Any, payload: dict[str, Any], timeout: float | None = None) -> dict[str, Any]:
    """Business purpose: Bound the paid preparation of one selected rule by elapsed time.

    Business rules:
    - The configured provider timeout (or the time left of it for a repair pass) also bounds the entire selected graph, including retries and active streams.
    - Anthropic streams must begin model output within a configurable startup window; metadata and keepalives cannot consume the whole run deadline.
    - Use native async cancellation so a timed-out provider invocation is not left running in a detached worker.
    Execution flow:
    1. Start the selected graph with its existing concurrency configuration.
    2. Await its result within the deadline and close scoped provider connections before the loop exits.
    Failure cases:
    - Expiry raises TimeoutError to the existing failure settlement; provider and cancellation errors propagate.
    Side effects:
    - Executes the governed model graph and cancels its asynchronous work on expiry; persistence remains with the caller.
    """
    deadline = llm_provider_timeout_seconds() if timeout is None else timeout
    # Why: Propagate active workflow monitor callbacks so Admin /monitoring displays selected-rule author and verifier agent runs.
    # How: Attach workflow_callbacks() when present alongside max_concurrency without altering governance or retries.
    # Invariant: Outside an observed server run, workflow_callbacks() returns [] cleanly.
    observers = workflow_callbacks()
    run_config = agent_graph_config(
        {"max_concurrency": 1, **({"callbacks": observers} if observers else {})}
    )
    async with asyncio.timeout(deadline), anthropic_async_client_scope():
        if deadline is not None:
            with anthropic_first_output_timeout(min(deadline, _positive_env("LCSP_SELECTED_RULE_FIRST_OUTPUT_TIMEOUT_SECONDS", 60))):
                return await agent.ainvoke(payload, config=run_config)
        return await agent.ainvoke(payload, config=run_config)


def _structured_output(response: dict[str, Any]) -> dict[str, Any]:
    """Business purpose: Accept only a structured selected-rule draft from the model graph.

    Business rules:
    - A missing structured result is never fabricated into a success.
    Execution flow:
    1. Read the graph's structured response and require an object.
    Failure cases:
    - A missing or non-object result raises ValueError and settles only this item as FAILED.
    Side effects:
    - Pure; no persistence or external call.
    """
    output = response.get("structured_response")
    if not isinstance(output, dict):
        raise ValueError("SELECTED_RULE_STRUCTURED_RESULT_MISSING")
    return output


def _draft_preview_text(value: Any) -> str | None:
    """Business purpose: Preserve readable business text without preview clipping.

    Business rules:
    - Redact credentials and reject JSON-shaped or empty text.
    Execution flow:
    1. Check the text shape and redact credentials.
    Failure cases:
    - Invalid or absent text is omitted.
    Side effects:
    - Pure projection; no external access.
    """
    if not isinstance(value, str) or not value.strip() or value.lstrip().startswith(("{", "[")):
        return None
    return redact_string(value).strip()


def _draft_preview_items(
    rows: list[Any],
    *,
    rules: bool,
    citations: list[Any] | None = None,
    qualifiers_by_req_id: dict[str, list[str]] | None = None,
) -> list[dict[str, Any]]:
    """Business purpose: Preserve returned business fields and exact pinned source bindings.

    Business rules:
    - Preserve every readable row and condition or criterion.
    - For assessment rules, also project linked requirement qualifiers and investigation goals.
    - Match the complete sourceRef tuple against pinned citations; emit positions, not raw identifiers.
    Execution flow:
    1. Project titles, descriptions and conditions or criteria.
    2. For rules, collect deduplicated qualifiers from linked requirements and investigation goals.
    3. Resolve each row's own sourceRefs against the immutable input order.
    Failure cases:
    - Malformed rows are omitted; unmatched references never acquire inferred sources.
    Side effects:
    - Pure projection; validation and settlement are unchanged.
    """
    items = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        title = _draft_preview_text(row.get("concept" if rules else "title"))
        if not title:
            continue
        item: dict[str, Any] = {"title": title}
        description = _draft_preview_text(row.get("legalIntent" if rules else "proposition"))
        if description:
            item["description"] = description
        points = row.get("criteria" if rules else "applicabilityConditions")
        if isinstance(points, list):
            item["points"] = [
                text for point in points
                if (text := _draft_preview_text(
                    (point.get("statement") or point.get("investigationFocus"))
                    if rules and isinstance(point, dict) else point if not rules else None,
                ))
            ]
        if rules:
            raw_qualifiers: list[str] = []
            if isinstance(row.get("qualifiers"), list):
                raw_qualifiers.extend(
                    text for q in row["qualifiers"] if (text := _draft_preview_text(q))
                )
            if qualifiers_by_req_id and isinstance(row.get("legalRequirementIds"), list):
                for req_id in row["legalRequirementIds"]:
                    if isinstance(req_id, str):
                        raw_qualifiers.extend(qualifiers_by_req_id.get(req_id, []))
            if raw_qualifiers:
                item["qualifiers"] = list(dict.fromkeys(raw_qualifiers))
            raw_goals = row.get("investigationGoals")
            goals: list[str] = []
            if isinstance(raw_goals, list):
                goals.extend(text for goal in raw_goals if (text := _draft_preview_text(goal)))
            if not goals and isinstance(points, list):
                goals.extend(
                    text for point in points
                    if isinstance(point, dict) and (text := _draft_preview_text(point.get("investigationFocus")))
                )
            if goals:
                item["investigation_goals"] = list(dict.fromkeys(goals))
        if citations is not None:
            refs = row.get("sourceRefs")
            refs = refs if isinstance(refs, list) else []
            item["citation_indexes"] = [
                index for index, citation in enumerate(citations)
                if isinstance(citation, dict) and any(
                    isinstance(ref, dict) and all(
                        isinstance(ref.get(key), str) and ref[key] == citation.get(key)
                        for key in ("documentId", "locator", "contentSha256")
                    ) for ref in refs
                )
            ]
        items.append(item)
    return items


def _publish_selected_draft(
    output: dict[str, Any], attempt: int, citations: list[Any] | None = None,
) -> None:
    """Business purpose: Deliver the returned business draft without preview truncation.

    Business rules:
    - Only allowlisted business fields and citation positions leave the worker.
    - A returned draft remains unvalidated; split large collections into durable parts.
    Execution flow:
    1. Project redacted business fields and preserve original collection counts.
    2. Group rows into transport pages, retaining analysis on the first page.
    3. Publish every part with its ordinal and total for the same attempt.
    Failure cases:
    - Malformed fields are omitted without inventing content.
    Side effects:
    - Emits durable activity; canonical settlement remains under API authority.
    """
    requirements = output.get("legalRequirements")
    rules = output.get("assessmentRules")
    summary = _draft_preview_text(output.get("analysis"))
    qualifiers_by_req_id: dict[str, list[str]] = {}
    if isinstance(requirements, list):
        for req in requirements:
            if isinstance(req, dict) and isinstance(req.get("legalRequirementId"), str) and isinstance(req.get("qualifiers"), list):
                qualifiers_by_req_id[req["legalRequirementId"]] = [
                    text for q in req["qualifiers"] if (text := _draft_preview_text(q))
                ]
    req_items = _draft_preview_items(requirements, rules=False, citations=citations) if isinstance(requirements, list) else []
    rule_items = (
        _draft_preview_items(rules, rules=True, citations=citations, qualifiers_by_req_id=qualifiers_by_req_id)
        if isinstance(rules, list) else []
    )
    pages = []
    page: dict[str, Any] = {"requirements": [], "rules": []}
    page_bytes = 0
    for key, items in (("requirements", req_items), ("rules", rule_items)):
        for item in items:
            size = len(json.dumps(item, ensure_ascii=False).encode("utf-8"))
            if page_bytes and (page_bytes + size > 128_000 or sum(len(rows) for rows in page.values()) >= 8):
                pages.append(page)
                page = {"requirements": [], "rules": []}
                page_bytes = 0
            page[key].append(item)
            page_bytes += size
    pages.append(page)
    for index, preview in enumerate(pages):
        if index == 0 and summary:
            preview["summary"] = summary
        if isinstance(requirements, list):
            preview["requirement_count"] = len(requirements)
        if isinstance(rules, list):
            preview["assessment_rule_count"] = len(rules)
        if len(pages) > 1:
            preview["part_index"] = index
            preview["part_count"] = len(pages)
        publish_agent_stream_event("CUSTOM_PROGRESS", status="COMPLETED", data={
            "activity_kind": "SELECTED_RULE_DRAFT_RETURNED", "selected_attempt": attempt,
            "draft_preview": preview, "durability": "DURABLE",
        })


def _draft_rejection(api: Any, run_id: str, output: dict[str, Any], attempt: int) -> WorkerCallbackError | None:
    """Business purpose: Find out, before settlement, whether the API would reject a drafted result.

    Business rules:
    - Only a definitive structural rejection (400/422 with the known codes) makes the draft repairable.
    - An unavailable or inconclusive dry run never blocks settlement; the authoritative completion callback still decides.
    Execution flow:
    1. Ask the API to dry-run the shared settlement validation for this run.
    2. Return the rejection, or None when accepted or inconclusive.
    Failure cases:
    - Transport, 5xx, conflict and unknown errors are logged without values and treated as inconclusive.
    Side effects:
    - One read-only API call; no model work and no persistence.
    """
    try:
        api.validate_selected_rule_output(run_id, output)
    except WorkerCallbackError as error:
        if (error.status_code, error.error_code) == (422, SELECTED_RULE_SCOPE_REVIEW_REQUIRED):
            publish_agent_stream_event("CUSTOM_PROGRESS", status="FAILED", data={
                "activity_kind": "SELECTED_RULE_VALIDATION", "selected_attempt": attempt, "outcome": "REVIEW_REQUIRED", "durability": "DURABLE",
            })
            raise
        if (error.status_code, error.error_code) in SELECTED_RULE_OUTPUT_REJECTIONS:
            publish_agent_stream_event("CUSTOM_PROGRESS", status="FAILED", data={
                "activity_kind": "SELECTED_RULE_VALIDATION", "selected_attempt": attempt, "outcome": "REJECTED", "issue_code": error.issue_code, "durability": "DURABLE",
            })
            return error
        logger.warning("Selected rule draft validation inconclusive run_id=%s error_type=%s status_code=%s", run_id, type(error).__name__, error.status_code)
        publish_agent_stream_event("CUSTOM_PROGRESS", data={
            "activity_kind": "SELECTED_RULE_VALIDATION", "selected_attempt": attempt, "outcome": "UNAVAILABLE", "durability": "DURABLE",
        })
    else:
        publish_agent_stream_event("CUSTOM_PROGRESS", status="COMPLETED", data={
            "activity_kind": "SELECTED_RULE_VALIDATION", "selected_attempt": attempt, "outcome": "PASSED", "durability": "DURABLE",
        })
    return None


# Why: Preparation LLMs sometimes emit non-repository evidence hints (operational logs, legal dossiers,
# contracts/SLA, HR/training/ethics councils, financial/insurance/tax/compensation, physical facility
# inspections, external regulatory filings, or organizational SOPs) that cannot be verified in a code repo.
# How: Strip any requiredEvidence item matching these non-repository categories during normalization while
# preserving repo-verifiable items (source code, config, schema, prompt, model, test, CI/CD, IaC).
# Invariant: Never leaves requiredEvidence empty if all items matched (keeps original list as fallback).
_NON_REPO_EVIDENCE_HINT = re.compile(
    r"(?:"
    r"bằng\s+chứng\s+vận\s+hành|vận\s+hành\s+thực\s+tế|hướng\s+dẫn\s+vận\s+hành|runtime\s+operational\s+evidence|"
    r"hồ\s+sơ\s+pháp\s+lý|hồ\s+sơ\s+đăng\s+ký|chứng\s+nhận\s+hợp\s+quy|thử\s+nghiệm\s+có\s+kiểm\s+soát|conformity\s+certificate|regulatory\s+filing|"
    r"báo\s+cáo\s+.*bộ\s+|báo\s+cáo\s+cơ\s+quan|nộp\s+hồ\s+sơ|cổng\s+thông\s+tin\s+một\s+cửa|"
    r"hợp\s+đồng|thỏa\s+thuận\s+thương\s+mại|vendor\s+contract|\bsla\s+agreement\b|"
    r"đào\s+tạo\s+nhân\s+sự|hội\s+đồng\s+đạo\s+đức|hr\s+training|ethics\s+committee|"
    r"bảo\s+hiểm\s+trách\s+nhiệm|bồi\s+thường\s+thiệt\s+hại|ưu\s+đãi\s+thuế|quỹ\s+phát\s+triển|insurance\s+policy|tax\s+incentive|"
    r"quy\s+chế\s+nội\s+bộ|chính\s+sách\s+nội\s+bộ|external\s+organizational\s+policies|organizational\s+sop|"
    r"hạ\s+tầng\s+vật\s+lý|kiểm\s+định\s+hạ\s+tầng|biên\s+bản\s+kiểm\s+tra|physical\s+facility\s+inspection|"
    r"chữ\s+ký\s+số|chữ\s+ký\s+điện\s+tử|bảo\s+trì\s+định\s+kỳ|kiểm\s+thử\s+định\s+kỳ|diễn\s+tập\s+vận\s+hành|digital\s+signature|periodic\s+maintenance|"
    r"đấu\s+thầu|mua\s+sắm\s+công|bảo\s+hiểm\s+dân\s+sự|khuyến\s+khích\s+tự\s+nguyện|tác\s+phẩm\s+điện\s+ảnh|cổng\s+thông\s+tin\s+điện\s+tử\s+một\s+cửa|civil\s+liability|"
    r"giấy\s+chứng\s+nhận\s+đủ\s+điều\s+kiện|nhân\s+sự\s+bảo\s+vệ\s+dữ\s+liệu|hồ\s+sơ\s+đánh\s+giá\s+tác\s+động|khu\s+công\s+nghệ\s+số|dpia\s+dossier|business\s+license|"
    r"tài\s+liệu\s+kiến\s+trúc"
    r")",
    re.IGNORECASE,
)


_NON_REPO_TRAILING_CLAUSE = re.compile(
    r"(?:,|\s+(?:và|hoặc|and|or))\s+(?:"
    r"bằng\s+chứng\s+vận\s+hành|vận\s+hành\s+thực\s+tế|hồ\s+sơ\s+pháp\s+lý|"
    r"runtime\s+operational\s+evidence|external\s+organizational\s+policies"
    r")\.?$",
    re.IGNORECASE,
)


def _normalize_assessment_rule_hints(output: dict[str, Any]) -> None:
    """Business purpose: Strip abstract graph-query noise and non-repository evidence hints from generated AssessmentRules.

    Business rules:
    - Repository assessment uses direct code search (keywords, patterns, APIs, libraries), never fabricated abstract graph node types.
    - Purely operational/external-paperwork lines are stripped from requiredEvidence and investigationGoals when repository-verifiable items remain.
    - Trailing non-repository clauses (e.g. "và bằng chứng vận hành") are trimmed from investigationGoals so semantic review never rejects repo goals.
    - Deduplicate string hint arrays while preserving order.

    Execution flow:
    1. Iterate over output['assessmentRules'].
    2. Remove deprecated graph-query and supportingEvidence keys.
    3. Deduplicate hint arrays, trim trailing non-repo clauses from investigationGoals, and filter out purely non-repo requiredEvidence/investigationGoals.

    Failure cases:
    - Missing or non-list fields are left untouched without raising.

    Side effects:
    - Mutates the in-memory draft dict before validation and completion.
    """
    rules = output.get("assessmentRules")
    if not isinstance(rules, list):
        return
    for rule in rules:
        if not isinstance(rule, dict):
            continue
        for removed_key in (
            "graphQueries",
            "startingNodeTypes",
            "targetNodeTypes",
            "edgeStrategies",
            "supportingEvidence",
        ):
            rule.pop(removed_key, None)
        for list_key in (
            "keywords",
            "patterns",
            "investigationGoals",
            "commonApis",
            "commonLibraries",
            "requiredEvidence",
            "negativeEvidence",
        ):
            items = rule.get(list_key)
            if not isinstance(items, list):
                continue
            cleaned_items = [
                _NON_REPO_TRAILING_CLAUSE.sub("", item).strip() if list_key == "investigationGoals" else item.strip()
                for item in items
                if isinstance(item, str) and item.strip()
            ]
            deduped = list(dict.fromkeys(item for item in cleaned_items if item))
            if list_key in ("requiredEvidence", "investigationGoals"):
                filtered = [item for item in deduped if not _NON_REPO_EVIDENCE_HINT.search(item)]
                if filtered:
                    deduped = filtered
            rule[list_key] = deduped


def _drop_rules_without_investigation_goals(output: dict[str, Any]) -> None:
    """Business purpose: Normalize agent output immediately by dropping Assessment Rules with zero investigation goals.

    Business rules:
    - An AssessmentRule without at least one non-empty investigationGoal is not a valid AssessmentRule.
    - Any LegalRequirement left uncovered after dropping such rules transitions to NON_ASSESSABLE with a factual reason.
    Execution flow:
    1. Filter output['assessmentRules'] to rules carrying at least one non-empty investigationGoal.
    2. Collect remaining covered legalRequirementIds and mark uncovered requirements NON_ASSESSABLE.
    Failure cases:
    - Missing or malformed collections are left untouched for downstream schema validation.
    Side effects:
    - Mutates the in-memory draft dict before progress publication, semantic review, and API completion.
    """
    rules = output.get("assessmentRules")
    if not isinstance(rules, list):
        return
    kept_rules = [
        rule
        for rule in rules
        if isinstance(rule, dict)
        and isinstance(rule.get("investigationGoals"), list)
        and any(isinstance(goal, str) and goal.strip() for goal in rule["investigationGoals"])
    ]
    if len(kept_rules) == len(rules):
        return
    output["assessmentRules"] = kept_rules
    covered_req_ids = {
        req_id
        for rule in kept_rules
        if isinstance(rule.get("legalRequirementIds"), list)
        for req_id in rule["legalRequirementIds"]
        if isinstance(req_id, str)
    }
    requirements = output.get("legalRequirements")
    if not isinstance(requirements, list):
        return
    for requirement in requirements:
        if not isinstance(requirement, dict):
            continue
        req_id = requirement.get("legalRequirementId")
        coverage = requirement.get("coverage")
        if (
            isinstance(req_id, str)
            and req_id not in covered_req_ids
            and isinstance(coverage, dict)
            and coverage.get("state") != "NON_ASSESSABLE"
        ):
            requirement["coverage"] = {
                "state": "NON_ASSESSABLE",
                "nonAssessableReason": "NO_INVESTIGATION_GOALS: Assessment rule had no investigation goals.",
            }


def _reject_unresolved_scope(output: dict[str, Any]) -> None:
    """Business purpose: Stop repair of a draft that already declares legal ambiguity.

    Business rules:
    - An explicit review signal is terminal for this attempt, not evidence of eligibility.
    Execution flow:
    1. Inspect the structured coverage reason before any repair or settlement.
    Failure cases:
    - A declared review requirement raises the dedicated non-repairable error.
    Side effects:
    - Pure validation; no model or API call.
    """
    requirements = output.get("legalRequirements")
    if isinstance(requirements, list):
        for requirement in requirements:
            coverage = requirement.get("coverage") if isinstance(requirement, dict) else None
            reason = coverage.get("nonAssessableReason") if isinstance(coverage, dict) else None
            if isinstance(reason, str) and reason.strip().startswith("LEGAL_REVIEW_REQUIRED:"):
                raise WorkerCallbackError(
                    "Legal scope requires review", status_code=422,
                    error_code=SELECTED_RULE_SCOPE_REVIEW_REQUIRED,
                )


def _verify_selected_semantics(pinned_input: dict[str, Any], output: dict[str, Any], model: Any, deadline: float | None, attempt: int) -> None:
    """Business purpose: Verify legal assessability independently before selected-draft settlement.

    Business rules:
    - Never trust author-provided semanticValidation, even when PASSED.
    - Nonempty drafts receive a fresh governed review graph with a separate system prompt.
    - Semantic disagreement requires legal review; it is not a structural repair.
    Execution flow:
    1. Remove author attestation and check explicit ambiguity.
    2. Invoke an isolated metered reviewer within the shared deadline.
    3. Require complete coverage and pinned pair evidence before attaching the canonical verdict.
    Failure cases:
    - Mismatch or incomplete review raises SCOPE_REVIEW_REQUIRED; provider and timeout errors propagate.
    Side effects:
    - One governed review graph per nonempty draft and bounded progress events.
    """
    # Same governed role, but no author messages or verdict enter the reviewer graph.
    output.pop("semanticValidation", None)
    _reject_unresolved_scope(output)
    if output.get("legalRequirements") == [] and output.get("assessmentRules") == []:
        # The existing API rejects empty legal results; avoid spending on these drafts.
        return
    remaining: float | None = None
    if deadline is not None:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Selected semantic verification deadline expired")
    reviewer = create_agent(
        model=model, tools=[], system_prompt=runtime_instruction("preparation.semantic-review"),
        response_format=ToolStrategy(schema=REVIEW_SCHEMA, handle_errors=False),
        middleware=[AgentRoleMiddleware("rule-set-preparation"), AgentRunBudgetMiddleware(run_quotas={}), *MODEL_GOVERNANCE_MIDDLEWARE],
        checkpointer=False,
        # Why: Identify semantic verifier graph callbacks with the canonical preparation role name in WorkflowMonitor.
        name="lcsp-rule-set-preparation",
    )
    response = asyncio.run(_invoke_selected_rule(reviewer, {
        "messages": [{"role": "user", "content": json.dumps(review_payload(pinned_input, output), ensure_ascii=False)}],
    }, timeout=remaining))
    review = response.get("structured_response")
    checks = verified_checks(pinned_input, output, review) if isinstance(review, dict) else None
    if checks is None:
        # Why: Log compact diagnostic metadata (decision, coverage states, pair verdicts) without source text
        # so future LEGAL_RULE_SCOPE_REVIEW_REQUIRED failures can be traced immediately.
        review_decision = review.get("decision") if isinstance(review, dict) else type(review).__name__
        req_coverages = [
            row.get("coverage") for row in (review.get("requirements") or []) if isinstance(row, dict)
        ] if isinstance(review, dict) else []
        pair_verdicts = [
            chk.get("verdict") for chk in (review.get("checks") or []) if isinstance(chk, dict)
        ] if isinstance(review, dict) else []
        logger.warning(
            "Selected semantic verification rejected attempt=%s decision=%s req_coverages=%s pair_verdicts=%s",
            attempt,
            review_decision,
            req_coverages,
            pair_verdicts,
        )
        raise WorkerCallbackError("Independent semantic review required", status_code=422,
                                  error_code=SELECTED_RULE_SCOPE_REVIEW_REQUIRED)
    if checks:
        output["semanticValidation"] = {
            "status": "PASSED", "verifier": "DEEP_AGENT_SEMANTIC_VALIDATOR", "checks": checks,
        }
    publish_agent_stream_event("CUSTOM_PROGRESS", status="COMPLETED", data={
        "activity_kind": "SELECTED_RULE_SEMANTIC_VERIFICATION", "selected_attempt": attempt,
        "outcome": "PASSED", "durability": "DURABLE",
        "requirement_count": len(output["legalRequirements"]), "assessment_rule_count": len(output["assessmentRules"]),
    })


def _repair_messages(claim_input: dict[str, Any], draft: dict[str, Any], rejection: WorkerCallbackError) -> list[dict[str, str]]:
    """Business purpose: Ask the model to correct only the structural defects the API reported in its own draft.

    Business rules:
    - Feedback carries bounded field paths only; the draft and pinned input are the model's own earlier data, never new customer or legal facts.
    - A repair may remove an unsupported artifact but must not invent legal meaning, sources or applicability to satisfy the schema. Source-supported unconditional duties retain their explicit mode without adding conditions.
    Execution flow:
    1. Replay the pinned input and the rejected draft.
    2. Add the rejected field paths and the structural invariants.
    Failure cases:
    - None; the caller still validates through the completion callback.
    Side effects:
    - Pure; builds the conversation for one extra model call.
    """
    paths = ", ".join(rejection.issue_paths) or "output"
    # New API responses intentionally omit internal field paths. Use only the
    # allowlisted issue category to give the repair pass actionable feedback.
    category_guidance = {
        "SOURCE_REFERENCE_INVALID": "Check exact pinned source references and account for each citation as an operative source or typed context relation.",
        "REQUIREMENT_LINK_INVALID": "Check parent requirement and criterion bindings; do not link rules to non-assessable requirements.",
        "IDENTITY_INVALID": "Check unique identities and their selected rule prefix.",
        "APPLICABILITY_INVALID": "Check explicit applicability mode, conditions, logic and source support.",
        "OUTPUT_INVALID": "Check the complete structured output, operative propositions, criteria and coverage consistency.",
    }
    guidance = category_guidance.get(rejection.issue_code, "")
    rule_id = claim_input.get("ruleId", "<ruleId>")
    feedback = (
        f"The previous result was rejected by structural validation at: {paths}. {guidance} "
        "Return one corrected, complete result for the same selected rule. Change only what is needed to fix those fields and keep the legal analysis. "
        f"Invariants: every legalRequirementId, assessmentRuleId and relationId starts with \"{rule_id}:\"; every sourceRef is copied exactly from the supplied citations "
        "(documentId, locator, contentSha256) and operativeProposition sourceRefs are a subset of the requirement's sourceRefs; "
        "every sourceRef of a requirement is used by one of its operativePropositions or by a contextRelation (kind SCOPE for a lead-in or parent provision, toSourceRef set, toLegalRequirementId null) from that requirement, otherwise remove the citation; "
        "an AssessmentRule references only requirements returned in this result and never a NON_ASSESSABLE one; "
        "a COVERED_BY_ASSESSMENT_RULES requirement needs applicabilityConditions unless its explicit applicabilityMode is UNCONDITIONAL, which requires an empty condition list and source support. "
        "Preserve every sourced operative LegalRequirement. If it has no system-verifiable aspect, use NON_ASSESSABLE with a factual nonAssessableReason and no AssessmentRule for that requirement. "
        "If the legal scope or assessability cannot be resolved from the pinned source, declare LEGAL_REVIEW_REQUIRED rather than forcing a rule or claiming it is non-assessable. "
        "Never invent legal obligations, sources or evidence to satisfy validation."
    )
    return [
        {"role": "user", "content": json.dumps(claim_input, ensure_ascii=False)},
        {"role": "assistant", "content": json.dumps(draft, ensure_ascii=False)},
        {"role": "user", "content": feedback},
    ]


def run_selected_rule_preparation(api: Any, run_id: str, *, model: Any | None = None) -> dict[str, Any]:
    """Business purpose: Prepare one explicitly selected canonical rule and persist its independent result revision.

    Business rules:
    - Claim once before model work; use only the persisted selection input and a fresh context-pinned instruction snapshot.
    - Admin-selected preparation has no cumulative account call quota; existing role, model governance, usage metering and cancellation remain authoritative. The provider timeout bounds total graph time.
    - Independent semantic verification precedes settlement for nonempty drafts using the same governed role and shared deadline.
    - A rejected/ambiguous callback never causes another paid invocation or fabricated success; bounded structural repairs are verified anew.
    Execution flow:
    1. Claim the selected run; stop duplicate delivery before model construction.
    2. Load fresh instructions, record their exact text and construct the governed agent.
    3. Invoke the bounded structured-output graph using only this rule's pinned input.
    4. Independently verify the draft, dry-run API validation and allow bounded, reverified structural repair inside the remaining deadline.
    5. Persist the result or safe failure through the existing API client and publish progress.
    Failure cases:
    - Duplicate claims return ALREADY_CLAIMED; instruction, model, deadline and schema failures settle only this item as FAILED with safe diagnostics.
    - Known completion schema and result rejections settle the item as FAILED; uncertain completion is propagated without re-execution.
    - Cancellation records the item outcome and re-raises.
    Side effects:
    - Claims one canonical Preparation run, records instruction/result receipts, invokes the metered model, and emits existing Run Activity events and bounded failure diagnostics.
    """
    try:
        claim = api.claim_selected_rule_preparation(run_id)
    except WorkerCallbackError as error:
        if error.status_code == 409:
            return {"state": "ALREADY_CLAIMED"}
        raise

    if claim.get("refused"):
        return {"state": "FAILED", "resultId": claim["resultId"], "failureCode": claim["failureCode"]}

    started = time.monotonic()
    settling = False
    output = None
    attempt = 1
    checked_attempt = None
    try:
        # Use a single monotonic deadline only when an explicit timeout is configured.
        provider_timeout = llm_provider_timeout_seconds()
        raw_run_timeout = os.getenv("LCSP_SELECTED_RULE_RUN_TIMEOUT_SECONDS")
        if provider_timeout is None and not (raw_run_timeout and raw_run_timeout.strip()):
            deadline: float | None = None
        elif provider_timeout is None:
            deadline = started + _positive_env("LCSP_SELECTED_RULE_RUN_TIMEOUT_SECONDS", 900)
        else:
            deadline = started + min(provider_timeout, _positive_env("LCSP_SELECTED_RULE_RUN_TIMEOUT_SECONDS", 900))
        with runtime_instruction_snapshot() as bundle:
            content = bundle.instruction("preparation.selected")
            receipt = {
                "revision": f"preparation.selected@run:{run_id}",
                "content": content,
            }
            api.record_selected_rule_instructions(run_id, receipt)
            schema = json.loads(Path(__file__).with_name("selected-output.schema.json").read_text(encoding="utf-8"))
            # The wire contract retains semanticValidation for settlement, not for the author tool.
            schema["properties"].pop("semanticValidation", None)
            author_model = model if model is not None else resolve_agent_model("rule-set-preparation")
            agent = create_agent(
                model=author_model,
                tools=[], system_prompt=content,
                response_format=ToolStrategy(schema=schema, handle_errors=False),
                # Why: Admin-selected preparation is platform work, not a customer token allowance.
                # How: Keep quota-mode observation without a cumulative model-call ceiling.
                # Invariant: Provider bounds, server admission, metering and bounded repairs remain active.
                middleware=[AgentRoleMiddleware("rule-set-preparation"), AgentRunBudgetMiddleware(run_quotas={}), *MODEL_GOVERNANCE_MIDDLEWARE],
                checkpointer=False,
                # Why: Identify selected-rule author graph callbacks in WorkflowMonitor as RULE_PREPARATION_AGENT.
                name="lcsp-rule-set-preparation",
            )
            # Why: Instruction receipts record revision and content; the stream must not assume
            # an optional fingerprint was added by a particular API client implementation.
            # Record the effective bundle and separate reviewer fingerprint, not only author text.
            # Stream delivery is observational; the existing instruction receipt remains authoritative.
            publish_agent_stream_event("CUSTOM_PROGRESS", status="RUNNING", data={
                "activity_kind": "SELECTED_RULE_PREPARATION", "result_revision": claim["revision"],
                "selected_attempt": 1, "durability": "DURABLE",
                "runtime_instruction_bundle_id": bundle.bundle_id,
                "runtime_instruction_bundle_sha256": instruction_content_digest(bundle),
                "semantic_review_sha256": __import__("hashlib").sha256(bundle.instruction("preparation.semantic-review").encode("utf-8")).hexdigest(),
            })
            # Why: Bind authoritative server-issued preparationRunId context to the model execution thread (G-06, ADR-028).
            # Mechanism: Initialize AgentRunState with preparation_run_id and activate it around the agent invocation.
            # Invariants: Every initial and repair call requires verified preparationRunId before admission.
            run_state = AgentRunState(
                run_id=run_id,
                preparation_run_id=run_id,
                agent_role="rule-set-preparation",
                api_client=api if hasattr(api, "request_invocation_admission") else None,
            )
            with activate_agent_run_state(run_state):
                remaining: float | None = None
                if deadline is not None:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError("Selected rule execution deadline expired before inference")
                response = asyncio.run(_invoke_selected_rule(agent, {"messages": [{"role": "user", "content": json.dumps(claim["input"], ensure_ascii=False)}]}, timeout=remaining))
                output = _structured_output(response)
                _drop_rules_without_investigation_goals(output)
                _normalize_assessment_rule_hints(output)
                _publish_selected_draft(output, 1, claim["input"].get("citations", []))
                _verify_selected_semantics(claim["input"], output, author_model, deadline, attempt)
                for repair_index in range(_max_repairs()):
                    checked_attempt = attempt
                    rejection = _draft_rejection(api, run_id, output, attempt)
                    if rejection is None:
                        break
                    if deadline is not None:
                        remaining = deadline - time.monotonic()
                        if remaining < _MIN_REPAIR_SECONDS:
                            break
                    logger.info("Selected rule draft repair run_id=%s correlation_id=%s validation_paths=%s", run_id, get_correlationId(), ",".join(rejection.issue_paths))
                    attempt = repair_index + 2
                    publish_agent_stream_event("CUSTOM_PROGRESS", status="RUNNING", data={"activity_kind": "SELECTED_RULE_REPAIR", "result_revision": claim["revision"], "selected_attempt": attempt, "durability": "DURABLE"})
                    response = asyncio.run(_invoke_selected_rule(agent, {"messages": _repair_messages(claim["input"], output, rejection)}, timeout=remaining))
                    output = _structured_output(response)
                    _drop_rules_without_investigation_goals(output)
                    _publish_selected_draft(output, attempt, claim["input"].get("citations", []))
                    _verify_selected_semantics(claim["input"], output, author_model, deadline, attempt)
            settling = True
            api.complete_selected_rule_preparation(run_id, "SUCCEEDED", output, None)
            if checked_attempt != attempt:
                # Final settlement uses authoritative validation even when the repair limit is exhausted.
                publish_agent_stream_event("CUSTOM_PROGRESS", status="COMPLETED", data={
                    "activity_kind": "SELECTED_RULE_VALIDATION", "selected_attempt": attempt,
                    "outcome": "PASSED", "durability": "DURABLE",
                })
    except NodeCancelledError:
        if not settling:
            api.complete_selected_rule_preparation(run_id, "CANCELLED", None, None)
        raise
    except Exception as error:
        rejected_output = (
            isinstance(error, WorkerCallbackError)
            and (error.status_code, error.error_code) in SELECTED_RULE_OUTPUT_REJECTIONS
        )
        scope_review = (
            isinstance(error, WorkerCallbackError)
            and (error.status_code, error.error_code) == (422, SELECTED_RULE_SCOPE_REVIEW_REQUIRED)
        )
        if settling and not rejected_output and not scope_review:
            raise
        provider_code = _safe_provider_error_code(error)
        causes = []
        current = error.__cause__
        while current is not None and len(causes) < 4:
            causes.append(type(current).__name__)
            current = current.__cause__
        logger.error(
            "Selected rule preparation failed run_id=%s error_type=%s provider_error_code=%s correlation_id=%s cause_types=%s",
            run_id, type(error).__name__, provider_code, get_correlationId(), ",".join(causes),
        )
        if (scope_review or rejected_output) and (checked_attempt != attempt or settling):
            publish_agent_stream_event("CUSTOM_PROGRESS", status="FAILED", data={
                "activity_kind": "SELECTED_RULE_VALIDATION", "selected_attempt": attempt,
                "outcome": "REVIEW_REQUIRED" if scope_review else "REJECTED", "issue_code": error.issue_code if isinstance(error, WorkerCallbackError) else None, "durability": "DURABLE",
            })
        # Preserve authoritative rejection separately from model/infrastructure failure.
        failure_code = (SELECTED_RULE_SCOPE_REVIEW_REQUIRED if scope_review else
                        error.error_code if rejected_output else
                        "MODEL_TIMEOUT" if isinstance(error, TimeoutError) else "SELECTED_RULE_PREPARATION_FAILED")
        try:
            api.complete_selected_rule_preparation(run_id, "FAILED", output if scope_review else None, failure_code)
        except WorkerCallbackError as settlement_error:
            # Invalid structure may prevent retention of the unresolved draft; preserve the typed failure.
            # Never retry an uncertain write or ask the model to remove legal ambiguity.
            if not scope_review or (settlement_error.status_code, settlement_error.error_code) not in SELECTED_RULE_OUTPUT_REJECTIONS:
                raise
            api.complete_selected_rule_preparation(run_id, "FAILED", None, failure_code)
        publish_agent_stream_event("CUSTOM_PROGRESS", status="FAILED", data={"activity_kind": "SELECTED_RULE_PREPARATION_FAILED", "error_type": type(error).__name__, "provider_error_code": provider_code})
        return {"state": "FAILED", "resultId": claim["resultId"]}
    else:
        publish_agent_stream_event("CUSTOM_PROGRESS", status="SUCCEEDED", data={"activity_kind": "SELECTED_RULE_PREPARED", "selected_attempt": attempt, "result_revision": claim["revision"], "durability": "DURABLE"})
        return {"state": "SUCCEEDED", "resultId": claim["resultId"]}
