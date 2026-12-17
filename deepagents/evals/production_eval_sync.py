"""Publish explicitly enrolled Fogewise benchmark audits without replaying the agent."""

from __future__ import annotations

import argparse
from collections import Counter
from pathlib import Path
from uuid import UUID, uuid5

from dotenv import dotenv_values
from langchain_core.messages import AIMessage
from langgraph.checkpoint.postgres import PostgresSaver
from langsmith import Client
from psycopg import connect
from psycopg.rows import dict_row
from psycopg.conninfo import make_conninfo

from evals.langsmith_runner import DEEPAGENTS_ROOT, eval_hitl_and_authority, eval_verdict_match, load_langsmith_dataset_spec

_DATASETS = DEEPAGENTS_ROOT / "evals" / "fixtures" / "langsmith"


def match_case(audit, example) -> bool:
    """Business purpose: Associate an opted-in audit with its exact benchmark example.

    Business rules:
    - Repository, commit, rule set and scope must agree; decisions must be fresh.

    Execution flow:
    1. Compare pins and selected membership against the frozen fixture.

    Failure cases:
    - Any mismatch excludes the audit from publication.

    Side effects:
    - Pure comparison. The audit and fixture remain unchanged.
    """
    # Match the evaluated target rules when a fixture also lists candidate rules.
    inputs = example["inputs"]
    checks = example["outputs"].get("retrieval_context_checks", {})
    selected = checks.get("expected_selected_rule_ids") or inputs["rule_set_pin"]["rule_ids"]
    return (
        audit["repo"].lower() == inputs["repo_pin"]["repo_id"].lower()
        and audit["commit"] == inputs["repo_pin"]["commit_sha"]
        and audit["digest"] == inputs["rule_set_pin"]["digest_sha256"]
        and sorted(rule for rule, _ in audit["items"]) == sorted(selected)
        and all(reused is None for _, reused in audit["items"])
    )


def load_audit(db, assessment_id):
    """Business purpose: Load the latest enrolled audit and its actual production outcomes.

    Business rules:
    - Only a completed, fresh audit with all accepted decisions is publishable.

    Execution flow:
    1. Read pins and membership. 2. Load accepted outcomes and operational counts.

    Failure cases:
    - Incomplete audits remain pending for the next scheduled execution.

    Side effects:
    - Database reads only.
    """
    # A pending or failed audit cannot contribute an accepted verdict to a benchmark.
    audit = db.execute("""
        select a."requestId" as id, a."repositoryCommit" as commit, a."ruleSetDigest" as digest,
               a."requestedAt" as started, a."completedAt" as ended, s."repositoryFullName" as repo
        from "AssessmentRuleAuditRequest" a join "RepositorySnapshot" s
          on s.id=a."repositorySnapshotId" and s."assessmentId"=a."assessmentId"
        where a."assessmentId"=%s and a.status='COMPLETED'
        order by a."requestRevision" desc limit 1
    """, (assessment_id,)).fetchone()
    if not audit:
        return None
    audit["items"] = [
        (row["assessmentRuleId"], row["reusedDecisionId"]) for row in db.execute(
            'select "assessmentRuleId","reusedDecisionId" from "AssessmentRuleAuditItem" where "requestId"=%s', (audit["id"],)
        )
    ]
    decisions = list(db.execute("""
        select "assessmentRuleId", applicability, compliance
        from "AssessmentRuleDecision" where "auditRequestId"=%s and state='ACCEPTED'
    """, (audit["id"],)))
    if {row["assessmentRuleId"] for row in decisions} != {rule for rule, _ in audit["items"]}:
        return None
    audit["decisions"] = decisions
    audit["hitl"] = db.execute("""
        select count(*) as total from "AssessmentHumanRequest"
        where "assessmentId"=%s and "createdAt" between %s and %s
    """, (assessment_id, audit["started"], audit["ended"])).fetchone()["total"]
    audit["exported"] = db.execute("""
        select min("createdAt") as at from "AssessmentRuleAuditExport" where "requestId"=%s
    """, (audit["id"],)).fetchone()["at"]
    events = list(db.execute("""
        select "executionId"::text as execution, "parentExecutionId"::text as parent,
               min(timestamp) as started, max(timestamp) as ended
        from "AssessmentEvent" where "assessmentId"=%s and timestamp between %s and %s
          and "taskId" is not null and "parentExecutionId" is not null
        group by "executionId","parentExecutionId"
    """, (assessment_id, audit["started"], audit["ended"])))
    audit["tasks"] = events
    audit["usage"] = db.execute("""
        select count(distinct m."invocationId") as model, count(distinct tc) as tool
        from "BillableInvocationAdmission" a join "ModelUsageReceipt" m on m."admissionId"=a.id
        left join lateral unnest(m."toolCallIds") tc on true
        where a."runId" in (select distinct "executionId"::text from "AssessmentEvent"
          where "assessmentId"=%s and timestamp between %s and %s)
    """, (assessment_id, audit["started"], audit["ended"])).fetchone()
    audit["retrieval"] = retrieval_counts(db, audit["id"])
    return audit


