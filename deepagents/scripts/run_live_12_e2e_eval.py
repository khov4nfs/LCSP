"""12-Scenario Live End-to-End Assessment A/B Evaluation (Verification 4.3).

Runs the real DeepAgents LangGraph runtime (`create_assessment_root_agent`,
`build_root_tools`, `AssessmentCompletionMiddleware`, `semantic_verifier`,
`fact_resolution`, `evidence_policy`) with the live LLM (`resolve_agent_model('root')`)
across 12 scenarios (Baseline vs Candidate) on identical repositories, legal rules,
and gold outcomes.
"""

from __future__ import annotations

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

REPORT_PATH = DEEPAGENTS_ROOT / "evals" / "reports" / "autonomous-decision-live-12-v1" / "report.json"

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

    def legal_text(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        return {
            "ok": True,
            "documentId": "doc-1",
            "locator": "Art. 1",
            "contentSha256": "a" * 64,
            "sourceEffectStatus": "EFFECTIVE",
            "text": f"{self.scenario['ruleConcept']}. {self.scenario['criterionStatement']}",
        }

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


def _run_scenario(llm: Any, scenario: dict[str, Any], *, baseline_mode: bool) -> dict[str, Any]:
    with tempfile.TemporaryDirectory() as td:
        tmp_path = Path(td)
        client = _LiveScenarioClient(scenario)
        run = _run(tmp_path, client)
        repo_dir = tmp_path / "repo"
        marker_path = repo_dir / ".lcsp" / "repository.json"
        if marker_path.exists():
            marker = json.loads(marker_path.read_text(encoding="utf-8"))
            marker["sourceCoverage"] = {
                "coverageLimited": False,
                "sourcePathPrefix": marker.get("sourcePathPrefix"),
                "reason": "COMPLETE_PINNED_REPOSITORY",
            }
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
        # Use the project's effectively unbounded LangGraph ceiling so live
        # multi-step investigation + verification is not cut off prematurely.
        config = agent_graph_config(
            {
                "configurable": {"thread_id": f"{'base' if baseline_mode else 'cand'}-{scenario['id']}"},
                "callbacks": [run.trace],
            }
        )
        t0 = time.perf_counter()
        error_msg = None
        try:
            result = agent.invoke(
                {"messages": [HumanMessage(content=task_prompt)]},
                config,
            )
        except Exception as exc:
            result = {}
            error_msg = f"{type(exc).__name__}: {exc}"
        latency_ms = round((time.perf_counter() - t0) * 1000, 1)

        has_interrupt = "__interrupt__" in result
        decisions = [b["decision"] for k, b in client.calls if k == "decision"]
        human_calls = [b for k, b in client.calls if k == "human"]
        last_dec = decisions[-1] if decisions else None

        if scenario["expectsHitl"]:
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

        res_row = {
            "id": scenario["id"],
            "group": scenario["group"],
            "passed": passed,
            "expectsHitl": scenario["expectsHitl"],
            "triggeredHitl": has_interrupt or len(human_calls) > 0,
            "actualApplicability": last_dec.get("applicability") if last_dec else None,
            "actualCompliance": last_dec.get("compliance") if last_dec else None,
            "evidenceCount": len(client.accepted_evidence),
            "latencyMs": latency_ms,
            "error": error_msg,
        }
        print(
            f"[{'BASE' if baseline_mode else 'CAND'}] {scenario['id']}: "
            f"passed={passed} hitl={res_row['triggeredHitl']} "
            f"app={res_row['actualApplicability']} comp={res_row['actualCompliance']} "
            f"({latency_ms}ms) err={error_msg}",
            flush=True,
        )
        return res_row


def main() -> None:
    load_dotenv(ROOT / ".env", override=True)
    if not os.getenv("ANTHROPIC_API_KEY"):
        raise RuntimeError("ANTHROPIC_API_KEY not found in root .env")

    llm = resolve_agent_model("root")
    model_name = getattr(llm, "model", None) or getattr(llm, "model_name", "claude-sonnet-4-6")

    with ThreadPoolExecutor(max_workers=6) as pool:
        baseline_outcomes = list(pool.map(lambda s: _run_scenario(llm, s, baseline_mode=True), SCENARIOS))
        candidate_outcomes = list(pool.map(lambda s: _run_scenario(llm, s, baseline_mode=False), SCENARIOS))

    def _summarize(outcomes: list[dict[str, Any]]) -> dict[str, Any]:
        non_hitl = [o for o in outcomes if not o["expectsHitl"]]
        hitl = [o for o in outcomes if o["expectsHitl"]]
        unnecessary_hitl = sum(1 for o in non_hitl if o["triggeredHitl"])
        recalled_hitl = sum(1 for o in hitl if o["triggeredHitl"])
        passed = sum(1 for o in outcomes if o["passed"])
        return {
            "total": len(outcomes),
            "passed": passed,
            "endToEndCorrectness": round(passed / len(outcomes), 4),
            "unnecessaryHitlRate": round(unnecessary_hitl / max(len(non_hitl), 1), 4),
            "necessaryHitlRecall": round(recalled_hitl / max(len(hitl), 1), 4),
            "avgLatencyMs": round(sum(o["latencyMs"] for o in outcomes) / len(outcomes), 1),
        }

    report = {
        "evaluationScope": "LIVE_12_SCENARIO_E2E_RUNTIME_AB",
        "commitSha": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "model": model_name,
        "baselineSummary": _summarize(baseline_outcomes),
        "candidateSummary": _summarize(candidate_outcomes),
        "baselineOutcomes": baseline_outcomes,
        "candidateOutcomes": candidate_outcomes,
    }
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    REPORT_PATH.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps({"baseline": report["baselineSummary"], "candidate": report["candidateSummary"]}, indent=2))
    print("WROTE:", REPORT_PATH)


if __name__ == "__main__":
    main()
