"""P1/P2 Fast-Path NOT_APPLICABLE Verifier and Parallel Rule-Group Evaluator.

Reduces end-to-end 194-rule assessment latency by:
1. (P1) Cross-verifying Phase-2 Gate EXCLUDE rules in parallel batches via a fast model (Sonnet)
   and escalating any doubtful exclusion back to deep audit (fail-safe).
2. (P2) Evaluating remaining INCLUDE/UNKNOWN rules in parallel shards over a shared Phase-1
   code AI inventory + business context, escalating only ambiguous or high-risk rules to Opus.
"""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any

from assessment_root.rule_selector import _parse_gate_json

BATCH_APPLICABILITY_OUTCOMES: dict[str, str] = {
    "APPLICABLE": "APPLICABLE",
    "NOT_APPLICABLE": "NOT_APPLICABLE",
    "NEEDS_DEEP_AUDIT": "NEEDS_DEEP_AUDIT",
}

BATCH_COMPLIANCE_OUTCOMES: dict[str, str] = {
    "COMPLIANT": "COMPLIANT",
    "NON_COMPLIANT": "NON_COMPLIANT",
    "INSUFFICIENT_EVIDENCE": "INSUFFICIENT_EVIDENCE",
}


@dataclass(frozen=True)
class ExcludedRuleVerification:
    """Result of cross-verifying one Phase-2 Gate EXCLUDE rule for NOT_APPLICABLE fast-path."""

    assessment_rule_id: str
    confirmed_not_applicable: bool
    rationale: str
    legal_context_ids: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize one P1 NOT_APPLICABLE verification record for checkpoints and API submission.

        Business rules:
        - Preserves exact assessmentRuleId and legalContextIds without mutating underlying rules.

        Execution flow:
        1. Project dataclass attributes to camelCase JSON fields.
        2. Return the serialized dictionary.

        Failure cases:
        - No failure path on valid dataclass instances.

        Side effects:
        - Pure read-only serialization.
        """
        return {
            "assessmentRuleId": self.assessment_rule_id,
            "confirmedNotApplicable": self.confirmed_not_applicable,
            "applicability": (
                BATCH_APPLICABILITY_OUTCOMES["NOT_APPLICABLE"]
                if self.confirmed_not_applicable
                else BATCH_APPLICABILITY_OUTCOMES["NEEDS_DEEP_AUDIT"]
            ),
            "rationale": self.rationale,
            "legalContextIds": list(self.legal_context_ids),
        }


@dataclass(frozen=True)
class ParallelRuleEvalItem:
    """Result of evaluating one rule inside a P2 parallel Sonnet shard."""

    assessment_rule_id: str
    applicability: str
    compliance: str | None
    rationale: str
    escalate_to_opus: bool
    missing_fact_topic: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize one P2 parallel rule evaluation outcome into a checkpointable dictionary.

        Business rules:
        - Retains escalation flag and optional missingFactTopic for downstream HITL consolidation.

        Execution flow:
        1. Map fields to camelCase keys.
        2. Return the dictionary.

        Failure cases:
        - No failure path on valid dataclass instances.

        Side effects:
        - Pure read-only serialization.
        """
        return {
            "assessmentRuleId": self.assessment_rule_id,
            "applicability": self.applicability,
            "compliance": self.compliance,
            "rationale": self.rationale,
            "escalateToOpus": self.escalate_to_opus,
            "missingFactTopic": self.missing_fact_topic,
        }