def retrieval_counts(db, audit_id):
    """Business purpose: Measure retrieval tool use from production checkpoints without uploading messages.

    Business rules:
    - Count distinct calls on the enrolled audit thread; report tool invocation, not retrieval success.

    Execution flow:
    1. Decode saved messages. 2. Count known retrieval tools by unique call ID.

    Failure cases:
    - Missing checkpoints produce an empty count.

    Side effects:
    - Database reads only.
    """
    retrieval_tools = {"grep", "glob", "ls", "read_file", "search_code_graph", "search_code_text",
                       "get_repository_architecture", "read_legal_source", "query_legal_context"}
    saver = PostgresSaver(db)
    calls = {}
    for row in db.execute(
        "select type,blob from checkpoint_writes where thread_id=%s and channel='messages'", (str(audit_id),)
    ):
        values = saver.serde.loads_typed((row["type"], row["blob"]))
        for message in values if isinstance(values, (list, tuple)) else (values,):
            if isinstance(message, AIMessage):
                for call in message.tool_calls:
                    if call["name"] in retrieval_tools and call.get("id"):
                        calls[call["id"]] = call["name"]
    return dict(Counter(calls.values()))


def publish(client, audit, spec, example):
    """Business purpose: Record a completed production benchmark as a dataset-linked experiment row.

    Business rules:
    - Publish only operational counts and accepted verdicts; exclude agent messages and customer text.
    - Stored feedback proves the run exists, so a published audit is never read or written again.

    Execution flow:
    1. Resolve the dataset case. 2. Upsert the experiment row and attach measurable feedback.

    Failure cases:
    - An absent or ambiguous example fails closed; a replay reuses the same identifiers.

    Side effects:
    - Writes a projected run and feedback to LangSmith, without running a model.
    """
    case = example["inputs"]["case_id"]
    dataset = client.read_dataset(dataset_name=spec.dataset_name)
    matches = [row for row in client.list_examples(dataset_id=dataset.id) if (row.inputs or {}).get("case_id") == case]
    if len(matches) != 1 or matches[0].inputs != example["inputs"] or matches[0].outputs != example["outputs"]:
        raise ValueError("LangSmith case does not match the pinned fixture")
    # Bind the experiment to the fixture dataset before writing any scores.
    project = f"lcsp-fogewise-production-{case.split('-')[0].lower()}"
    session = client.create_project(project, upsert=True, reference_dataset_id=dataset.id)
    decisions = audit["decisions"]
    compliance = {row["compliance"] for row in decisions}
    if "NON_COMPLIANT" in compliance:
        verdict = "APPLICABLE_NON_COMPLIANT"
    elif "INSUFFICIENT_EVIDENCE" in compliance:
        verdict = "UNRESOLVED"
    elif all(row["applicability"] == "NOT_APPLICABLE" for row in decisions):
        verdict = "NOT_APPLICABLE"
    else:
        verdict = "APPLICABLE_COMPLIANT" if "COMPLIANT" in compliance else "UNRESOLVED"
    start = audit["started"]
    task_ids = {task["execution"] for task in audit["tasks"]}
    outputs = {
        "actual_verdict": verdict, "decisions": decisions,
        "model_calls": audit["usage"]["model"], "tool_calls": audit["usage"]["tool"],
        "hitl_count": audit["hitl"], "researcher_task_count": len(audit["tasks"]),
        "retrieval_tool_calls": audit["retrieval"], "nested_researcher_count": sum(t["parent"] in task_ids for t in audit["tasks"]),
        "latency_ms": (audit["ended"] - start).total_seconds() * 1000,
        "json_export_ms": (audit["exported"] - start).total_seconds() * 1000 if audit["exported"] else None,
        "projection": "persisted-production-audit",
        "observed_hitl_state": "NONE" if audit["hitl"] == 0 else "OBSERVED",
    }
    run_id = audit["id"]
    feedback = [eval_verdict_match(example["inputs"], outputs, example["outputs"])]
    if not audit["hitl"]:
        feedback.extend(
            row for row in eval_hitl_and_authority(example["inputs"], outputs, example["outputs"])
            if row["key"] == "hitl_match"
        )
    for key in ("model_calls", "tool_calls", "hitl_count", "researcher_task_count",
                "nested_researcher_count"):
        if outputs[key] is not None:
            feedback.append({"key": key, "score": outputs[key]})
    for key in ("latency_ms", "json_export_ms"):
        if outputs[key] is not None:
            feedback.append({"key": key.replace("_ms", "_seconds"), "score": outputs[key] / 1000})
    for name, count in audit["retrieval"].items():
        feedback.append({"key": f"retrieval_{name}_calls", "score": count})
    # A stable key makes the scheduled replay idempotent even after a partial upload.
    existing = {row.key for row in client.list_feedback(run_ids=[run_id])}
    if not existing:
        # No read first: the SDK ignores the conflict when an earlier attempt already created this run.
        client.create_run("Fogewise production audit", {"case_id": case, "repositoryCommit": audit["commit"]},
                          "chain", id=run_id, start_time=start, project_name=project,
                          reference_example_id=matches[0].id, outputs=outputs, end_time=audit["ended"])
    for row in feedback:
        key = row["key"]
        if key in existing:
            continue
        client.create_feedback(run_id, key, score=row["score"], comment=row.get("comment"),
                               feedback_id=uuid5(UUID(str(run_id)), key), session_id=session.id)


