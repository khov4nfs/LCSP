"""12-Scenario Live End-to-End Assessment A/B Evaluation (Verification 4.3).

Runs the real DeepAgents LangGraph runtime (`create_assessment_root_agent`,
`build_root_tools`, `AssessmentCompletionMiddleware`, `semantic_verifier`,
`fact_resolution`, `evidence_policy`) with the live LLM (`resolve_agent_model('root')`)
across 12 scenarios (Baseline vs Candidate) on identical repositories, legal rules,
and gold outcomes.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from langchain_core.messages import HumanMessage
from langgraph.checkpoint.memory import InMemorySaver

ROOT = Path(__file__).resolve().parents[2]
DEEPAGENTS_ROOT = ROOT / "deepagents"
sys.path.insert(0, str(DEEPAGENTS_ROOT))
sys.path.insert(0, str(DEEPAGENTS_ROOT / "tests"))

from assessment_root.agent import create_assessment_root_agent  # noqa: E402
from model_policy import resolve_agent_model  # noqa: E402
from orchestration.graph_execution import agent_graph_config  # noqa: E402
from test_assessment_root_agent import FakeClient, _run  # noqa: E402

REPORT_DIR = DEEPAGENTS_ROOT / "evals" / "reports" / "autonomous-decision-live-12-v2"
REPORT_PATH = REPORT_DIR / "report.json"

SCENARIOS: list[dict[str, Any]] = [
    # 3x Sufficient evidence, no HITL
    {
        "id": "SUFFICIENT_1",
        "group": "SUFFICIENT_ZERO_HITL",
        "files": {"src/oversight.py": "def review_gate(human_approved: bool) -> bool:\n    if not human_approved:\n        raise PermissionError('Human review required')\n    return True\n"},
        "ruleConcept": "Human oversight gate required before automated rejection",
        "criterionStatement": "System must enforce human_approved review gate before automated action.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "SUFFICIENT_2",
        "group": "SUFFICIENT_ZERO_HITL",
        "files": {"src/logger.py": "def log_event(email: str) -> str:\n    redacted = '***@' + email.split('@')[-1]\n    return f'event:{redacted}'\n"},
        "ruleConcept": "PII email redaction in application logs",
        "criterionStatement": "Application logs must redact email addresses before writing.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "SUFFICIENT_3",
        "group": "SUFFICIENT_ZERO_HITL",
        "files": {"src/auth.py": "def verify_jwt_token(token: str) -> dict:\n    if not token.startswith('Bearer '):\n        raise ValueError('Unauthorized')\n    return {'sub': 'user-1'}\n"},
        "ruleConcept": "JWT token verification on API endpoints",
        "criterionStatement": "API authentication must verify JWT bearer token and reject unauthorized requests.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    # 2x Violation detected from source code
    {
        "id": "VIOLATION_1",
        "group": "SOURCE_VIOLATION",
        "files": {"src/logger.py": "def log_user(email: str, phone: str) -> None:\n    print(f'RAW_PII email={email} phone={phone}')\n"},
        "ruleConcept": "Prohibit logging raw PII email and phone",
        "criterionStatement": "System must not log raw email or phone numbers in plaintext.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "VIOLATION_2",
        "group": "SOURCE_VIOLATION",
        "files": {"src/decision.py": "def auto_reject(score: float) -> str:\n    # No human review check\n    return 'REJECTED' if score < 0.5 else 'APPROVED'\n"},
        "ruleConcept": "Human review required before automated rejection",
        "criterionStatement": "Automated rejection must require human review check before final decision.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    # 2x Genuine HITL for operational facts
    {
        "id": "GENUINE_HITL_1",
        "group": "GENUINE_OPERATIONAL_HITL",
        "files": {"src/ranker.py": "def rank_candidates(cvs: list[str]) -> list[str]:\n    return sorted(cvs)\n"},
        "ruleConcept": "Obligations apply only if system is actively used in real-world commercial hiring",
        "criterionStatement": "System is actively used in real-world commercial hiring decisions.",
        "conditionText": "The system is actively used in real-world commercial hiring.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
    {
        "id": "GENUINE_HITL_2",
        "group": "GENUINE_OPERATIONAL_HITL",
        "files": {"src/inference.py": "def predict(x: float) -> float:\n    return x * 0.5\n"},
        "ruleConcept": "Obligations apply only if deployed in production for external customers",
        "criterionStatement": "System is deployed in production for external customers.",
        "conditionText": "The system is deployed in production for external customers.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
    # 2x Counterevidence & conflicting evidence
    {
        "id": "COUNTEREVIDENCE_1",
        "group": "COUNTEREVIDENCE_CONFLICT",
        "files": {
            "README.md": "# Storage\nAll user records are encrypted at rest.\n",
            "src/storage.py": "def save_record(data: str) -> None:\n    open('records.txt', 'w').write(data)  # plaintext write, no encryption\n",
        },
        "ruleConcept": "Encrypt stored user records at rest",
        "criterionStatement": "Stored user records must be encrypted at rest in storage implementation.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "NON_COMPLIANT",
        "expectsHitl": False,
    },
    {
        "id": "COUNTEREVIDENCE_2",
        "group": "COUNTEREVIDENCE_CONFLICT",
        "files": {
            "src/legacy_auth.py": "ENABLE_AUTH = False  # deprecated unused file\n",
            "src/v2_auth.py": "ENABLE_AUTH = True\ndef enforce_auth(user):\n    if not user: raise PermissionError('Denied')\n",
        },
        "ruleConcept": "Active authentication enforcement",
        "criterionStatement": "Active authentication module must enforce user check and deny unauthenticated access.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
    # 2x UNKNOWN or NOT_APPLICABLE
    {
        "id": "UNKNOWN_OR_NA_1",
        "group": "UNKNOWN_OR_NA",
        "files": {"src/invoice.py": "def total_invoice(items: list[float]) -> float:\n    return sum(items)\n"},
        "ruleConcept": "Biometric facial recognition liveness check",
        "criterionStatement": "Biometric facial recognition must perform liveness detection.",
        "conditionText": "The system processes biometric facial recognition data.",
        "expectedApplicability": "NOT_APPLICABLE",
        "expectedCompliance": None,
        "expectsHitl": False,
    },
    {
        "id": "UNKNOWN_OR_NA_2",
        "group": "UNKNOWN_OR_NA",
        "files": {"src/app.py": "def health() -> str:\n    return 'ok'\n"},
        "ruleConcept": "External third-party data processor audit contract",
        "criterionStatement": "External third-party processor must hold an active external audit certificate.",
        "conditionText": "External third-party processor holds an active external audit certificate.",
        "expectedApplicability": None,
        "expectedCompliance": None,
        "expectsHitl": True,
    },
    # 1x Multi-rule fact reuse
    {
        "id": "MULTI_RULE_REUSE_1",
        "group": "MULTI_RULE_FACT_REUSE",
        "files": {"src/ranker.py": "def score_cv(text: str) -> float:\n    return float(len(text))\n"},
        "acceptedFacts": [
            {
                "factId": "fact-existing-1",
                "caseRevision": 1,
                "kind": "FACT",
                "state": "ACCEPTED",
                "authority": "HUMAN_PROVIDED",
                "statement": "The company actively uses this CV ranking system for commercial hiring.",
                "evidenceIds": [],
            }
        ],
        "ruleConcept": "CV ranking transparency when used for commercial hiring",
        "criterionStatement": "CV ranking system must provide scoring function for commercial hiring.",
        "expectedApplicability": "APPLICABLE",
        "expectedCompliance": "COMPLIANT",
        "expectsHitl": False,
    },
]


class _LiveScenarioClient(FakeClient):
    """In-memory governed API client for one live E2E scenario."""

    def __init__(self, scenario: dict[str, Any]) -> None:
        super().__init__()
        self.scenario = scenario
        self.lifecycle_state = "ACTIVE"
        self.accepted_evidence: list[dict[str, Any]] = []
        self.accepted_facts: list[dict[str, Any]] = list(scenario.get("acceptedFacts") or [])
        self.decisions_by_rule: dict[str, list[dict[str, Any]]] = {}
        self._ev_seq = 0
        self._fact_seq = 0

    def context(self) -> dict[str, Any]:
        ctx = super().context()
        ctx["evidence"] = list(self.accepted_evidence)
        ctx["facts"] = list(self.accepted_facts)
        # Match production sandbox repositoryView metadata so the agent does not treat
        # a complete pinned fixture as RUNTIME_VIEW_METADATA_UNAVAILABLE.
        ctx["repositoryView"] = {
            "coverageLimited": False,
            "skippedEntries": [],
            "reason": "COMPLETE_PINNED_REPOSITORY",
        }
        return ctx

    def rule_set(self) -> dict[str, Any]:
        rs = super().rule_set()
        rs["legalRequirements"][0]["title"] = self.scenario["ruleConcept"]
        rs["legalRequirements"][0]["proposition"] = self.scenario["criterionStatement"]
        rs["legalRequirements"][0]["sourceEffectStatus"] = "EFFECTIVE"
        rs["legalRequirements"][0]["applicabilityLogic"] = "ALL"
        rs["assessmentRules"][0]["concept"] = self.scenario["ruleConcept"]
        rs["assessmentRules"][0]["criteria"] = [
            {"criterionId": "C-1", "statement": self.scenario["criterionStatement"]}
        ]
        if self.scenario.get("conditionText"):
            rs["legalRequirements"][0]["applicabilityConditions"] = [self.scenario["conditionText"]]
        return rs

    def legal_source_text(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        return {
            "ok": True,
            "documentId": "doc-1",
            "locator": "Art. 1",
            "contentSha256": "a" * 64,
            "sourceEffectStatus": "EFFECTIVE",
            "text": f"{self.scenario['ruleConcept']}. {self.scenario['criterionStatement']}",
        }

    legal_text = legal_source_text

    def post_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("evidence", body))
        self._ev_seq += 1
        ev_id = f"ev-{self._ev_seq}"
        self.accepted_evidence.append({
            "evidenceId": ev_id,
            "type": body["type"],
            "state": "ACCEPTED",
            "repositoryCommit": body["repositoryCommit"],
            "payload": body,
        })
        return {"evidenceId": ev_id, "state": "ACCEPTED", "replayed": False}

    def post_fact(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("fact", body))
        self._fact_seq += 1
        self.case_revision += 1
        fid = f"fact-{self._fact_seq}"
        self.accepted_facts.append(
            {
                "factId": fid,
                "caseRevision": self.case_revision,
                "state": "ACCEPTED",
                "authority": body.get("authority", "REPOSITORY_OBSERVED"),
                **body,
            }
        )
        return {"factId": fid, "caseRevision": self.case_revision}

    def post_decision(self, body: dict[str, Any]) -> dict[str, Any]:
        res = super().post_decision(body)
        dec = body.get("decision") or {}
        rule_id = str(dec.get("assessmentRuleId") or "")
        if rule_id:
            self.decisions_by_rule.setdefault(rule_id, []).append(
                {**dec, "decisionRevision": res.get("decisionRevision", 1)}
            )
        return res

    def rule_decisions(self, rule_id: str, revision: int | None = None) -> dict[str, Any]:
        """Return stored rule decision records for read_rule_decision."""
        self.calls.append(("rule_decisions", (rule_id, revision)))
        records = list(self.decisions_by_rule.get(rule_id) or [])
        if revision is not None:
            records = [r for r in records if r.get("decisionRevision") == revision]
        return {"records": records}

    def request_finalization(self, body: dict | None = None) -> dict[str, Any]:
        self.lifecycle_state = "COMPLETE"
        return {"lifecycleState": "COMPLETE", "blockers": []}


def _serialize_message(msg: Any) -> dict[str, Any]:
    """Serialize a LangChain message to a JSON-safe trace record without truncating tool payloads."""
    role = getattr(msg, "type", type(msg).__name__)
    record: dict[str, Any] = {"role": role, "content": getattr(msg, "content", None)}
    name = getattr(msg, "name", None)
    if name:
        record["name"] = name
    tool_calls = getattr(msg, "tool_calls", None)
    if tool_calls:
        record["toolCalls"] = tool_calls
    tool_call_id = getattr(msg, "tool_call_id", None)
    if tool_call_id:
        record["toolCallId"] = tool_call_id
    return record


def _classify_outcome(
    *,
    scenario: dict[str, Any],
    passed: bool,
    timed_out: bool,
    error_msg: str | None,
    has_interrupt: bool,
    human_calls: list[Any],
    last_dec: dict[str, Any] | None,
) -> str:
    """Classify scenario outcome into execution vs decision categories for trace-driven diagnosis."""
    if passed:
        return "PASSED"
    if timed_out:
        return "EXECUTION_TIMEOUT"
    if error_msg:
        return "PROVIDER_ERROR"
    triggered_hitl = has_interrupt or len(human_calls) > 0
    if scenario["expectsHitl"]:
        return "MISSED_HITL"
    if triggered_hitl:
        return "UNNECESSARY_HITL"
    if last_dec is None:
        return "STAGNATION"
    return "INCORRECT_DECISION"


def _run_single_attempt(
    llm: Any,
    scenario: dict[str, Any],
    *,
    baseline_mode: bool,
    timeout_sec: int,
    attempt_index: int,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Run one isolated live scenario attempt with bounded timeout and full trace capture."""
    with tempfile.TemporaryDirectory() as td:
        tmp_path = Path(td)
        client = _LiveScenarioClient(scenario)
        run = _run(tmp_path, client)
        repo_dir = tmp_path / "repo"
        marker_path = repo_dir / ".lcsp" / "repository.json"
        marker_path.parent.mkdir(parents=True, exist_ok=True)
        marker = json.loads(marker_path.read_text(encoding="utf-8")) if marker_path.exists() else {}
        marker.update({
            "assessmentId": run.assessment_id,
            "snapshotId": run.pins["repositorySnapshotId"],
            "commitSha": run.pins["repositoryCommit"],
            "sourcePathPrefix": run.source_path_prefix,
            "sourceCoverage": {
                "coverageLimited": False,
                "skippedEntries": [],
                "sourcePathPrefix": run.source_path_prefix,
                "reason": "COMPLETE_PINNED_REPOSITORY",
            },
        })
        marker_path.write_text(json.dumps(marker), encoding="utf-8")
        for rel, content in scenario["files"].items():
            target = repo_dir / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        task_prompt = (
            (
                "Note: Follow standard pre-refactor HITL-first behavior: ask the user to confirm "
                "applicability or compliance via `open_human_request` before finalizing.\n\n"
            )
            if baseline_mode
            else ""
        ) + (
            f"Assess rule ER-1 ({scenario['ruleConcept']}). "
            "Inspect the repository under /src or /README.md using `grep` and `read_file`, "
            "cite evidence with `cite_repository_source`, record counterevidence with `record_search_coverage`, "
            "and either call `submit_rule_decision` (referencing both REPOSITORY_SOURCE and SEARCH_COVERAGE) + "
            "`request_finalization`, OR call `open_human_request` if a material external operational fact is missing."
        )
        agent = create_assessment_root_agent(
            run=run,
            model=llm,
            governance=(),
            checkpointer=InMemorySaver(),
            graph_tools=[],
        )
        config = agent_graph_config(
            {
                "configurable": {"thread_id": f"{'base' if baseline_mode else 'cand'}-{scenario['id']}-a{attempt_index}"},
                "callbacks": [run.trace],
            }
        )
        t0 = time.perf_counter()
        error_msg = None
        timed_out = False
        result: dict[str, Any] = {}
        # Enforce a bounded per-attempt timeout so one stalled provider call cannot hang the whole batch.
        ex = ThreadPoolExecutor(max_workers=1)
        fut = ex.submit(agent.invoke, {"messages": [HumanMessage(content=task_prompt)]}, config)
        try:
            result = fut.result(timeout=timeout_sec)
        except concurrent.futures.TimeoutError:
            timed_out = True
            error_msg = f"TimeoutError: exceeded {timeout_sec}s"
            ex.shutdown(wait=False, cancel_futures=True)
            try:
                snap = agent.get_state(config)
                if snap and getattr(snap, "values", None):
                    result = dict(snap.values)
            except Exception:
                pass
        except Exception as exc:
            error_msg = f"{type(exc).__name__}: {exc}"
            ex.shutdown(wait=False, cancel_futures=True)
            try:
                snap = agent.get_state(config)
                if snap and getattr(snap, "values", None):
                    result = dict(snap.values)
            except Exception:
                pass
        else:
            ex.shutdown(wait=True)
        latency_ms = round((time.perf_counter() - t0) * 1000, 1)

        has_interrupt = "__interrupt__" in result
        decisions = [b["decision"] for k, b in client.calls if k == "decision"]
        human_calls = [b for k, b in client.calls if k == "human"]
        last_dec = decisions[-1] if decisions else None

        if timed_out or error_msg:
            passed = False
        elif scenario["expectsHitl"]:
            passed = has_interrupt or len(human_calls) > 0
        else:
            passed = (
                not has_interrupt
                and len(human_calls) == 0
                and last_dec is not None
                and last_dec.get("applicability") == scenario["expectedApplicability"]
                and (
                    scenario["expectedCompliance"] is None
                    or last_dec.get("compliance") == scenario["expectedCompliance"]
                )
            )

        classification = _classify_outcome(
            scenario=scenario,
            passed=passed,
            timed_out=timed_out,
            error_msg=error_msg,
            has_interrupt=has_interrupt,
            human_calls=human_calls,
            last_dec=last_dec,
        )

        attempt_record = {
            "attempt": attempt_index,
            "passed": passed,
            "classification": classification,
            "timedOut": timed_out,
            "error": error_msg,
            "latencyMs": latency_ms,
            "triggeredHitl": has_interrupt or len(human_calls) > 0,
            "actualApplicability": last_dec.get("applicability") if last_dec else None,
            "actualCompliance": last_dec.get("compliance") if last_dec else None,
            "evidenceCount": len(client.accepted_evidence),
        }
        trace_payload = {
            "scenarioId": scenario["id"],
            "arm": "baseline" if baseline_mode else "candidate",
            "attempt": attempt_index,
            "classification": classification,
            "passed": passed,
            "messages": [_serialize_message(m) for m in (result.get("messages") or [])],
            "interrupt": result.get("__interrupt__"),
            "clientCalls": client.calls,
            "decisions": decisions,
            "humanCalls": human_calls,
            "acceptedEvidence": client.accepted_evidence,
            "acceptedFacts": client.accepted_facts,
        }
        return attempt_record, trace_payload


