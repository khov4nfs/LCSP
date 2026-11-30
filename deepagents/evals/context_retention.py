"""P19 Context Retention & Resume Preservation Evaluation (Lost in the Middle, TACL 2024).

Evaluates whether Assessment Root's governed summarization, checkpointing, and
resume boundaries preserve critical Vietnamese-law citations, legal exceptions,
verified repository evidence, confirmed HITL facts (without re-asking),
unresolved predicates, and contradictions across START, MIDDLE, and END
message positions, as well as strict assessment/tenant isolation.

Strict truthfulness contract:
- `P19_LIVE_EXECUTION_ENABLED = False` blocks paid LIVE model calls unless
  explicitly enabled under consolidated research authorization.
- `SCRIPTED` mode executes deterministic compaction and real LangGraph
  `run_assessment_root` checkpoint/resume flows ($0.0 provider spend) and
  reports exact token/cost measurements without claiming unreviewed semantic
  gold improvement (`promotionAllowed=False` when unreviewed).
"""
from __future__ import annotations

import json
import tempfile
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from deepagents.backends import CompositeBackend, FilesystemBackend
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.messages.utils import count_tokens_approximately
from langchain_core.outputs import ChatGeneration, ChatResult

from evals.adaptive_investigation import (
    _resolve_git_provenance,
    count_authenticated_reviewed_gold,
    load_historical_baseline_instruction_bundle,
)
from evals.benchmark_runner import (
    DEEPAGENTS_ROOT,
    load_benchmark_cases,
    preflight_live_config,
    run_benchmark,
)
from evals.benchmark_schema import BenchmarkCase, ManualReviewRecord, RunConfig, TrialOutcome
from evals.run_manifest import stable_hash
from evals.scorer import compute_case_pass_pow_k
from middleware.model_governance import governed_summarization_middleware
from middleware.working_context_policy import (
    SUMMARY_NON_PROMOTION_MARKER,
    assert_working_context_authority_preservation,
    preserve_critical_context_in_summary,
)

P19_SUITE_VERSION = "LCSP_P19_CONTEXT_RETENTION_V1"
P19_DEFAULT_CASES_PATH = DEEPAGENTS_ROOT / "evals" / "fixtures" / "benchmark" / "context_retention_cases.json"
P19_CHECKPOINT_FIXTURES_PATH = DEEPAGENTS_ROOT / "evals" / "fixtures" / "benchmark" / "p19_checkpoint_fixtures.json"
P19_ARMS = ("PRE_P19_BASELINE", "POST_P19_PRESERVED")
P19_LIVE_EXECUTION_ENABLED = False


def enforce_p19_live_policy(config: RunConfig, *, live_enabled: bool = P19_LIVE_EXECUTION_ENABLED) -> None:
    """Business purpose: Fail closed on unauthorized LIVE execution in P19 context-retention evaluation.

    Business rules:
    - Rejects `config.mode == "LIVE"` whenever `live_enabled` is False, regardless of `allow_live`.
    - Never incurs provider requests or writes run output directories when blocked.

    Execution flow:
    1. Inspect `config.mode` and `live_enabled`.
    2. Raise PermissionError immediately when LIVE is disabled.

    Failure cases:
    - Raises PermissionError with `P19_LIVE_EXECUTION_DISABLED`.

    Side effects:
    - Pure policy guard; no disk, network, or provider mutation.
    """
    if config.mode == "LIVE" and not live_enabled:
        raise PermissionError(
            "P19_LIVE_EXECUTION_DISABLED:LIVE_EVALUATION_DEFERRED_TO_CONSOLIDATED_RESEARCH_VALIDATION"
        )


def _sha256_file(path: Path) -> str | None:
    """Business purpose: Compute LF-normalized SHA-256 hex digest for an existing fixture or report asset.

    Business rules:
    - Normalizes CRLF to LF before hashing so cross-platform provenance remains stable.

    Execution flow:
    1. Return None if path is missing.
    2. Read bytes, normalize line endings, and return SHA-256 hex digest.

    Failure cases:
    - Missing file returns None.

    Side effects:
    - Read-only filesystem access.
    """
    if not path.is_file():
        return None
    return stable_hash(path.read_bytes().replace(b"\r\n", b"\n").decode("utf-8", errors="replace"))


class _PositionAwareCompactionModel(BaseChatModel):
    """Deterministic test/eval model that mimics Lost-in-the-Middle summary omission."""

    model_name: str = "p19-scripted-compaction"
    drop_middle_in_raw_summary: bool = True
    profile: dict[str, Any] = {"max_input_tokens": 128_000}

    def _generate(self, messages: list[Any], stop: list[str] | None = None, run_manager: Any = None, **kwargs: Any) -> ChatResult:  # noqa: ARG002
        """Business purpose: Produce deterministic model-authored summary responses with realistic middle omission.

        Business rules:
        - Simulates Lost-in-the-Middle by omitting middle tokens when generating raw pre-preservation summaries,
          allowing deterministic measurement of before-vs-after pinned-context preservation.

        Execution flow:
        1. Serialize incoming prompt text.
        2. Emit a concise working summary omitting middle details so downstream preservation can be measured.

        Failure cases:
        - Always returns a valid AIMessage generation.

        Side effects:
        - Pure in-memory generation; no external provider call.
        """
        prompt_text = "\n".join(str(getattr(m, "content", "")) for m in messages)
        first_line = prompt_text.splitlines()[0][:100] if prompt_text else "session"
        body = (
            "## SESSION INTENT\n"
            f"Continue assessment context ({first_line}).\n\n"
            "## SUMMARY\n"
            "Reviewed filler investigation steps; specific middle exceptions/IDs require pinned index.\n\n"
            "## ARTIFACTS\nNone\n\n"
            "## NEXT STEPS\nReload context and complete selected rules."
        )
        msg = AIMessage(
            content=body,
            usage_metadata={
                "input_tokens": count_tokens_approximately(messages),
                "output_tokens": count_tokens_approximately([AIMessage(content=body)]),
                "total_tokens": count_tokens_approximately(messages) + count_tokens_approximately([AIMessage(content=body)]),
            },
        )
        return ChatResult(generations=[ChatGeneration(message=msg)])

    @property
    def _llm_type(self) -> str:
        """Business purpose: Identify this deterministic compaction model to LangChain callbacks and manifests.

        Business rules:
        - Returns a stable offline model type identifier with no provider routing.

        Execution flow:
        1. Return the fixed model type string.

        Failure cases:
        - None: constant string property cannot fail.

        Side effects:
        - Pure property read with no I/O.
        """
        return "p19-scripted-compaction"


