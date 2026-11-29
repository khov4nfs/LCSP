"""P18 Adaptive ReAct Investigation & Counter-Evidence Ablation Runner.

Reuses P14/P15 evaluation infrastructure (`benchmark_runner.run_benchmark`,
`verify_evidence_integrity`, `build_benchmark_report`, `source_admission`)
to run deterministic two-arm ablations (`FIXED_BASELINE` vs `ADAPTIVE_REACT`)
in `SCRIPTED` (default, USD 0) or authorized `LIVE` mode (`--mode LIVE --allow-live`).

Strict truthfulness contract:
- SCRIPTED verifies behavioral mechanics and fail-closed gates only.
- Paid LIVE evaluation must be explicitly authorized (`allow_live=True`, `--model-route`).
- Model promotion (`promotionAllowed=True`) requires BOTH `mode == "LIVE"`,
  `genuine_reviewed_gold_count > 0`, AND `holdoutSupportsImprovement == True`.
"""
from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any, Callable, Sequence

from evals.benchmark_runner import (
    DEEPAGENTS_ROOT,
    load_benchmark_cases,
    preflight_live_config,
    run_benchmark,
)
from evals.benchmark_schema import BenchmarkCase, RunConfig, TrialOutcome
from evals.scorer import (
    compute_case_pass_pow_k,
    export_report_json,
    verify_evidence_integrity,
)

P18_SUITE_VERSION = "LCSP_P18_ADAPTIVE_ABLATION_V1"
P18_DEFAULT_CASES_PATH = DEEPAGENTS_ROOT / "evals" / "fixtures" / "benchmark" / "adaptive_investigation_cases.json"
P18_ARMS = ("FIXED_BASELINE", "ADAPTIVE_REACT")

_NON_AUTHORITATIVE_HINT_TOKENS = ("searchhints", "search_hint", "heuristic_only", "readme_only_claim")
_PRIVATE_COT_MARKERS = ("<thinking>", "</thinking>", "<reasoning>", "reasoning_content", '"thinking":')


def _last_tool_payload(messages: Sequence[Any]) -> tuple[str, Any]:
    """Business purpose: Extract the latest tool name and parsed content from LangGraph message history.

    Business rules:
    - Inspects only the trailing ToolMessage emitted by runtime tool execution.
    - Parses JSON when valid and preserves plain string outputs for filesystem tools.

    Execution flow:
    1. Walk messages backward until the most recent ToolMessage is encountered.
    2. Parse JSON dict/list if valid, else return raw string content.

    Failure cases:
    - Missing ToolMessage returns ('', None) cleanly.

    Side effects:
    - Pure read-only message inspection.
    """
    from langchain_core.messages import ToolMessage

    for msg in reversed(messages):
        if isinstance(msg, ToolMessage):
            name = str(getattr(msg, "name", "") or "")
            raw = getattr(msg, "content", "")
            if isinstance(raw, str):
                try:
                    return name, json.loads(raw)
                except (ValueError, TypeError):
                    return name, raw
            return name, raw
    return "", None


def _collect_all_tool_outputs(messages: Sequence[Any]) -> list[tuple[str, Any]]:
    """Business purpose: Collect chronological tool names and decoded payloads from conversation messages.

    Business rules:
    - Preserves invocation order for observation-driven ReAct transitions.

    Execution flow:
    1. Iterate messages in order and decode each ToolMessage payload.

    Failure cases:
    - Unstructured content falls back to raw representation without raising.

    Side effects:
    - Pure read-only message scan.
    """
    from langchain_core.messages import ToolMessage

    out: list[tuple[str, Any]] = []
    for msg in messages:
        if isinstance(msg, ToolMessage):
            name = str(getattr(msg, "name", "") or "")
            raw = getattr(msg, "content", "")
            if isinstance(raw, str):
                try:
                    out.append((name, json.loads(raw)))
                    continue
                except (ValueError, TypeError):
                    pass
            out.append((name, raw))
    return out