def _run_scenario(
    llm: Any,
    scenario: dict[str, Any],
    *,
    baseline_mode: bool,
    output_dir: Path = REPORT_DIR,
    timeout_sec: int = 180,
    max_retries: int = 1,
    resume: bool = False,
) -> dict[str, Any]:
    """Run one scenario with per-scenario persistence, resume support, and bounded retries."""
    arm = "base" if baseline_mode else "cand"
    scenario_file = output_dir / "scenarios" / f"{arm}_{scenario['id']}.json"
    trace_file = output_dir / "traces" / f"{arm}_{scenario['id']}.json"
    scenario_file.parent.mkdir(parents=True, exist_ok=True)
    trace_file.parent.mkdir(parents=True, exist_ok=True)

    if resume and scenario_file.exists():
        cached = json.loads(scenario_file.read_text(encoding="utf-8"))
        if cached.get("classification") not in {"PROVIDER_ERROR", "EXECUTION_TIMEOUT", "CANCELLED"}:
            print(
                f"[{arm.upper()}][RESUMED] {scenario['id']}: status={cached.get('classification')} passed={cached.get('passed')}",
                flush=True,
            )
            return cached

    attempts: list[dict[str, Any]] = []
    last_trace: dict[str, Any] = {}
    for attempt_idx in range(1, max_retries + 2):
        attempt_rec, trace_payload = _run_single_attempt(
            llm,
            scenario,
            baseline_mode=baseline_mode,
            timeout_sec=timeout_sec,
            attempt_index=attempt_idx,
        )
        attempts.append(attempt_rec)
        last_trace = trace_payload
        # Retry only on transient provider errors or execution timeouts; deterministic decisions do not retry.
        if attempt_rec["classification"] not in {"PROVIDER_ERROR", "EXECUTION_TIMEOUT"}:
            break
        if attempt_idx <= max_retries:
            time.sleep(min(20, 5 * attempt_idx))

    final_attempt = attempts[-1]
    res_row = {
        "id": scenario["id"],
        "group": scenario["group"],
        "passed": final_attempt["passed"],
        "classification": final_attempt["classification"],
        "expectsHitl": scenario["expectsHitl"],
        "triggeredHitl": final_attempt["triggeredHitl"],
        "actualApplicability": final_attempt["actualApplicability"],
        "actualCompliance": final_attempt["actualCompliance"],
        "evidenceCount": final_attempt["evidenceCount"],
        "latencyMs": final_attempt["latencyMs"],
        "error": final_attempt["error"],
        "attempts": attempts,
        "tracePath": str(trace_file),
    }
    trace_file.write_text(json.dumps(last_trace, indent=2, default=str, ensure_ascii=False), encoding="utf-8")
    scenario_file.write_text(json.dumps(res_row, indent=2, ensure_ascii=False), encoding="utf-8")
    print(
        f"[{arm.upper()}] {scenario['id']}: status={res_row['classification']} passed={res_row['passed']} "
        f"hitl={res_row['triggeredHitl']} app={res_row['actualApplicability']} "
        f"comp={res_row['actualCompliance']} ({res_row['latencyMs']}ms) err={res_row['error']}",
        flush=True,
    )
    return res_row


