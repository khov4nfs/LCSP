"""Semantic Rule Selection Pipeline (Task 06, P0-04, Req 6).

Performs Semantic Rule Relevance Analysis, AI Use Case & Legal Scope Mapping,
Evidence Verification, and Recommended Rule Selection using verified evidence and
pinned snapshot freshness (never unverified boolean flags or hardcoded freshness=True).
"""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import json
from pathlib import Path
from typing import Any

from assessment_root.evidence_policy import (
    DECISION_DISPOSITIONS,
    evaluate_evidence_sufficiency,
)


@dataclass(frozen=True)
class RuleSelectionCandidate:
    """Output of the 5-stage semantic rule selection pipeline for one AssessmentRule."""

    assessment_rule_id: str
    recommended: bool
    disposition: str
    matched_use_cases: tuple[str, ...]
    evidence_refs: tuple[str, ...]
    rationale: str

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize a semantic rule selection candidate into the API/audit camelCase contract.

        Business rules:
        - Preserves tuple order for matched use cases and verified evidence references without inventing missing fields.

        Execution flow:
        1. Map dataclass fields to camelCase keys and convert tuple collections to JSON lists.
        2. Return the serialized candidate dictionary.

        Failure cases:
        - Invalid non-dataclass field mutations fail natively rather than emitting partial candidates.

        Side effects:
        - Pure read-only serialization with no persistence or network calls.
        """
        return {
            "assessmentRuleId": self.assessment_rule_id,
            "recommended": self.recommended,
            "disposition": self.disposition,
            "matchedUseCases": list(self.matched_use_cases),
            "evidenceRefs": list(self.evidence_refs),
            "rationale": self.rationale,
        }


def select_semantic_rules(
    *,
    authorized_rules: list[dict[str, Any]],
    lexical_candidates: list[dict[str, Any]],
    observed_ai_use_cases: list[dict[str, Any]],
    accepted_evidence: list[dict[str, Any]],
    pinned_commit: str | None = None,
) -> list[RuleSelectionCandidate]:
    """Business purpose: Recommend relevant rules using semantic use-case/scope mapping and evidence verification.

    Business rules:
    - Never adds rules outside `authorized_rules` (preserves user-selected assessment scope).
    - Never trusts unverified boolean flags or hardcodes `is_fresh=True`.
    - Derives `is_fresh` from `pinned_commit` and `counterevidence_checked` from rule-bound `SEARCH_COVERAGE`.

    Execution flow:
    1. Index lexical candidate hints and ACCEPTED evidence items by identifier.
    2. For each authorized rule, compute semantic overlap with observed AI use cases and validate referenced evidence freshness and search coverage.
    3. Evaluate evidence sufficiency and emit `RuleSelectionCandidate` entries with recommendation disposition.

    Failure cases:
    - Rules without valid `assessmentRuleId` are skipped, and missing/stale evidence or missing semantic overlap marks `recommended=False`.

    Side effects:
    - Pure read-only selection over caller-supplied inventories with no API or database mutations.
    """
    lexical_by_rule = {
        str(c.get("assessmentRuleId") or ""): c
        for c in lexical_candidates
        if c.get("assessmentRuleId")
    }
    ev_by_id = {
        str(e.get("evidenceId") or e.get("id")): e
        for e in accepted_evidence
        if e.get("state") in (None, "ACCEPTED") and (e.get("evidenceId") or e.get("id"))
    }

    selections: list[RuleSelectionCandidate] = []
    for rule in authorized_rules:
        rule_id = str(rule.get("assessmentRuleId") or "")
        if not rule_id:
            continue
        lexical = lexical_by_rule.get(rule_id) or {}
        rule_text = f"{rule.get('concept', '')} {rule.get('applicabilityGuidance', '')}".lower()

        # Semantic use-case to legal-scope alignment (requiring at least 2 domain concepts or explicit domain mapping).
        matched_uc_list: list[str] = []
        for uc in observed_ai_use_cases:
            uc_text = f"{uc.get('capabilities', '')} {uc.get('description', '')} {uc.get('domain', '')}".lower()
            uc_terms = {t for t in uc_text.split() if len(t) > 3}
            overlap = [t for t in uc_terms if t in rule_text]
            if len(overlap) >= 2:
                matched_uc_list.append(str(uc.get("id") or uc.get("name") or ""))
        matched_uc = tuple(matched_uc_list)

        candidate_refs = [str(r) for r in (rule.get("evidenceRefs") or lexical.get("evidenceRefs") or [])]
        supporting_refs = tuple(r for r in candidate_refs if r in ev_by_id)
        has_positive_evidence = any(
            ev_by_id[r].get("type") != "SEARCH_COVERAGE"
            for r in supporting_refs
        )
        has_bound_coverage = any(
            ev_by_id[r].get("type") == "SEARCH_COVERAGE"
            for r in supporting_refs
        )
        is_fresh = bool(supporting_refs) and all(
            not (pinned_commit and ev_by_id[r].get("repositoryCommit") and ev_by_id[r].get("repositoryCommit") != pinned_commit)
            for r in supporting_refs
        )

        has_semantic_relevance = bool(matched_uc)
        sufficiency = evaluate_evidence_sufficiency(
            has_relevant_evidence=has_positive_evidence,
            provenance_verified=bool(supporting_refs) and is_fresh,
            authority_valid=has_semantic_relevance and has_positive_evidence,
            is_complete=has_semantic_relevance and has_positive_evidence,
            has_material_conflict=False,
            is_traceable=bool(supporting_refs),
            is_fresh=is_fresh,
            counterevidence_checked=has_bound_coverage,
            missing_material_info=[] if (has_semantic_relevance and has_positive_evidence) else ["rule_relevance_or_evidence"],
            can_investigate_further=not (has_semantic_relevance and has_positive_evidence and has_bound_coverage),
            rationale=(
                f"Rule {rule_id} semantically mapped to use cases {list(matched_uc)} with verified evidence and bound coverage."
                if (has_semantic_relevance and has_positive_evidence and has_bound_coverage)
                else f"Rule {rule_id} requires further semantic/evidence/counterevidence verification."
            ),
        )

        recommended = (
            has_semantic_relevance
            and has_positive_evidence
            and has_bound_coverage
            and sufficiency.disposition == DECISION_DISPOSITIONS["AUTO_ACCEPT"]
        )
        selections.append(
            RuleSelectionCandidate(
                assessment_rule_id=rule_id,
                recommended=recommended,
                disposition=sufficiency.disposition,
                matched_use_cases=matched_uc,
                evidence_refs=supporting_refs,
                rationale=sufficiency.rationale,
            )
        )
    return selections


GATE_DECISIONS: dict[str, str] = {
    "INCLUDE": "INCLUDE",
    "EXCLUDE": "EXCLUDE",
    "UNKNOWN": "UNKNOWN",
}


@dataclass(frozen=True)
class GroupGateResult:
    """Result of the fail-safe Group-Level Applicability Gate over authorized AssessmentRules."""

    kept_rules: tuple[dict[str, Any], ...]
    excluded_rules: tuple[dict[str, Any], ...]
    decisions: dict[str, str]
    groups_processed: int
    failed_groups: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        """Business purpose: Serialize Group-Level Applicability Gate output into a checkpointable dictionary.

        Business rules:
        - Records kept/excluded rule IDs, per-rule gate decisions, and summary counts without mutating source rules.

        Execution flow:
        1. Extract assessmentRuleId lists for kept and excluded rule partitions.
        2. Assemble summary metrics and return the JSON-serializable dictionary.

        Failure cases:
        - Missing assessmentRuleId entries are skipped safely during ID projection.

        Side effects:
        - Pure read-only serialization.
        """
        kept_ids = [str(r.get("assessmentRuleId") or "") for r in self.kept_rules if r.get("assessmentRuleId")]
        excluded_ids = [str(r.get("assessmentRuleId") or "") for r in self.excluded_rules if r.get("assessmentRuleId")]
        return {
            "keptRuleIds": kept_ids,
            "excludedRuleIds": excluded_ids,
            "decisions": dict(self.decisions),
            "groupsProcessed": self.groups_processed,
            "failedGroups": list(self.failed_groups),
            "summary": {
                "totalRules": len(self.kept_rules) + len(self.excluded_rules),
                "keptCount": len(self.kept_rules),
                "excludedCount": len(self.excluded_rules),
                "failedGroupCount": len(self.failed_groups),
            },
        }


def run_group_applicability_gate(
    *,
    authorized_rules: list[dict[str, Any]],
    context_summary: str,
    group_classifier: Callable[[str, list[dict[str, Any]], str], dict[str, str]],
    max_workers: int = 2,
    max_rules_per_batch: int = 15,
) -> GroupGateResult:
    """Business purpose: Partition authorized rules by mainGroup using a lightweight classifier to cut Tier-2 cost safely.

    Business rules:
    - Never drops rules outside explicit EXCLUDE decisions; INCLUDE, UNKNOWN, omitted IDs, and classifier errors are kept fail-safe.
    - Splits large mainGroups into sub-batches of at most max_rules_per_batch to prevent JSON truncation.
    - Preserves original authorized_rules ordering in kept_rules and excluded_rules.
    - Never adds rules outside authorized_rules.

    Execution flow:
    1. Group authorized_rules by mainGroup (defaulting to UNGROUPED) and chunk each group by max_rules_per_batch.
    2. Invoke group_classifier per sub-batch in parallel (or sequentially when max_workers <= 1).
    3. Map normalized decisions back to original rule order and partition into kept vs excluded tuples.

    Failure cases:
    - Any exception or malformed response from group_classifier marks that batch in failed_groups and keeps all its rules as UNKNOWN.

    Side effects:
    - Invokes caller-supplied group_classifier; no database or filesystem mutations.
    """
    grouped: dict[str, list[dict[str, Any]]] = {}
    for rule in authorized_rules:
        if not rule.get("assessmentRuleId"):
            continue
        grp = str(rule.get("mainGroup") or "UNGROUPED")
        grouped.setdefault(grp, []).append(rule)

    # Split large groups into bounded sub-batches so fast models never truncate JSON output.
    batch_size = max(1, max_rules_per_batch)
    batches: list[tuple[str, list[dict[str, Any]]]] = []
    for grp_name, grp_rules in grouped.items():
        if len(grp_rules) <= batch_size:
            batches.append((grp_name, grp_rules))
        else:
            for start in range(0, len(grp_rules), batch_size):
                batches.append((grp_name, grp_rules[start : start + batch_size]))

    def _run_one(item: tuple[str, list[dict[str, Any]]]) -> tuple[str, dict[str, str], bool]:
        """Business purpose: Classify one rule sub-batch safely and normalize structured gate decisions.

        Business rules:
        - Downgrades any structured EXCLUDE without a concrete reason string to UNKNOWN.
        - Converts unrecognized decision labels to UNKNOWN.

        Execution flow:
        1. Invoke group_classifier for the batch and validate a dict response.
        2. Normalize every rule decision and enforce non-empty exclusion justifications.

        Failure cases:
        - Non-dict responses or raised exceptions return an empty mapping with failed=True so all batch rules stay UNKNOWN.

        Side effects:
        - Delegates to caller-supplied group_classifier; no local persistence.
        """
        grp_name, grp_rules = item
        try:
            raw = group_classifier(grp_name, grp_rules, context_summary)
            if not isinstance(raw, dict):
                return grp_name, {}, True
            normalized: dict[str, str] = {}
            for k, v in raw.items():
                if isinstance(v, dict):
                    val = str(v.get("decision") or "").strip().upper()
                    reason = str(v.get("reason") or "").strip()
                    # Fail-safe: structured EXCLUDE without a concrete reason is downgraded to UNKNOWN.
                    if val == GATE_DECISIONS["EXCLUDE"] and not reason:
                        val = GATE_DECISIONS["UNKNOWN"]
                else:
                    val = str(v or "").strip().upper()
                normalized[str(k)] = val if val in GATE_DECISIONS else GATE_DECISIONS["UNKNOWN"]
            return grp_name, normalized, False
        except Exception:
            # Fail-safe invariant: transient model or parsing errors must never drop rules.
            return grp_name, {}, True

    decisions: dict[str, str] = {}
    failed_groups: list[str] = []
    if max_workers > 1 and len(batches) > 1:
        with ThreadPoolExecutor(max_workers=min(max_workers, len(batches))) as executor:
            results = list(executor.map(_run_one, batches))
    else:
        results = [_run_one(item) for item in batches]

    for grp_name, grp_decisions, failed in results:
        if failed and grp_name not in failed_groups:
            failed_groups.append(grp_name)
        decisions.update(grp_decisions)

    kept: list[dict[str, Any]] = []
    excluded: list[dict[str, Any]] = []
    final_decisions: dict[str, str] = {}
    for rule in authorized_rules:
        rid = str(rule.get("assessmentRuleId") or "")
        if not rid:
            continue
        dec = decisions.get(rid, GATE_DECISIONS["UNKNOWN"])
        final_decisions[rid] = dec
        if dec == GATE_DECISIONS["EXCLUDE"]:
            excluded.append(rule)
        else:
            kept.append(rule)

    return GroupGateResult(
        kept_rules=tuple(kept),
        excluded_rules=tuple(excluded),
        decisions=final_decisions,
        groups_processed=len(grouped),
        failed_groups=tuple(failed_groups),
    )


def save_stage2_gate_checkpoint(
    path: Path | str,
    result: GroupGateResult,
    *,
    metadata: dict[str, Any] | None = None,
) -> Path:
    """Business purpose: Persist Stage-2 Group-Level Gate output as a reusable JSON checkpoint.

    Business rules:
    - Creates parent directories automatically and writes deterministic UTF-8 JSON.

    Execution flow:
    1. Serialize GroupGateResult with optional run metadata (repositoryId, commitSha, scenarioVersion).
    2. Write JSON payload to target path and return the resolved Path.

    Failure cases:
    - Filesystem permission errors propagate to the caller rather than silently dropping checkpoints.

    Side effects:
    - Writes a JSON file at the caller-specified checkpoint path.
    """
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "schemaVersion": "LCSP_STAGE2_GATE_V1",
        "metadata": dict(metadata or {}),
        **result.to_dict(),
    }
    target.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return target


def load_stage2_gate_checkpoint(path: Path | str) -> dict[str, Any]:
    """Business purpose: Load a frozen Stage-2 Group-Level Gate JSON checkpoint for Tier-2 reuse.

    Business rules:
    - Validates schemaVersion before returning checkpoint data.

    Execution flow:
    1. Read and parse UTF-8 JSON from the checkpoint path.
    2. Verify schemaVersion equals LCSP_STAGE2_GATE_V1 and return the dictionary.

    Failure cases:
    - Missing file, invalid JSON, or mismatched schemaVersion raises ValueError/OSError.

    Side effects:
    - Read-only filesystem access.
    """
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(payload, dict) or payload.get("schemaVersion") != "LCSP_STAGE2_GATE_V1":
        raise ValueError("Invalid Stage-2 gate checkpoint schema")
    return payload


def build_phase2_context_summary(
    context: dict[str, Any],
    *,
    code_inventory: dict[str, Any] | None = None,
) -> str:
    """Business purpose: Assemble a concise, grounded context summary for the Phase-2 Group Applicability Gate.

    Business rules:
    - Uses only authoritative API context fields (system description, confirmed facts, repository metadata) and optional Phase-1 AI inventory.
    - Never fabricates missing business facts; bounds total length so fast gate models stay within context limits.

    Execution flow:
    1. Extract assessment identity, repository commit/prefix, and any customer-confirmed facts from API context.
    2. Append observed AI frameworks/providers from code_inventory when supplied.
    3. Join non-empty sections into a bounded UTF-8 summary string.

    Failure cases:
    - Missing optional context keys are omitted safely without raising KeyError.

    Side effects:
    - Pure read-only string assembly with no network or database access.
    """
    lines: list[str] = []
    # Include core assessment pins, customer business description, and repository scope so the gate
    # can accurately distinguish domain-specific vs out-of-scope legal rules.
    for label, key in (
        ("Assessment ID", "assessmentId"),
        ("System Name", "assessmentName"),
        ("System Name", "systemName"),
        ("Business Context / System Description", "assessmentDescription"),
        ("Repository Commit", "repositoryCommit"),
        ("Source Path Prefix", "sourcePathPrefix"),
    ):
        val = context.get(key)
        if val:
            lines.append(f"{label}: {str(val)[:2000]}")

    # Include any human-confirmed or intake facts already present in the API context.
    facts = context.get("facts") or context.get("humanFacts") or []
    if isinstance(facts, list) and facts:
        lines.append("Confirmed Facts:")
        for fact in facts[:30]:
            if isinstance(fact, dict):
                summary = fact.get("summary") or fact.get("value") or fact.get("statement") or ""
                if summary:
                    lines.append(f"- {str(summary)[:450]}")

    # Include Phase-1 repository AI inventory when available.
    if isinstance(code_inventory, dict) and code_inventory:
        lines.append(f"Code AI Inventory: {json.dumps(code_inventory, ensure_ascii=False)[:1500]}")

    return "\n".join(lines)[:6000] or "No additional business context provided; keep uncertain rules as UNKNOWN."


def _parse_gate_json(raw_text: str) -> dict[str, Any]:
    """Business purpose: Parse a JSON object from a lightweight classifier response tolerating markdown code fences.

    Business rules:
    - Returns an empty dict on malformed output so the caller's fail-safe policy keeps all batch rules as UNKNOWN.

    Execution flow:
    1. Strip markdown fences if present and isolate the outermost JSON object braces.
    2. Decode UTF-8 JSON and validate the top-level value is a dict.

    Failure cases:
    - Non-JSON or truncated responses return {} without raising.

    Side effects:
    - Pure in-memory string parsing.
    """
    text = (raw_text or "").strip()
    if text.startswith("```"):
        parts = text.split("```")
        if len(parts) >= 2:
            text = parts[1].lstrip()
            if text.startswith("json"):
                text = text[4:].lstrip()
    start = text.find("{")
    end = text.rfind("}")
    if start == -1 or end == -1 or end <= start:
        return {}
    try:
        parsed = json.loads(text[start : end + 1])
    except Exception:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def build_haiku_group_classifier(
    model_role: str = "response-transform",
) -> Callable[[str, list[dict[str, Any]], str], dict[str, Any]]:
    """Business purpose: Construct a fast, fail-safe LLM classifier for Phase-2 Group-Level Applicability Gate batches.

    Business rules:
    - Uses the configured lightweight role (default response-transform / Haiku) via model_policy so credentials and routing stay governed.
    - Requires a concrete justification string for every EXCLUDE decision; any ambiguity defaults to INCLUDE or UNKNOWN.

    Execution flow:
    1. Resolve the configured lightweight chat model once per gate invocation.
    2. For each rule sub-batch, format rule IDs, concepts, and applicability guidance into a compact JSON classification request.
    3. Invoke the model and parse the structured JSON response.

    Failure cases:
    - Model resolution or invocation errors propagate to run_group_applicability_gate, which fails safe by keeping the batch as UNKNOWN.

    Side effects:
    - Performs bounded LLM inference calls per rule sub-batch; no database or filesystem mutations.
    """
    from model_policy import resolve_agent_model

    model = resolve_agent_model(model_role)

    def _classify(group_name: str, rules: list[dict[str, Any]], context_summary: str) -> dict[str, Any]:
        """Business purpose: Invoke the lightweight model on one rule sub-batch and parse structured applicability decisions.

        Business rules:
        - Sends only bounded rule descriptors (id, concept, guidance) and caller-provided context.
        - Instructs the model to return UNKNOWN whenever applicability is uncertain.

        Execution flow:
        1. Format compact JSON rule items and construct the classification prompt.
        2. Invoke the resolved lightweight model and extract text content.
        3. Parse and return the JSON decision map via _parse_gate_json.

        Failure cases:
        - Model transport errors propagate to run_group_applicability_gate for fail-safe UNKNOWN fallback.
        - Malformed JSON returns an empty dict so every rule in the batch stays UNKNOWN.

        Side effects:
        - Performs one bounded LLM inference call per sub-batch; no database mutations.
        """
        # Build compact per-rule descriptors so a 15-rule sub-batch fits comfortably in one fast turn.
        rule_items = [
            {
                "id": str(r.get("assessmentRuleId") or ""),
                "concept": str(r.get("concept") or "")[:180],
                "guidance": str(r.get("applicabilityGuidance") or r.get("legalIntent") or "")[:240],
            }
            for r in rules
            if r.get("assessmentRuleId")
        ]
        user_msg = (
            "You are a strict, fail-safe legal applicability pre-triage filter for an AI compliance assessment.\n"
            "Classify each rule below as INCLUDE, EXCLUDE, or UNKNOWN based ONLY on the provided context.\n"
            "Rules:\n"
            "- Use EXCLUDE ONLY when the rule clearly belongs to an unrelated sector/capability contradicted by context, AND provide a concrete 'reason'.\n"
            "- If unsure or context is missing, MUST return UNKNOWN (never guess EXCLUDE).\n"
            "- Reply ONLY with valid JSON mapping each rule id to {\"decision\": \"INCLUDE\"|\"EXCLUDE\"|\"UNKNOWN\", \"reason\": \"short reason\"}.\n\n"
            f"Group: {group_name}\n"
            f"Context:\n{context_summary}\n\n"
            f"Rules:\n{json.dumps(rule_items, ensure_ascii=False)}"
        )
        response = model.invoke([{"role": "user", "content": user_msg}])
        content = getattr(response, "content", "")
        if isinstance(content, list):
            content = "".join(
                str(block.get("text", "")) if isinstance(block, dict) else str(block)
                for block in content
            )
        return _parse_gate_json(str(content))

    return _classify


def evaluate_rule_set_gate(
    *,
    rule_set: dict[str, Any],
    selected_rule_ids: set[str] | None,
    context_summary: str,
    group_classifier: Callable[[str, list[dict[str, Any]], str], dict[str, Any]] | None = None,
    max_workers: int = 6,
    max_rules_per_batch: int = 15,
) -> GroupGateResult:
    """Business purpose: Run the Phase-2 Group-Level Applicability Gate over an API-pinned Assessment rule set.

    Business rules:
    - Scopes strictly to selected_rule_ids when present; never expands beyond API-authorized rules.
    - Groups rules by mainGroup if available, otherwise by source prefix of assessmentRuleId, and chunks to max_rules_per_batch.
    - Preserves fail-safe semantics: excluded rules are tagged as hints only and never silently dropped from API coverage.

    Execution flow:
    1. Filter rule_set['assessmentRules'] to authorized rules and derive deterministic group keys.
    2. Resolve the default lightweight classifier when none is injected.
    3. Delegate parallel sub-batch classification to run_group_applicability_gate and return GroupGateResult.

    Failure cases:
    - Any classifier error for a batch leaves its rules in kept_rules as UNKNOWN and records the group in failed_groups.

    Side effects:
    - Invokes group_classifier (LLM calls in live mode); no API or database mutations.
    """
    raw_rules = rule_set.get("assessmentRules") or []
    authorized: list[dict[str, Any]] = []
    for rule in raw_rules:
        if not isinstance(rule, dict):
            continue
        rid = str(rule.get("assessmentRuleId") or "")
        if not rid:
            continue
        if selected_rule_ids is not None and rid not in selected_rule_ids:
            continue
        # Use mainGroup when supplied by the catalog; otherwise pool into one shared bucket
        # so chunking yields ~13 bounded batches instead of 194 single-rule LLM calls.
        grp = rule.get("mainGroup") or "CATALOG"
        authorized.append({**rule, "mainGroup": str(grp)})

    classifier = group_classifier or build_haiku_group_classifier()
    return run_group_applicability_gate(
        authorized_rules=authorized,
        context_summary=context_summary,
        group_classifier=classifier,
        max_workers=max_workers,
        max_rules_per_batch=max_rules_per_batch,
    )


# High-leverage legal scope buckets used to synthesize a single consolidated Intake HITL questionnaire
# when the Phase-2 Group Gate leaves many rules as UNKNOWN due to missing business context.
_INTAKE_SCOPE_BUCKETS: tuple[tuple[str, tuple[str, ...], str], ...] = (
    (
        "SECTOR_REGULATED",
        ("ngân hàng", "tín dụng", "tài chính", "bảo hiểm", "y tế", "khám chữa bệnh", "giáo dục", "nhà nước", "quốc phòng", "an ninh quốc gia", "tuyển dụng"),
        "Hệ thống có phục vụ lĩnh vực đặc thù (tài chính/tín dụng/bảo hiểm, y tế, giáo dục, tuyển dụng/nhân sự, quản lý nhà nước hoặc an ninh quốc gia) không?",
    ),
    (
        "PERSONAL_DATA_AND_LOGGING",
        ("dữ liệu cá nhân", "chủ thể dữ liệu", "đồng ý", "xem", "chỉnh sửa", "xóa", "rút lại", "nhật ký", "log", "email", "địa chỉ ip"),
        "Hệ thống có thu thập dữ liệu cá nhân cơ bản (họ tên, email công việc, IP, mã phiên, lịch sử chat/log) không? Có thực hiện xử lý dữ liệu lớn (big data), khử nhận dạng (de-identification), theo dõi hành vi xuyên phiên (tracking), hay cung cấp dịch vụ chuyên xử lý dữ liệu cá nhân cho bên thứ ba không?",
    ),
    (
        "CHILDREN_AND_VULNERABLE",
        ("trẻ em", "chưa thành niên", "người đại diện", "năng lực hành vi"),
        "Website/dịch vụ có mở công khai không có kiểm tra độ tuổi (age gate) không, và dữ liệu xử lý trong phạm vi đánh giá có bao gồm trẻ em/người chưa thành niên hoặc người cần người đại diện theo pháp luật không?",
    ),
    (
        "SENSITIVE_AND_BIOMETRIC_DATA",
        ("nhạy cảm", "sinh trắc", "khuôn mặt", "giọng nói", "sức khỏe", "vị trí", "gps", "hồ sơ hành vi", "lập hồ sơ"),
        "Hệ thống có thu thập hoặc xử lý dữ liệu cá nhân nhạy cảm (sinh trắc học, nhận diện khuôn mặt/giọng nói, sức khỏe, vị trí GPS, hồ sơ hành vi xuyên phiên) không?",
    ),
    (
        "AI_RISK_AND_AUTOMATION",
        ("rủi ro cao", "phân loại rủi ro", "tự động quyết định", "can thiệp", "huấn luyện", "fine-tune", "cơ sở dữ liệu phát triển ai"),
        "Hệ thống đã được phân loại mức rủi ro AI (thấp/trung bình/cao) chưa, có tự động ra quyết định/thực thi hành động thay người dùng hay tự huấn luyện/fine-tune mô hình bằng dữ liệu khách không?",
    ),
    (
        "DATA_TRANSFER_AND_COMMERCIALIZATION",
        ("chuyển dữ liệu ra nước ngoài", "xuyên biên giới", "mua bán dữ liệu", "sàn dữ liệu", "quảng cáo", "mạng xã hội", "thu phí"),
        "Dữ liệu người dùng có được chuyển/xử lý ngoài Việt Nam (qua cloud/LLM provider quốc tế), dùng cho quảng cáo cá nhân hóa, mạng xã hội hay chuyển giao/mua bán dữ liệu có thu phí không?",
    ),
    (
        "MEDIA_AND_PUBLIC_DISTRIBUTION",
        ("âm thanh", "hình ảnh", "video", "deepfake", "watermark", "gắn nhãn máy đọc", "xuất bản công khai", "tái hiện người thật"),
        "Hệ thống có tạo/phân phối nội dung đa phương tiện (ảnh, âm thanh, video, giọng nói) hoặc xuất bản công khai nội dung do AI tạo ra không, hay chỉ hiển thị văn bản trong phiên riêng?",
    ),
    (
        "INCIDENT_AND_REQUEST_HISTORY",
        ("sự cố", "từ chối sửa", "không thể xóa", "yêu cầu quyền dữ liệu", "cơ quan có thẩm quyền", "khiếu nại"),
        "Trong kỳ đánh giá đã phát sinh sự cố AI nghiêm trọng, yêu cầu quyền dữ liệu hợp lệ (xem/sửa/xóa/rút đồng ý), trường hợp từ chối sửa/xóa, hoặc yêu cầu của cơ quan có thẩm quyền chưa?",
    ),
)


def build_intake_scope_questions(
    gate_result: GroupGateResult,
    *,
    max_questions: int = 8,
) -> list[dict[str, Any]]:
    """Business purpose: Synthesize a compact set of consolidated Intake HITL scope questions from UNKNOWN gate rules.

    Business rules:
    - Inspects only rules classified as UNKNOWN by the Phase-2 Group-Level Gate.
    - Emits at most max_questions questions ordered by the number of UNKNOWN rules each bucket can disambiguate.
    - Never asks for a legal verdict; asks strictly factual business-scope questions.

    Execution flow:
    1. Filter gate_result.kept_rules to those with decision == UNKNOWN.
    2. Count keyword matches per canonical scope bucket across rule concept and applicabilityGuidance.
    3. Return the top max_questions buckets with matchedRuleCount and customer-safe Vietnamese question text.

    Failure cases:
    - When no UNKNOWN rules match any bucket, returns an empty list without raising.

    Side effects:
    - Pure read-only computation with no API, database, or LLM calls.
    """
    unknown_rules = [
        rule
        for rule in gate_result.kept_rules
        if gate_result.decisions.get(str(rule.get("assessmentRuleId") or "")) == GATE_DECISIONS["UNKNOWN"]
    ]
    if not unknown_rules:
        return []

    scored: list[tuple[int, str, str]] = []
    for bucket_id, keywords, question_vi in _INTAKE_SCOPE_BUCKETS:
        matched = 0
        for rule in unknown_rules:
            haystack = (
                f"{rule.get('concept', '')} {rule.get('applicabilityGuidance', '')} {rule.get('legalIntent', '')}"
            ).lower()
            if any(kw in haystack for kw in keywords):
                matched += 1
        if matched > 0:
            scored.append((matched, bucket_id, question_vi))

    scored.sort(key=lambda item: (-item[0], item[1]))
    return [
        {
            "bucketId": bucket_id,
            "matchedUnknownRuleCount": count,
            "question": question_vi,
        }
        for count, bucket_id, question_vi in scored[: max(1, max_questions)]
    ]