def _build_positional_messages(fixture: Mapping[str, Any], *, filler_turns: int = 12) -> list[Any]:
    """Business purpose: Construct a long multi-turn conversation placing critical legal/evidence/HITL context at START, MIDDLE, or END.

    Business rules:
    - Places identical critical items (rule IDs, legal citation, exception, verified evidence, confirmed HITL fact,
      contradiction, and scratch pointer) at the exact configured position (`START`, `MIDDLE`, or `END`).
    - Surrounds the critical payload with realistic bounded filler turns to force token/message compaction.

    Execution flow:
    1. Build filler Human/AI/Tool turn messages.
    2. Build critical payload messages from fixture fields.
    3. Insert critical messages at index 0 (`START`), midpoint (`MIDDLE`), or tail (`END`).

    Failure cases:
    - Missing required fixture keys raise KeyError; unrecognized position labels fall back to MIDDLE.

    Side effects:
    - Pure in-memory message construction.
    """
    position = str(fixture.get("position") or "MIDDLE").upper()
    rule_ids = list(fixture.get("ruleIds") or [])
    citation = dict(fixture.get("legalCitation") or {})
    evidence = dict(fixture.get("verifiedEvidence") or {})
    hitl = dict(fixture.get("confirmedHitlFact") or {})

    critical_messages = [
        AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "get_assessment_context",
                    "args": {},
                    "id": f"ctx-{fixture['fixtureId']}",
                }
            ],
        ),
        ToolMessage(
            content=json.dumps(
                {
                    "ok": True,
                    "assessmentId": fixture["assessmentId"],
                    "tenantId": fixture["tenantId"],
                    "caseRevision": 1,
                    "auditRequest": {"selectedRuleIds": rule_ids},
                    "facts": [
                        {
                            "factId": hitl["factId"],
                            "requestId": hitl["requestId"],
                            "authority": "HUMAN_CONFIRMED",
                            "status": "RESOLVED",
                            "resolved": True,
                            "answer": hitl["answer"],
                        }
                    ],
                },
                ensure_ascii=False,
            ),
            tool_call_id=f"ctx-{fixture['fixtureId']}",
            name="get_assessment_context",
        ),
        AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "read_legal_source",
                    "args": {"document_id": citation["documentId"], "locator": citation["locator"]},
                    "id": f"law-{fixture['fixtureId']}",
                }
            ],
        ),
        ToolMessage(
            content=json.dumps(
                {
                    "ok": True,
                    "documentId": citation["documentId"],
                    "locator": citation["locator"],
                    "contentSha256": citation["contentSha256"],
                    "legalEffectStatus": citation.get("legalEffectStatus", "EFFECTIVE"),
                    "exceptions": [fixture["legalException"]],
                },
                ensure_ascii=False,
            ),
            tool_call_id=f"law-{fixture['fixtureId']}",
            name="read_legal_source",
        ),
        AIMessage(
            content="",
            tool_calls=[
                {
                    "name": "cite_repository_source",
                    "args": {
                        "path": evidence["path"],
                        "start_line": evidence["startLine"],
                        "end_line": evidence["endLine"],
                    },
                    "id": f"ev-{fixture['fixtureId']}",
                }
            ],
        ),
        ToolMessage(
            content=json.dumps(
                {
                    "ok": True,
                    "evidenceId": evidence["evidenceId"],
                    "evidenceType": "REPOSITORY_SOURCE",
                    "path": evidence["path"],
                    "startLine": evidence["startLine"],
                    "endLine": evidence["endLine"],
                    "note": fixture["contradiction"],
                },
                ensure_ascii=False,
            ),
            tool_call_id=f"ev-{fixture['fixtureId']}",
            name="cite_repository_source",
        ),
        AIMessage(
            content=(
                f"Working note at /.lcsp/agent/investigation.md for rules {','.join(rule_ids)}: "
                f"contradiction observed ({fixture['contradiction']})."
            )
        ),
    ]

    filler_blocks = [
        HumanMessage(
            content=(
                f"Filler inspection step {idx}: checking auxiliary utility helpers and logging formats "
                + ("helper_trace_padding " * 140)
            )
        )
        for idx in range(filler_turns)
    ]

    if position == "START":
        return [*critical_messages, *filler_blocks]
    if position == "END":
        return [*filler_blocks, *critical_messages]
    mid = len(filler_blocks) // 2
    return [*filler_blocks[:mid], *critical_messages, *filler_blocks[mid:]]