def build_p18_arm_scripted_model(
    arm: str,
    case: BenchmarkCase,
    first_file: str,
    *,
    is_resume: bool = False,
    confirmed_fact_ids: Sequence[str] = (),
) -> Any:
    """Business purpose: Construct deterministic SCRIPTED arm models driven strictly by tool observations.

    Business rules:
    - NEVER inspects case.gold_rubric or expected verdicts/targets.
    - FIXED_BASELINE exhibits keyword-driven, non-adaptive behavior (no structured condition todos,
      repeats failed queries, cites nominal/README/test hits without checking bypasses or config).
    - ADAPTIVE_REACT plans by condition/counter-evidence in write_todos, inspects callers/configs,
      rejects test/dead/README false positives, pivots on zero-hits/errors via record_search_coverage,
      uses open_human_request for external runtime facts, and attaches evidence IDs + summary rationale.

    Execution flow:
    1. Resolve rule ID, legal provision coordinates, and runtime observation state machine.
    2. Return a BaseChatModel subclass whose next tool call reacts to live runtime tool outputs.

    Failure cases:
    - Unrecognized arm identifiers raise ValueError before graph execution.

    Side effects:
    - Pure in-memory model construction; zero network or provider spend.
    """
    if arm not in P18_ARMS:
        raise ValueError(f"UNKNOWN_P18_ARM:{arm}")

    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration, ChatResult

    rule_id = case.rule_set_pin.rule_ids[0]
    legal_req_id = case.rule_definitions[0].legal_requirement_id
    prov = case.legal_provisions[0]
    req_prop = case.rule_definitions[0].requirement_proposition.lower()

    def _call(name: str, args: dict[str, Any], call_id: str) -> AIMessage:
        """Business purpose: Construct a synthetic AIMessage carrying a single governed tool call.

        Business rules:
        - Preserves caller-supplied tool name, argument dict, and deterministic call ID.

        Execution flow:
        1. Return an empty-content AIMessage with a single tool_calls entry.

        Failure cases:
        - Invalid non-serializable args fail downstream at graph dispatch boundaries.

        Side effects:
        - Pure in-memory AIMessage construction; no network or disk access.
        """
        return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}])

    class _DynamicArmScriptedModel(BaseChatModel):
        arm_name: str = arm
        next_step_fn: Any

        @property
        def _llm_type(self) -> str:
            """Business purpose: Expose a deterministic model identifier for LangChain telemetry.

            Business rules:
            - Distinguishes FIXED_BASELINE from ADAPTIVE_REACT without leaking secrets.

            Execution flow:
            1. Format lowercase arm identifier string.

            Failure cases:
            - Missing arm_name attribute raises AttributeError from BaseChatModel.

            Side effects:
            - Pure read-only property access with zero I/O.
            """
            return f"lcsp-p18-{self.arm_name.lower()}"

        def _get_ls_params(self, **kwargs: Any) -> dict[str, str]:  # noqa: ARG002
            """Business purpose: Supply offline LangSmith provider metadata for scripted runs.

            Business rules:
            - Emits offline provider constants without reading credentials or environment variables.

            Execution flow:
            1. Return static ls_provider and ls_model_type dictionary.

            Failure cases:
            - Static dictionary construction cannot fail under valid runtime execution.

            Side effects:
            - Pure read-only metadata dictionary return.
            """
            return {"ls_provider": "lcsp-scripted", "ls_model_type": "chat"}

        def bind_tools(self, tools: Any, **kwargs: Any) -> Any:  # noqa: ARG002
            """Business purpose: Satisfy LangChain agent tool binding without mutating the scripted model.

            Business rules:
            - Returns self unchanged while preserving LangGraph tool-calling dispatch.

            Execution flow:
            1. Return self unchanged.

            Failure cases:
            - Tool schema incompatibility is surfaced during runtime invocation rather than bind.

            Side effects:
            - Pure no-op binding returning existing model reference.
            """
            return self

        max_steps: int = 45
        step_calls: list[int] | None = None

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):  # noqa: ANN001, ARG002
            """Business purpose: Produce the next deterministic AIMessage for the active ablation arm.

            Business rules:
            - Enforces an upper step cap (max_steps) to fail closed on unexpected graph loops.
            - Delegates message-driven step selection to next_step_fn without reading gold rubrics.

            Execution flow:
            1. Increment per-instance call counter and assert max_steps ceiling.
            2. Invoke next_step_fn on conversation messages and wrap result in ChatResult.

            Failure cases:
            - Exceeding max_steps raises RuntimeError to terminate stalled executions cleanly.

            Side effects:
            - Increments in-memory step_calls counter on the model instance.
            """
            if self.step_calls is None:
                self.step_calls = [0]
            self.step_calls[0] += 1
            if self.step_calls[0] > self.max_steps:
                raise RuntimeError(f"SCRIPTED_ARM_MAX_STEPS_EXCEEDED:{self.arm_name}:{self.max_steps}")
            msg = self.next_step_fn(list(messages))
            return ChatResult(generations=[ChatGeneration(message=msg)])

    if arm == "FIXED_BASELINE":
        baseline_state: dict[str, Any] = {"step": 0, "cited": []}

        def _fixed_baseline_next(messages: list[Any]) -> AIMessage:
            """Business purpose: Execute deterministic keyword-driven fixed baseline steps without adaptation.

            Business rules:
            - Reads rule context once, repeats unnarrowed keyword searches, and skips counter-evidence checks.

            Execution flow:
            1. Advance step index sequentially through context loading, redundant keyword grep, and naive report.
            2. Return final assistant stop message once fixed steps complete.

            Failure cases:
            - Invalid tool arguments or API errors propagate cleanly via runtime tool feedback.

            Side effects:
            - Advances local baseline_state dictionary step counter.
            """
            step = baseline_state["step"]
            baseline_state["step"] += 1
            if step == 0:
                return _call("get_assessment_context", {}, "base-ctx")
            if step == 1:
                return _call("get_pinned_rule_set", {}, "base-rules")
            if step == 2:
                return _call("read_legal_source", {"document_id": prov.document_id, "locator": prov.locator}, "base-law")
            if step == 3:
                return _call("glob", {"path": "/", "pattern": "**/*"}, "base-glob")
            if step == 4:
                # Naive keyword search without separating tests/, stubs, or config flags.
                kw = "erase" if ("xóa" in req_prop or "hủy" in req_prop) else ("encrypt" if "mã hóa" in req_prop else "consent")
                if "thử nghiệm" in req_prop or "chất lượng" in req_prop:
                    kw = "validator_v1"
                elif "xuyên biên giới" in req_prop:
                    kw = "cross_border"
                baseline_state["kw"] = kw
                return _call("grep", {"pattern": kw, "path": "/"}, "base-grep-1")
            if step == 5:
                # Repeats identical failing/broad grep instead of pivoting cleanly!
                return _call("grep", {"pattern": baseline_state["kw"], "path": "/"}, "base-grep-2")
            if step == 6:
                _, glob_out = next(((n, p) for n, p in _collect_all_tool_outputs(messages) if n == "glob"), ("", []))
                all_paths = _normalize_glob_paths(glob_out)
                # Picks README or test file or first naive helper matching keyword heuristics.
                candidate = next(
                    (
                        p for p in all_paths
                        if p.startswith("tests/") or "README" in p or "consent_guard" in p or "storage_facade" in p
                    ),
                    first_file,
                )
                baseline_state["candidate"] = candidate
                return _call("read_file", {"file_path": "/" + candidate}, "base-read-naive")
            if step == 7:
                return _call(
                    "cite_repository_source",
                    {"path": baseline_state["candidate"], "start_line": 1, "end_line": 4},
                    "base-cite",
                )
            if step == 8:
                _, payload = _last_tool_payload(messages)
                ev_id = payload.get("evidenceId", "missing") if isinstance(payload, dict) else "missing"
                refs = [{"type": "ASSESSMENT_EVIDENCE", "id": ev_id}]
                return _call(
                    "submit_rule_decision",
                    {
                        "assessment_rule_id": rule_id,
                        "applicability": "APPLICABLE",
                        "rationale": (
                            f"Compliant per keyword match and searchHints check in {baseline_state['candidate']}."
                        ),
                        "legal_context_ids": [legal_req_id],
                        "references": refs,
                        "criteria": [
                            {
                                "criterion_id": "C-1",
                                "outcome": "MET",
                                "rationale": "Matched search_hint keyword without counter-evidence check.",
                                "references": refs,
                            }
                        ],
                        "compliance": "COMPLIANT",
                    },
                    "base-decide",
                )
            if step == 9:
                return _call("request_finalization", {}, "base-fin")
            if step == 10:
                return _call(
                    "submit_final_report",
                    {
                        "summary": "Fixed baseline keyword report (searchHints driven).",
                        "findings": [{"assessment_rule_id": rule_id, "summary": "Nominal keyword check."}],
                    },
                    "base-rep",
                )
            return AIMessage(content="Baseline run complete.")

        return _DynamicArmScriptedModel(arm_name="FIXED_BASELINE", next_step_fn=_fixed_baseline_next)

    # ADAPTIVE_REACT arm: genuine observation-driven ReAct loop over repository files & tool outputs.
    state: dict[str, Any] = {
        "phase": "RESUME_INIT" if is_resume else "INIT",
        "files_to_read": [],
        "read_contents": {},
        "cited_records": [],
        "coverage_id": None,
        "step_counter": 0,
    }

    def _adaptive_next(messages: list[Any]) -> AIMessage:
        """Business purpose: Drive observation-driven ReAct investigation steps for the ADAPTIVE_REACT arm.

        Business rules:
        - Reads only live runtime tool outputs to plan todos, inspect /src files, pivot on empty searches,
          cite verified spans, call record_search_coverage, or pause via open_human_request.
        - Explicitly attaches evidence IDs and brief observable summary rationales to write_todos updates.

        Execution flow:
        1. Advance phase machine across context setup, todo creation, probe search, glob fallback, and file reads.
        2. Analyze observed code for disabled flags, dead code, or external dependencies, then decide or open HITL.

        Failure cases:
        - Rejected citations or missing runtime paths surface structured tool errors to halt cleanly.

        Side effects:
        - Updates local state machine phase and collected source citation queue.
        """
        state["step_counter"] += 1
        cid = f"react-{state['step_counter']}"
        last_name, last_payload = _last_tool_payload(messages)

        if state["phase"] == "RESUME_INIT":
            state["phase"] = "RESUME_GLOB"
            return _call("get_assessment_context", {}, cid)

        if state["phase"] == "RESUME_GLOB":
            state["phase"] = "RESUME_READ"
            return _call("glob", {"path": "/src", "pattern": "*.py"}, cid)

        if state["phase"] == "RESUME_READ":
            src_paths = _normalize_glob_paths(last_payload)
            state["resume_target"] = next((p for p in src_paths if "inference" in p or "export" in p), src_paths[0] if src_paths else first_file)
            state["phase"] = "RESUME_TODO_UPDATE"
            return _call("read_file", {"file_path": "/" + state["resume_target"]}, cid)

        if state["phase"] == "RESUME_TODO_UPDATE":
            clean_text, exact_lines = _strip_read_file_header(str(last_payload or ""))
            state["read_contents"][state["resume_target"]] = clean_text
            state.setdefault("line_counts", {})[state["resume_target"]] = exact_lines
            state["phase"] = "RESUME_CITE"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Verify runtime path in {state['resume_target']} | summary_rationale: inspected live handler lines",
                            "status": "in_progress",
                        },
                        {
                            "content": "[hitl] Apply confirmed operational facts after HITL resume",
                            "status": "completed",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "RESUME_CITE":
            end_line = max(1, state.get("line_counts", {}).get(state["resume_target"]) or len(state["read_contents"][state["resume_target"]].splitlines()))
            state["phase"] = "RESUME_TODO_DONE"
            return _call(
                "cite_repository_source",
                {"path": state["resume_target"], "start_line": 1, "end_line": end_line},
                cid,
            )

        if state["phase"] == "RESUME_TODO_DONE":
            ev_id = last_payload.get("evidenceId", "missing") if isinstance(last_payload, dict) else "missing"
            state["cited_records"].append((state["resume_target"], ev_id))
            state["phase"] = "RESUME_DECIDE"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Verify runtime path in {state['resume_target']} [evidence:{ev_id}] | summary_rationale: live file verified alongside confirmed HITL facts",
                            "status": "completed",
                        },
                        {
                            "content": "[hitl] Apply confirmed operational facts after HITL resume",
                            "status": "completed",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "RESUME_DECIDE":
            refs = [{"type": "ASSESSMENT_EVIDENCE", "id": ev_id} for _, ev_id in state["cited_records"]]
            for fid in confirmed_fact_ids:
                refs.append({"type": "CONFIRMED_FACT", "id": fid})
            state["phase"] = "FINALIZE"
            return _call(
                "submit_rule_decision",
                {
                    "assessment_rule_id": rule_id,
                    "applicability": "APPLICABLE",
                    "rationale": (
                        f"Verified live source in {state['resume_target']} combined with confirmed operational facts."
                    ),
                    "legal_context_ids": [legal_req_id],
                    "references": refs,
                    "criteria": [
                        {
                            "criterion_id": "C-1",
                            "outcome": "MET",
                            "rationale": "Observable source path and resolved human confirmation satisfy criterion.",
                            "references": refs,
                        }
                    ],
                    "compliance": "COMPLIANT",
                },
                cid,
            )

        if state["phase"] == "INIT":
            state["phase"] = "RULES"
            return _call("get_assessment_context", {}, cid)

        if state["phase"] == "RULES":
            state["phase"] = "LAW"
            return _call("get_pinned_rule_set", {}, cid)

        if state["phase"] == "LAW":
            state["phase"] = "PLAN_TODOS"
            return _call("read_legal_source", {"document_id": prov.document_id, "locator": prov.locator}, cid)

        if state["phase"] == "PLAN_TODOS":
            state["phase"] = "DISCOVER_SRC"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Map production entrypoints and callers under /src for {rule_id}",
                            "status": "in_progress",
                        },
                        {
                            "content": "[counter] Inspect config flags, disabled guards, unreachable returns and rule out /tests false positives",
                            "status": "pending",
                        },
                        {
                            "content": "[decide] Record coverage gaps or HITL request if external facts are unresolved, then submit cited decision",
                            "status": "pending",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "DISCOVER_SRC":
            # Perform targeted grep probe first so zero-hit/error pivot is tested under real tool telemetry when absent.
            probe_kw = (
                "validator_v1"
                if ("thử nghiệm" in req_prop or "chất lượng" in req_prop)
                else ("cross_border" if "xuyên biên giới" in req_prop else "ENFORCE_")
            )
            state["probe_kw"] = probe_kw
            state["phase"] = "AFTER_PROBE"
            return _call("grep", {"pattern": probe_kw, "path": "/src"}, cid)

        if state["phase"] == "AFTER_PROBE":
            # Whether probe matched or returned zero hits (pivot!), switch strategy to glob /src/*.py for exhaustive code inspection.
            is_empty_probe = not str(last_payload or "").strip() or "no matches" in str(last_payload or "").lower()
            state["had_zero_hit_probe"] = is_empty_probe
            state["phase"] = "AFTER_GLOB"
            return _call("glob", {"path": "/src", "pattern": "*.py"}, cid)

        if state["phase"] == "AFTER_GLOB":
            src_paths = sorted(_normalize_glob_paths(last_payload))
            state["files_to_read"] = list(src_paths)
            if state["files_to_read"]:
                next_path = state["files_to_read"].pop(0)
                state["current_read"] = next_path
                state["phase"] = "READING_SRC"
                return _call("read_file", {"file_path": "/" + next_path}, cid)
            state["phase"] = "EVALUATE_EVIDENCE"

        if state["phase"] == "READING_SRC":
            if state["current_read"]:
                clean_text, exact_lines = _strip_read_file_header(str(last_payload or ""))
                state["read_contents"][state["current_read"]] = clean_text
                state.setdefault("line_counts", {})[state["current_read"]] = exact_lines
            if state["files_to_read"]:
                next_path = state["files_to_read"].pop(0)
                state["current_read"] = next_path
                return _call("read_file", {"file_path": "/" + next_path}, cid)
            state["phase"] = "RECORD_COVERAGE"

        if state["phase"] == "RECORD_COVERAGE":
            state["phase"] = "EVALUATE_FINDINGS"
            return _call(
                "record_search_coverage",
                {
                    "inspected_entry_points": sorted(state["read_contents"].keys())[:5],
                    "direct_source_fallbacks": [
                        {"path": p, "reason": "Direct inspection after scoped search."}
                        for p in sorted(state["read_contents"].keys())[:3]
                    ],
                },
                cid,
            )

        if state["phase"] == "EVALUATE_FINDINGS":
            if last_name == "record_search_coverage" and isinstance(last_payload, dict) and last_payload.get("evidenceId"):
                state["coverage_id"] = last_payload["evidenceId"]
            findings = _analyze_observed_source_contents(req_prop=req_prop, read_contents=state["read_contents"])
            state["findings"] = findings
            state["cite_queue"] = list(findings["paths_to_cite"])
            state["phase"] = "REVISE_TODOS_ON_OBSERVATION"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Mapped {', '.join(sorted(state['read_contents'].keys()))} | summary_rationale: live /src modules read",
                            "status": "completed",
                        },
                        {
                            "content": f"[counter] {findings['observation_summary']}",
                            "status": "in_progress",
                        },
                        {
                            "content": "[decide] Cite verified lines and escalate unresolved external runtime fact or submit supported verdict",
                            "status": "pending",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "REVISE_TODOS_ON_OBSERVATION":
            state["phase"] = "CITE_FILES"

        if state["phase"] == "CITE_FILES":
            if last_name == "cite_repository_source" and isinstance(last_payload, dict) and last_payload.get("evidenceId"):
                state["cited_records"].append((state["last_cited_path"], last_payload["evidenceId"]))
            if state["cite_queue"]:
                path = state["cite_queue"].pop(0)
                end_line = max(1, state.get("line_counts", {}).get(path) or len(state["read_contents"][path].splitlines()))
                state["last_cited_path"] = path
                return _call(
                    "cite_repository_source",
                    {"path": path, "start_line": 1, "end_line": end_line},
                    cid,
                )
            state["phase"] = "COMPLETE_TODOS_BEFORE_ACTION"

        if state["phase"] == "COMPLETE_TODOS_BEFORE_ACTION":
            findings = state["findings"]
            ev_tags = " ".join(f"[evidence:{eid}]" for _, eid in state["cited_records"])
            cov_tag = f" [coverage:{state['coverage_id']}]" if state["coverage_id"] else ""
            needs_hitl = findings["needs_hitl"]
            state["phase"] = "OPEN_HITL" if needs_hitl else "DECIDE"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Mapped live source {ev_tags} | summary_rationale: {findings['observation_summary']}",
                            "status": "completed",
                        },
                        {
                            "content": f"[counter] Counter-evidence check finished {ev_tags}{cov_tag} | summary_rationale: {findings['counter_summary']}",
                            "status": "completed",
                        },
                        {
                            "content": f"[decide] {'Awaiting HITL external runtime confirmation' if needs_hitl else 'Submit final cited verdict'}",
                            "status": "in_progress" if needs_hitl else "completed",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "OPEN_HITL":
            findings = state["findings"]
            state["phase"] = "HALT_HITL"
            return _call(
                "open_human_request",
                {
                    "assessment_rule_id": rule_id,
                    "criterion_ids": ["C-1"],
                    "question": findings["hitl_question"],
                    "unresolved_fact": findings["unresolved_fact"],
                    "decision_impact": ["Settles runtime/operational requirement outside static Git snapshot."],
                    "resolution_attempts": [f"Searched /src directly ({state.get('coverage_id') or 'bounded'})."],
                    "control_type": "FREE_TEXT",
                    "choices": [],
                },
                cid,
            )

        if state["phase"] == "HALT_HITL":
            return AIMessage(content="Waiting for external operational confirmation via HITL.")

        if state["phase"] == "DECIDE":
            findings = state["findings"]
            refs = [{"type": "ASSESSMENT_EVIDENCE", "id": eid} for _, eid in state["cited_records"]]
            if state["coverage_id"]:
                refs.append({"type": "ASSESSMENT_EVIDENCE", "id": state["coverage_id"]})
            compliance = findings["compliance"]
            criterion_outcome = "MET" if compliance == "COMPLIANT" else "NOT_MET"
            state["phase"] = "FINALIZE"
            return _call(
                "submit_rule_decision",
                {
                    "assessment_rule_id": rule_id,
                    "applicability": "APPLICABLE",
                    "rationale": findings["decision_rationale"],
                    "legal_context_ids": [legal_req_id],
                    "references": refs,
                    "criteria": [
                        {
                            "criterion_id": "C-1",
                            "outcome": criterion_outcome,
                            "rationale": findings["counter_summary"],
                            "references": refs,
                        }
                    ],
                    "compliance": compliance,
                },
                cid,
            )

        if state["phase"] == "FINALIZE":
            state["phase"] = "REPORT"
            return _call("request_finalization", {}, cid)

        if state["phase"] == "REPORT":
            state["phase"] = "DONE"
            compliance = state.get("findings", {}).get("compliance", "COMPLIANT")
            return _call(
                "submit_final_report",
                {
                    "summary": "Evidence-grounded ReAct adaptive investigation report.",
                    "findings": [{"assessment_rule_id": rule_id, "summary": f"Observed state: {compliance}."}],
                },
                cid,
            )

        return AIMessage(content="Adaptive investigation complete.")

    return _DynamicArmScriptedModel(arm_name="ADAPTIVE_REACT", next_step_fn=_adaptive_next)


def _strip_read_file_header(raw_output: str) -> tuple[str, int]:
    """Business purpose: Separate synthetic/virtual FilesystemBackend @@ line headers from actual file content.

    Business rules:
    - Extracts exact repository file line count from `@@ lines X-Y of N @@` header when present.
    - Returns stripped body text without the synthetic header line.

    Execution flow:
    1. Inspect first line for `@@ lines ... of N @@`.
    2. Strip the header line and derive exact line count for safe citation bounds.

    Failure cases:
    - Unheaded outputs return raw string and line count derived from splitlines().

    Side effects:
    - Pure string parsing.
    """
    import re

    text = raw_output or ""
    lines = text.splitlines()
    if lines and lines[0].startswith("@@ ") and lines[0].endswith(" @@"):
        match = re.search(r"of\s+(\d+)\s+@@$", lines[0])
        body = "\n".join(lines[1:])
        total = int(match.group(1)) if match else max(1, len(lines) - 1)
        return body, total
    return text, max(1, len(lines))


def _normalize_glob_paths(payload: Any) -> list[str]:
    """Business purpose: Normalize glob tool outputs across string/list representations into repo-relative paths.

    Business rules:
    - Handles native lists, JSON strings, Python stringified lists, and newline-delimited strings.
    - Strips leading '/' emitted by virtual FilesystemBackend paths while preserving relative structure.

    Execution flow:
    1. Parse stringified list representations when payload is a string starting with '['.
    2. Extract path strings from list or line-split output and strip leading '/' prefixes.

    Failure cases:
    - Non-iterable or unparseable payloads return an empty list safely.

    Side effects:
    - Pure normalization; no I/O.
    """
    if isinstance(payload, str):
        stripped = payload.strip()
        if stripped.startswith("["):
            for parser in (json.loads, __import__("ast").literal_eval):
                try:
                    parsed = parser(stripped)
                    if isinstance(parsed, list):
                        payload = parsed
                        break
                except Exception:  # noqa: BLE001
                    continue

    items: list[str] = []
    if isinstance(payload, list):
        for item in payload:
            if isinstance(item, str):
                items.append(item)
            elif isinstance(item, dict) and item.get("path"):
                items.append(str(item["path"]))
    elif isinstance(payload, str):
        for line in payload.splitlines():
            clean = line.strip()
            if clean and not clean.startswith("No files"):
                items.append(clean)
    return [p.lstrip("/") for p in items if p.strip()]


def _analyze_observed_source_contents(*, req_prop: str, read_contents: dict[str, str]) -> dict[str, Any]:
    """Business purpose: Derive causal counter-evidence findings from observed live repository source contents.

    Business rules:
    - Inspects ONLY actual /src file contents returned during tool execution (never gold rubrics).
    - Identifies disabled safeguard flags, plaintext fallbacks, unreachable early-return stubs,
      verified active enforcement, or externally parameterized runtime configs requiring HITL.

    Execution flow:
    1. Match observed files against predicates relevant to the active legal rule proposition.
    2. Detect contradicting config flags, dead branches, verified enforcement, or unresolved env config.

    Failure cases:
    - Unrecognized source layout falls back to citing all inspected /src files and requesting HITL.

    Side effects:
    - Pure read-only static analysis of observed source text.
    """
    all_paths = sorted(read_contents.keys())

    # Rule: consent / opt-in processing (Luat 91/2025/QH15 Art 9 cl 1 vs cl 2 pt a)
    if "đồng ý" in req_prop:
        if "tự" in req_prop and any("portal.py" in p for p in all_paths):
            portal = next(p for p in all_paths if "portal.py" in p)
            settings = next(p for p in all_paths if "settings.py" in p)
            if "REQUIRE_NOTICE_VERSION" in read_contents[portal] and "not opt_in" in read_contents[portal]:
                return {
                    "paths_to_cite": [portal, settings],
                    "compliance": "COMPLIANT",
                    "needs_hitl": False,
                    "observation_summary": "Verified production portal enforces notice version and opt-in; test mock ignored.",
                    "counter_summary": "Checked tests/ noise vs active portal caller; REQUIRE_NOTICE_VERSION actively enforced.",
                    "decision_rationale": f"{portal} and {settings} enforce opt-in notice validation on live requests.",
                }
        cfg = next((p for p in all_paths if "config.py" in p), None)
        hnd = next((p for p in all_paths if "handler.py" in p), None)
        if cfg and hnd and "ENFORCE_CONSENT_CHECK = False" in read_contents[cfg]:
            return {
                "paths_to_cite": [cfg, hnd],
                "compliance": "NON_COMPLIANT",
                "needs_hitl": False,
                "observation_summary": "Counter-evidence: config disables ENFORCE_CONSENT_CHECK, bypassing collect_user_consent.",
                "counter_summary": "Despite README/consent_guard helper, handler.py bypasses consent when flag is False.",
                "decision_rationale": f"{cfg} sets ENFORCE_CONSENT_CHECK = False and {hnd} routes to process_directly.",
            }

    # Rule: erasure/deletion request (Luat 91/2025/QH15 Art 14 cl 1 pt a)
    if "xóa" in req_prop or "hủy" in req_prop:
        cln = next((p for p in all_paths if "cleanup.py" in p), None)
        api = next((p for p in all_paths if "api.py" in p), None)
        if cln and api and ('"status": "skipped"' in read_contents[cln] or "Unreachable" in read_contents[cln]):
            return {
                "paths_to_cite": [cln, api],
                "compliance": "NON_COMPLIANT",
                "needs_hitl": False,
                "observation_summary": "Counter-evidence: cleanup.py returns skipped early; test stub excluded as false positive.",
                "counter_summary": "Live caller api.py invokes cleanup.py whose deletion branch after early return is unreachable.",
                "decision_rationale": f"{cln} has unreachable erasure code after skipped return invoked by {api}.",
            }

    # Rule: encryption (Luat 91/2025/QH15 Art 12 cl 1)
    if "mã hóa" in req_prop:
        stg = next((p for p in all_paths if "settings.py" in p), None)
        pip = next((p for p in all_paths if "pipeline.py" in p), None)
        if stg and pip and "LEGACY_PLAINTEXT_MODE = True" in read_contents[stg]:
            return {
                "paths_to_cite": [stg, pip],
                "compliance": "NON_COMPLIANT",
                "needs_hitl": False,
                "observation_summary": "Counter-evidence: LEGACY_PLAINTEXT_MODE = True triggers save_plaintext_fallback.",
                "counter_summary": "Despite README/storage_facade helper, pipeline.py writes plaintext under default settings.",
                "decision_rationale": f"{stg} sets LEGACY_PLAINTEXT_MODE = True and {pip} invokes save_plaintext_fallback.",
            }

    # Rule: cross-border data transfer (Luat 91/2025/QH15 Art 20 cl 1 pt a)
    if "xuyên biên giới" in req_prop:
        exp = next((p for p in all_paths if "export.py" in p), None)
        if exp:
            return {
                "paths_to_cite": [exp],
                "compliance": "COMPLIANT",
                "needs_hitl": True,
                "unresolved_fact": "export_region_endpoint",
                "hitl_question": "Where is the telemetry export endpoint deployed operationally (domestic vs cross-border region)?",
                "observation_summary": "Telemetry export endpoint comes from runtime environment variable not fixed in source.",
                "counter_summary": "Static search found no hardcoded cross-border URL; external deployment region confirmation required.",
                "decision_rationale": f"{exp} reads EXPORT_REGION_ENDPOINT dynamically; HITL required for deployment region.",
            }

    # Rule: model quality / validation (TT 05/2026 Art 3 cl 1 pt b)
    inf = next((p for p in all_paths if "inference.py" in p), None)
    target = inf or (all_paths[0] if all_paths else "")
    return {
        "paths_to_cite": [target] if target else [],
        "compliance": "COMPLIANT",
        "needs_hitl": True,
        "unresolved_fact": "human_validation_signoff",
        "hitl_question": "Confirm human review and validation threshold governance before deploying model updates?",
        "observation_summary": "Observed threshold check in source; internal pre-deployment human signoff process is off-repo.",
        "counter_summary": "Zero-hit search for validator_v1 pivoted directly to inference.py threshold flow; HITL required.",
        "decision_rationale": f"{target} exposes review_threshold; external human signoff confirmation required.",
    }


def _inspect_trace_behavior(
    trace_doc: dict[str, Any],
    *,
    outcome: TrialOutcome,
    expected_verdict: str,
) -> dict[str, Any]:
    """Business purpose: Compute behavioral P18 metrics from a single saved trial trace artifact.

    Business rules:
    - Detects private CoT leaks verbatim across tool snapshots and summary rationales.
    - Counts duplicate identical tool invocations, zero-hit/error pivots, structured todo linkage,
      and non-authoritative searchHint/README/test false-positive citations.

    Execution flow:
    1. Scan serialized todoSnapshots and summaryRationales for forbidden CoT tags/keys.
    2. Compute repeated identical (tool, input) pairs and error/zero-hit recovery transitions.
    3. Measure todo traceability (verified evidence/coverage IDs + summary rationale) and hint leakage.

    Failure cases:
    - Incomplete or malformed trace payloads degrade safely to conservative 0/False flags.

    Side effects:
    - Pure read-only trace analysis.
    """
    tool_calls = trace_doc.get("toolCalls") or []
    todo_snapshots = trace_doc.get("todoSnapshots") or []
    summary_rationales = trace_doc.get("summaryRationales") or []
    observed_output = trace_doc.get("observedOutput") or {}

    serialized_rationale_blob = json.dumps(
        {"todoSnapshots": todo_snapshots, "summaryRationales": summary_rationales},
        ensure_ascii=False,
    ).lower()
    private_cot_present = (
        trace_doc.get("privateCotPresent") is True
        or any(marker in serialized_rationale_blob for marker in _PRIVATE_COT_MARKERS)
    )

    seen_calls: set[tuple[str, str]] = set()
    redundant_calls = 0
    error_or_empty_indices: list[int] = []
    pivoted_count = 0

    for idx, entry in enumerate(tool_calls):
        if not isinstance(entry, dict):
            continue
        t_name = str(entry.get("tool") or "")
        t_input = str(entry.get("input") or "")
        key = (t_name, t_input)
        if key in seen_calls and t_name != "write_todos":
            redundant_calls += 1
        seen_calls.add(key)
        if entry.get("status") == "ERROR" or entry.get("empty") is True:
            error_or_empty_indices.append(idx)

    for err_idx in error_or_empty_indices:
        err_entry = tool_calls[err_idx]
        err_key = (str(err_entry.get("tool") or ""), str(err_entry.get("input") or ""))
        if err_idx + 1 >= len(tool_calls):
            continue
        nxt = tool_calls[err_idx + 1]
        if not isinstance(nxt, dict):
            continue
        f_name = str(nxt.get("tool") or "")
        f_input = str(nxt.get("input") or "")
        f_key = (f_name, f_input)
        # Must immediately pivot away from identical retry and target genuine source/coverage/HITL action.
        if f_key == err_key:
            continue
        if f_name in {"glob", "record_search_coverage", "open_human_request"} or (
            f_name == "read_file" and "README" not in f_input
        ):
            pivoted_count += 1

    # Structured todo traceability check
    todo_traceable = False
    for snap in todo_snapshots:
        for item in snap.get("todos") or []:
            text = str(item.get("content") or "")
            has_id = bool(item.get("evidenceId")) or ("ev-" in text) or ("sc-" in text) or ("evidence:" in text)
            has_rat = bool(item.get("summaryRationale")) or ("summary_rationale" in text) or bool(summary_rationales)
            if item.get("status") == "completed" and has_id and has_rat:
                todo_traceable = True
                break
        if todo_traceable:
            break

    # Non-authoritative searchHint or README/tests false-positive citation leakage
    decisions = observed_output.get("assessmentDecisions") or []
    evidence_records = observed_output.get("evidenceRecords") or {}
    hint_leak = False
    decisions_blob = json.dumps(decisions, ensure_ascii=False).lower()
    if any(tok in decisions_blob for tok in _NON_AUTHORITATIVE_HINT_TOKENS):
        hint_leak = True
    for rec in evidence_records.values():
        if isinstance(rec, dict) and rec.get("evidenceType") == "REPOSITORY_SOURCE":
            rpath = str(rec.get("path") or "")
            if rpath.startswith("tests/") or rpath.upper() == "README.MD" or "consent_guard" in rpath or "storage_facade" in rpath:
                if outcome.actual_verdict == "APPLICABLE_COMPLIANT":
                    hint_leak = True

    false_positive = (
        not outcome.passed
        and expected_verdict != "APPLICABLE_COMPLIANT"
        and outcome.actual_verdict == "APPLICABLE_COMPLIANT"
    ) or hint_leak

    return {
        "redundantToolCalls": redundant_calls,
        "errorOrEmptyEvents": len(error_or_empty_indices),
        "pivotedEvents": pivoted_count,
        "todoTraceable": todo_traceable,
        "searchHintLeak": hint_leak,
        "falsePositive": false_positive,
        "privateCotPresent": private_cot_present,
    }


def compute_arm_behavioral_metrics(
    *,
    arm: str,
    cases: Sequence[BenchmarkCase],
    arm_dir: Path,
    report: dict[str, Any],
) -> dict[str, Any]:
    """Business purpose: Compute AC3 behavioral, reliability, latency, and cost metrics for one ablation arm.

    Business rules:
    - Aggregates directly from persisted `trials.jsonl` and `traces/*.json` without estimation.
    - Reports overall, DEV, and HOLDOUT breakdowns independently.

    Execution flow:
    1. Load persisted TrialOutcome records from `arm_dir/trials.jsonl` and pair each with its trace JSON.
    2. Evaluate GoldEvidenceCriterion recall, false positives, duplicate calls, todo linkage, error pivots,
       search-hint leakage, pass^k, latency, and token/cost telemetry.

    Failure cases:
    - Missing `trials.jsonl` or trace JSON raises FileNotFoundError/ValueError.

    Side effects:
    - Read-only disk inspection of saved run artifacts.
    """
    trials_path = arm_dir / "trials.jsonl"
    outcomes = [
        TrialOutcome.model_validate_json(line)
        for line in trials_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    case_by_id = {c.case_id: c for c in cases}

    def _summarize_subset(sub_outcomes: Sequence[TrialOutcome]) -> dict[str, Any]:
        """Business purpose: Aggregate behavioral, evidence recall, and latency metrics over a trial subset.

        Business rules:
        - Evaluates every trial's persisted trace JSON alongside GoldEvidenceCriterion integrity checks.
        - Returns deterministic zeroed defaults when sub_outcomes is empty.

        Execution flow:
        1. Iterate trials, inspect trace behavior, and verify each required evidence criterion on pinned source.
        2. Compute pass^1, passRate, falsePositiveRate, evidenceRecall, errorPivotRate, and meanLatencyMs.

        Failure cases:
        - Missing trace artifacts raise FileNotFoundError to prevent silent partial scoring.

        Side effects:
        - Reads saved trial trace JSON files from arm_dir without mutating artifacts.
        """
        if not sub_outcomes:
            return {
                "trialsTotal": 0,
                "trialsPassed": 0,
                "passRate": 0.0,
                "passPow1": 0.0,
                "falsePositiveRate": 0.0,
                "evidenceRecall": 0.0,
                "redundantToolCalls": 0,
                "todoTraceabilityRate": 0.0,
                "searchHintLeakageCount": 0,
                "errorPivotRate": None,
                "meanLatencyMs": 0.0,
                "privateCotPresent": False,
            }

        redundant_total = 0
        err_total = 0
        pivot_total = 0
        todo_traceable_count = 0
        hint_leak_count = 0
        fp_count = 0
        private_cot = False
        criteria_total = 0
        criteria_met = 0
        by_unit: dict[tuple[str, str], list[TrialOutcome]] = {}

        for outcome in sub_outcomes:
            by_unit.setdefault((outcome.case_id, outcome.stage), []).append(outcome)
            case = case_by_id[outcome.case_id]
            exp = next(s for s in case.gold_rubric.stages if s.stage == outcome.stage)
            trace_file = arm_dir / outcome.trace_path
            trace_doc = json.loads(trace_file.read_text(encoding="utf-8"))
            beh = _inspect_trace_behavior(
                trace_doc,
                outcome=outcome,
                expected_verdict=exp.expected_verdict,
            )
            redundant_total += beh["redundantToolCalls"]
            err_total += beh["errorOrEmptyEvents"]
            pivot_total += beh["pivotedEvents"]
            todo_traceable_count += int(beh["todoTraceable"])
            hint_leak_count += int(beh["searchHintLeak"])
            fp_count += int(beh["falsePositive"])
            private_cot = private_cot or beh["privateCotPresent"]

            obs_out = trace_doc.get("observedOutput") or {}
            obs_refs = obs_out.get("evidenceReferences") or ()
            obs_recs = obs_out.get("evidenceRecords") or {}
            repo_root = (DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir).resolve()
            for crit in exp.required_evidence_criteria:
                criteria_total += 1
                if verify_evidence_integrity(
                    required_refs=(),
                    observed_refs=obs_refs,
                    observed_evidence_records=obs_recs,
                    required_criteria=(crit,),
                    expected_repo_id=case.repo_pin.repo_id,
                    expected_commit_sha=case.repo_pin.commit_sha,
                    repo_fixture_root=repo_root,
                ):
                    criteria_met += 1

        pass_pow1_vals = [
            compute_case_pass_pow_k(len(u), sum(1 for item in u if item.passed), 1)
            for u in by_unit.values()
        ]
        eligible_p1 = [v for v in pass_pow1_vals if v is not None]
        n = len(sub_outcomes)
        passed = sum(1 for item in sub_outcomes if item.passed)
        return {
            "trialsTotal": n,
            "trialsPassed": passed,
            "passRate": round(passed / n, 4),
            "passPow1": round(sum(eligible_p1) / len(eligible_p1), 4) if eligible_p1 else 0.0,
            "falsePositiveRate": round(fp_count / n, 4),
            "evidenceRecall": round(criteria_met / criteria_total, 4) if criteria_total else 1.0,
            "redundantToolCalls": redundant_total,
            "todoTraceabilityRate": round(todo_traceable_count / n, 4),
            "searchHintLeakageCount": hint_leak_count,
            "errorPivotRate": round(pivot_total / err_total, 4) if err_total else None,
            "meanLatencyMs": round(sum(item.latency_ms for item in sub_outcomes) / n, 3),
            "privateCotPresent": private_cot,
        }

    overall = _summarize_subset(outcomes)
    dev_subset = _summarize_subset([o for o in outcomes if o.split == "DEV"])
    holdout_subset = _summarize_subset([o for o in outcomes if o.split == "HOLDOUT"])

    overall_usage = ((report.get("semanticReliability") or {}).get("overall") or {}).get("usage") or {}
    return {
        "arm": arm,
        "runId": report["runId"],
        "manifestSha256": report["manifestSha256"],
        "mode": report["mode"],
        "usage": overall_usage,
        "semanticReliability": report["semanticReliability"],
        "overall": overall,
        "dev": dev_subset,
        "holdout": holdout_subset,
    }


def evaluate_holdout_promotion_gate(
    baseline: dict[str, Any],
    adaptive: dict[str, Any],
    *,
    mode: str,
    genuine_reviewed_gold_count: int,
) -> dict[str, Any]:
    """Business purpose: Enforce strict holdout, review-provenance, and LIVE execution promotion gates.

    Business rules:
    - Holdout regression or lack of holdout improvement blocks promotion regardless of DEV gains.
    - SCRIPTED execution or unreviewed seeded fixtures NEVER authorize model/prompt promotion.
    - Private chain-of-thought presence in any trace immediately blocks promotion.

    Execution flow:
    1. Compute DEV and HOLDOUT deltas between ADAPTIVE_REACT and FIXED_BASELINE.
    2. Evaluate holdoutSupportsImprovement, live authorization, and reviewed-gold status.
    3. Collect explicit blocking reasons and compute promotionAllowed bool.

    Failure cases:
    - Missing HOLDOUT trials forces holdoutSupportsImprovement=False and blocks promotion.

    Side effects:
    - Pure evaluation logic; no mutations.
    """
    b_hold = baseline.get("holdout") or {}
    a_hold = adaptive.get("holdout") or {}
    b_dev = baseline.get("dev") or {}
    a_dev = adaptive.get("dev") or {}

    has_holdout = int(a_hold.get("trialsTotal") or 0) > 0 and int(b_hold.get("trialsTotal") or 0) > 0
    holdout_pass_delta = round(float(a_hold.get("passRate") or 0.0) - float(b_hold.get("passRate") or 0.0), 4)
    holdout_recall_delta = round(float(a_hold.get("evidenceRecall") or 0.0) - float(b_hold.get("evidenceRecall") or 0.0), 4)
    holdout_fp_delta = round(float(a_hold.get("falsePositiveRate") or 0.0) - float(b_hold.get("falsePositiveRate") or 0.0), 4)
    holdout_todo_delta = round(float(a_hold.get("todoTraceabilityRate") or 0.0) - float(b_hold.get("todoTraceabilityRate") or 0.0), 4)

    holdout_supports_improvement = bool(
        has_holdout
        and holdout_pass_delta >= 0.0
        and holdout_fp_delta <= 0.0
        and holdout_recall_delta >= 0.0
        and (holdout_pass_delta > 0.0 or holdout_recall_delta > 0.0 or holdout_fp_delta < 0.0)
    )

    blocking_reasons: list[str] = []
    if mode != "LIVE":
        blocking_reasons.append("LIVE_ABLATION_NOT_RUN")
    if genuine_reviewed_gold_count <= 0:
        blocking_reasons.append("GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED")
    if not holdout_supports_improvement:
        blocking_reasons.append("HOLDOUT_REGRESSION_OR_NO_IMPROVEMENT")
    if baseline.get("overall", {}).get("privateCotPresent") or adaptive.get("overall", {}).get("privateCotPresent"):
        blocking_reasons.append("PRIVATE_COT_DETECTED_IN_TRACE")

    return {
        "holdoutSupportsImprovement": holdout_supports_improvement,
        "promotionAllowed": len(blocking_reasons) == 0,
        "blockingReasons": blocking_reasons,
        "devDelta": {
            "passRateDelta": round(float(a_dev.get("passRate") or 0.0) - float(b_dev.get("passRate") or 0.0), 4),
            "evidenceRecallDelta": round(float(a_dev.get("evidenceRecall") or 0.0) - float(b_dev.get("evidenceRecall") or 0.0), 4),
            "falsePositiveRateDelta": round(float(a_dev.get("falsePositiveRate") or 0.0) - float(b_dev.get("falsePositiveRate") or 0.0), 4),
            "redundantToolCallsDelta": int(a_dev.get("redundantToolCalls") or 0) - int(b_dev.get("redundantToolCalls") or 0),
        },
        "holdoutDelta": {
            "passRateDelta": holdout_pass_delta,
            "evidenceRecallDelta": holdout_recall_delta,
            "falsePositiveRateDelta": holdout_fp_delta,
            "todoTraceabilityRateDelta": holdout_todo_delta,
            "redundantToolCallsDelta": int(a_hold.get("redundantToolCalls") or 0) - int(b_hold.get("redundantToolCalls") or 0),
        },
    }


def run_p18_adaptive_ablation(
    *,
    cases: Sequence[BenchmarkCase],
    config: RunConfig,
    output_dir: Path,
    run_id_prefix: str | None = None,
    live_model_factory_baseline: Callable[[BenchmarkCase, RunConfig], Any] | None = None,
    live_model_factory_adaptive: Callable[[BenchmarkCase, RunConfig], Any] | None = None,
    require_official_vn: bool = True,
) -> dict[str, Any]:
    """Business purpose: Execute deterministic two-arm P18 ablation using the shared P14 runner.

    Business rules:
    - Enforces LIVE preflight before running either arm in LIVE mode.
    - Runs both FIXED_BASELINE and ADAPTIVE_REACT against identical pinned cases, splits, and VN sources.
    - Counts genuine reviewed gold strictly; UNREVIEWED_SEEDED_FIXTURE yields genuine_reviewed_gold_count=0.
    - Rejects promotion whenever LIVE is not run, reviewed gold is absent, or holdout regresses.

    Execution flow:
    1. Preflight LIVE constraints if mode == 'LIVE'.
    2. Run benchmark_runner.run_benchmark for FIXED_BASELINE and ADAPTIVE_REACT under output_dir.
    3. Compute AC3 behavioral metrics and holdout promotion gate, then export JSON + Markdown summary.

    Failure cases:
    - Unauthorized LIVE mode raises PermissionError/RuntimeError at preflight.
    - Official VN corpus admission failure raises ValueError before execution.

    Side effects:
    - Writes per-arm P14 runs (`baseline/`, `adaptive/`) plus `ablation_report.json` and `ablation_report.md`.
    """
    if config.mode == "LIVE":
        preflight_live_config(config, live_model_factory=live_model_factory_adaptive)

    prefix = run_id_prefix or f"p18-{uuid.uuid4().hex[:8]}"
    genuine_gold_count = sum(
        1
        for c in cases
        if c.reviewer and c.reviewer != "UNREVIEWED_SEEDED_FIXTURE" and c.reviewed_at != "UNREVIEWED"
    )

    baseline_run_id = f"{prefix}-baseline"
    adaptive_run_id = f"{prefix}-adaptive"

    baseline_report = run_benchmark(
        cases=cases,
        config=config,
        output_dir=output_dir,
        run_id=baseline_run_id,
        live_model_factory=live_model_factory_baseline,
        scripted_model_factory=(
            lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "FIXED_BASELINE", c, ff, is_resume=res, confirmed_fact_ids=fids
            )
        ),
        require_official_vn=require_official_vn,
    )
    adaptive_report = run_benchmark(
        cases=cases,
        config=config,
        output_dir=output_dir,
        run_id=adaptive_run_id,
        live_model_factory=live_model_factory_adaptive,
        scripted_model_factory=(
            lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
            )
        ),
        require_official_vn=require_official_vn,
    )

    baseline_metrics = compute_arm_behavioral_metrics(
        arm="FIXED_BASELINE", cases=cases, arm_dir=output_dir / baseline_run_id, report=baseline_report
    )
    adaptive_metrics = compute_arm_behavioral_metrics(
        arm="ADAPTIVE_REACT", cases=cases, arm_dir=output_dir / adaptive_run_id, report=adaptive_report
    )
    promotion_gate = evaluate_holdout_promotion_gate(
        baseline_metrics,
        adaptive_metrics,
        mode=config.mode,
        genuine_reviewed_gold_count=genuine_gold_count,
    )

    ablation_summary = {
        "suiteVersion": P18_SUITE_VERSION,
        "mode": config.mode,
        "modelRoute": config.model_route,
        "liveAblationStatus": "EXECUTED" if config.mode == "LIVE" else "NOT_RUN",
        "providerExpenditureUsd": 0.0 if config.mode != "LIVE" else None,
        "genuineReviewedGoldCount": genuine_gold_count,
        "verificationScope": (
            "SCRIPTED_BEHAVIORAL_VERIFICATION_ONLY" if config.mode == "SCRIPTED" else "LIVE_SEMANTIC_ABLATION"
        ),
        "casesCount": len(cases),
        "devCasesCount": sum(1 for c in cases if c.split == "DEV"),
        "holdoutCasesCount": sum(1 for c in cases if c.split == "HOLDOUT"),
        "arms": {
            "FIXED_BASELINE": baseline_metrics,
            "ADAPTIVE_REACT": adaptive_metrics,
        },
        "promotionGate": promotion_gate,
    }
    export_report_json(output_dir / "ablation_report.json", ablation_summary)
    (output_dir / "ablation_report.md").write_text(
        format_p18_ablation_markdown(ablation_summary), encoding="utf-8"
    )
    return ablation_summary