def main():
    """Business purpose: Sync the enrolled production audits on each scheduler tick.

    Business rules:
    - Explicit enrollment is required; no customer audit is discovered or uploaded automatically.

    Execution flow:
    1. Read the configured pins and fetch completed audits. 2. Validate and publish each match.

    Failure cases:
    - A rejected enrollment is logged without publishing; failures can be retried safely.

    Side effects:
    - Reads production state without mutation and writes benchmark evaluation feedback.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path, required=True)
    parser.add_argument("--enroll", nargs=3, action="append", required=True, metavar=("ASSESSMENT", "DATASET", "CASE"))
    args = parser.parse_args()
    env = dotenv_values(args.env_file)
    db_url = env["DATABASE_URL"].partition("?")[0]
    client = Client(api_key=env["LANGSMITH_API_KEY"], api_url=env.get("LANGSMITH_ENDPOINT") or "https://api.smith.langchain.com")
    for assessment, filename, case in args.enroll:
        if Path(filename).name != filename:
            raise ValueError("Dataset filename must be relative to the fixture catalog")
        spec = load_langsmith_dataset_spec(_DATASETS / filename, case_ids=[case])
        with connect(make_conninfo(db_url, options="-c default_transaction_read_only=on"), row_factory=dict_row) as db:
            audit = load_audit(db, str(UUID(assessment)))
        if audit is None:
            print(f"{case}: pending")
            continue
        example, = spec.examples
        if not match_case(audit, example):
            raise ValueError(f"{case}: production audit pins or selected scope differ from fixture")
        publish(client, audit, spec, example)
        print(f"{case}: published {audit['id']}")


if __name__ == "__main__":
    main()