@dataclass(frozen=True)
class ParallelEvalSummary:
    """Aggregated output of P1 excluded-rule verification and P2 parallel shard evaluation."""

    confirmed_not_applicable: tuple[ExcludedRuleVerification, ...]
    escalated_from_exclude: tuple[str, ...]
    evaluated_items: tuple[ParallelRuleEvalItem, ...]
    escalated_to_opus: tuple[str, ...]
    failed_shards: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Export the complete P1/P2 parallel evaluation summary into a reusable JSON checkpoint.

        Business rules:
        - Reports exact counts of confirmed NOT_APPLICABLE, Sonnet-resolved rules, Opus escalations, and failed shards.

        Execution flow:
        1. Serialize P1 confirmations and P2 shard items.
        2. Compute aggregate counts and return JSON-serializable payload.

        Failure cases:
        - No failure path on valid dataclass instances.

        Side effects:
        - Pure read-only serialization.
        """
        return {
            "summary": {
                "confirmedNotApplicableCount": len(self.confirmed_not_applicable),
                "escalatedFromExcludeCount": len(self.escalated_from_exclude),
                "evaluatedItemCount": len(self.evaluated_items),
                "escalatedToOpusCount": len(self.escalated_to_opus),
                "failedShardCount": len(self.failed_shards),
            },
            "confirmedNotApplicable": [item.to_dict() for item in self.confirmed_not_applicable],
            "escalatedFromExclude": list(self.escalated_from_exclude),
            "evaluatedItems": [item.to_dict() for item in self.evaluated_items],
            "escalatedToOpus": list(self.escalated_to_opus),
            "failedShards": list(self.failed_shards),
        }


def build_sonnet_exclude_verifier(
    model_role: str = "default",
) -> Callable[[list[dict[str, Any]], str], dict[str, Any]]:
    """Business purpose: Build a Sonnet batch cross-verifier that audits Phase-2 Gate EXCLUDE candidates before NOT_APPLICABLE fast-path.

    Business rules:
    - Uses governed model_policy role (default -> claude-sonnet-4-6) so credentials and routing stay centralized.
    - Requires a concrete grounded rationale for every confirmed NOT_APPLICABLE; any doubt must return confirmed=false.

    Execution flow:
    1. Resolve the configured Sonnet chat model once.
    2. Format a batch of EXCLUDE rules with concept, guidance, and context_summary.
    3. Invoke the model and parse the JSON verification map.

    Failure cases:
    - Model errors propagate to verify_excluded_rules_batch, which fails safe by escalating the whole batch.

    Side effects:
    - Performs bounded LLM inference calls per batch; no database or API writes.
    """
    from model_policy import resolve_agent_model

    model = resolve_agent_model(model_role)

    def _verify_batch(rules: list[dict[str, Any]], context_summary: str) -> dict[str, Any]:
        """Business purpose: Cross-verify one batch of EXCLUDE rules against grounded context and AI inventory.

        Business rules:
        - Only returns confirmed=true when the context/code inventory explicitly contradicts rule applicability.
        - Never invents facts absent from context_summary.

        Execution flow:
        1. Build compact JSON descriptors for each rule in the batch.
        2. Invoke Sonnet with strict JSON-only output requirements.
        3. Parse and return the response dictionary via _parse_gate_json.

        Failure cases:
        - Malformed JSON returns {} so every rule in the batch is fail-safe escalated.

        Side effects:
        - One bounded LLM call; no persistence.
        """
        items = [
            {
                "id": str(r.get("assessmentRuleId") or ""),
                "concept": str(r.get("concept") or "")[:180],
                "guidance": str(r.get("applicabilityGuidance") or r.get("legalIntent") or "")[:240],
            }
            for r in rules
            if r.get("assessmentRuleId")
        ]
        prompt_text = (
            "You are a strict compliance verification reviewer auditing rules pre-flagged as NOT_APPLICABLE.\n"
            "For each rule, verify whether the provided business context & code AI inventory concretely rule it out.\n"
            "Rules:\n"
            "- Set confirmed=true ONLY when applicability is clearly contradicted by the context/code, with a concise Vietnamese rationale.\n"
            "- Do NOT exclude general AI harmful/misleading content rules solely because the AI generates text instead of images/audio/video.\n"
            "- If anything is uncertain or unverified, MUST set confirmed=false so it escalates to deep audit.\n"
            "- Reply ONLY with valid JSON mapping each rule id to {\"confirmed\": true|false, \"rationale\": \"...\"}.\n\n"
            f"Context:\n{context_summary}\n\n"
            f"Rules:\n{json.dumps(items, ensure_ascii=False)}"
        )
        response = model.invoke([{"role": "user", "content": prompt_text}])
        content = getattr(response, "content", "")
        if isinstance(content, list):
            content = "".join(
                str(block.get("text", "")) if isinstance(block, dict) else str(block)
                for block in content
            )
        return _parse_gate_json(str(content))

    return _verify_batch


def verify_excluded_rules_batch(
    *,
    excluded_rules: list[dict[str, Any]],
    context_summary: str,
    verifier: Callable[[list[dict[str, Any]], str], dict[str, Any]] | None = None,
    max_workers: int = 2,
    batch_size: int = 12,
) -> tuple[tuple[ExcludedRuleVerification, ...], tuple[str, ...], tuple[str, ...]]:
    """Business purpose: Cross-verify Phase-2 Gate EXCLUDE rules in parallel batches to safely fast-path NOT_APPLICABLE decisions.

    Business rules:
    - Never confirms NOT_APPLICABLE without both confirmed=True and a non-empty rationale.
    - Any unconfirmed, omitted, or errored rule is escalated back to deep audit (fail-safe invariant).

    Execution flow:
    1. Partition excluded_rules into bounded batches of batch_size.
    2. Run verifier across batches in parallel up to max_workers.
    3. Separate confirmed NOT_APPLICABLE records from escalated rule IDs and failed shard labels.

    Failure cases:
    - Any verifier exception marks the batch shard as failed and escalates all its rules safely.

    Side effects:
    - Invokes verifier callable; performs no database or API writes directly.
    """
    if not excluded_rules:
        return (), (), ()

    fn = verifier or build_sonnet_exclude_verifier()
    size = max(1, batch_size)
    batches = [
        (f"exclude-batch-{idx}", excluded_rules[start : start + size])
        for idx, start in enumerate(range(0, len(excluded_rules), size), start=1)
    ]

    def _run_batch(item: tuple[str, list[dict[str, Any]]]) -> tuple[str, dict[str, Any], bool]:
        """Business purpose: Execute one P1 exclusion-verification batch with fail-safe exception handling.

        Business rules:
        - Non-dict responses or raised exceptions mark the shard failed without dropping any rule.

        Execution flow:
        1. Call verifier on the batch rules and context_summary.
        2. Validate dict return type and report success/failure tuple.

        Failure cases:
        - Exceptions return ({}, True) so all rules in the batch escalate.

        Side effects:
        - Delegates to verifier callable only.
        """
        shard_name, batch_rules = item
        try:
            res = fn(batch_rules, context_summary)
            if not isinstance(res, dict):
                return shard_name, {}, True
            return shard_name, res, False
        except Exception:
            return shard_name, {}, True

    if max_workers > 1 and len(batches) > 1:
        with ThreadPoolExecutor(max_workers=min(max_workers, len(batches))) as executor:
            batch_results = list(executor.map(_run_batch, batches))
    else:
        batch_results = [_run_batch(b) for b in batches]

    merged: dict[str, Any] = {}
    failed_shards: list[str] = []
    for shard_name, mapping, failed in batch_results:
        if failed:
            failed_shards.append(shard_name)
        merged.update(mapping)

    confirmed: list[ExcludedRuleVerification] = []
    escalated: list[str] = []
    for rule in excluded_rules:
        rid = str(rule.get("assessmentRuleId") or "")
        if not rid:
            continue
        entry = merged.get(rid)
        ok = False
        rationale = ""
        if isinstance(entry, dict):
            ok = entry.get("confirmed") is True
            rationale = str(entry.get("rationale") or "").strip()
        # Fail-safe: require explicit boolean confirmation AND non-empty rationale.
        if ok and rationale:
            legal_ids = tuple(str(x) for x in (rule.get("legalRequirementIds") or []) if x)
            confirmed.append(
                ExcludedRuleVerification(
                    assessment_rule_id=rid,
                    confirmed_not_applicable=True,
                    rationale=rationale,
                    legal_context_ids=legal_ids,
                )
            )
        else:
            escalated.append(rid)

    return tuple(confirmed), tuple(escalated), tuple(failed_shards)


def build_sonnet_shard_evaluator(
    model_role: str = "default",
) -> Callable[[str, list[dict[str, Any]], str], dict[str, Any]]:
    """Business purpose: Build a parallel Sonnet evaluator for P2 candidate rule shards using shared Phase-1 context.

    Business rules:
    - Uses governed model_policy role (default -> claude-sonnet-4-6) for fast parallel rule evaluation.
    - Flags ambiguous, conflicting, or high-severity rules with escalate_to_opus=true for Opus adjudication.

    Execution flow:
    1. Resolve the configured Sonnet model once.
    2. Format each rule shard with concept, legalIntent, and applicabilityGuidance alongside context_summary.
    3. Parse and return structured per-rule evaluation JSON.

    Failure cases:
    - Model or transport errors propagate to run_parallel_rule_group_evaluation, which escalates the shard to Opus.

    Side effects:
    - Performs bounded LLM calls per shard; no database or API mutations.
    """
    from model_policy import resolve_agent_model

    model = resolve_agent_model(model_role)

    def _evaluate_shard(shard_name: str, rules: list[dict[str, Any]], context_summary: str) -> dict[str, Any]:
        """Business purpose: Evaluate one P2 rule shard against shared code AI inventory and business context.

        Business rules:
        - Returns applicability (APPLICABLE/NOT_APPLICABLE) and compliance (COMPLIANT/NON_COMPLIANT/INSUFFICIENT_EVIDENCE or null).
        - Marks escalate_to_opus=true whenever evidence is contradictory or requires deeper legal adjudication.

        Execution flow:
        1. Build compact JSON rule payloads for the shard.
        2. Invoke Sonnet with strict JSON schema instructions.
        3. Decode and return the structured mapping via _parse_gate_json.

        Failure cases:
        - Malformed JSON returns {} so every rule in the shard escalates safely to Opus.

        Side effects:
        - One bounded LLM call; no persistence.
        """
        items = [
            {
                "id": str(r.get("assessmentRuleId") or ""),
                "concept": str(r.get("concept") or "")[:180],
                "guidance": str(r.get("applicabilityGuidance") or r.get("legalIntent") or "")[:260],
            }
            for r in rules
            if r.get("assessmentRuleId")
        ]
        prompt_text = (
            "You are a legal compliance evaluator assessing a shard of rules using the shared repository AI inventory and business context.\n"
            "Scope & precision rules:\n"
            "- Names, work emails, IP addresses, session IDs, and chat logs linked to a user ARE basic personal data; ongoing consent, notice, and data-subject-rights obligation rules remain APPLICABLE even for a simple FAQ chatbot.\n"
            "- Check each rule's EXACT legal trigger before marking APPLICABLE. Mark NOT_APPLICABLE when the context explicitly states the trigger is absent:\n"
            "  * Sector/tier triggers: do NOT apply high-risk-AI-only, critical-infrastructure, finance/health/edu/state/HR, big-data, de-identification, data-processing-service-provider, AI-development-database, model-training/dataset-quality, social-network, or email/file-transfer-malware rules when those activities are NOT performed.\n"
            "  * Event triggers: do NOT apply rules triggered solely by an actual event occurrence (e.g., notifying after a refusal, reporting/remediating an actual serious incident, or fulfilling a specific regulatory order) when the period log explicitly confirms NO such event occurred. HOWEVER, keep STANDING readiness/capability obligations APPLICABLE even with zero events (e.g., having deletion-execution, block/remove, service-suspension, or timely rights-handling capabilities/workflows ready in the system).\n"
            "  * Channel triggers: private 1:1 session text chat does NOT trigger public-content publishing, published-personal-data, or multimedia/machine-readable marking (watermarking/timing/persistence) rules (only the basic AI-interaction-notice rule applies).\n"
            "- A publicly accessible website without an age gate does NOT waive general harmful/child-content-control duties merely because the current sample contains adults.\n"
            "- Evaluate compliance STRICTLY against each rule's own requirement (e.g., do NOT fail API-key secrecy merely because staff share an admin log account, and do NOT fail consent notice info merely because two purposes are bundled in one checkbox).\n"
            "For each rule, decide:\n"
            "- applicability: 'APPLICABLE' or 'NOT_APPLICABLE'\n"
            "- compliance: 'COMPLIANT', 'NON_COMPLIANT', or 'INSUFFICIENT_EVIDENCE' when APPLICABLE; null when NOT_APPLICABLE\n"
            "- rationale: concise Vietnamese explanation grounded in the provided context\n"
            "- escalate_to_opus: true if legal interpretation is ambiguous, high-risk, or needs deeper code/HITL adjudication; false if clear-cut\n"
            "- missing_fact_topic: short topic name if INSUFFICIENT_EVIDENCE needs a customer HITL question, else null\n"
            "Reply ONLY with valid JSON mapping each rule id to that object.\n\n"
            f"Shard: {shard_name}\n"
            f"Context:\n{context_summary}\n\n"
            f"Rules:\n{json.dumps(items, ensure_ascii=False)}"
        )
        response = model.invoke([{"role": "user", "content": prompt_text}])
        content = getattr(response, "content", "")
        if isinstance(content, list):
            content = "".join(
                str(block.get("text", "")) if isinstance(block, dict) else str(block)
                for block in content
            )
        return _parse_gate_json(str(content))

    return _evaluate_shard


def run_parallel_rule_group_evaluation(
    *,
    candidate_rules: list[dict[str, Any]],
    excluded_rules: list[dict[str, Any]],
    context_summary: str,
    exclude_verifier: Callable[[list[dict[str, Any]], str], dict[str, Any]] | None = None,
    shard_evaluator: Callable[[str, list[dict[str, Any]], str], dict[str, Any]] | None = None,
    max_workers: int = 2,
    max_rules_per_shard: int = 12,
) -> ParallelEvalSummary:
    """Business purpose: Orchestrate P1 fast-path NOT_APPLICABLE verification and P2 parallel Sonnet shard evaluation.

    Business rules:
    - Rules escalated out of P1 excluded verification are automatically appended to P2 candidate evaluation so zero rules are lost.
    - Shards are bounded to max_rules_per_shard to prevent output truncation and run concurrently up to max_workers.
    - Any missing/malformed shard item automatically sets escalate_to_opus=True (fail-safe invariant).

    Execution flow:
    1. Run P1 verify_excluded_rules_batch on excluded_rules.
    2. Merge any P1-escalated rules back into candidate_rules and shard by mainGroup/source prefix.
    3. Execute shard_evaluator in parallel across all shards and collect items + Opus escalation list.

    Failure cases:
    - Shard errors are captured in failed_shards and all rules in those shards are escalated to Opus.

    Side effects:
    - Invokes exclude_verifier and shard_evaluator callables; performs no direct DB writes.
    """
    confirmed_na, escalated_from_exclude, p1_failed = verify_excluded_rules_batch(
        excluded_rules=excluded_rules,
        context_summary=context_summary,
        verifier=exclude_verifier,
        max_workers=max_workers,
        batch_size=max_rules_per_shard,
    )

    # Re-inject any rule whose P1 exclusion was not confirmed so zero rules can slip through.
    excluded_by_id = {
        str(r.get("assessmentRuleId") or ""): r
        for r in excluded_rules
        if r.get("assessmentRuleId")
    }
    full_candidates = list(candidate_rules)
    seen_ids = {str(r.get("assessmentRuleId") or "") for r in full_candidates}
    for rid in escalated_from_exclude:
        if rid not in seen_ids and rid in excluded_by_id:
            full_candidates.append(excluded_by_id[rid])
            seen_ids.add(rid)

    # Group candidates by mainGroup when supplied; otherwise pool into one shared bucket
    # so chunking yields ~12-16 bounded shards instead of 146 single-rule LLM calls.
    grouped: dict[str, list[dict[str, Any]]] = {}
    for rule in full_candidates:
        rid = str(rule.get("assessmentRuleId") or "")
        if not rid:
            continue
        grp = str(rule.get("mainGroup") or "CATALOG")
        grouped.setdefault(grp, []).append(rule)

    shard_size = max(1, max_rules_per_shard)
    shards: list[tuple[str, list[dict[str, Any]]]] = []
    for grp_name, grp_rules in grouped.items():
        for idx, start in enumerate(range(0, len(grp_rules), shard_size), start=1):
            label = f"{grp_name}#{idx}" if len(grp_rules) > shard_size else grp_name
            shards.append((label, grp_rules[start : start + shard_size]))

    eval_fn = shard_evaluator or build_sonnet_shard_evaluator()

    def _run_shard(item: tuple[str, list[dict[str, Any]]]) -> tuple[str, dict[str, Any], bool]:
        """Business purpose: Evaluate one P2 shard safely and report shard-level failure without aborting siblings.

        Business rules:
        - Exceptions or non-dict outputs mark the shard failed so all its rules escalate to Opus.

        Execution flow:
        1. Invoke eval_fn for the shard.
        2. Validate dict return type and return (shard_name, result, failed).

        Failure cases:
        - Raised exceptions return (shard_name, {}, True).

        Side effects:
        - Delegates to eval_fn only.
        """
        shard_name, shard_rules = item
        try:
            res = eval_fn(shard_name, shard_rules, context_summary)
            if not isinstance(res, dict):
                return shard_name, {}, True
            return shard_name, res, False
        except Exception:
            return shard_name, {}, True

    if max_workers > 1 and len(shards) > 1:
        with ThreadPoolExecutor(max_workers=min(max_workers, len(shards))) as executor:
            shard_results = list(executor.map(_run_shard, shards))
    else:
        shard_results = [_run_shard(s) for s in shards]

    merged_eval: dict[str, Any] = {}
    failed_shards = list(p1_failed)
    for shard_name, mapping, failed in shard_results:
        if failed:
            failed_shards.append(shard_name)
        merged_eval.update(mapping)

    evaluated_items: list[ParallelRuleEvalItem] = []
    escalated_to_opus: list[str] = []
    for rule in full_candidates:
        rid = str(rule.get("assessmentRuleId") or "")
        if not rid:
            continue
        raw = merged_eval.get(rid)
        if not isinstance(raw, dict):
            evaluated_items.append(
                ParallelRuleEvalItem(
                    assessment_rule_id=rid,
                    applicability=BATCH_APPLICABILITY_OUTCOMES["NEEDS_DEEP_AUDIT"],
                    compliance=None,
                    rationale="Shard evaluation missing or failed; escalated to Opus.",
                    escalate_to_opus=True,
                )
            )
            escalated_to_opus.append(rid)
            continue

        app = str(raw.get("applicability") or "").strip().upper()
        if app not in (BATCH_APPLICABILITY_OUTCOMES["APPLICABLE"], BATCH_APPLICABILITY_OUTCOMES["NOT_APPLICABLE"]):
            app = BATCH_APPLICABILITY_OUTCOMES["NEEDS_DEEP_AUDIT"]
        comp_raw = raw.get("compliance")
        comp = str(comp_raw).strip().upper() if isinstance(comp_raw, str) and comp_raw.strip() else None
        if app == BATCH_APPLICABILITY_OUTCOMES["NOT_APPLICABLE"]:
            comp = None
        elif app == BATCH_APPLICABILITY_OUTCOMES["APPLICABLE"] and comp not in BATCH_COMPLIANCE_OUTCOMES:
            comp = BATCH_COMPLIANCE_OUTCOMES["INSUFFICIENT_EVIDENCE"]

        rationale = str(raw.get("rationale") or "").strip()
        escalate = bool(raw.get("escalate_to_opus")) or app == BATCH_APPLICABILITY_OUTCOMES["NEEDS_DEEP_AUDIT"] or not rationale
        missing_topic = str(raw.get("missing_fact_topic") or "").strip() or None

        evaluated_items.append(
            ParallelRuleEvalItem(
                assessment_rule_id=rid,
                applicability=app,
                compliance=comp,
                rationale=rationale or "Escalated for Opus adjudication.",
                escalate_to_opus=escalate,
                missing_fact_topic=missing_topic,
            )
        )
        if escalate:
            escalated_to_opus.append(rid)

    return ParallelEvalSummary(
        confirmed_not_applicable=confirmed_na,
        escalated_from_exclude=escalated_from_exclude,
        evaluated_items=tuple(evaluated_items),
        escalated_to_opus=tuple(escalated_to_opus),
        failed_shards=tuple(failed_shards),
    )


def save_parallel_eval_checkpoint(
    path: Path | str,
    summary: ParallelEvalSummary,
    *,
    metadata: dict[str, Any] | None = None,
) -> Path:
    """Business purpose: Persist P1/P2 parallel rule evaluation output as a reusable JSON checkpoint.

    Business rules:
    - Creates parent directories automatically and tags payload with schemaVersion LCSP_STAGE2_PARALLEL_EVAL_V1.

    Execution flow:
    1. Serialize ParallelEvalSummary with optional metadata.
    2. Write UTF-8 JSON to disk and return the resolved Path.

    Failure cases:
    - Filesystem permission/IO errors propagate to caller.

    Side effects:
    - Writes a JSON file at the specified path.
    """
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "schemaVersion": "LCSP_STAGE2_PARALLEL_EVAL_V1",
        "metadata": dict(metadata or {}),
        **summary.to_dict(),
    }
    target.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return target


def commit_confirmed_not_applicable_decisions(
    *,
    client: Any,
    run: Any,
    confirmed_items: tuple[ExcludedRuleVerification, ...] | list[ExcludedRuleVerification],
    rule_versions: dict[str, str],
    confirmed_fact_ids: list[str],
    search_coverage_evidence_ids: list[str] | None = None,
    applicability_basis_by_rule: dict[str, list[dict[str, Any]]] | None = None,
) -> tuple[list[str], list[tuple[str, str]]]:
    """Business purpose: Persist P1-confirmed NOT_APPLICABLE decisions through the governed runtime API.

    Business rules:
    - Never bypasses API validation: every decision is submitted via client.post_decision with current pins,
      caseRevision, legalContextRefs, grounded CONFIRMED_FACT references, and optional real SEARCH_COVERAGE evidence.
    - Requires at least one accepted CONFIRMED_FACT ID; otherwise skips fast-path submission fail-safe.
    - Any rule rejected by the API (for example missing SEARCH_COVERAGE or applicabilityBasis) is recorded in
      failed_rules and left for assessment-root deep review; this helper never fabricates provenance evidence.

    Execution flow:
    1. Validate confirmed_fact_ids and build deterministic reference payloads (facts + optional real SEARCH_COVERAGE IDs).
    2. For each P1-confirmed NOT_APPLICABLE rule, construct the canonical decision packet (including applicabilityBasis
       when provided by the caller) and submit via POST /decisions.
    3. Track accepted rule IDs and per-rule rejection reasons without aborting the batch.

    Failure cases:
    - Empty confirmed_fact_ids returns ([], []) without sending ungrounded decisions.
    - Individual API rejections append (assessmentRuleId, error_summary) to failed_rules safely.

    Side effects:
    - Calls client.post_decision for each confirmed rule, persisting accepted decisions via NestJS API validation.
    """
    if not confirmed_items or not confirmed_fact_ids:
        return [], []

    import hashlib

    accepted_ids: list[str] = []
    failed_rules: list[tuple[str, str]] = []
    # Match tools.py _reference() canonical wire shape for CONFIRMED_FACT and optional real SEARCH_COVERAGE evidence.
    refs: list[dict[str, Any]] = [
        {"type": "CONFIRMED_FACT", "factId": fid, "caseRevision": run.case_revision}
        for fid in confirmed_fact_ids[:8]
    ]
    for eid in (search_coverage_evidence_ids or [])[:4]:
        refs.append({"type": "ASSESSMENT_EVIDENCE", "evidenceId": eid})
    thread_id = getattr(run, "thread_id", "phase2-fast-path")

    for item in confirmed_items:
        rid = item.assessment_rule_id
        version = rule_versions.get(rid, "")
        if not version or not item.legal_context_ids:
            failed_rules.append((rid, "MISSING_RULE_VERSION_OR_LEGAL_CONTEXT"))
            continue
        basis = (applicability_basis_by_rule or {}).get(rid)
        decision_payload: dict[str, Any] = {
            "assessmentRuleId": rid,
            "assessmentRuleVersion": version,
            "scopeId": "ASSESSMENT",
            "ruleSetVersionId": run.pins["ruleSetVersionId"],
            "repositorySnapshotId": run.pins["repositorySnapshotId"],
            "repositoryCommit": run.pins["repositoryCommit"],
            "caseRevision": run.case_revision,
            "legalContextRefs": [{"legalContextId": cid} for cid in item.legal_context_ids],
            "applicability": "NOT_APPLICABLE",
            "rationale": item.rationale,
            "references": refs,
            "criteria": [],
            "compliance": None,
            **({"applicabilityBasis": basis} if basis else {}),
        }
        digest = hashlib.sha256(
            json.dumps(decision_payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
        ).hexdigest()[:24]
        try:
            body = {
                "expectedDecisionRevision": run.decision_revisions.get(rid, 0),
                "idempotencyKey": f"decision:{thread_id}:{digest}",
                "decision": decision_payload,
            }
            resp = client.post_decision(body)
            rev = resp.get("decisionRevision") if isinstance(resp, dict) else None
            if isinstance(rev, int):
                run.decision_revisions[rid] = rev
            accepted_ids.append(rid)
        except Exception as exc:
            failed_rules.append((rid, f"{type(exc).__name__}: {str(exc)[:120]}"))

    return accepted_ids, failed_rules