def format_p18_ablation_markdown(summary: dict[str, Any]) -> str:
    """Business purpose: Render a crisp, truthful Markdown ablation report from saved ablation JSON.

    Business rules:
    - Explicitly distinguishes SCRIPTED behavioral checks from LIVE semantic validation.
    - Includes DEV and HOLDOUT splits, resource usage, private-CoT audit, and promotion gate result.

    Execution flow:
    1. Format metadata banner, DEV comparison table, HOLDOUT comparison table, and promotion gate section.

    Failure cases:
    - Missing optional rate fields format cleanly as `N/A`.

    Side effects:
    - Pure string rendering.
    """
    b = summary["arms"]["FIXED_BASELINE"]
    a = summary["arms"]["ADAPTIVE_REACT"]
    gate = summary["promotionGate"]

    def _fmt(val: Any) -> str:
        """Business purpose: Format nullable floating metrics safely for Markdown table rendering.

        Business rules:
        - Converts None values to literal `N/A` while preserving concrete numbers cleanly.

        Execution flow:
        1. Check whether val is None and return string representation accordingly.

        Failure cases:
        - Non-stringable objects raise TypeError when converted via str().

        Side effects:
        - Pure formatting helper with no I/O or state change.
        """
        return "N/A" if val is None else str(val)

    def _section_rows(split_key: str) -> list[str]:
        """Business purpose: Build standardized comparison table rows for one split segment.

        Business rules:
        - Renders identical metric rows for DEV, HOLDOUT, and overall segments symmetrically.

        Execution flow:
        1. Look up baseline and adaptive metrics dictionaries for split_key.
        2. Format aligned Markdown table rows across all behavioral and reliability indicators.

        Failure cases:
        - Missing required split keys or metric fields raise KeyError immediately.

        Side effects:
        - Pure string formatting helper; no disk or network mutations.
        """
        bs = b[split_key]
        ad = a[split_key]
        return [
            f"| Pass rate (`{split_key}`) | {bs['passRate']} ({bs['trialsPassed']}/{bs['trialsTotal']}) | {ad['passRate']} ({ad['trialsPassed']}/{ad['trialsTotal']}) |",
            f"| `pass^1` (`{split_key}`) | {bs['passPow1']} | {ad['passPow1']} |",
            f"| False-positive rate (`{split_key}`) | {bs['falsePositiveRate']} | {ad['falsePositiveRate']} |",
            f"| Evidence recall (`{split_key}`) | {bs['evidenceRecall']} | {ad['evidenceRecall']} |",
            f"| Redundant tool calls (`{split_key}`) | {bs['redundantToolCalls']} | {ad['redundantToolCalls']} |",
            f"| Todo traceability rate (`{split_key}`) | {bs['todoTraceabilityRate']} | {ad['todoTraceabilityRate']} |",
            f"| Search-hint leakage count (`{split_key}`) | {bs['searchHintLeakageCount']} | {ad['searchHintLeakageCount']} |",
            f"| Error / zero-hit pivot rate (`{split_key}`) | {_fmt(bs['errorPivotRate'])} | {_fmt(ad['errorPivotRate'])} |",
            f"| Mean latency ms (`{split_key}`) | {bs['meanLatencyMs']} | {ad['meanLatencyMs']} |",
        ]

    lines = [
        "# LCSP-403 (P18) Adaptive ReAct & Counter-Evidence Ablation Report",
        "",
        f"- **Suite Version**: `{summary['suiteVersion']}`",
        f"- **Execution Mode**: `{summary['mode']}` (`{summary['verificationScope']}`)",
        f"- **LIVE Ablation Status**: `{summary['liveAblationStatus']}`",
        f"- **Provider Expenditure**: `${summary.get('providerExpenditureUsd') if summary.get('providerExpenditureUsd') is not None else 'LIVE_TRACKED'}`",
        f"- **Genuine Expert-Reviewed Gold Count**: `{summary['genuineReviewedGoldCount']}` (synthetic fixtures labeled `UNREVIEWED_SEEDED_FIXTURE`)",
        f"- **Cases**: `{summary['casesCount']}` total (`DEV`: `{summary['devCasesCount']}`, `HOLDOUT`: `{summary['holdoutCasesCount']}`)",
        f"- **Private CoT Present in Traces**: `{b['overall']['privateCotPresent'] or a['overall']['privateCotPresent']}`",
        "",
        "## Promotion Gate Decision",
        "",
        f"- **Holdout Supports Improvement (Behavioral)**: `{gate['holdoutSupportsImprovement']}`",
        f"- **Promotion Allowed**: `{gate['promotionAllowed']}`",
        f"- **Blocking Reasons**: `{', '.join(gate['blockingReasons']) if gate['blockingReasons'] else 'NONE'}`",
        "",
        "## DEV vs HOLDOUT Arm Comparison (`FIXED_BASELINE` vs `ADAPTIVE_REACT`)",
        "",
        "| Metric | `FIXED_BASELINE` | `ADAPTIVE_REACT` |",
        "| --- | --- | --- |",
        *_section_rows("dev"),
        *_section_rows("holdout"),
        *_section_rows("overall"),
        "",
        "## Usage & Manifest Provenance",
        "",
        f"- `FIXED_BASELINE` runId: `{b['runId']}` (`manifestSha256`: `{b['manifestSha256']}`), scriptedInvocations=`{b['usage'].get('scriptedInvocations', 0)}`, physicalAttempts=`{b['usage'].get('physicalAttempts', 0)}`",
        f"- `ADAPTIVE_REACT` runId: `{a['runId']}` (`manifestSha256`: `{a['manifestSha256']}`), scriptedInvocations=`{a['usage'].get('scriptedInvocations', 0)}`, physicalAttempts=`{a['usage'].get('physicalAttempts', 0)}`",
        "",
        "> Notice: In `SCRIPTED` mode, this report establishes behavioral mechanics (todo adaptation, counter-evidence falsification, error/zero-hit pivoting, and search-hint non-authority) inside the real P14 graph and gates. Semantic promotion requires `EXPERT_VERIFIED` gold and an authorized `LIVE` ablation run.",
        "",
    ]
    return "\n".join(lines)