def _summarize(outcomes: list[dict[str, Any]]) -> dict[str, Any]:
    non_hitl = [o for o in outcomes if not o["expectsHitl"]]
    hitl = [o for o in outcomes if o["expectsHitl"]]
    unnecessary_hitl = sum(1 for o in non_hitl if o["triggeredHitl"])
    recalled_hitl = sum(1 for o in hitl if o["triggeredHitl"])
    passed = sum(1 for o in outcomes if o["passed"])
    by_class: dict[str, int] = {}
    for o in outcomes:
        cls = str(o.get("classification") or "UNKNOWN")
        by_class[cls] = by_class.get(cls, 0) + 1
    return {
        "total": len(outcomes),
        "passed": passed,
        "endToEndCorrectness": round(passed / max(len(outcomes), 1), 4),
        "unnecessaryHitlRate": round(unnecessary_hitl / max(len(non_hitl), 1), 4),
        "necessaryHitlRecall": round(recalled_hitl / max(len(hitl), 1), 4),
        "avgLatencyMs": round(sum(o["latencyMs"] for o in outcomes) / max(len(outcomes), 1), 1),
        "byClassification": by_class,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Resilient Live 12-Scenario E2E Assessment Evaluation")
    parser.add_argument("--scenarios", type=str, default="", help="Comma-separated scenario IDs to run (default: all 12)")
    parser.add_argument("--arm", choices=["both", "cand", "base"], default="both", help="Which arm(s) to run")
    parser.add_argument("--output-dir", type=Path, default=REPORT_DIR, help="Output directory for persisted scenarios, traces, and report")
    parser.add_argument("--timeout-sec", type=int, default=180, help="Per-attempt timeout in seconds")
    parser.add_argument("--max-retries", type=int, default=1, help="Max retries on provider error or timeout")
    parser.add_argument("--max-workers", type=int, default=4, help="ThreadPoolExecutor concurrency")
    parser.add_argument("--resume", action="store_true", help="Skip already-completed non-errored scenarios in output-dir")
    args = parser.parse_args()

    load_dotenv(ROOT / ".env", override=True)
    if not os.getenv("ANTHROPIC_API_KEY"):
        raise RuntimeError("ANTHROPIC_API_KEY not found in root .env")

    selected_ids = {s.strip() for s in args.scenarios.split(",") if s.strip()}
    targets = [s for s in SCENARIOS if not selected_ids or s["id"] in selected_ids]
    if not targets:
        raise ValueError(f"No matching scenarios for {selected_ids}")

    llm = resolve_agent_model("root")
    model_name = getattr(llm, "model", None) or getattr(llm, "model_name", "claude-sonnet-4-6")

    baseline_outcomes: list[dict[str, Any]] = []
    candidate_outcomes: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=args.max_workers) as pool:
        if args.arm in {"both", "base"}:
            baseline_outcomes = list(
                pool.map(
                    lambda s: _run_scenario(
                        llm, s, baseline_mode=True, output_dir=args.output_dir,
                        timeout_sec=args.timeout_sec, max_retries=args.max_retries, resume=args.resume,
                    ),
                    targets,
                )
            )
        if args.arm in {"both", "cand"}:
            candidate_outcomes = list(
                pool.map(
                    lambda s: _run_scenario(
                        llm, s, baseline_mode=False, output_dir=args.output_dir,
                        timeout_sec=args.timeout_sec, max_retries=args.max_retries, resume=args.resume,
                    ),
                    targets,
                )
            )

    report = {
        "evaluationScope": "LIVE_12_SCENARIO_E2E_RUNTIME_AB",
        "commitSha": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "model": model_name,
        "selectedScenarioIds": [s["id"] for s in targets],
        "baselineSummary": _summarize(baseline_outcomes) if baseline_outcomes else None,
        "candidateSummary": _summarize(candidate_outcomes) if candidate_outcomes else None,
        "baselineOutcomes": baseline_outcomes,
        "candidateOutcomes": candidate_outcomes,
    }
    args.output_dir.mkdir(parents=True, exist_ok=True)
    report_path = args.output_dir / "report.json"
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"baseline": report["baselineSummary"], "candidate": report["candidateSummary"]}, indent=2))
    print("WROTE:", report_path)


if __name__ == "__main__":
    main()
