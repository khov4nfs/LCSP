"""The LCSP-442 multi-rule latency case must be admissible and passable without a paid model."""

import json
from pathlib import Path

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult

from assessment_root.client import AssessmentRuntimeClient
from assessment_root.tools import _guard
from evals.benchmark_runner import _BenchmarkRuntimeClient, load_benchmark_cases, run_benchmark
from evals.benchmark_schema import RunConfig

CASES = Path(__file__).resolve().parents[1] / "evals/fixtures/benchmark/latency_cases.json"
FAILING = {"VN-PDPL-91-ART11-CL1", "VN-PDPL-91-ART10-CL3", "VN-PDPL-91-ART20-CL2"}


class OracleRoot(BaseChatModel):
    """Plays the intended answers, one tool call per turn, to prove the gold is reachable."""

    steps: list = []

    @property
    def _llm_type(self) -> str:
        return "benchmark-scripted-root"

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        if not self.steps:
            reply = AIMessage(content="Assessment complete.")
        else:
            name, args = self.steps.pop(0)
            reply = AIMessage(content="", tool_calls=[
                {"name": name, "args": args(messages), "id": f"call-{len(self.steps)}"}])
        return ChatResult(generations=[ChatGeneration(message=reply)])


def _evidence(messages):
    ids = []
    for message in messages:
        if isinstance(message, ToolMessage):
            try:
                found = json.loads(str(message.content)).get("evidenceId")
            except (ValueError, AttributeError):
                continue
            if found:
                ids.append({"type": "ASSESSMENT_EVIDENCE", "id": found})
    return ids


def _oracle(case, first_file, is_resume, confirmed_fact_ids):
    criteria = case.gold_rubric.stages[0].required_evidence_criteria
    steps = [("get_assessment_context", lambda _: {}), ("get_pinned_rule_set", lambda _: {})]
    for provision, criterion in zip(case.legal_provisions, criteria):
        start, end = criterion.required_span
        steps.append(("read_legal_source", lambda _, p=provision: {"document_id": p.document_id, "locator": p.locator}))
        steps.append(("cite_repository_source",
                      lambda _, c=criterion, a=start, b=end: {"path": c.path, "start_line": a, "end_line": b}))
    # Record an actual bounded query before the fixture submits adverse findings.
    steps.append(("grep", lambda _: {"pattern": "def ", "path": "src"}))
    steps.append(("record_search_coverage",
                  lambda _: {"inspected_entry_points": ["src/app.py:1-12"], "known_gaps": []}))
    for index, rule in enumerate(case.rule_definitions):
        failing = rule.rule_id in FAILING

        def decide(messages, rule=rule, failing=failing, index=index):
            refs = _evidence(messages)
            # The ordered fixture cites one source span for each criterion.
            source_refs = _evidence([msg for msg in messages if getattr(msg, "name", None) == "cite_repository_source"])
            return {
                "assessment_rule_id": rule.rule_id, "applicability": "APPLICABLE",
                "rationale": "Verified in pinned repository source.",
                "legal_context_ids": [rule.legal_requirement_id], "references": refs,
                "criteria": [{"criterion_id": "C-1", "outcome": "NOT_MET" if failing else "MET",
                              "rationale": "Observed.", "references": refs,
                              **({"observed_violation_evidence_id": source_refs[index]["id"]} if failing else {})}],
                "compliance": "NON_COMPLIANT" if failing else "COMPLIANT",
            }

        steps.append(("submit_rule_decision", decide))
    steps.append(("request_finalization", lambda _: {}))
    steps.append(("submit_final_report", lambda _: {
        "summary": "Six rules assessed.",
        "findings": [{"assessment_rule_id": r.rule_id, "summary": "Assessed."} for r in case.rule_definitions]}))
    return OracleRoot(steps=steps)


def test_latency_case_is_admissible_and_passable(tmp_path: Path) -> None:
    cases = load_benchmark_cases(CASES)
    assert len(cases) == 1
    assert len(cases[0].rule_definitions) == len(set(cases[0].rule_set_pin.rule_ids)) == 6
    # Criteria must not tell the investigator which file to open.
    assert not any("src/" in c["statement"] for rule in cases[0].rule_definitions for c in rule.criteria)

    # Without these the live Root stops to ask whether the platform operates in Vietnam.
    client = _BenchmarkRuntimeClient(cases[0], "thread", "assessment")
    assert [f["statement"] for f in client.context()["facts"]] == list(cases[0].accepted_facts)
    assert any("Vietnam" in fact for fact in cases[0].accepted_facts)
    assert "accepted_facts" not in cases[0].model_copy(update={"accepted_facts": ()}).model_dump()

    run_benchmark(cases=cases, config=RunConfig(mode="SCRIPTED", trials_per_case=1),
                  output_dir=tmp_path, run_id="latency-oracle", scripted_model_factory=_oracle)

    trace = json.loads(next(tmp_path.rglob("LATENCY-01_t*_INITIAL.json")).read_text())
    assert trace["outcomeBinding"]["passed"] is True, trace["outcomeBinding"]
    assert trace["outcomeBinding"]["lifecycleState"] == "COMPLETE"
    assert trace["timing"]["totals"]["TOOL:submit_rule_decision"]["count"] == 6


def test_stand_in_answers_every_root_client_call_without_crashing():
    """A missing stand-in method ended a paid trial; rejections must be ordinary tool feedback."""
    real = {name for name, value in vars(AssessmentRuntimeClient).items()
            if callable(value) and not name.startswith("_")}
    assert {name for name in real if not hasattr(_BenchmarkRuntimeClient, name)} == set()

    client = _BenchmarkRuntimeClient(load_benchmark_cases(CASES)[0], "thread", "assessment")
    for call in (lambda: client.report_unresolvable_human_fact({}),):
        tool_reply = json.loads(_guard(call)())
        assert tool_reply["ok"] is False

    client.decisions = [{"decision": {"assessmentRuleId": "A", "result": result}} for result in ("old", "new")]
    assert client.rule_decisions("A")["records"][0]["decision"]["result"] == "new"
    assert client.rule_decisions("A", 1)["records"][0]["decision"]["result"] == "old"
    assert client.rule_decisions("B") == {"records": []}
    assert client.heartbeat()["leaseExpiresAt"]
