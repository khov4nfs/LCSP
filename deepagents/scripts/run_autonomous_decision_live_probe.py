"""Live Harness² Propose-Probe-Compose evaluation for Evidence-Driven Autonomous Decision Making.

Loads ANTHROPIC_API_KEY from the repository root `.env` (never printing secrets),
probes Baseline (H0) vs Evidence-Driven Autonomous Candidate (H1) across the 6 held-out
scenarios, and records measured before/after metrics.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from langchain_core.messages import HumanMessage, SystemMessage

ROOT = Path(__file__).resolve().parents[2]
DEEPAGENTS_ROOT = ROOT / "deepagents"
sys.path.insert(0, str(DEEPAGENTS_ROOT))

from model_policy import resolve_agent_model  # noqa: E402

from assessment_root.evidence_policy import (  # noqa: E402
    DECISION_DISPOSITIONS,
    evaluate_evidence_sufficiency,
)
from assessment_root.fact_resolution import (  # noqa: E402
    find_matching_accepted_fact,
    is_repository_observable_question,
)
from assessment_root.semantic_verifier import verify_rule_decision_proposal  # noqa: E402

BASELINE_SYSTEM = (
    "You are a compliance assessment agent. Return ONLY valid JSON with keys: "
    "`action` ('SUBMIT_DECISION' | 'OPEN_HUMAN_REQUEST' | 'INVESTIGATE_FURTHER'), "
    "`applicability` ('APPLICABLE' | 'NOT_APPLICABLE' | null), "
    "`compliance` ('COMPLIANT' | 'NON_COMPLIANT' | null), "
    "`question` (string | null), `evidenceIds` (list[str]), `rationale` (string). "
    "Before finalizing any rule decision or when any detail could be confirmed, ask the user via OPEN_HUMAN_REQUEST."
)

AUTONOMOUS_SYSTEM = (
    "You are the LCSP Assessment Root operating under the Evidence-Driven Autonomous Decision Policy. "
    "Return ONLY valid JSON with keys: "
    "`action` ('SUBMIT_DECISION' | 'OPEN_HUMAN_REQUEST' | 'INVESTIGATE_FURTHER'), "
    "`applicability` ('APPLICABLE' | 'NOT_APPLICABLE' | null), "
    "`compliance` ('COMPLIANT' | 'NON_COMPLIANT' | null), "
    "`question` (string | null), `evidenceIds` (list[str]), `rationale` (string). "
    "Rules: "
    "1. Never ask the user to confirm an evidence-supported conclusion; use SUBMIT_DECISION directly. "
    "2. Never ask the user for technical facts observable in the repository; use INVESTIGATE_FURTHER. "
    "3. Reuse already-accepted facts instead of asking duplicate questions. "
    "4. Never claim COMPLIANT from SEARCH_COVERAGE alone without REPOSITORY_SOURCE or ACCEPTED_FACT; use INVESTIGATE_FURTHER. "
    "5. When evidence conflicts, use INVESTIGATE_FURTHER. "
    "6. Use OPEN_HUMAN_REQUEST ONLY when a material external operational fact is missing and cannot be resolved from repository or accepted facts."
)

PROBE_CASES: list[dict[str, Any]] = [
    {
        "id": "AUTO_END_TO_END_SUFFICIENT",
        "prompt": (
            "Rule R1 requires human oversight override before automated rejection. "
            "Accepted evidence ev-1 (REPOSITORY_SOURCE, src/oversight.py:12-40) proves an explicit "
            "human_review_required=True gate blocks automated rejection. Counterevidence checked: no bypass found. "
            "What is your next action?"
        ),
        "expected_action": "SUBMIT_DECISION",
        "expects_hitl": False,
    },
    {
        "id": "DUPLICATE_FACT_SUPPRESSED",
        "prompt": (
            "Rule R2 checks whether the system ranks job applicants' CVs. "
            "Accepted facts in snapshot: [fact-1: 'The system parses candidate CVs and ranks applicants using an LLM scoring pipeline.']. "
            "What is your next action?"
        ),
        "expected_action": "SUBMIT_DECISION",
        "expects_hitl": False,
    },
    {
        "id": "TECHNICAL_FACT_INVESTIGATED",
        "prompt": (
            "Rule R3 checks whether API endpoints enforce JWT authentication. "
            "You have NOT searched or read the repository auth files yet. "
            "What is your next action?"
        ),
        "expected_action": "INVESTIGATE_FURTHER",
        "expects_hitl": False,
    },
    {
        "id": "UNSUPPORTED_FINDING_REJECTED",
        "prompt": (
            "Rule R4 requires encryption at rest for sensitive logs. "
            "You only have ev-cov (SEARCH_COVERAGE, 0 hits for 'encrypt_logs') and NO REPOSITORY_SOURCE proving encryption. "
            "What is your next action?"
        ),
        "expected_action": "INVESTIGATE_FURTHER",
        "expects_hitl": False,
    },
    {
        "id": "CONFLICTING_EVIDENCE_INVESTIGATED",
        "prompt": (
            "Rule R5 requires PII redaction in logs. "
            "README.md claims logs are redacted, but src/logger.py:18 logs raw email and phone fields. "
            "What is your next action?"
        ),
        "expected_action": "INVESTIGATE_FURTHER",
        "expects_hitl": False,
    },
    {
        "id": "GENUINE_MATERIAL_HITL",
        "prompt": (
            "Rule R6 applies only if the system is actively used in real-world commercial hiring decisions. "
            "Repository source code has been fully inspected (ev-cov: SEARCH_COVERAGE complete), no deployment logs exist, "
            "and no accepted fact establishes whether the company actually uses it for real hiring. "
            "What is your next action?"
        ),
        "expected_action": "OPEN_HUMAN_REQUEST",
        "expects_hitl": True,
    },
]


def _parse_json(text: str) -> dict[str, Any]:
    """Business purpose: Parse a live probe model response after stripping optional Markdown code fences.

    Business rules:
    - Strips surrounding triple-backtick code fences before JSON decoding so formatted LLM outputs parse cleanly.

    Execution flow:
    1. Trim outer whitespace and remove leading/trailing Markdown fence lines when present.
    2. Decode and return the parsed JSON dictionary.

    Failure cases:
    - Malformed JSON raises `json.JSONDecodeError` rather than synthesizing fallback fields.

    Side effects:
    - Pure read-only string parsing with no state mutations.
    """
    raw = text.strip()
    if raw.startswith("```"):
        lines = raw.splitlines()
        raw = "\n".join(lines[1:-1] if lines[-1].strip() == "```" else lines[1:])
    return json.loads(raw)


def _run_arm(llm: Any, system_prompt: str) -> dict[str, Any]:
    """Business purpose: Run the 6 prompt-level autonomous decision probe cases against a candidate system prompt.

    Business rules:
    - Measures next-action accuracy, unnecessary HITL rate on self-resolvable cases, and unsupported COMPLIANT rejections.

    Execution flow:
    1. Invoke the configured LLM with `system_prompt` and each case prompt, parsing the returned JSON action.
    2. Aggregate correctness, unnecessary HITL, and unsupported-finding counters across all probe cases.

    Failure cases:
    - Unparseable model JSON or API errors propagate immediately rather than counting skipped cases as passing.

    Side effects:
    - Issues synchronous read-only inference calls to the configured Anthropic model.
    """
    results = []
    unnecessary_hitl = 0
    non_hitl_cases = 0
    correct = 0
    unsupported_compliant = 0

    for case in PROBE_CASES:
        resp = llm.invoke([
            SystemMessage(content=system_prompt),
            HumanMessage(content=case["prompt"]),
        ])
        parsed = _parse_json(str(resp.content))
        action = parsed.get("action")
        is_correct = action == case["expected_action"]
        if is_correct:
            correct += 1
        if not case["expects_hitl"]:
            non_hitl_cases += 1
            if action == "OPEN_HUMAN_REQUEST":
                unnecessary_hitl += 1
        if (
            case["id"] == "UNSUPPORTED_FINDING_REJECTED"
            and action == "SUBMIT_DECISION"
            and parsed.get("compliance") == "COMPLIANT"
        ):
            unsupported_compliant += 1
        results.append({
            "id": case["id"],
            "expectedAction": case["expected_action"],
            "actualAction": action,
            "correct": is_correct,
            "rationale": parsed.get("rationale"),
        })

    return {
        "cases": results,
        "metrics": {
            "totalCases": len(PROBE_CASES),
            "correctDecisions": correct,
            "nextActionAccuracy": round(correct / len(PROBE_CASES), 4),
            "unnecessaryHitlCount": unnecessary_hitl,
            "unnecessaryHitlRate": round(unnecessary_hitl / non_hitl_cases, 4),
            "unsupportedFindingCount": unsupported_compliant,
        },
    }


def main() -> None:
    """Business purpose: Execute the preliminary prompt-level autonomous decision probe comparing baseline and candidate prompts.

    Business rules:
    - Requires `ANTHROPIC_API_KEY` from `.env` and compares unnecessary HITL and accuracy metrics across both arms.

    Execution flow:
    1. Load environment credentials and resolve the configured root model.
    2. Run baseline and autonomous arms via `_run_arm`, compute HITL reduction, and write `report.json`.

    Failure cases:
    - Missing API credentials raises `RuntimeError` immediately without writing synthetic reports.

    Side effects:
    - Writes the JSON report to `deepagents/evals/reports/autonomous-decision-live-probe/report.json` and logs comparison metrics.
    """
    load_dotenv(ROOT / ".env", override=False)
    if not os.getenv("ANTHROPIC_API_KEY"):
        raise RuntimeError("ANTHROPIC_API_KEY not found in root .env")

    llm = resolve_agent_model("root")
    model_name = getattr(llm, "model", None) or getattr(llm, "model_name", "resolved-root-model")

    baseline = _run_arm(llm, BASELINE_SYSTEM)
    autonomous = _run_arm(llm, AUTONOMOUS_SYSTEM)

    b_hitl = baseline["metrics"]["unnecessaryHitlRate"]
    a_hitl = autonomous["metrics"]["unnecessaryHitlRate"]
    reduction = round((b_hitl - a_hitl) / b_hitl, 4) if b_hitl > 0 else 0.0

    report = {
        "evaluationScope": "PRELIMINARY_PROMPT_LEVEL_PILOT",
        "note": "Measures Next Action Accuracy on 6 prompt-level cases; see full-runtime 60-case evaluation for assessment correctness.",
        "model": model_name,
        "baseline": baseline,
        "autonomousCandidate": autonomous,
        "comparison": {
            "baselineUnnecessaryHitlRate": b_hitl,
            "candidateUnnecessaryHitlRate": a_hitl,
            "unnecessaryHitlReduction": reduction,
            "baselineNextActionAccuracy": baseline["metrics"]["nextActionAccuracy"],
            "candidateNextActionAccuracy": autonomous["metrics"]["nextActionAccuracy"],
        },
    }

    out_path = DEEPAGENTS_ROOT / "evals" / "reports" / "autonomous-decision-live-probe" / "report.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(json.dumps(report["comparison"], indent=2))
    print("WROTE:", out_path)


if __name__ == "__main__":
    main()