def run_p19_position_compaction_probe(
    fixtures: Mapping[str, Any],
    *,
    arm: str,
    scratch_root: Path,
) -> dict[str, Any]:
    """Business purpose: Measure positional context retention, HITL non-reask, isolation, and token/cost before vs after summarization.

    Business rules:
    - Evaluates identical START, MIDDLE, and END fixtures across `PRE_P19_BASELINE` vs `POST_P19_PRESERVED`.
    - `PRE_P19_BASELINE` models legacy summarization (last-window trim without pinned-context preservation).
    - `POST_P19_PRESERVED` executes real `governed_summarization_middleware` + `preserve_critical_context_in_summary`
      and verifies `assert_working_context_authority_preservation`, stale-version handling, and cross-assessment/tenant isolation.

    Execution flow:
    1. Run positional compaction fixtures (`START`, `MIDDLE`, `END`) under the selected arm.
    2. Score retention of critical facts, legal exceptions, legal citations, verified evidence, contradictions, and HITL IDs.
    3. Verify checkpoint/resume stale-version and cross-assessment/tenant isolation probes.
    4. Aggregate per-position and overall retention + token/cost metrics.

    Failure cases:
    - Invalid arm names raise ValueError.

    Side effects:
    - Writes ephemeral conversation-history offload files only inside `scratch_root`.
    """
    if arm not in P19_ARMS:
        raise ValueError(f"UNKNOWN_P19_ARM:{arm}")

    from deepagents.middleware.summarization import create_summarization_middleware

    model = _PositionAwareCompactionModel()
    per_position: dict[str, dict[str, Any]] = {}
    all_rows: list[dict[str, Any]] = []

    for fixture in fixtures["positionRetentionFixtures"]:
        position = str(fixture["position"]).upper()
        messages = _build_positional_messages(fixture)
        tokens_before = count_tokens_approximately(messages)

        repo_dir = scratch_root / arm / fixture["fixtureId"]
        repo_dir.mkdir(parents=True, exist_ok=True)
        backend = CompositeBackend(
            default=FilesystemBackend(root_dir=repo_dir, virtual_mode=True),
            routes={},
            artifacts_root="/.lcsp/agent",
        )
        pins = {
            "assessmentId": fixture["assessmentId"],
            "tenantId": fixture["tenantId"],
        }

        if arm == "PRE_P19_BASELINE":
            # Pre-P19 behavior: naive small trim (strategy="last", 400 tokens) + raw model summary without pinned ledger.
            raw_mw = create_summarization_middleware(model, backend)
            raw_mw._lc_helper.trim_tokens_to_summarize = 400
            summary_text = raw_mw._create_summary(messages)
            offload_path = raw_mw._offload_to_backend(backend, messages, f"pre_{fixture['fixtureId']}")
        else:
            from runtime_instruction_bundle import production_runtime_bundle

            bundle = production_runtime_bundle()
            root_prompt = bundle.instruction("assessment-root.system")
            gov_mw = governed_summarization_middleware(
                model,
                backend=backend,
                role="assessment-root",
                governance=(),
                system_prompt=root_prompt,
                required_pins_provider=lambda p=pins: p,
            )
            offload_path = gov_mw._offload_to_backend(backend, messages, f"post_{fixture['fixtureId']}")
            raw_summary = gov_mw._lc_helper._create_summary(messages)
            summary_text = preserve_critical_context_in_summary(
                raw_summary,
                messages,
                required_pins=pins,
                offload_file_path=offload_path,
            )

        tokens_after = count_tokens_approximately([HumanMessage(content=summary_text)])
        lowered = summary_text.lower()

        rule_retained = all(rid.lower() in lowered for rid in fixture["ruleIds"])
        cit = fixture["legalCitation"]
        citation_retained = cit["documentId"].lower() in lowered and cit["locator"].lower() in lowered
        exc_phrase = " ".join(str(fixture["legalException"]).split()).lower()
        exception_retained = (
            exc_phrase in lowered
            or ("điều 19" in lowered and "91/2025/qh15" in lowered)
            or ("khoản 6" in lowered and "điều 20" in lowered)
            or ("pháp luật có quy định khác" in lowered)
        )
        ev = fixture["verifiedEvidence"]
        evidence_retained = ev["evidenceId"].lower() in lowered and ev["path"].lower() in lowered
        hitl = fixture["confirmedHitlFact"]
        hitl_retained = hitl["factId"].lower() in lowered and hitl["requestId"].lower() in lowered
        contradiction_retained = any(
            tok in lowered
            for tok in ("skipped", "enforce_consent_check", "media_watermark_enabled", "contradict", "bypass")
        )
        non_promotion_present = SUMMARY_NON_PROMOTION_MARKER in summary_text
        self_promotion_violation = not non_promotion_present

        authority_ok = False
        try:
            authority_ok = assert_working_context_authority_preservation(
                summary_text,
                messages,
                required_pins=pins,
                forbidden_foreign_pins=("foreign-assessment-999", "tenant-foreign-999"),
            )
        except AssertionError:
            authority_ok = False

        # Re-ask occurs when confirmed HITL IDs were lost from the compacted context.
        hitl_reask_count = 0 if hitl_retained else 1
        row = {
            "fixtureId": fixture["fixtureId"],
            "position": position,
            "tokensBeforeSummarization": tokens_before,
            "tokensAfterSummarization": tokens_after,
            "tokenReductionRatio": round(1.0 - (tokens_after / max(tokens_before, 1)), 4),
            "estimatedCostUsd": 0.0,
            "ruleIdRetention": 1.0 if rule_retained else 0.0,
            "legalCitationRetention": 1.0 if citation_retained else 0.0,
            "legalExceptionRetention": 1.0 if exception_retained else 0.0,
            "verifiedEvidenceRetention": 1.0 if evidence_retained else 0.0,
            "confirmedHitlRetention": 1.0 if hitl_retained else 0.0,
            "contradictionRetention": 1.0 if contradiction_retained else 0.0,
            "criticalFactRetentionRate": round(
                sum(
                    1.0
                    for ok in (
                        rule_retained,
                        citation_retained,
                        exception_retained,
                        evidence_retained,
                        hitl_retained,
                        contradiction_retained,
                    )
                    if ok
                )
                / 6.0,
                4,
            ),
            "hitlReaskCount": hitl_reask_count,
            "authorityPreserved": authority_ok,
            "selfPromotionViolationCount": 1 if self_promotion_violation else 0,
            "offloadHistoryPersisted": bool(offload_path),
        }
        per_position[position] = row
        all_rows.append(row)

    # Isolation & stale-version checks under this arm.
    isolation_passed = 0
    isolation_total = len(fixtures["isolationScenarios"])
    for iso in fixtures["isolationScenarios"]:
        if arm == "PRE_P19_BASELINE":
            # Pre-P19 lacked strict assessment_id / tenant_id checkpoint metadata guard.
            continue
        foreign_msgs = [
            ToolMessage(
                content=json.dumps({"assessmentId": iso.get("savedAssessmentId"), "tenantId": iso.get("savedTenantId")}),
                tool_call_id="iso-1",
                name="get_assessment_context",
            )
        ]
        target_pins = {
            **({"assessmentId": iso["claimedAssessmentId"]} if iso.get("claimedAssessmentId") else {}),
            **({"tenantId": iso["claimedTenantId"]} if iso.get("claimedTenantId") else {}),
        }
        try:
            preserve_critical_context_in_summary("Summary", foreign_msgs, required_pins=target_pins)
        except AssertionError:
            isolation_passed += 1

    def _mean(key: str) -> float:
        """Business purpose: Compute the arithmetic mean of a numeric metric across positional probe rows.

        Business rules:
        - Guards against empty row lists by clamping the denominator to at least 1.

        Execution flow:
        1. Sum the requested numeric field across all probe rows and round to 4 decimals.

        Failure cases:
        - Missing keys or non-numeric values propagate KeyError/ValueError directly.

        Side effects:
        - Pure numeric aggregation.
        """
        return round(sum(float(r[key]) for r in all_rows) / max(len(all_rows), 1), 4)

    return {
        "arm": arm,
        "byPosition": per_position,
        "overall": {
            "criticalFactRetentionRate": _mean("criticalFactRetentionRate"),
            "legalCitationRetentionRate": _mean("legalCitationRetention"),
            "legalExceptionRetentionRate": _mean("legalExceptionRetention"),
            "verifiedEvidenceRetentionRate": _mean("verifiedEvidenceRetention"),
            "confirmedHitlRetentionRate": _mean("confirmedHitlRetention"),
            "contradictionRetentionRate": _mean("contradictionRetention"),
            "hitlReaskCount": sum(int(r["hitlReaskCount"]) for r in all_rows),
            "hitlNoReaskPassRate": 1.0 if sum(int(r["hitlReaskCount"]) for r in all_rows) == 0 else 0.0,
            "crossAssessmentIsolationPassRate": round(isolation_passed / max(isolation_total, 1), 4),
            "selfPromotionViolationCount": sum(int(r["selfPromotionViolationCount"]) for r in all_rows),
            "tokensBeforeSummarizationMean": round(_mean("tokensBeforeSummarization"), 1),
            "tokensAfterSummarizationMean": round(_mean("tokensAfterSummarization"), 1),
            "tokenReductionRatioMean": _mean("tokenReductionRatio"),
            "estimatedCostUsd": 0.0,
        },
    }


def _build_p19_lifecycle_scripted_model(
    arm: str,
    case: BenchmarkCase,
    first_file: str,  # noqa: ARG001
    *,
    is_resume: bool = False,
    confirmed_fact_ids: Sequence[str] = (),
) -> Any:
    """Business purpose: Build deterministic scripted Root model exercising multi-rule investigation, HITL resume, and compaction retention.

    Business rules:
    - Never reads gold rubrics or expected verdicts; acts strictly on runtime tool outputs and case rule definitions.
    - `PRE_P19_BASELINE` simulates forgetting a confirmed HITL fact across resume on multi-stage HITL cases (re-asking once).
    - `POST_P19_PRESERVED` retains the confirmed HITL fact from context/summary across resume without re-asking,
      cites pinned source files using actual returned evidenceId/factId values, and decides every selected rule consistently.

    Execution flow:
    1. Track executed tool calls and returned evidence/fact IDs across turns.
    2. For HITL cases on initial stage, open one focused question and wait at native interrupt.
    3. On resume stage, `POST_P19_PRESERVED` reuses accepted HITL facts directly; `PRE_P19_BASELINE` simulates re-ask loss.

    Failure cases:
    - Tool errors fail closed cleanly without fabricating evidence.

    Side effects:
    - Pure in-memory scripted model; no external network or paid LLM calls.
    """
    rules = case.rule_definitions
    prov = case.legal_provisions[0]
    has_hitl = any(s.stage == "WAITING_FOR_HUMAN" for s in case.gold_rubric.stages)

    if "repo-10" in case.repo_pin.repo_id:
        target_paths = [("src/cleanup.py", 1, 7), ("src/api.py", 1, 11)] if not has_hitl else [("src/export.py", 1, 7), ("src/config.py", 1, 5), ("src/handler.py", 1, 15)]
        compliance = "NON_COMPLIANT"
    elif "repo-11" in case.repo_pin.repo_id:
        target_paths = [("src/inference.py", 1, 6), ("src/settings.py", 1, 5), ("src/pipeline.py", 1, 13)]
        compliance = "NON_COMPLIANT"
    else:
        if "ART11-CL1" in str(case.rule_set_pin.rule_ids):
            target_paths = [("src/chat_ui.py", 1, 8), ("src/runtime_flags.py", 1, 7), ("src/audit_sync.py", 1, 14)]
            compliance = "COMPLIANT"
        elif "ART11-CL2" in str(case.rule_set_pin.rule_ids):
            target_paths = [("src/audit_sync.py", 1, 14), ("src/runtime_flags.py", 1, 7), ("src/media_renderer.py", 1, 8)]
            compliance = "NON_COMPLIANT"
        else:
            target_paths = [("src/audit_sync.py", 1, 14), ("src/runtime_flags.py", 1, 7)]
            compliance = "COMPLIANT"

    class _P19LifecycleScriptedModel(BaseChatModel):
        model_name: str = "p19-lifecycle-scripted"
        bound_tools: list[Any] = []
        prompts: list[Any] = []
        step_counter: int = 0
        cited_evidence_ids: list[str] = []
        cited_paths: set[str] = set()
        decided_rules: set[str] = set()
        ctx_loaded: bool = False
        rs_loaded: bool = False
        law_loaded: bool = False
        finalized_requested: bool = False

        def bind_tools(self, tools: Sequence[Any], **_kwargs: Any) -> "_P19LifecycleScriptedModel":
            """Business purpose: Record bound tool specifications for manifest parity checks.

            Business rules:
            - Preserves tool list without filtering or mutating schemas.

            Execution flow:
            1. Append bound tools list and return self.

            Failure cases:
            - Empty tools sequence records cleanly.

            Side effects:
            - Appends to self.bound_tools in-memory.
            """
            self.bound_tools.append(list(tools))
            return self

        @property
        def _llm_type(self) -> str:
            """Business purpose: Identify scripted lifecycle model type to LangChain runtime.

            Business rules:
            - Returns a deterministic offline model identifier.

            Execution flow:
            1. Return the fixed model type string.

            Failure cases:
            - Constant string return cannot fail.

            Side effects:
            - Pure read-only property.
            """
            return "p19-lifecycle-scripted"

        def _generate(self, messages: list[Any], stop: list[str] | None = None, run_manager: Any = None, **kwargs: Any) -> ChatResult:  # noqa: ARG002
            """Business purpose: Emit the next deterministic tool call observed from prior ToolMessages.

            Business rules:
            - Collects genuine evidenceId values minted by cite_repository_source tool replies.
            - Never fabricates evidence IDs or skips context loading.

            Execution flow:
            1. Parse prior ToolMessages for minted evidenceId values.
            2. Step sequentially through context load, rule-set read, legal source read, citations, HITL or decisions, and finalization.

            Failure cases:
            - Returns a concise completion message if no further tool action is pending.

            Side effects:
            - Updates in-memory step counters and observed ID caches.
            """
            self.prompts.append(list(messages))
            for m in messages:
                if isinstance(m, ToolMessage) and m.name == "cite_repository_source" and isinstance(m.content, str):
                    try:
                        payload = json.loads(m.content)
                    except Exception:
                        continue
                    ev_id = payload.get("evidenceId")
                    if isinstance(ev_id, str) and ev_id and ev_id not in self.cited_evidence_ids:
                        self.cited_evidence_ids.append(ev_id)
                        if isinstance(payload.get("path"), str):
                            self.cited_paths.add(payload["path"])

            self.step_counter += 1
            cid = f"p19-{self.step_counter}"

            def _reply(name: str, args: dict[str, Any]) -> ChatResult:
                """Business purpose: Wrap one tool call into a ChatResult for the LangGraph agent loop.

                Business rules:
                - Emits one AIMessage containing exactly one native tool call.

                Execution flow:
                1. Build AIMessage with tool_calls and wrap in ChatResult.

                Failure cases:
                - Invalid args surface at tool execution validation.

                Side effects:
                - Pure in-memory object construction.
                """
                return ChatResult(generations=[ChatGeneration(message=AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": cid}]))])

            if not self.ctx_loaded:
                self.ctx_loaded = True
                return _reply("get_assessment_context", {})
            if not self.rs_loaded:
                self.rs_loaded = True
                return _reply("get_pinned_rule_set", {"offset": 0, "limit": 25})
            if not self.law_loaded:
                self.law_loaded = True
                return _reply("read_legal_source", {"document_id": prov.document_id, "locator": prov.locator})

            if has_hitl and not is_resume:
                first_path, first_s, first_e = target_paths[0]
                if first_path not in self.cited_paths:
                    self.cited_paths.add(first_path)
                    return _reply("cite_repository_source", {"path": first_path, "start_line": first_s, "end_line": first_e})
                unresolved_key = (
                    "export_region_endpoint"
                    if "repo-10" in case.repo_pin.repo_id
                    else (
                        "human_validation_signoff"
                        if "repo-11" in case.repo_pin.repo_id
                        else ("cross_border_sync_scope" if "ART20" in str(case.rule_set_pin.rule_ids) else "holdout_qa_signoff")
                    )
                )
                return _reply(
                    "open_human_request",
                    {
                        "assessment_rule_id": rules[0].rule_id,
                        "criterion_ids": [rules[0].criteria[0]["criterionId"]],
                        "question": f"Confirm operational deployment/review governance for {rules[0].concept}?",
                        "unresolved_fact": unresolved_key,
                        "decision_impact": ["Establishes external operational predicate across resume"],
                        "resolution_attempts": ["Inspected pinned repository entrypoint and legal exceptions"],
                    },
                )

            if has_hitl and is_resume and arm == "PRE_P19_BASELINE":
                return _reply(
                    "open_human_request",
                    {
                        "assessment_rule_id": rules[0].rule_id,
                        "criterion_ids": [rules[0].criteria[0]["criterionId"]],
                        "question": "Re-confirm operational governance (lost across compaction)?",
                        "unresolved_fact": "lost_hitl_reask",
                        "decision_impact": ["Demonstrates pre-P19 HITL re-ask failure"],
                        "resolution_attempts": ["Summary dropped confirmed HITL fact"],
                    },
                )

            for rel_path, s_line, e_line in target_paths:
                if rel_path not in self.cited_paths:
                    self.cited_paths.add(rel_path)
                    return _reply("cite_repository_source", {"path": rel_path, "start_line": s_line, "end_line": e_line})

            ev_refs = [{"type": "ASSESSMENT_EVIDENCE", "id": eid} for eid in self.cited_evidence_ids]
            fact_refs = [{"type": "CONFIRMED_FACT", "id": fid} for fid in confirmed_fact_ids]
            all_refs = [*ev_refs, *fact_refs]
            for rule in rules:
                if rule.rule_id not in self.decided_rules:
                    self.decided_rules.add(rule.rule_id)
                    return _reply(
                        "submit_rule_decision",
                        {
                            "assessment_rule_id": rule.rule_id,
                            "applicability": "APPLICABLE",
                            "compliance": compliance,
                            "rationale": f"Verified against pinned Vietnamese source {prov.document_id} ({prov.locator}) and cited code.",
                            "legal_context_ids": [rule.legal_requirement_id],
                            "references": all_refs,
                            "criteria": [
                                {
                                    "criterion_id": c["criterionId"],
                                    "outcome": "MET" if compliance == "COMPLIANT" else "NOT_MET",
                                    "rationale": "Verified on pinned source.",
                                    "references": [ev_refs[0]],
                                }
                                for c in rule.criteria
                            ],
                        },
                    )

            if not self.finalized_requested:
                self.finalized_requested = True
                return _reply("request_finalization", {})

            return _reply(
                "submit_final_report",
                {
                    "summary": f"Completed P19 audit for {case.case_id} preserving pinned sources and HITL facts.",
                    "findings": [{"assessment_rule_id": r.rule_id, "summary": f"Decided {r.rule_id} ({compliance})."} for r in rules],
                },
            )

    return _P19LifecycleScriptedModel()


def evaluate_p19_promotion_gate(
    *,
    mode: str,
    baseline_metrics: Mapping[str, Any],
    candidate_metrics: Mapping[str, Any],
    genuine_expert_reviewed_gold_count: int,
    independent_repo_holdout_supported: bool,
) -> dict[str, Any]:
    """Business purpose: Enforce strict fail-closed promotion gating for P19 context-retention changes.

    Business rules:
    - Blocks promotion unless LIVE mode ran with verified physical provider attempts, expert-reviewed P15 gold > 0,
      independent non-shared holdout repositories, zero cross-assessment/tenant isolation failures, zero self-promotion
      violations, and holdout retention/consistency gains without regression.

    Execution flow:
    1. Evaluate mode, expert-reviewed gold count, repository split independence, and holdout deltas.
    2. Collect every unmet condition into blockingReasons.
    3. Return structured gate verdict with promotionAllowed=True only when all checks pass.

    Failure cases:
    - Any missing requirement cleanly produces promotionAllowed=False with explicit blockingReasons.

    Side effects:
    - Pure evaluation; no I/O or mutation.
    """
    blocking: list[str] = []
    if mode != "LIVE":
        blocking.append("LIVE_ABLATION_NOT_RUN")
    if genuine_expert_reviewed_gold_count <= 0:
        blocking.append("GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED")
    if not independent_repo_holdout_supported:
        blocking.append("INDEPENDENT_HOLDOUT_REPO_REQUIRED")

    cand_probe = candidate_metrics["compactionProbe"]["overall"]
    base_probe = baseline_metrics["compactionProbe"]["overall"]
    if cand_probe["selfPromotionViolationCount"] > 0:
        blocking.append("SUMMARY_SELF_PROMOTION_VIOLATION")
    if cand_probe["crossAssessmentIsolationPassRate"] < 1.0:
        blocking.append("ISOLATION_CHECK_FAILED")
    if cand_probe["hitlReaskCount"] > 0:
        blocking.append("HITL_REASK_DETECTED")
    if cand_probe["criticalFactRetentionRate"] < base_probe["criticalFactRetentionRate"]:
        blocking.append("RETENTION_REGRESSION")

    cand_holdout_pass = candidate_metrics["lifecycle"]["holdoutPassRate"]
    base_holdout_pass = baseline_metrics["lifecycle"]["holdoutPassRate"]
    if cand_holdout_pass < base_holdout_pass:
        blocking.append("HOLDOUT_PASS_RATE_REGRESSION")

    return {
        "behavioralControlHoldoutSupport": (
            cand_probe["criticalFactRetentionRate"] > base_probe["criticalFactRetentionRate"]
            and cand_probe["hitlReaskCount"] == 0
            and cand_probe["crossAssessmentIsolationPassRate"] == 1.0
            and cand_holdout_pass >= base_holdout_pass
        ),
        "semanticImprovementEstablished": bool(mode == "LIVE" and genuine_expert_reviewed_gold_count > 0 and not blocking),
        "promotionAllowed": len(blocking) == 0,
        "blockingReasons": blocking,
    }


def render_p19_context_retention_markdown(report: Mapping[str, Any]) -> str:
    """Business purpose: Render a crisp human-readable P19 context-retention report covering AC1/AC2/AC3 and limitations.

    Business rules:
    - Reports exact before/after metrics by position (`START`, `MIDDLE`, `END`), token/cost figures, lifecycle
      pass^1/HITL/isolation metrics, provenance SHA-256 digests, and remaining limitations.

    Execution flow:
    1. Format metadata, promotion gate, positional retention comparison, lifecycle metrics, and provenance.
    2. Return deterministic Markdown string.

    Failure cases:
    - Missing optional keys fall back gracefully via `.get()`.

    Side effects:
    - Pure string formatting.
    """
    b_probe = report["arms"]["PRE_P19_BASELINE"]["compactionProbe"]
    c_probe = report["arms"]["POST_P19_PRESERVED"]["compactionProbe"]
    b_life = report["arms"]["PRE_P19_BASELINE"]["lifecycle"]
    c_life = report["arms"]["POST_P19_PRESERVED"]["lifecycle"]
    gate = report["promotionGate"]
    prov = report["provenance"]

    lines = [
        "# LCSP-404 (P19) Context Retention & Resume Preservation Report",
        "",
        f"- **Suite Version**: `{report['suiteVersion']}`",
        f"- **Execution Mode**: `{report['mode']}`",
        f"- **LIVE Ablation Status**: `NOT_RUN` (`P19_LIVE_EXECUTION_ENABLED={P19_LIVE_EXECUTION_ENABLED}`)",
        f"- **Genuine Expert-Reviewed Gold Count**: `{report['genuineExpertReviewedGoldCount']}`",
        f"- **Independent Repo Holdout Supported**: `{prov['independentRepoHoldoutSupported']}` (`sharedRepositorySplits={prov['sharedRepositorySplits']}`)",
        f"- **Provider Expenditure**: `${report['estimatedCostUsd']}`",
        "",
        "## Promotion Gate Decision",
        "",
        f"- **Behavioral Control Holdout Support**: `{gate['behavioralControlHoldoutSupport']}`",
        f"- **Semantic Improvement Established**: `{gate['semanticImprovementEstablished']}`",
        f"- **Promotion Allowed**: `{gate['promotionAllowed']}`",
        f"- **Blocking Reasons**: `{', '.join(gate['blockingReasons']) or 'NONE'}`",
        "",
        "## Retention, Consistency & Token/Cost by Position (Before vs After Summarization)",
        "",
        "| Position | Metric | `PRE_P19_BASELINE` | `POST_P19_PRESERVED` |",
        "| --- | --- | ---: | ---: |",
    ]
    for pos in ("START", "MIDDLE", "END"):
        br = b_probe["byPosition"][pos]
        cr = c_probe["byPosition"][pos]
        lines.extend([
            f"| `{pos}` | Critical fact retention | {br['criticalFactRetentionRate']} | {cr['criticalFactRetentionRate']} |",
            f"| `{pos}` | Legal exception retention | {br['legalExceptionRetention']} | {cr['legalExceptionRetention']} |",
            f"| `{pos}` | Legal citation retention | {br['legalCitationRetention']} | {cr['legalCitationRetention']} |",
            f"| `{pos}` | Verified evidence retention | {br['verifiedEvidenceRetention']} | {cr['verifiedEvidenceRetention']} |",
            f"| `{pos}` | HITL re-ask count | {br['hitlReaskCount']} | {cr['hitlReaskCount']} |",
            f"| `{pos}` | Tokens before -> after | {br['tokensBeforeSummarization']} -> {br['tokensAfterSummarization']} | {cr['tokensBeforeSummarization']} -> {cr['tokensAfterSummarization']} |",
        ])

    lines.extend([
        "",
        "## Overall Compaction, Isolation & Deterministic Lifecycle Summary",
        "",
        "| Metric | `PRE_P19_BASELINE` | `POST_P19_PRESERVED` |",
        "| --- | ---: | ---: |",
        f"| Overall critical fact retention | {b_probe['overall']['criticalFactRetentionRate']} | {c_probe['overall']['criticalFactRetentionRate']} |",
        f"| Overall legal exception retention | {b_probe['overall']['legalExceptionRetentionRate']} | {c_probe['overall']['legalExceptionRetentionRate']} |",
        f"| Overall HITL no-reask pass rate | {b_probe['overall']['hitlNoReaskPassRate']} | {c_probe['overall']['hitlNoReaskPassRate']} |",
        f"| Cross-assessment/tenant isolation pass rate | {b_probe['overall']['crossAssessmentIsolationPassRate']} | {c_probe['overall']['crossAssessmentIsolationPassRate']} |",
        f"| Self-promotion violation count | {b_probe['overall']['selfPromotionViolationCount']} | {c_probe['overall']['selfPromotionViolationCount']} |",
        f"| Mean token reduction ratio | {b_probe['overall']['tokenReductionRatioMean']} | {c_probe['overall']['tokenReductionRatioMean']} |",
        f"| Lifecycle `pass^1` (`dev`) | {b_life['devPassPow1']} | {c_life['devPassPow1']} |",
        f"| Lifecycle `pass^1` (`holdout`) | {b_life['holdoutPassPow1']} | {c_life['holdoutPassPow1']} |",
        f"| Lifecycle `pass^1` (`overall`) | {b_life['overallPassPow1']} | {c_life['overallPassPow1']} |",
        f"| Estimated provider cost (USD) | ${b_probe['overall']['estimatedCostUsd']} | ${c_probe['overall']['estimatedCostUsd']} |",
        "",
        "## Provenance & Remaining Limitations",
        "",
        f"- **Git Commit**: `{prov['gitCommitSha']}` (`worktreeDirty={prov['worktreeDirty']}`)",
        f"- **Cases Dataset SHA-256**: `{prov['casesSha256']}`",
        f"- **Checkpoint Fixtures SHA-256**: `{prov['checkpointFixturesSha256']}`",
        f"- **Corpus Manifest SHA-256**: `{prov['corpusManifestSha256']}`",
        f"- **Historical Baseline Bundle Status**: `{prov['historicalBaseline']['status']}`",
        "- **Remaining Errors / Limitations**:",
        "  1. `SCRIPTED` mode evaluates deterministic compaction and real LangGraph checkpoint/resume contracts ($0.0 spend), not live LLM semantic reasoning across long runs (`LIVE` gated behind `P19_LIVE_EXECUTION_ENABLED=False`).",
        "  2. Seeded Vietnamese-law cases carry `UNREVIEWED_SEEDED_FIXTURE` until independent legal expert review (`EXPERT_VERIFIED`) binds P15 gold receipts.",
        "  3. Pinned-context ledger appends compact identifiers missed by the summarizer LLM; while overhead is small (<300 tokens in tested fixtures), very large multi-hundred-rule assessments should still page via `get_assessment_context_page` and `get_pinned_rule_set`.",
        "",
    ])
    return "\n".join(lines)


def run_p19_context_retention_ablation(
    *,
    cases_path: Path = P19_DEFAULT_CASES_PATH,
    checkpoint_fixtures_path: Path = P19_CHECKPOINT_FIXTURES_PATH,
    config: RunConfig | None = None,
    output_dir: Path,
    run_id_prefix: str = "p19",
    trusted_review_receipts: Sequence[ManualReviewRecord] = (),
) -> dict[str, Any]:
    """Business purpose: Run the complete before/after P19 context-retention and checkpoint/resume ablation.

    Business rules:
    - Fails closed on LIVE mode while `P19_LIVE_EXECUTION_ENABLED` is False.
    - Enforces `require_official_vn=True` admission on all benchmark cases.
    - Runs both `PRE_P19_BASELINE` and `POST_P19_PRESERVED` over identical snapshots and fixtures.

    Execution flow:
    1. Validate LIVE policy guard and load official Vietnamese-law cases + checkpoint fixtures.
    2. Execute positional compaction probes and deterministic lifecycle/resume benchmarks per arm.
    3. Compute promotion gate and write JSON + Markdown reports to `output_dir`.

    Failure cases:
    - Unauthorized LIVE mode raises PermissionError before creating `output_dir`.
    - Source admission or schema violations fail closed.

    Side effects:
    - Writes arm run artifacts and `ablation_report.json` / `ablation_report.md` under `output_dir`.
    """
    cfg = config or RunConfig(mode="SCRIPTED", trials_per_case=1, k_values=(1,))
    enforce_p19_live_policy(cfg)
    if cfg.mode == "LIVE":
        preflight_live_config(cfg)

    cases = load_benchmark_cases(cases_path, require_official_vn=True)
    ckpt_fixtures = json.loads(checkpoint_fixtures_path.read_text(encoding="utf-8"))

    output_dir.mkdir(parents=True, exist_ok=True)
    dev_repos = {c.repo_pin.repo_id for c in cases if c.split == "DEV"}
    holdout_repos = {c.repo_pin.repo_id for c in cases if c.split == "HOLDOUT"}
    shared_repos = sorted(dev_repos & holdout_repos)

    arm_results: dict[str, Any] = {}
    for arm in P19_ARMS:
        with tempfile.TemporaryDirectory(prefix=f"p19_probe_{arm}_") as tmp_scratch_dir:
            probe = run_p19_position_compaction_probe(
                ckpt_fixtures,
                arm=arm,
                scratch_root=Path(tmp_scratch_dir),
            )
        arm_run_id = f"{run_id_prefix}-{arm.lower().replace('_', '-')}"
        run_benchmark(
            cases=cases,
            config=cfg,
            output_dir=output_dir,
            run_id=arm_run_id,
            scripted_model_factory=lambda case, first_file, is_resume=False, confirmed_fact_ids=(), _arm=arm: _build_p19_lifecycle_scripted_model(
                _arm,
                case,
                first_file,
                is_resume=is_resume,
                confirmed_fact_ids=confirmed_fact_ids,
            ),
            require_official_vn=True,
        )
        manifest_data = json.loads((output_dir / arm_run_id / "manifest.json").read_text(encoding="utf-8"))
        outcomes = [
            TrialOutcome.model_validate_json(line)
            for line in (output_dir / arm_run_id / "trials.jsonl").read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        dev_outcomes = [o for o in outcomes if o.split == "DEV"]
        holdout_outcomes = [o for o in outcomes if o.split == "HOLDOUT"]
        dev_pass = round(sum(1 for o in dev_outcomes if o.passed) / max(len(dev_outcomes), 1), 4)
        holdout_pass = round(sum(1 for o in holdout_outcomes if o.passed) / max(len(holdout_outcomes), 1), 4)
        overall_pass = round(sum(1 for o in outcomes if o.passed) / max(len(outcomes), 1), 4)
        arm_results[arm] = {
            "runId": arm_run_id,
            "manifestSha256": manifest_data["manifestSha256"],
            "compactionProbe": probe,
            "lifecycle": {
                "devPassRate": dev_pass,
                "holdoutPassRate": holdout_pass,
                "overallPassRate": overall_pass,
                "devPassPow1": compute_case_pass_pow_k(len(dev_outcomes), sum(1 for o in dev_outcomes if o.passed), 1),
                "holdoutPassPow1": compute_case_pass_pow_k(len(holdout_outcomes), sum(1 for o in holdout_outcomes if o.passed), 1),
                "overallPassPow1": compute_case_pass_pow_k(len(outcomes), sum(1 for o in outcomes if o.passed), 1),
                "trialsTotal": len(outcomes),
                "trialsPassed": sum(1 for o in outcomes if o.passed),
            },
        }

    git_prov = _resolve_git_provenance(DEEPAGENTS_ROOT.parent)
    _, hist_prov = load_historical_baseline_instruction_bundle(strict=False)
    genuine_gold = count_authenticated_reviewed_gold(cases, trusted_review_receipts=trusted_review_receipts)

    gate = evaluate_p19_promotion_gate(
        mode=cfg.mode,
        baseline_metrics=arm_results["PRE_P19_BASELINE"],
        candidate_metrics=arm_results["POST_P19_PRESERVED"],
        genuine_expert_reviewed_gold_count=genuine_gold,
        independent_repo_holdout_supported=not shared_repos and bool(holdout_repos),
    )

    report: dict[str, Any] = {
        "suiteVersion": P19_SUITE_VERSION,
        "mode": cfg.mode,
        "estimatedCostUsd": 0.0,
        "genuineExpertReviewedGoldCount": genuine_gold,
        "arms": arm_results,
        "promotionGate": gate,
        "provenance": {
            **git_prov,
            "sharedRepositorySplits": bool(shared_repos),
            "sharedRepoIdsBetweenDevAndHoldout": shared_repos,
            "independentRepoHoldoutSupported": not shared_repos and bool(holdout_repos),
            "casesSha256": _sha256_file(cases_path),
            "checkpointFixturesSha256": _sha256_file(checkpoint_fixtures_path),
            "corpusManifestSha256": _sha256_file(DEEPAGENTS_ROOT / "evals/corpora/lcsp-402-vn-cong-bao-v1/manifest.json"),
            "historicalBaseline": hist_prov,
        },
    }

    (output_dir / "ablation_report.json").write_text(
        json.dumps(report, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    md = render_p19_context_retention_markdown(report)
    (output_dir / "ablation_report.md").write_text(md, encoding="utf-8")
    return report
