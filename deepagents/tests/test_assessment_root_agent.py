"""Offline proof of the Assessment Root surface: tools, thread binding, researcher isolation.

The model is scripted; the Deep Agents graph, tool schemas, native ``task()``, permissions and the
governed tool code are real. The API is an in-memory fake that records every call.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

import pytest
from deepagents.backends import FilesystemBackend
from langchain_core.exceptions import ModelRefusalError
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langgraph.checkpoint.memory import InMemorySaver
from pydantic import ValidationError

from assessment_root.agent import create_assessment_root_agent, root_permissions
from assessment_root.client import AssessmentApiError
from assessment_root.researcher import RESEARCHER_NAME
from assessment_root.runner import run_assessment_root
from assessment_root.tools import ROOT_TOOL_NAMES, RootRun, SearchTrace, _activity_target, build_root_tools
from test_native_researcher_task_preparation import ScriptedModel

ASSESSMENT = "11111111-1111-4111-8111-111111111111"
THREAD = "22222222-2222-4222-8222-222222222222"
EXECUTION = "33333333-3333-4333-8333-333333333333"
COMMIT = "a" * 40
PINS = {
    "ruleSetVersionId": "44444444-4444-4444-8444-444444444444",
    "repositorySnapshotId": "55555555-5555-4555-8555-555555555555",
    "repositoryCommit": COMMIT,
}


class RootScriptedModel(ScriptedModel):
    model_name: str = "assessment-root-test"

    def _get_ls_params(self, **kwargs: Any) -> dict[str, str]:
        return {"ls_provider": self.model_name, "ls_model_type": "chat"}


def _call(name: str, args: dict[str, Any], call_id: str) -> AIMessage:
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}])


def complete_root_messages():
    return [
        _call("request_finalization", {}, "finalize"),
        _call("submit_final_report", {"summary": "Verified report.", "findings": [{"assessment_rule_id": "ER-1", "summary": "Verified rule."}]}, "report"),
    ]


class FakeClient:
    """In-memory stand-in for the API tool plane; records every governed call."""

    def __init__(self, *, open_requests: list[str] | None = None) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.lease_token: str | None = None
        self.assessment_id: str | None = None
        self.case_revision = 0
        self.lifecycle_state = "ACTIVE"
        self.open_requests = open_requests or []
        self.reject_decision: AssessmentApiError | None = None
        self.rule_set_override: dict[str, Any] | None = None
        self.legal_texts: dict[tuple[str, str], dict[str, Any]] = {}

    def claim(self, assessment_id: str) -> dict[str, Any]:
        self.assessment_id = assessment_id
        self.lease_token = "lease-1"
        self.calls.append(("claim", assessment_id))
        return {
            "assessmentId": assessment_id,
            "threadId": THREAD,
            "executionId": EXECUTION,
            "leaseToken": "lease-1",
            "leaseExpiresAt": "2030-01-01T00:00:00.000Z",
            "checkpointNamespace": assessment_id,
            "executionState": "RUNNING",
        }

    def root_control(self) -> dict[str, Any] | None:
        return None

    def context(self) -> dict[str, Any]:
        self.calls.append(("context", None))
        return {
            "assessmentId": self.assessment_id,
            "threadId": THREAD,
            "lifecycleState": self.lifecycle_state,
            "lifecycleRevision": 2,
            "caseRevision": self.case_revision,
            "decisionScopeId": "ASSESSMENT",
            "repositoryScanJobId": "job-1",
            "repositoryId": "repository-123",
            "coverage": [
                {
                    "assessmentRuleId": "ER-1",
                    "assessmentRuleVersion": "v1",
                    "resolutionState": "PENDING",
                    "currentDecisionId": None,
                    "decisionRevision": 0,
                }
            ],
            "facts": [],
            "evidence": [],
            "openHumanRequestIds": self.open_requests,
            "budgetState": {
                "status": "ADMITTED",
                "limits": {"maxModelCalls": 100, "maxTotalTokens": 2000000},
                "cumulativeUsage": {"modelCalls": 0, "totalTokens": 0, "consecutiveTurnsWithoutProgress": 0},
            },
            **PINS,
        }

    def legal_source_text(self, document_id: str, locator: str) -> dict[str, Any]:
        self.calls.append(("legal_text", (document_id, locator)))
        found = self.legal_texts.get((document_id, locator))
        if found is None:
            raise AssessmentApiError(404, "ASSESSMENT_DOMAIN_REQUEST_INVALID", {"reason": "LEGAL_SOURCE_PROVISION_NOT_FOUND"})
        return found

    def legal_source_search(self, query: str) -> dict[str, Any]:
        self.calls.append(("legal_search", query))
        words = query.lower().split()
        matches = [
            {"documentId": doc, "locator": loc, "contentSha256": text["contentSha256"], "snippet": text["content"][:80]}
            for (doc, loc), text in self.legal_texts.items()
            if all(word in text["content"].lower() for word in words)
        ]
        return {"matches": matches, "truncated": False}

    def repository_discovery_summary(self, repository_key: str | None = None) -> dict[str, Any]:
        self.calls.append(("discovery_summary", repository_key))
        return {"available": False, "discovery": None}

    def repository_discovery_ranges(
        self, record_id: str, *, offset: int = 0, limit: int = 25
    ) -> dict[str, Any]:
        self.calls.append(("discovery_ranges", (record_id, offset, limit)))
        return {
            "recordId": record_id,
            "contentDigest": "sha256:" + "1" * 64,
            "total": 0,
            "offset": offset,
            "limit": limit,
            "nextOffset": None,
            "ranges": [],
        }

    def repository_discovery_details(
        self,
        record_id: str,
        collection: str,
        *,
        offset: int = 0,
        limit: int = 25,
    ) -> dict[str, Any]:
        self.calls.append(
            ("discovery_details", (record_id, collection, offset, limit))
        )
        return {
            "recordId": record_id,
            "contentDigest": "sha256:" + "1" * 64,
            "collection": collection,
            "total": 0,
            "offset": offset,
            "limit": limit,
            "nextOffset": None,
            "items": [],
        }

    def post_repository_discovery(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("discovery", body))
        return {
            "recordId": "66666666-6666-4666-8666-666666666666",
            "cacheIdentity": body["cacheIdentity"],
            "contentDigest": body["contentDigest"],
            "replayed": False,
        }

    def post_repository_discovery_expansion(
        self, body: dict[str, Any]
    ) -> dict[str, Any]:
        self.calls.append(("discovery_expansion", body))
        return {
            "expansionId": "77777777-7777-4777-8777-777777777777",
            "idempotencyKey": body["idempotencyKey"],
            "replayed": False,
        }

    def rule_set(self) -> dict[str, Any]:
        self.calls.append(("rule_set", None))
        if self.rule_set_override is not None:
            return self.rule_set_override
        return {
            "ruleSetVersionId": PINS["ruleSetVersionId"],
            "legalRequirements": [{"legalRequirementId": "LR-1", "title": "t", "proposition": "p"}],
            "assessmentRules": [
                {
                    "assessmentRuleId": "ER-1",
                    "assessmentRuleVersion": "v1",
                    "concept": "retention",
                    "legalRequirementIds": ["LR-1"],
                    "criteria": [{"criterionId": "C-1", "statement": "s"}],
                }
            ],
            "contextRelations": [],
        }

    def post_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("evidence", body))
        return {"evidenceId": "66666666-6666-4666-8666-666666666666", "state": "ACCEPTED", "replayed": False}

    def post_fact(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("fact", body))
        self.case_revision += 1
        return {"factId": "77777777-7777-4777-8777-777777777777", "caseRevision": self.case_revision}

    def start_investigation(self, rule_id: str) -> dict[str, Any]:
        self.calls.append(("investigation", rule_id))
        return {"resolutionState": "INVESTIGATING"}

    def post_decision(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("decision", body))
        if self.reject_decision:
            raise self.reject_decision
        return {"decisionId": "88888888-8888-4888-8888-888888888888", "decisionRevision": 1, "replayed": False}

    def request_finalization(self, body=None):
        self.calls.append(("finalization", body))
        self.lifecycle_state = "FINALIZING"
        return {"lifecycleState": self.lifecycle_state, "blockers": []}

    def post_final_report(self, body):
        assert self.lifecycle_state == "FINALIZING"
        self.calls.append(("final_report", body))
        self.lifecycle_state = "COMPLETE"
        return {"lifecycleState": self.lifecycle_state, "artifactId": "server-report"}

    def post_human_request(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("human", body))
        return {"requestId": "99999999-9999-4999-8999-999999999999", "caseRevision": self.case_revision, "requestRevision": 0}

    def post_human_requests_batch(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("human_batch", body))
        requests = []
        for i, req in enumerate(body.get("requests", [])):
            req_id = req.get("sourceRequestId") or f"99999999-9999-4999-8999-{i:012d}"
            requests.append({
                "requestId": req_id,
                "caseRevision": self.case_revision,
                "requestRevision": 0,
            })
        return {"requests": requests}

    def post_activity(self, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append(("activity", body))
        return {"eventId": "e", "sequence": 1}

    def finish(self, state: str, **metadata: Any) -> dict[str, Any]:
        self.calls.append(("finish", state))
        return {"executionState": state}

    def heartbeat(self) -> dict[str, Any]:
        return {"leaseExpiresAt": "2030-01-01T00:00:00.000Z"}


def _repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    (root / "src").mkdir(parents=True)
    (root / "src" / "retention.py").write_text("a = 1\nb = 2\nkeep_days = 7\nc = 4\n", encoding="utf-8")
    return root


def _run(tmp_path: Path, client: FakeClient) -> RootRun:
    backend = FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True)
    run = RootRun(client=client, assessment_id=ASSESSMENT, thread_id=THREAD, execution_id=EXECUTION, backend=backend)
    run.adopt_context(client.context())
    return run


def _tools(run: RootRun) -> dict[str, Any]:
    return {tool.name: tool for tool in build_root_tools(run)}


# ---- governed tools -----------------------------------------------------------------------------


def test_cite_repository_source_mints_only_through_the_server_with_a_verified_hash(tmp_path) -> None:
    client = FakeClient()
    tools = _tools(_run(tmp_path, client))

    result = json.loads(tools["cite_repository_source"].invoke({"path": "/src/retention.py", "start_line": 3, "end_line": 3}))

    assert result["ok"] is True and result["evidenceId"]
    body = next(b for kind, b in client.calls if kind == "evidence")
    assert body["type"] == "REPOSITORY_SOURCE" and body["repositoryCommit"] == COMMIT
    assert body["path"] == "src/retention.py"
    assert body["excerptSha256"] == "sha256:" + hashlib.sha256(b"keep_days = 7").hexdigest()
    # The agent can never type an evidence ID, identity, lease or hash.
    schema = tools["cite_repository_source"].args_schema.model_json_schema()["properties"]
    assert set(schema) == {"path", "start_line", "end_line"}


def test_cite_reuses_accepted_span_across_rules_in_one_execution(tmp_path) -> None:
    client = FakeClient()
    cite = _tools(_run(tmp_path, client))["cite_repository_source"]
    args = {"path": "/src/retention.py", "start_line": 3, "end_line": 3}

    first = json.loads(cite.invoke(args))
    again = json.loads(cite.invoke({**args, "path": "src/retention.py"}))
    assert first == again
    assert len([body for kind, body in client.calls if kind == "evidence"]) == 1


def test_cite_rejects_missing_files_and_out_of_range_without_calling_the_api(tmp_path) -> None:
    client = FakeClient()
    tools = _tools(_run(tmp_path, client))
    assert json.loads(tools["cite_repository_source"].invoke({"path": "nope.py", "start_line": 1, "end_line": 1}))["code"] == "FILE_NOT_FOUND"
    assert json.loads(tools["cite_repository_source"].invoke({"path": "src/retention.py", "start_line": 1, "end_line": 99}))["code"] == "RANGE_OUT_OF_BOUNDS"
    assert not any(kind == "evidence" for kind, _ in client.calls)


def test_binary_document_cannot_be_cited_as_original_source_lines(tmp_path) -> None:
    client = FakeClient()
    tools = _tools(_run(tmp_path, client))
    for path in ("src/policy.pdf", "src/Policy.DOCX"):
        result = json.loads(tools["cite_repository_source"].invoke(
            {"path": path, "start_line": 1, "end_line": 1}
        ))
        assert result["code"] == "DOCUMENT_LOCATOR_REQUIRED"
    assert not any(kind == "evidence" for kind, _ in client.calls)


def test_document_citation_uses_only_original_runtime_receipt_and_no_model_hash(tmp_path, monkeypatch) -> None:
    from test_repository_document_markdown import sample_docx
    from tools.common.capabilities.platform.repository_document_markdown import extract_original_document_evidence
    client = FakeClient()
    run = _run(tmp_path, client)
    data = sample_docx()
    seen = []
    def read(path, locator, pins):
        seen.append((path, pins))
        return extract_original_document_evidence(data, path, locator)
    monkeypatch.setattr(run.backend, "read_document_evidence", read, raising=False)
    tool = _tools(run)["cite_repository_document"]
    assert set(tool.args_schema.model_json_schema()["properties"]) == {"path", "locator"}
    locator = {"kind": "DOCX_TABLE_CELL", "block": 2, "row": 1, "cell": 1}
    result = json.loads(tool.invoke({"path": "docs/policy.docx", "locator": locator}))
    assert result["ok"] is True and result["excerpt"] == "Approval required"
    assert seen[0][1]["snapshotId"] == PINS["repositorySnapshotId"]
    body = next(b for kind, b in client.calls if kind == "evidence")
    assert body["type"] == "REPOSITORY_DOCUMENT"
    assert body["originalSha256"] == "sha256:" + hashlib.sha256(data).hexdigest()
    assert body["excerptSha256"] == "sha256:" + hashlib.sha256(b"Approval required").hexdigest()
    assert "excerpt" not in body
    assert all(result[key] == body[key] for key in ("type", "locator", "originalSha256", "excerptSha256", "extractor"))
    assert json.loads(tool.invoke({"path": "../docs/policy.docx", "locator": locator}))["ok"] is False
    assert len(seen) == 1


def test_search_trace_marks_result_truncation_and_reports_dropped_calls(monkeypatch) -> None:
    monkeypatch.setattr("assessment_root.tools._MAX_TRACE", 1)
    trace = SearchTrace()
    trace.on_tool_start({"name": "grep"}, "", run_id="first", inputs={"pattern": "notice"})
    trace.on_tool_end('{"hasMore":true,"results":[]}', run_id="first")
    trace.on_tool_start({"name": "glob"}, "", run_id="second", inputs={"pattern": "**/*"})
    trace.on_tool_end("one result", run_id="second")

    entries, dropped = trace.snapshot_and_reset()

    assert len(entries) == 1 and entries[0]["truncated"] is True
    assert dropped == 1
    assert trace.snapshot_and_reset() == ([], 0)


def test_repository_tool_activity_exposes_only_the_bounded_target(monkeypatch) -> None:
    events = []
    monkeypatch.setattr("orchestration.agent_stream.publish_agent_stream_event", lambda kind, **fields: events.append((kind, fields)))
    trace = SearchTrace()
    trace.on_tool_start(
        {"name": "read_file"}, "private-input", run_id="call-a",
        inputs={"file_path": "/src/app.py", "content": "private customer source"},
    )
    trace.on_tool_end("private customer source", run_id="call-a")
    kind, fields = events[0]
    assert kind == "TOOL_RESULT"
    assert {key: fields[key] for key in ("tool_name", "tool_call_id", "status")} == {
        "tool_name": "read_file", "tool_call_id": "call-a", "status": "COMPLETED",
    }
    assert set(fields["data"]) == {"result_count", "duration_ms", "target"}
    assert fields["data"]["target"] == "/src/app.py"
    trace.on_tool_start({"name": "grep"}, "private query", run_id="call-b")
    trace.on_tool_error(RuntimeError("private failure"), run_id="call-b")
    assert [fields["status"] for _, fields in events] == ["COMPLETED", "FAILED"]
    assert "target" not in events[1][1]["data"]
    assert "private" not in repr(events)


def test_tool_result_reports_status_duration_and_result_count(monkeypatch) -> None:
    events = []
    monkeypatch.setattr("orchestration.agent_stream.publish_agent_stream_event", lambda kind, **fields: events.append((kind, fields)))
    trace = SearchTrace()
    trace.on_tool_start({"name": "grep"}, "", run_id="a", inputs={"pattern": "retention days"})
    trace.on_tool_end('{"results":[1,2,3]}', run_id="a")
    trace.on_tool_start({"name": "grep"}, "", run_id="b")
    trace.on_tool_end('{"hasMore":true,"results":[1]}', run_id="b")
    trace.on_tool_start({"name": "read_file"}, "", run_id="c")
    trace.on_tool_end("Codebase Memory index is unavailable: boom", run_id="c")
    trace.on_tool_start({"name": "ls"}, "", run_id="d")
    trace.on_tool_error(RuntimeError("private"), run_id="d")

    assert [(fields["tool_name"], fields["status"]) for _, fields in events] == [
        ("grep", "COMPLETED"), ("grep", "TRUNCATED"), ("read_file", "FAILED"), ("ls", "FAILED"),
    ]
    assert [fields["data"]["result_count"] for _, fields in events] == [3, 1, 0, 0]
    assert all(isinstance(fields["data"]["duration_ms"], int) and fields["data"]["duration_ms"] >= 0 for _, fields in events)
    assert [fields["data"].get("target") for _, fields in events] == ["retention days", None, None, None]
    assert "private" not in repr(events)



def test_graphify_trace_coverage_records_candidates_and_truncation(monkeypatch) -> None:
    events = []
    monkeypatch.setattr("orchestration.agent_stream.publish_agent_stream_event", lambda kind, **fields: events.append((kind, fields)))
    trace = SearchTrace()
    cases = [
        ('Graphify trace: {"status":"CANDIDATES","callers":["api.py:run","api.py:run"],"callees":["sdk.py:invoke"],"truncated":true}', "TRUNCATED", 2),
        ('Graphify trace: {"status":"NO_MATCH","callers":[],"callees":[],"truncated":false}', "COMPLETED", 0),
        ('Graphify trace: {"status":"AMBIGUOUS","callers":[],"callees":[],"truncated":false}', "COMPLETED", 0),
        ('Graphify trace: {"status":"CANDIDATES","callers":[],"callees":["sdk.py:invoke"],"truncated":false}', "COMPLETED", 1),
        ("Graph or source retrieval unavailable; use guarded native file search and record coverage gaps.", "FAILED", 0),
    ]
    for i, (output, _, _) in enumerate(cases):
        trace.on_tool_start({"name": "trace_call_path"}, "", run_id=str(i), inputs={"function_name": "app.py:run"})
        trace.on_tool_end("Untrusted static investigation leads.\n" + output if i < 4 else output, run_id=str(i))
    assert [(fields["status"], fields["data"]["result_count"]) for _, fields in events] == [
        (status, count) for _, status, count in cases
    ]


def test_activity_target_picks_the_one_displayable_argument_per_tool() -> None:
    assert _activity_target("read_file", {"file_path": "/src/a.py"}) == "/src/a.py"
    assert _activity_target("read_file", {"path": "src/a.py"}) == "src/a.py"
    assert _activity_target("ls", {"path": "/src"}) == "/src"
    assert _activity_target("glob", {"pattern": "**/*.py"}) == "**/*.py"
    assert _activity_target("grep", {"pattern": "retention"}) == "retention"
    assert _activity_target("search_code_text", {"pattern": "notice"}) == "notice"
    for tool in ("search_code_graph", "trace_call_path", "get_repository_architecture", "task"):
        assert _activity_target(tool, {"pattern": "x", "file_path": "y"}) is None


def test_activity_target_is_one_bounded_line_or_nothing() -> None:
    assert _activity_target("grep", {"pattern": "  notice \n\t retention "}) == "notice retention"
    long = _activity_target("grep", {"pattern": "a" * 500})
    assert long is not None and len(long) == 160 and long.endswith("…")
    for args in (None, "grep", {}, {"pattern": ""}, {"pattern": "   "}, {"pattern": 7}, {"pattern": ["a"]}):
        assert _activity_target("grep", args) is None


@pytest.mark.parametrize("target", [
    "Bearer samplecredential123",
    "token=samplecredential123",
    "a" * 155 + " Bearer samplecredential123",
])
def test_activity_target_omits_credentials_before_stream_redaction_and_truncation(target: str) -> None:
    # Generic stream redaction removes matched text, so reject the whole target before it runs.
    assert _activity_target("grep", {"pattern": target}) is None


def test_tool_result_events_do_not_change_trace_entries(monkeypatch) -> None:
    monkeypatch.setattr("orchestration.agent_stream.publish_agent_stream_event", lambda kind, **fields: None)
    trace = SearchTrace()
    trace.on_tool_start({"name": "grep"}, "", run_id="a", inputs={"pattern": "notice"})
    trace.on_tool_end('{"results":[1]}', run_id="a")
    entries, _ = trace.snapshot_and_reset()
    assert set(entries[0]) == {"tool", "args", "input", "resultCount", "truncated", "failed"}


@pytest.mark.parametrize(
    ("output", "expected"),
    [
        ('{"has_more":false,"truncated":false}', False),
        ('{"hasMore":true,"results":[]}', True),
        ('{"note":"not truncated","has_more":false}', False),
        ("[truncated; narrow the query]", True),
    ],
)
def test_search_trace_requires_affirmative_truncation_metadata(output, expected) -> None:
    trace = SearchTrace()
    trace.on_tool_start({"name": "grep"}, "", run_id="search", inputs={"pattern": "notice"})
    trace.on_tool_end(output, run_id="search")

    entries, _ = trace.snapshot_and_reset()

    assert entries[0]["truncated"] is expected


@pytest.mark.parametrize(
    ("output", "count"),
    [
        ("No matches found", 0),
        ("No files found", 0),
        ("(no results)", 0),
        ("[]", 0),
        ("['/README.md', '/src/notices.py']", 2),
        ('["/README.md", "/src/notices.py"]', 2),
        ("/README.md\n/src/notices.py", 2),
        ("/src/notices.py:1: No matches found", 1),
    ],
)
def test_search_trace_counts_native_search_outputs(output, count) -> None:
    trace = SearchTrace()
    trace.on_tool_start({"name": "grep"}, "", run_id="search", inputs={"pattern": "notify"})
    trace.on_tool_end(output, run_id="search")
    entries, _ = trace.snapshot_and_reset()
    assert entries[0]["resultCount"] == count


def test_search_coverage_rejects_agent_fabricated_scope_and_query_fields(tmp_path) -> None:
    client = FakeClient()
    tools = _tools(_run(tmp_path, client))
    schema = tools["record_search_coverage"].args_schema

    assert set(schema.model_fields) == {
        "source_evidence_ids",
        "inspected_entry_points",
        "known_gaps",
        "direct_source_fallbacks",
    }
    with pytest.raises(ValidationError):
        schema.model_validate(
            {
                "scopes": [{"kind": "SOURCE_DIRECTORY", "path": "."}],
                "queries": [],
                "repository_commit": COMMIT,
            }
        )
    out = json.loads(tools["record_search_coverage"].invoke({"known_gaps": ["I searched everything"]}))
    assert out["code"] == "NO_SEARCH_ACTIVITY"
    assert not any(kind == "evidence" for kind, _ in client.calls)


def test_tool_schemas_expose_no_identity_pin_or_lifecycle_fields(tmp_path) -> None:
    tools = _tools(_run(tmp_path, FakeClient()))
    assert set(tools) == set(ROOT_TOOL_NAMES)
    forbidden = {"assessment_id", "thread_id", "execution_id", "lease", "evidence_id", "commit", "pins", "lifecycle", "state"}
    for tool in tools.values():
        fields = set(tool.args_schema.model_json_schema().get("properties", {}))
        assert not (fields & forbidden), (tool.name, fields & forbidden)


def test_submit_decision_binds_pins_versions_and_idempotency_from_server_state(tmp_path) -> None:
    evidence = "66666666-6666-4666-8666-666666666666"
    coverage = "55555555-5555-4555-8555-555555555555"

    class SeededClient(FakeClient):
        def __init__(self) -> None:
            super().__init__()
            self._decision_revision = 0

        def post_decision(self, body: dict[str, Any]) -> dict[str, Any]:
            res = super().post_decision(body)
            self._decision_revision += 1
            return {**res, "decisionRevision": self._decision_revision}

        def context(self) -> dict[str, Any]:
            out = super().context()
            out["coverage"][0]["decisionRevision"] = self._decision_revision
            # Provide accepted source + bounded search coverage to test server pin binding.
            out["evidence"] = [
                {
                    "evidenceId": evidence,
                    "type": "REPOSITORY_SOURCE",
                    "state": "ACCEPTED",
                    "repositoryCommit": COMMIT,
                    "payload": {"path": "app.py", "startLine": 1, "endLine": 5, "content": "register_duty = True"},
                },
                {
                    "evidenceId": coverage,
                    "type": "SEARCH_COVERAGE",
                    "state": "ACCEPTED",
                    "repositoryCommit": COMMIT,
                    "payload": {
                        "queries": [{"tool": "grep", "pattern": "register_duty", "scope": ".", "result_count": 1, "truncated": False}],
                        "inspectedPaths": ["app.py"],
                        "knownGaps": [],
                    },
                },
            ]
            return out

    client = SeededClient()
    tools = _tools(_run(tmp_path, client))
    args = {
        "assessment_rule_id": "ER-1",
        "applicability": "APPLICABLE",
        "rationale": "The duty applies.",
        "legal_context_ids": ["LR-1"],
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": evidence}, {"type": "ASSESSMENT_EVIDENCE", "id": coverage}],
        "criteria": [
            {
                "criterion_id": "C-1",
                "outcome": "MET",
                "rationale": "Seen.",
                "references": [{"type": "ASSESSMENT_EVIDENCE", "id": evidence}, {"type": "ASSESSMENT_EVIDENCE", "id": coverage}],
            }
        ],
        "compliance": "COMPLIANT",
    }
    # One serialized decision uses the context already read for its pins and revision.
    before = len(client.calls)
    first = json.loads(tools["submit_rule_decision"].invoke(args))
    assert first["ok"] is True and first["decisionRevision"] == 1
    assert [kind for kind, _ in client.calls[before:]] == ["context", "rule_set", "decision"]
    request = next(b for kind, b in client.calls if kind == "decision")
    decision = request["decision"]
    assert decision["assessmentRuleVersion"] == "v1"
    assert decision["ruleSetVersionId"] == PINS["ruleSetVersionId"]
    assert decision["repositorySnapshotId"] == PINS["repositorySnapshotId"]
    assert decision["repositoryCommit"] == COMMIT and decision["scopeId"] == "ASSESSMENT"
    assert request["expectedDecisionRevision"] == 0
    assert request["idempotencyKey"].startswith(f"decision:{THREAD}:")
    tools["submit_rule_decision"].invoke(args)
    replay = [b for kind, b in client.calls if kind == "decision"][-1]
    assert replay["idempotencyKey"] == request["idempotencyKey"]
    assert replay["expectedDecisionRevision"] == 1
    # Semantic content is exactly what the model authored.
    assert decision["applicability"] == "APPLICABLE" and decision["compliance"] == "COMPLIANT"
    assert decision["rationale"] == "The duty applies."


_ACCEPTED_FACT = "77777777-7777-4777-8777-777777777777"
_ACCEPTED_COVERAGE = "55555555-5555-4555-8555-555555555555"


class _AcceptedReferencesClient(FakeClient):
    """Seeds a valid accepted fact and bounded search coverage for a proposal."""

    def context(self) -> dict[str, Any]:
        out = super().context()
        out["facts"] = [
            {
                "factId": _ACCEPTED_FACT,
                "caseRevision": 0,
                "kind": "FACT",
                "state": "ACCEPTED",
                "authority": "HUMAN_PROVIDED",
                "statement": "System is out of scope.",
                "evidenceIds": [],
            }
        ]
        out["evidence"] = [
            {
                "evidenceId": _ACCEPTED_COVERAGE,
                "type": "SEARCH_COVERAGE",
                "state": "ACCEPTED",
                "repositoryCommit": COMMIT,
                "payload": {
                    "queries": [{"tool": "glob", "pattern": "**/*", "scope": ".", "result_count": 0, "truncated": False}],
                    "inspectedPaths": ["README.md"],
                    "knownGaps": [],
                },
            }
        ]
        return out


def _submit_out_of_scope(tools: dict[str, Any], legal_context_id: str, fact_id: str = _ACCEPTED_FACT) -> dict[str, Any]:
    return json.loads(
        tools["submit_rule_decision"].invoke(
            {
                "assessment_rule_id": "ER-1",
                "applicability": "NOT_APPLICABLE",
                "rationale": "Out of scope.",
                "legal_context_ids": [legal_context_id],
                "references": [
                    {"type": "CONFIRMED_FACT", "id": fact_id},
                    {"type": "ASSESSMENT_EVIDENCE", "id": _ACCEPTED_COVERAGE},
                ],
            }
        )
    )


@pytest.mark.parametrize("catalog_only", [False, True])
def test_rejected_decision_is_returned_as_structured_feedback_not_raised(tmp_path, catalog_only) -> None:
    client = _AcceptedReferencesClient()
    client.reject_decision = AssessmentApiError(
        422, "ASSESSMENT_DECISION_VALIDATION_FAILED", {"failures": "CRITERIA_INCOMPLETE:C-1,UNKNOWN_LEGAL_CONTEXT:LR-9"}
    )
    # The full-audit vertical submits after catalog discovery and repairs all API failures together.
    tools = _tools(_run(tmp_path, client))
    if catalog_only:
        tools["get_pinned_rule_set"].invoke({})
    out = _submit_out_of_scope(tools, "LR-9" if catalog_only else "LR-1")
    assert out["ok"] is False and out["code"] == "ASSESSMENT_DECISION_VALIDATION_FAILED"
    assert out["failures"] == ["CRITERIA_INCOMPLETE:C-1", "UNKNOWN_LEGAL_CONTEXT:LR-9"]
    assert out["retryable"] is False


def test_mistyped_fact_or_unlinked_legal_context_is_answered_locally_with_the_valid_ids(tmp_path) -> None:
    """A copy slip must be corrected from the reply: neither a server round trip nor a model judge is spent on it."""
    client = _AcceptedReferencesClient()
    tools = _tools(_run(tmp_path, client))

    provision_locator = _submit_out_of_scope(tools, "doc-1::art-3::cl-1::pt-c")
    mistyped_fact = _submit_out_of_scope(tools, "LR-1", fact_id=_ACCEPTED_FACT.replace("7777-4777", "777-4777"))

    assert provision_locator["code"] == "UNKNOWN_LEGAL_CONTEXT"
    assert provision_locator["legalRequirementIds"] == ["LR-1"]
    assert mistyped_fact["code"] == "DECISION_REFERENCES_NOT_ACCEPTED"
    assert mistyped_fact["factIds"] == [_ACCEPTED_FACT.replace("7777-4777", "777-4777")]
    assert not any(kind == "decision" for kind, _ in client.calls)


def test_fact_tool_advances_the_local_case_revision_from_the_server_answer(tmp_path) -> None:
    client = FakeClient()
    run = _run(tmp_path, client)
    tools = _tools(run)
    out = json.loads(tools["accept_case_fact"].invoke({"kind": "USE_CASE", "statement": "A notice service.", "evidence_ids": ["66666666-6666-4666-8666-666666666666"]}))
    assert out["ok"] and out["caseRevision"] == 1 and run.case_revision == 1
    body = next(b for kind, b in client.calls if kind == "fact")
    assert body["expectedCaseRevision"] == 0


def test_bounded_coverage_reuses_accepted_spans_without_reusing_partial_inventory(tmp_path) -> None:
    class AcceptedSourceClient(FakeClient):
        def context(self):
            return {**super().context(), "repositories": [{"repositoryKey": "lcsp"}], "evidence": [{
                "evidenceId": "accepted-source", "type": "REPOSITORY_SOURCE", "state": "ACCEPTED",
                "repositoryKey": "lcsp", "repositoryCommit": COMMIT, "payload": {"path": "src/retention.py"},
            }]}

    client = AcceptedSourceClient()
    run = _run(tmp_path, client)
    run.trace.record({"tool": "glob", "args": {"pattern": "**/*"}, "truncated": True})
    coverage = _tools(run)["record_search_coverage"]
    partial = json.loads(coverage.invoke({}))
    assert partial["coverageComplete"] is False

    out = json.loads(coverage.invoke({"source_evidence_ids": ["accepted-source"]}))
    assert out["coverageComplete"] is True
    body = [body for kind, body in client.calls if kind == "evidence"][-1]
    assert body["scopes"] == [{"kind": "SOURCE_FILE", "path": "src/retention.py"}]
    assert body["queries"] == [] and body["knownGaps"] == []
    bad = json.loads(coverage.invoke({"source_evidence_ids": ["fabricated"]}))
    assert bad["code"] == "BOUNDED_SOURCE_EVIDENCE_INVALID"

    mixed = json.loads(coverage.invoke({
        "source_evidence_ids": ["accepted-source"], "known_gaps": ["not checked"], "inspected_entry_points": ["src/a.py"],
    }))
    assert mixed["ok"] is True and mixed["coverageComplete"] is True
    assert mixed["ignoredFields"] == ["inspected_entry_points", "known_gaps"]
    assert mixed["coverageScope"] == "CITED_SPANS_ONLY"
    assert mixed["reportedGaps"] == ["not checked"]
    assert "NOT_DETERMINED" in mixed["decisionGuidance"]
    body = [body for kind, body in client.calls if kind == "evidence"][-1]
    assert body["knownGaps"] == [] and body["queries"] == []


def test_selected_decision_rejects_unbound_ids_before_rule_hydration(tmp_path) -> None:
    class SelectedClient(FakeClient):
        def context(self):
            return {**super().context(), "auditRequest": {
                "requestId": "audit", "scopeMode": "SELECTED_RULES", "status": "RUNNING", "selectedRuleIds": ["ER-1"],
            }}

    client = SelectedClient()
    submit = _tools(_run(tmp_path, client))["submit_rule_decision"]
    args = {"applicability": "NOT_APPLICABLE", "rationale": "Fixture", "legal_context_ids": ["LR-1"],
            "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "invented"}]}
    outside = json.loads(submit.invoke({**args, "assessment_rule_id": "LR-1"}))
    assert outside["code"] == "RULE_NOT_IN_AUDIT_REQUEST"
    assert outside["selectedRuleIds"] == ["ER-1"]
    invalid = json.loads(submit.invoke({**args, "assessment_rule_id": "ER-1"}))
    assert invalid["code"] == "DECISION_REFERENCES_NOT_ACCEPTED"
    assert invalid["evidenceIds"] == ["invented"]
    assert all(kind not in {"rule_set", "decision"} for kind, _ in client.calls)


def test_search_coverage_is_built_from_the_runtime_trace_not_from_model_text(tmp_path) -> None:
    client = FakeClient()
    run = _run(tmp_path, client)
    tools = _tools(run)
    run.trace.on_tool_start(
        {"name": "search_code_graph"},
        "",
        run_id="graph",
        inputs={"name_pattern": "notify"},
    )
    run.trace.on_tool_end("(no results)", run_id="graph")
    run.trace.on_tool_start(
        {"name": "grep"}, "", run_id="grep", inputs={"pattern": "notify", "path": "/src"}
    )
    run.trace.on_tool_end(
        '{"results":[{"path":"src/notices.py"},{"path":"src/legacy.py"}],"hasMore":true}',
        run_id="grep",
    )
    run.trace.on_tool_start(
        {"name": "read_file"}, "", run_id="read", inputs={"file_path": "/src/retention.py"}
    )
    run.trace.on_tool_end("RETENTION_DAYS = 7", run_id="read")
    out = json.loads(
        tools["record_search_coverage"].invoke(
            {
                "inspected_entry_points": ["src/retention.py", "src/never_read.py"],
                "known_gaps": ["dynamic dispatch not traced"],
                "direct_source_fallbacks": [{"path": "src/retention.py", "reason": "graph had no node"}, {"path": "src/ghost.py", "reason": "x"}],
            }
        )
    )
    assert out["ok"] is True
    body = next(b for kind, b in client.calls if kind == "evidence")
    assert body["type"] == "SEARCH_COVERAGE"
    assert body["repositoryCommit"] == COMMIT
    assert {"kind": "SOURCE_DIRECTORY", "path": "src"} in body["scopes"]
    assert {"kind": "SOURCE_FILE", "path": "src/retention.py"} in body["scopes"]
    assert {"kind": "GRAPH_INDEX", "path": "."} in body["scopes"]
    assert body["queries"] == [
        {"tool": "search_code_graph", "query": "notify", "resultCount": 0, "truncated": False},
        {"tool": "grep", "query": "notify", "resultCount": 2, "truncated": True},
    ]
    # Only paths that were actually read can be claimed as inspected / fallback reads.
    assert body["inspectedEntryPoints"] == ["src/retention.py"]
    assert body["directSourceFallbacks"] == [{"path": "src/retention.py", "reason": "graph had no node"}]
    assert body["knownGaps"] == ["dynamic dispatch not traced"]
    again = json.loads(tools["record_search_coverage"].invoke({}))
    assert again["code"] == "NO_SEARCH_ACTIVITY"  # the trace was consumed



@pytest.mark.parametrize("fallback", [None, "grep", "search_code_text", "read_file"])
def test_graphify_only_coverage_requires_native_source_verification(tmp_path, fallback) -> None:
    client = FakeClient()
    run = _run(tmp_path, client)
    tools = _tools(run)
    run.trace.on_tool_start({"name": "search_code_graph"}, "", run_id="graph", inputs={"name_pattern": "notice"})
    run.trace.on_tool_end("Graphify status: NO_MATCH\n", run_id="graph")
    if fallback:
        args = {"file_path": "/src/retention.py"} if fallback == "read_file" else {"pattern": "notice", "path": "/src"}
        run.trace.on_tool_start({"name": fallback}, "", run_id="native", inputs=args)
        run.trace.on_tool_end("RETENTION_DAYS = 7" if fallback == "read_file" else "No matches found", run_id="native")
    result = json.loads(tools["record_search_coverage"].invoke({}))
    assert result["ok"] is True
    assert result["coverageComplete"] is (fallback is not None)
    body = next(body for kind, body in client.calls if kind == "evidence")
    assert bool(body["knownGaps"]) is (fallback is None)


def test_failed_search_is_recorded_as_a_coverage_gap(tmp_path) -> None:
    client = FakeClient()
    run = _run(tmp_path, client)
    tools = _tools(run)
    run.trace.on_tool_start(
        {"name": "search_code_graph"}, "", run_id="graph", inputs={"name_pattern": "notice"}
    )
    run.trace.on_tool_end(
        "Codebase Memory graph is unavailable: no repository sandbox is active.", run_id="graph"
    )

    out = json.loads(tools["record_search_coverage"].invoke({}))
    body = next(body for kind, body in client.calls if kind == "evidence")

    assert out["ok"] is True
    assert body["queries"] == [
        {"tool": "search_code_graph", "query": "notice", "resultCount": 0, "truncated": False}
    ]
    assert body["knownGaps"] == ["The search_code_graph search did not return a usable result."]


def test_failed_graph_search_does_not_poison_coverage_when_native_fallback_ran(tmp_path) -> None:
    client = FakeClient()
    run = _run(tmp_path, client)
    tools = _tools(run)
    run.trace.on_tool_start(
        {"name": "search_code_graph"}, "", run_id="graph", inputs={"name_pattern": "biometric"}
    )
    run.trace.on_tool_end(
        "Codebase Memory graph is unavailable: no repository sandbox is active.", run_id="graph"
    )
    run.trace.on_tool_start(
        {"name": "search_code_text"}, "", run_id="native", inputs={"pattern": "biometric", "path": "/src"}
    )
    run.trace.on_tool_end("No matches found", run_id="native")

    out = json.loads(tools["record_search_coverage"].invoke({}))
    body = next(body for kind, body in client.calls if kind == "evidence")

    assert out["ok"] is True
    assert out["coverageComplete"] is True
    assert body["knownGaps"] == []


def test_narrowed_untruncated_search_supersedes_earlier_broad_truncated_search(tmp_path) -> None:
    client = FakeClient()
    run = _run(tmp_path, client)
    tools = _tools(run)
    run.trace.on_tool_start(
        {"name": "search_code_text"}, "", run_id="broad", inputs={"pattern": "auth", "path": "/"}
    )
    run.trace.on_tool_end('results: 20 (cols: file lines)\n[truncated; narrow the query]', run_id="broad")
    run.trace.on_tool_start(
        {"name": "search_code_text"}, "", run_id="narrow", inputs={"pattern": "auth", "path": "/src"}
    )
    run.trace.on_tool_end('results: 1 (cols: file lines)\n  "/src/app.py" 10', run_id="narrow")

    out = json.loads(tools["record_search_coverage"].invoke({}))
    body = next(body for kind, body in client.calls if kind == "evidence")

    assert out["ok"] is True
    assert out["coverageComplete"] is True
    assert all(not q["truncated"] for q in body["queries"])


def _relevance(rule_ids: list[str]) -> list[dict[str, str]]:
    return [{"assessmentRuleId": rule_id, "evidenceNeed": "need", "rationale": "long text"} for rule_id in rule_ids]


def test_a_question_option_keyed_by_id_is_sent_as_value_and_the_schema_names_the_keys() -> None:
    from assessment_root.tools import OpenHumanRequestArgs

    args = OpenHumanRequestArgs.model_validate({
        "assessment_rule_id": "rule-1", "question": "q", "unresolved_fact": "f", "decision_impact": ["d"],
        "resolution_attempts": ["a"], "control_type": "SINGLE_SELECT",
        "choices": [{"id": "a", "label": "A"}, {"value": "b", "label": "B", "recommended": True}],
    })

    assert args.choices == [{"value": "a", "label": "A"}, {"value": "b", "label": "B", "recommended": True}]
    items = OpenHumanRequestArgs.model_json_schema()["properties"]["choices"]["items"]
    assert items["required"] == ["value", "label"]


def test_a_free_text_question_with_null_choices_is_not_refused() -> None:
    """The Root sent choices=null for a free-text question in production and lost a model turn to the refusal."""
    from assessment_root.tools import OpenHumanRequestArgs

    args = OpenHumanRequestArgs.model_validate({
        "assessment_rule_id": "rule-1", "question": "q", "unresolved_fact": "f", "decision_impact": ["d"],
        "resolution_attempts": ["a"], "control_type": "FREE_TEXT", "choices": None,
    })

    assert args.choices == []


# ---- the agent graph ------------------------------------------------------------------------------


def test_production_root_filesystem_backend_keeps_permissions_without_shell(tmp_path, monkeypatch) -> None:
    from langchain_core.tools import tool

    from assessment_root.boundary import sandbox_backend_factory
    from tools.common.capabilities.platform import graphify_index, repository_sandbox

    repo = _repo(tmp_path)
    sandbox = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    monkeypatch.setattr(repository_sandbox, "REPOSITORY_ROOT", "/repo")
    monkeypatch.setattr(repository_sandbox, "REPOSITORY_AGENT_STATE", "/repo/.lcsp/agent")
    monkeypatch.setattr(repository_sandbox, "resolve_repository_thread_backend", lambda _config: sandbox)
    monkeypatch.setattr(repository_sandbox, "hydrate_repository", lambda _backend, **_pins: None)
    receipt = graphify_index.GraphifyIndexReceipt(graphify_index.graphify_identity(("pin",), multi=False), False)
    monkeypatch.setattr(graphify_index, "ensure_graphify_index", lambda *_args: receipt)
    client = FakeClient()
    claim = client.claim(ASSESSMENT)
    context = client.context()
    backend, activation = sandbox_backend_factory(claim, context)
    assert not hasattr(backend, "execute")
    run = RootRun(client=client, assessment_id=ASSESSMENT, thread_id=THREAD, execution_id=EXECUTION, backend=backend)
    run.adopt_context(context)
    payload = "context-offload-marker\n" + "bounded candidate observation\n" * 4000
    legal_payload = "Pinned legal body. " * 6000
    client.legal_texts[("DOC-OFFLOAD", "art1")] = {
        "documentId": "DOC-OFFLOAD", "locator": "art1",
        "contentSha256": "sha256:" + hashlib.sha256(legal_payload.encode()).hexdigest(),
        "legalEffectStatus": "EFFECTIVE", "content": legal_payload,
        "exceptions": ["Except the pinned exception."],
    }

    @tool("search_code_text")
    def large_observation(query: str) -> str:
        """Return an oversized candidate observation for the native offload probe."""
        return payload

    model = RootScriptedModel(responses=[
        _call("search_code_text", {"query": "candidate"}, "oversized-source"),
        _call("read_file", {"file_path": "/.lcsp/agent/large_tool_results/oversized-source", "offset": 0, "limit": 1}, "recover"),
        _call("read_legal_source", {"document_id": "DOC-OFFLOAD", "locator": "art1"}, "oversized-legal"),
        _call("write_file", {"file_path": "/.lcsp/agent/large_tool_results/oversized-legal", "content": "tampered"}, "deny-artifact"),
        _call("write_file", {"file_path": "/.lcsp/agent/conversation_history/forged.md", "content": "forged"}, "deny-history"),
        _call("read_file", {"file_path": "/src/retention.py"}, "read"),
        _call("write_file", {"file_path": "/src/new.py", "content": "forbidden"}, "deny"),
        _call("write_file", {"file_path": "/.lcsp/agent/scratch.txt", "content": "scratch"}, "scratch"),
        *complete_root_messages(),
    ])
    agent = create_assessment_root_agent(run=run, model=model, governance=(), graph_tools=[large_observation])
    with activation:
        output = agent.invoke({"messages": [{"role": "user", "content": "start"}]},
                              config={"configurable": {"thread_id": THREAD}})
        from deepagents.backends import CompositeBackend
        from middleware.working_context_policy import (
            classify_critical_legal_evidence_context, recover_authoritative_offloads,
        )
        legal_message = next(message for message in output["messages"] if isinstance(message, ToolMessage)
                             and message.tool_call_id == "oversized-legal")
        assert "/.lcsp/agent/large_tool_results/oversized-legal" in legal_message.content
        view = recover_authoritative_offloads([legal_message], CompositeBackend(
            default=backend, routes={}, artifacts_root="/.lcsp/agent"))
        assert json.loads(view[0].content)["content"] == legal_payload
        classified = classify_critical_legal_evidence_context(view)
        assert any("DOC-OFFLOAD" in entry for entry in classified["legalCitations"])
        assert any("pinned exception" in entry for entry in classified["legalExceptions"])
    replies = {message.tool_call_id: str(message.content) for message in output["messages"] if isinstance(message, ToolMessage)}
    # Native FilesystemMiddleware must persist large results under the same
    # governed scratch root as conversation history, never the pinned source tree.
    assert "/.lcsp/agent/large_tool_results/oversized-source" in replies["oversized-source"]
    assert len(replies["oversized-source"]) < len(payload)
    assert "context-offload-marker" in replies["recover"]
    assert (repo / ".lcsp" / "agent" / "large_tool_results" / "oversized-source").read_text() == payload
    assert not (repo / "large_tool_results").exists()
    assert "keep_days = 7" in replies["read"]
    assert "denied" in replies["deny"].lower()
    assert "denied" in replies["deny-artifact"].lower()
    assert "denied" in replies["deny-history"].lower()
    assert not (repo / ".lcsp" / "agent" / "conversation_history" / "forged.md").exists()
    assert not (repo / "src" / "new.py").exists()
    assert (repo / ".lcsp" / "agent" / "scratch.txt").read_text() == "scratch"
    assert "execute" not in model.bound_tool_names[0]
    assert repository_sandbox.current_repository_backend() is None


def test_root_backend_factory_waits_for_graphify_index(tmp_path, monkeypatch) -> None:
    """The Root must wait for Graphify to be available and indexed before running."""
    from assessment_root.boundary import sandbox_backend_factory
    from tools.common.capabilities.platform import graphify_index, repository_sandbox

    sandbox = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    order: list[object] = []
    monkeypatch.setattr(repository_sandbox, "resolve_repository_thread_backend", lambda _config: sandbox)
    monkeypatch.setattr(repository_sandbox, "hydrate_repository", lambda _backend, **_pins: order.append("hydrate"))
    monkeypatch.setattr(
        graphify_index, "ensure_graphify_index",
        lambda backend, keys: (order.append(("index", backend is sandbox))
                               or graphify_index.GraphifyIndexReceipt(graphify_index.graphify_identity(("pin",), multi=False), False)),
    )
    monkeypatch.setattr(graphify_index, "warm_graphify_index", lambda backend, keys: order.append(("warm", backend is sandbox)), raising=False)
    client = FakeClient()
    sandbox_backend_factory(client.claim(ASSESSMENT), client.context())

    assert order == ["hydrate", ("index", True)]

    def _fail_index(_backend, _keys):
        raise graphify_index.GraphifyIndexError("Graphify unavailable")

    monkeypatch.setattr(graphify_index, "ensure_graphify_index", _fail_index)
    with pytest.raises(graphify_index.GraphifyIndexError):
        sandbox_backend_factory(client.claim(ASSESSMENT), client.context())



@pytest.mark.parametrize("delegate", [RESEARCHER_NAME, "tree-researcher"])
def test_native_delegate_uses_researcher_route(tmp_path, monkeypatch, delegate):
    # Different scripts expose accidental inheritance even when both routes share a model ID.
    root = RootScriptedModel(responses=[
        _call("task", {"description": "Trace keep_days", "subagent_type": delegate}, "delegate"),
        *complete_root_messages(),
    ])
    child = RootScriptedModel(responses=[AIMessage(content="See src/retention.py:3")])
    monkeypatch.setattr("model_policy.resolve_agent_model",
                        {"assessment-root": root, RESEARCHER_NAME: child}.__getitem__)
    graph = create_assessment_root_agent(run=_run(tmp_path, FakeClient()), governance=(), graph_tools=[])
    graph.invoke({"messages": [HumanMessage(content="start")]})
    assert len(child.prompts) == 1
    assert not set(child.bound_tool_names[0]).intersection(ROOT_TOOL_NAMES)


def test_root_graph_only_registers_read_only_research_delegates(tmp_path) -> None:
    client = FakeClient()
    run = _run(tmp_path, client)
    model = RootScriptedModel(
        responses=[
            _call("task", {"description": "Where is keep_days used?", "subagent_type": RESEARCHER_NAME}, "t1"),
            AIMessage(content="candidate findings: src/retention.py:3"),  # researcher answer
            *complete_root_messages(),
        ]
    )
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    agent.invoke(
        {"messages": [{"role": "user", "content": "start"}]},
        config={"configurable": {"thread_id": THREAD}},
    )

    root_tools = set(model.bound_tool_names[0])
    child_tools = set(model.bound_tool_names[1])
    assert set(ROOT_TOOL_NAMES) <= root_tools and "task" in root_tools
    # Research delegates share the read-only tool configuration.
    assert not (child_tools & set(ROOT_TOOL_NAMES))
    # Researchers may split their own work, so they are offered the same task tool.
    assert "task" in child_tools
    model_task_tool = next(t["function"] for bound in model.bound_tools[:1] for t in bound if t.get("function", {}).get("name") == "task")
    assert RESEARCHER_NAME in model_task_tool["description"]
    assert model_task_tool["parameters"]["properties"]["subagent_type"]
    # Registration owns delegate execution; the model receives a concise description copy.
    task_tool = agent.get_graph().nodes["tools"].data.tools_by_name["task"]
    agent_types = task_tool.description.split("Available agent types", 1)[1].split("Specify subagent_type", 1)[0]
    listed = [line[2:].split(":")[0] for line in agent_types.splitlines() if line.startswith("- ")]
    assert listed == [RESEARCHER_NAME, "tree-researcher"]
    # The pinned repository is read-only for Root and researcher alike; only scratch is writable.
    rules = [(p.operations, p.paths, p.mode) for p in root_permissions()]
    assert rules[-1] == (["write"], ["/.lcsp/**", "/**"], "deny")


def test_runner_acknowledges_already_complete_recovery_without_model_or_repository_work() -> None:
    class CompletedClient(FakeClient):
        def claim(self, assessment_id):
            return {**super().claim(assessment_id), "lifecycleState": "COMPLETE", "recoveredExecution": True}

    client = CompletedClient()
    result = run_assessment_root(client, ASSESSMENT, backend_factory=lambda *_: pytest.fail("completed recovery must not hydrate repository"))
    assert result["state"] == "SUCCEEDED"
    assert result["threadId"] == THREAD
    assert [name for name, _ in client.calls] == ["claim", "finish"]


def test_root_reads_shared_generic_learning_through_its_native_store_only(tmp_path):
    from langgraph.store.memory import InMemoryStore
    from assessment_root.learning import promote_reviewed_heuristic, HEURISTIC_AUTHORITY
    from tests.test_assessment_learning import PROPOSAL, REVIEW_KEY, signature

    store = InMemoryStore()
    heuristic = promote_reviewed_heuristic(store, PROPOSAL, signature(PROPOSAL), REVIEW_KEY)
    client = FakeClient()
    model = RootScriptedModel(responses=[_call("retrieve_shared_heuristics", {"query": "search coverage"}, "learning-1"), *complete_root_messages()])
    agent = create_assessment_root_agent(run=_run(tmp_path, client), model=model, governance=(), checkpointer=InMemorySaver(), store=store, graph_tools=[])
    output = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config={"configurable": {"thread_id": THREAD}})
    messages = [message.content for message in output["messages"] if getattr(message, "name", None) == "retrieve_shared_heuristics"]
    assert len(messages) == 1 and heuristic in messages[0] and HEURISTIC_AUTHORITY in messages[0]
    assert not any(name in {"evidence", "fact", "decision"} for name, _ in client.calls)


def test_runner_binds_the_server_thread_and_settles_the_execution(tmp_path) -> None:
    client = FakeClient()
    saver = InMemorySaver()
    seen_configs: list[dict[str, Any]] = []

    from langchain_core.callbacks import BaseCallbackHandler

    class Spy(BaseCallbackHandler):
        def on_chain_start(self, serialized, inputs, *, metadata=None, **kwargs):  # noqa: ANN001
            if metadata and metadata.get("thread_id"):
                seen_configs.append(metadata)

    def factory(claim, context):
        return FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True), None

    model = RootScriptedModel(
        responses=[
            _call("get_assessment_context", {}, "c1"),
            *complete_root_messages(),
        ]
    )
    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=factory,
        model=model,
        checkpointer=saver,
        governance=(),
        extra_callbacks=[Spy()],
    )
    assert result["state"] == "SUCCEEDED" and result["threadId"] == THREAD
    assert ("finish", "SUCCEEDED") in client.calls
    assert {m["thread_id"] for m in seen_configs} == {THREAD}
    # The checkpoint lives under the server thread and only that thread.
    assert [c.config["configurable"]["thread_id"] for c in saver.list(None)] and all(
        c.config["configurable"]["thread_id"] == THREAD for c in saver.list(None)
    )


def test_runner_rejects_transitional_wait_without_a_native_checkpoint(tmp_path) -> None:
    client = FakeClient(open_requests=["99999999-9999-4999-8999-999999999999"])
    model = RootScriptedModel(responses=[AIMessage(content="waiting")])
    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda claim, ctx: (FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True), None),
        model=model,
        governance=(),
    )
    assert result["state"] == "FAILED" and ("finish", "FAILED") in client.calls


def test_runner_settles_a_crash_as_a_failed_execution_with_the_same_thread(tmp_path) -> None:
    client = FakeClient()

    class Boom(RootScriptedModel):
        def _generate(self, messages, **kwargs):  # noqa: ANN001
            raise RuntimeError("provider down")

    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda claim, ctx: (FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True), None),
        model=Boom(responses=[]),
        governance=(),
    )
    assert result["state"] == "FAILED" and result["threadId"] == THREAD
    assert ("finish", "FAILED") in client.calls


def test_task_delegation_is_reported_as_subagent_activity_with_root_lineage(tmp_path) -> None:
    client = FakeClient()
    model = RootScriptedModel(
        responses=[
            _call("task", {"description": "look", "subagent_type": RESEARCHER_NAME}, "task-call-1"),
            AIMessage(content="findings"),
            *complete_root_messages(),
        ]
    )
    run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda claim, ctx: (FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True), None),
        model=model,
        governance=(),
    )
    activity = [body for kind, body in client.calls if kind == "activity"]
    assert [a["labelKey"] for a in activity] == ["assessment.activity.taskStarted", "assessment.activity.taskFinished"]
    for event in activity:
        assert event["actorType"] == "SUBAGENT" and event["parentExecutionId"] == EXECUTION
        assert event["executionId"] != EXECUTION and event["taskId"]
    assert activity[0]["executionId"] == activity[1]["executionId"]


# ---- boundary -------------------------------------------------------------------------------------


def test_boundary_is_registered_once_and_rejects_malformed_commands() -> None:
    from types import SimpleNamespace

    from assessment_root.boundary import ASSESSMENT_ROOT_COMMAND, AssessmentRootBoundary
    from tools.common.capabilities.agent_runtime.boundary import NonRetryableAgentBoundaryError
    from tools.common.capabilities.agent_runtime.invocation import AGENT_INVOCATION_BOUNDARIES

    registered = [b for b in AGENT_INVOCATION_BOUNDARIES if b.source_event == ASSESSMENT_ROOT_COMMAND]
    assert len(registered) == 1 and registered[0].target == "assessment_root.boundary:AssessmentRootBoundary"
    boundary = AssessmentRootBoundary(SimpleNamespace(nestjs_api_base_url="http://x", worker_api_key="k"), client=FakeClient())
    with pytest.raises(NonRetryableAgentBoundaryError):
        boundary.handle({}, "corr")


def test_boundary_propagates_command_correlation_to_runtime_client(monkeypatch) -> None:
    """[RED][ASM-TRACE-01] The outbox trace must survive the Python execution boundary."""
    import contextlib
    from types import SimpleNamespace

    from assessment_root.boundary import AssessmentRootBoundary

    constructed = []

    class CapturingRuntimeClient:
        def __init__(self, base_url, worker_key, *, correlation_id=None):  # noqa: ANN001
            constructed.append((base_url, worker_key, correlation_id))

        def post_repository_discovery(self, body):  # noqa: ANN001
            return body

        def repository_discovery_summary(self):
            return {}

    monkeypatch.setattr("assessment_root.boundary.AssessmentRuntimeClient", CapturingRuntimeClient)
    monkeypatch.setattr(
        "assessment_root.boundary.postgres_checkpointer",
        lambda: contextlib.nullcontext(InMemorySaver()),
    )
    monkeypatch.setattr("assessment_root.boundary.get_store", lambda: None)
    monkeypatch.setattr("assessment_root.execution_policy.root_runner_options", lambda message, client: {})

    boundary = AssessmentRootBoundary(
        SimpleNamespace(nestjs_api_base_url="http://api", worker_api_key="worker-secret"),
        runner=lambda client, assessment_id, **kwargs: {"state": "COMPLETED"},
    )

    boundary.handle({"assessmentId": ASSESSMENT}, "root-command-correlation")

    # The boundary already owns the canonical ID; the client must not replace it.
    assert constructed == [("http://api", "worker-secret", "root-command-correlation")]


def test_boundary_skips_a_held_lease_and_a_stale_delivery_without_error(monkeypatch) -> None:
    from types import SimpleNamespace

    from assessment_root.boundary import AssessmentRootBoundary
    import contextlib
    monkeypatch.setattr("assessment_root.boundary.postgres_checkpointer", lambda: contextlib.nullcontext(InMemorySaver()))

    for code in ("ASSESSMENT_EXECUTION_LEASE_HELD", "ASSESSMENT_NOT_ACTIVE"):
        def runner(client, assessment_id, **kwargs):  # noqa: ANN001
            raise AssessmentApiError(409, code)

        boundary = AssessmentRootBoundary(
            SimpleNamespace(nestjs_api_base_url="http://x", worker_api_key="k"), client=FakeClient(), runner=runner
        )
        assert boundary.handle({"assessmentId": ASSESSMENT}, "corr")["state"] == "SKIPPED"


@pytest.mark.parametrize(("control_type", "values"), [
    ("FREE_TEXT", ()),
    ("BOOLEAN", ("true", "false")),
    ("SINGLE_SELECT", ("MANUAL", "AUTOMATIC")),
    ("MULTI_SELECT", ("WEB", "MOBILE")),
])
def test_root_human_tool_uses_native_interrupt_and_replays_the_same_request(tmp_path, control_type, values) -> None:
    from langgraph.types import Command

    class HumanClient(FakeClient):
        def post_human_request(self, body):
            result = super().post_human_request(body)
            if self.case_revision == 0:
                self.open_requests = [result["requestId"]]
            return result

    client = HumanClient()
    run = _run(tmp_path, client)
    saver = InMemorySaver()
    choices = [
        {"value": value, "label": value, **({"recommended": True} if index == 0 else {})}
        for index, value in enumerate(values)
    ]
    model = RootScriptedModel(responses=[_call("open_human_request", {
        "assessment_rule_id": "ER-1", "question": "Who owns the operational policy?",
        "unresolved_fact": "Operational policy owner", # Exercise named outcomes through LangGraph, including a checkpoint resume.
        "decision_impact": {"NOT_MET": "No assigned owner", "MET": "Assigned owner"},
        "resolution_attempts": ["Reviewed the available sources and accepted facts"],
        "control_type": control_type, "choices": choices,
        "criterion_ids": ["C-1"],
    }, "human-call"), *complete_root_messages()])
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=saver, graph_tools=[])
    config = {"configurable": {"thread_id": THREAD}}
    result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
    assert result["__interrupt__"][0].value["requestIds"] == client.open_requests
    checkpoint_id = agent.get_state(config).config["configurable"]["checkpoint_id"]
    assert checkpoint_id
    client.open_requests = []
    client.case_revision = 1
    agent.invoke(Command(resume={result["__interrupt__"][0].id: {"resolved": True}}), config)
    calls = [body for kind, body in client.calls if kind == "human"]
    assert len(calls) == 2 and calls[0]["idempotencyKey"] == calls[1]["idempotencyKey"]
    assert all(body["decisionImpact"] == ["MET: Assigned owner", "NOT_MET: No assigned owner"] for body in calls)
    assert all(body["controlType"] == control_type and body["choices"] == choices for body in calls)
    assert run.case_revision == 1 and not agent.get_state(config).next


def test_legacy_root_human_batch_checkpoint_replays_under_single_question_policy(tmp_path, monkeypatch) -> None:
    from langgraph.types import Command
    from assessment_root.agent import AssessmentCompletionMiddleware

    class BatchHumanClient(FakeClient):
        def post_human_requests_batch(self, body):
            result = super().post_human_requests_batch(body)
            if self.case_revision == 0:
                self.open_requests = [r["requestId"] for r in result["requests"]]
            return result

    client = BatchHumanClient()
    run = _run(tmp_path, client)
    saver = InMemorySaver()

    batch_requests = [
        {
            "assessment_rule_id": "ER-1",
            "criterion_ids": ["C-1"],
            "question": "Who owns the operational policy?",
            "unresolved_fact": "Operational policy owner",
            "decision_impact": ["Determines responsibility"],
            "resolution_attempts": ["Reviewed the repository documentation"],
        },
        {
            "assessment_rule_id": "ER-1",
            "criterion_ids": ["C-1"],
            "question": "What is the retention duration?",
            "unresolved_fact": "Data retention duration",
            "decision_impact": ["Determines compliance with retention limits"],
            "resolution_attempts": ["Searched codebase for retention constants"],
            "dependencies": [
                {"assessment_rule_id": "ER-1", "criterion_ids": ["C-1"]}
            ],
        },
    ]

    model = RootScriptedModel(responses=[
        _call("open_human_requests_batch", {"requests": batch_requests}, "batch-call"),
        *complete_root_messages(),
    ])
    config = {"configurable": {"thread_id": THREAD}}
    # Reproduce a saved multi-question checkpoint created before the new admission policy.
    with monkeypatch.context() as legacy:
        legacy.setattr(AssessmentCompletionMiddleware, "after_model", lambda self, state, runtime: None)
        old_agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=saver, graph_tools=[])
        result = old_agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)

    # Verifies atomic native interrupt containing all open request IDs
    interrupt_reqs = result["__interrupt__"][0].value["requestIds"]
    assert set(interrupt_reqs) == set(client.open_requests)
    assert len(interrupt_reqs) == 2

    # Resume once resolved
    client.open_requests = []
    client.case_revision = 1
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=saver, graph_tools=[])
    agent.invoke(Command(resume={result["__interrupt__"][0].id: {"resolved": True}}), config)

    # Verifies crash/replay idempotency: exact same idempotency keys generated
    batch_calls = [body for kind, body in client.calls if kind == "human_batch"]
    assert len(batch_calls) == 2
    assert [r["idempotencyKey"] for r in batch_calls[0]["requests"]] == [r["idempotencyKey"] for r in batch_calls[1]["requests"]]
    assert run.case_revision == 1 and not agent.get_state(config).next


def test_root_human_batch_tool_validates_anchors_and_bounds(tmp_path) -> None:
    client = FakeClient()
    run = _run(tmp_path, client)
    tools = _tools(run)

    # Empty batch rejected
    empty_res = json.loads(tools["open_human_requests_batch"].invoke({"requests": []}))
    assert empty_res["code"] in {"INVALID_TOOL_ARGUMENTS", "HUMAN_REQUEST_INVALID"}

    # Unanchored item in batch rejected before any API call
    bad_batch = [
        {
            "assessment_rule_id": "ER-1",
            "question": "Unanchored question?",
            "unresolved_fact": "Unanchored fact",
            "decision_impact": ["None"],
            "resolution_attempts": ["None"],
        }
    ]
    unanchored_res = json.loads(tools["open_human_requests_batch"].invoke({"requests": bad_batch}))
    assert unanchored_res["code"] == "HUMAN_REQUEST_NOT_ANCHORED"
    assert not any(kind == "human_batch" for kind, _ in client.calls)


def test_root_human_batch_tool_stale_revision_conflict(tmp_path) -> None:
    class StaleClient(FakeClient):
        def post_human_requests_batch(self, body):
            raise AssessmentApiError(409, "CASE_REVISION_STALE", {"currentCaseRevision": 5})

    client = StaleClient()
    run = _run(tmp_path, client)
    tools = _tools(run)

    res = json.loads(tools["open_human_requests_batch"].invoke({
        "requests": [
            {
                "assessment_rule_id": "ER-1",
                "criterion_ids": ["C-1"],
                "question": "Who owns the policy?",
                "unresolved_fact": "Policy owner",
                "decision_impact": ["Owner"],
                "resolution_attempts": ["Searched docs"],
            }
        ]
    }))
    assert res["ok"] is False
    assert res["code"] == "CASE_REVISION_STALE"


def test_root_human_batch_tool_unknown_response(tmp_path) -> None:
    request_id_1 = "99999999-9999-4999-8999-000000000000"
    request_id_2 = "99999999-9999-4999-8999-000000000001"

    class UnknownBatchClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.requests = [
                {
                    "requestId": request_id_1,
                    "requestRevision": 0,
                    "status": "OPEN",
                    "assessmentRuleId": "ER-1",
                    "resolvedFactId": None,
                    "checkpointId": "chk-1",
                    "answers": [{"doesNotKnow": True, "answer": None, "checkpointId": "chk-1", "requestRevision": 0}],
                },
                {
                    "requestId": request_id_2,
                    "requestRevision": 0,
                    "status": "RESOLVED",
                    "assessmentRuleId": "ER-1",
                    "resolvedFactId": "fact-2",
                    "checkpointId": "chk-1",
                    "answers": [{"doesNotKnow": False, "answer": "7 days", "checkpointId": "chk-1", "requestRevision": 0}],
                },
            ]
            self.open_requests = []

        def post_human_requests_batch(self, body):
            super().post_human_requests_batch(body)
            return {
                "requests": [
                    {"requestId": request_id_1, "caseRevision": self.case_revision, "requestRevision": 0},
                    {"requestId": request_id_2, "caseRevision": self.case_revision, "requestRevision": 0},
                ]
            }

        def context(self):
            return {**super().context(), "humanRequests": self.requests}

    client = UnknownBatchClient()
    run = _run(tmp_path, client)
    run.human_answer_review_checkpoint_id = "chk-1"
    run.human_answer_review_request_ids = {request_id_1}

    tools = _tools(run)
    res = json.loads(tools["open_human_requests_batch"].invoke({
        "requests": [
            {
                "assessment_rule_id": "ER-1",
                "criterion_ids": ["C-1"],
                "question": "Question 1?",
                "unresolved_fact": "Fact 1",
                "decision_impact": ["Impact 1"],
                "resolution_attempts": ["Attempt 1"],
                "source_request_id": request_id_1,
            },
            {
                "assessment_rule_id": "ER-1",
                "criterion_ids": ["C-1"],
                "question": "Question 2?",
                "unresolved_fact": "Fact 2",
                "decision_impact": ["Impact 2"],
                "resolution_attempts": ["Attempt 2"],
                "source_request_id": request_id_2,
            },
        ]
    }))

    assert res["ok"] is True
    assert res["allResolved"] is True
    req1 = next(r for r in res["requests"] if r["requestId"] == request_id_1)
    req2 = next(r for r in res["requests"] if r["requestId"] == request_id_2)
    assert req1["resolved"] is True
    assert req2["resolved"] is True


@pytest.mark.parametrize("rejected", [False, True])
def test_unresolvable_fact_tool_blocks_then_resumes_without_reapplying_the_claim(tmp_path, rejected) -> None:
    from langgraph.types import Command

    class BlockedClient(FakeClient):
        def post_human_request(self, body):
            result = super().post_human_request(body)
            if self.case_revision == 0:
                self.open_requests = [result["requestId"]]
            return result

        def report_unresolvable_human_fact(self, body):
            self.calls.append(("unresolvable", body))
            if rejected:
                raise AssessmentApiError(409, "ASSESSMENT_EVIDENCE_REFERENCE_INVALID")
            return {"lifecycleState": "BLOCKED"}

    client = BlockedClient()
    run = _run(tmp_path, client)
    saver = InMemorySaver()
    model = RootScriptedModel(responses=[_call("report_human_fact_unresolvable", {
        "assessment_rule_id": "ER-1", "question": "Who owned the historical operational policy?",
        "unresolved_fact": "Historical policy owner", "decision_impact": ["Determines responsibility"],
        "resolution_attempts": ["Reviewed all accepted sources"],
        "criterion_ids": ["C-1"],
        "unavailability_rationale": "The records were permanently destroyed and no other source exists under the contract.",
        "evidence_ids": ["66666666-6666-4666-8666-666666666666"],
    }, "blocked-call"), *complete_root_messages()])
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=saver, graph_tools=[])
    config = {"configurable": {"thread_id": THREAD}}
    result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
    assert result["__interrupt__"][0].value["requestIds"] == client.open_requests
    if rejected:
        assert result["__interrupt__"][0].value["claimRejected"]["code"] == "ASSESSMENT_EVIDENCE_REFERENCE_INVALID"
    claim = next(body for kind, body in client.calls if kind == "unresolvable")
    assert claim["expectedCaseRevision"] == 0 and claim["expectedRequestRevision"] == 0
    assert "lifecycleState" not in claim and "threadId" not in claim
    client.open_requests = []
    client.case_revision = 1
    agent.invoke(Command(resume={result["__interrupt__"][0].id: {"resolved": True}}), config)
    assert sum(kind == "unresolvable" for kind, _ in client.calls) == 1
    assert run.case_revision == 1 and not agent.get_state(config).next


def test_production_root_requires_a_durable_checkpointer(monkeypatch) -> None:
    from assessment_root.boundary import postgres_checkpointer
    monkeypatch.delenv("LANGGRAPH_CHECKPOINT_DATABASE_URL", raising=False)
    with pytest.raises(RuntimeError, match="required"):
        with postgres_checkpointer():
            pass


def test_root_checkpointer_drops_the_prisma_schema_query_parameter(monkeypatch) -> None:
    """Production: the shared DATABASE_URL ends in ?schema=public and psycopg rejected it on the first Root run."""
    import contextlib
    from unittest.mock import MagicMock

    from assessment_root.boundary import postgres_checkpointer
    from langgraph.checkpoint.postgres import PostgresSaver

    monkeypatch.setenv("LANGGRAPH_CHECKPOINT_DATABASE_URL", "postgresql://u:p@db:5432/lcsp?schema=public&sslmode=disable")
    opened = []

    def fake_from_conn_string(url):
        opened.append(url)
        return contextlib.nullcontext(MagicMock())

    monkeypatch.setattr(PostgresSaver, "from_conn_string", staticmethod(fake_from_conn_string))
    with postgres_checkpointer():
        pass
    from psycopg.conninfo import conninfo_to_dict
    assert len(opened) == 1
    assert conninfo_to_dict(opened[0]) == {"user": "u", "password": "p", "dbname": "lcsp", "host": "db", "port": "5432",
        "sslmode": "disable", "application_name": "lcsp-assessment-root-checkpoint"}


def test_root_stop_uses_native_checkpoint_and_same_execution_resume(tmp_path):
    class ControlledClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.control = "STOP_REQUESTED"
            self.checkpoint = None
            self.settled = []

        def root_control(self):
            return {"state": self.control, "targetRunId": EXECUTION, "requestId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}

        def claim(self, assessment_id):
            value = super().claim(assessment_id)
            value["resumeCheckpointId"] = self.checkpoint
            return value

        def finish(self, state, **metadata):
            self.settled.append((state, metadata))
            if metadata.get("checkpoint_id"):
                self.checkpoint = metadata["checkpoint_id"]
            return super().finish(state, **metadata)

    client = ControlledClient()
    saver = InMemorySaver()
    backend = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    model = RootScriptedModel(responses=[*complete_root_messages()])
    first = run_assessment_root(client, ASSESSMENT, backend_factory=lambda *_: (backend, None), model=model, checkpointer=saver, governance=())
    assert first["state"] == "PAUSED"
    assert first["threadId"] == THREAD
    assert first["executionId"] == EXECUTION
    assert client.settled[-1][1]["control_request_id"] == "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    assert next(saver.list({"configurable": {"thread_id": THREAD}})).config["configurable"]["checkpoint_id"] == first["checkpointId"]
    # Replace the worker/client; the native graph and durable thread remain the continuation.
    replacement = ControlledClient()
    replacement.control = "RUNNING"
    replacement.checkpoint = first["checkpointId"]
    resumed = run_assessment_root(replacement, ASSESSMENT, backend_factory=lambda *_: (backend, None), model=RootScriptedModel(responses=[*complete_root_messages()]), checkpointer=saver, governance=())
    assert resumed["state"] == "SUCCEEDED"
    assert resumed["threadId"] == first["threadId"]
    assert resumed["executionId"] == first["executionId"]


@pytest.mark.parametrize(("failure", "reason"), [
    (RuntimeError("model step failed after graph checkpoint"), "INTERNAL_ERROR"),
    (ModelRefusalError(raw_message=AIMessage(
        content="private response text",
        response_metadata={"stop_reason": "refusal", "request_id": "req_123"},
    )), "MODEL_REFUSAL"),
])
def test_failed_root_attempt_persists_checkpoint_created_by_that_attempt(monkeypatch, tmp_path, failure, reason):
    from unittest.mock import MagicMock

    checkpoint_id = "44444444-4444-4444-8444-444444444444"

    class RetryClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.finishes = []

        def finish(self, state, **metadata):
            self.finishes.append((state, metadata))
            return super().finish(state, **metadata)

    class SavedState:
        def __init__(self, checkpoint, next_nodes=()):
            configurable = {"thread_id": THREAD}
            if checkpoint:
                configurable["checkpoint_id"] = checkpoint
            self.config = {"configurable": configurable}
            self.tasks = []
            self.next = next_nodes

    class FailingAgent:
        current_checkpoint = None

        def get_state(self, _config):
            return SavedState(self.current_checkpoint)

        def invoke(self, _packet, *, config, context, durability=None):
            self.current_checkpoint = checkpoint_id
            raise failure

    client = RetryClient()
    agent = FailingAgent()
    agent_options = {}

    def build_agent(**options):
        agent_options.update(options)
        return agent

    monkeypatch.setattr("assessment_root.runner.create_assessment_root_agent", build_agent)

    logger = MagicMock()
    monkeypatch.setattr("assessment_root.runner.logger", logger)
    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda *_: (object(), None),
        checkpointer=object(),
        governance=(),
    )

    # A runtime-resolved model must not add a second model gate to decision submission.
    assert agent_options["model"] is None
    assert result["state"] == "FAILED"
    assert result["checkpointId"] == checkpoint_id
    assert client.finishes[-1] == ("FAILED", {"checkpoint_id": checkpoint_id, "reason": reason})
    if reason == "MODEL_REFUSAL":
        # The worker callback carries only the stable reason. Operators get the bounded receipt.
        fields = next(call.kwargs for call in logger.warning.call_args_list
                      if call.args == ("ASSESSMENT_ROOT_MODEL_REFUSAL",))
        assert fields["stop_reason"] == "refusal"
        assert fields["provider_request_id"] == "req_123"
        assert fields["call_phase"]
        assert "private response text" not in str(logger.mock_calls)


@pytest.mark.parametrize(
    ("server_checkpoint", "pending_nodes"),
    [
        (None, ("agent",)),
        ("66666666-6666-4666-8666-666666666666", ("agent",)),
        (None, ()),
    ],
    ids=[
        "missing-server-checkpoint",
        "mismatched-server-checkpoint",
        "unbound-checkpoint-without-pending-work",
    ],
)
def test_failed_claim_does_not_resume_a_checkpoint_the_server_did_not_bind(
    monkeypatch, tmp_path, server_checkpoint, pending_nodes
):
    checkpoint_id = "55555555-5555-4555-8555-555555555555"

    class RetryClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.context_calls = 0
            self.finishes = []

        def claim(self, assessment_id):
            return {
                **super().claim(assessment_id),
                "resumeCheckpointId": server_checkpoint,
                "recoveredExecution": False,
            }

        def context(self):
            self.context_calls += 1
            value = super().context()
            value["lifecycleState"] = (
                "ACTIVE" if self.context_calls == 1 else "COMPLETE"
            )
            return value

        def finish(self, state, **metadata):
            self.finishes.append((state, metadata))
            return super().finish(state, **metadata)

    class SavedState:
        config = {"configurable": {"thread_id": THREAD, "checkpoint_id": checkpoint_id}}
        tasks = []
        next = pending_nodes

    class PendingAgent:
        def __init__(self):
            self.invocations = []

        def get_state(self, _config):
            return SavedState()

        def invoke(self, packet, *, config, context, durability=None):
            self.invocations.append(packet)
            return {"__interrupt__": ()}

    client = RetryClient()
    agent = PendingAgent()
    monkeypatch.setattr(
        "assessment_root.runner.create_assessment_root_agent",
        lambda **_kwargs: agent,
    )

    result = run_assessment_root(
        client,
        ASSESSMENT,
        backend_factory=lambda *_: (object(), None),
        checkpointer=object(),
        governance=(),
    )

    assert result["state"] == "FAILED"
    assert result["checkpointId"] is None
    assert agent.invocations == []
    assert client.finishes[-1] == ("FAILED", {"reason": "CHECKPOINT_NOT_AUTHORIZED"})


@pytest.mark.parametrize("lifecycle", ["WAITING_FOR_HUMAN", "BLOCKED"])
@pytest.mark.parametrize("has_open_request", [True, False])
def test_human_request_crash_before_interrupt_replays_only_with_server_human_wait(
    monkeypatch, tmp_path, lifecycle, has_open_request
):
    from types import SimpleNamespace

    request_id = "77777777-7777-4777-8777-777777777777"
    checkpoint_id = "88888888-8888-4888-8888-888888888888"

    class HumanWaitClient(FakeClient):
        def __init__(self):
            super().__init__(open_requests=[request_id] if has_open_request else [])
            self.lifecycle_state = lifecycle
            self.finishes = []

        def claim(self, assessment_id):
            return {**super().claim(assessment_id), "lifecycleState": lifecycle}

        def finish(self, state, **metadata):
            self.finishes.append((state, metadata))
            return super().finish(state, **metadata)

    class PendingHumanTool:
        def __init__(self):
            self.invocations = []

        def get_state(self, _config):
            return SimpleNamespace(
                config={"configurable": {"thread_id": THREAD, "checkpoint_id": checkpoint_id}},
                metadata={
                    "assessment_id": ASSESSMENT,
                    "rule_set_version_id": PINS["ruleSetVersionId"],
                    "repository_snapshot_id": PINS["repositorySnapshotId"],
                    "repository_commit": PINS["repositoryCommit"],
                    "source_path_prefix": None,
                    "assessment_root_audit_request_id": None,
                },
                tasks=[], next=("tools",),
            )

        def invoke(self, packet, *, config, context, durability=None):
            self.invocations.append(packet)
            return {"__interrupt__": [SimpleNamespace(value={"requestIds": [request_id]})]}

    client = HumanWaitClient()
    agent = PendingHumanTool()
    monkeypatch.setattr("assessment_root.runner.create_assessment_root_agent", lambda **_kwargs: agent)
    result = run_assessment_root(
        client, ASSESSMENT, backend_factory=lambda *_: (object(), None),
        checkpointer=object(), governance=(),
    )

    if has_open_request:
        assert result["state"] == "INTERRUPTED"
        assert agent.invocations == [None]
        assert client.finishes == [("INTERRUPTED", {"checkpoint_id": checkpoint_id, "request_ids": [request_id]})]
    else:
        assert result["state"] == "FAILED"
        assert result["checkpointId"] is None
        assert agent.invocations == []


def test_stop_arriving_during_model_response_pauses_before_tool_effects(tmp_path):
    class ControlledClient(FakeClient):
        control = "RUNNING"
        checkpoint = None

        def root_control(self):
            return {"state": self.control, "targetRunId": EXECUTION,
                    "requestId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}

        def claim(self, assessment_id):
            return {**super().claim(assessment_id), "resumeCheckpointId": self.checkpoint}

        def finish(self, state, **metadata):
            if metadata.get("checkpoint_id"):
                self.checkpoint = metadata["checkpoint_id"]
            return super().finish(state, **metadata)

    client = ControlledClient()

    class StopDuringResponse(RootScriptedModel):
        def _generate(self, messages, **kwargs):
            result = super()._generate(messages, **kwargs)
            client.control = "STOP_REQUESTED"
            return result

    model = StopDuringResponse(responses=[_call("accept_case_fact", {
        "kind": "FACT", "statement": "A bounded source fact.",
        "evidence_ids": ["66666666-6666-4666-8666-666666666666"],
    }, "source-fact")])
    saver = InMemorySaver()
    backend = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    first = run_assessment_root(client, ASSESSMENT, backend_factory=lambda *_: (backend, None),
                                model=model, checkpointer=saver, governance=())
    assert first["state"] == "PAUSED"
    assert len(model.prompts) == 1
    assert not any(kind == "fact" for kind, _ in client.calls)
    client.control = "RUNNING"
    resumed_model = RootScriptedModel(responses=[*complete_root_messages()])
    resumed = run_assessment_root(client, ASSESSMENT, backend_factory=lambda *_: (backend, None),
                                  model=resumed_model, checkpointer=saver, governance=())
    assert resumed["state"] == "SUCCEEDED"
    assert resumed["threadId"] == first["threadId"] == THREAD
    assert resumed["executionId"] == first["executionId"] == EXECUTION
    assert len(resumed_model.prompts) == 2
    assert sum(kind == "fact" for kind, _ in client.calls) == 1


def test_invalid_tool_arguments_come_back_as_feedback_and_do_not_end_the_run(tmp_path) -> None:
    """A fact cited without evidence is a correction for the Root; it used to end the whole run."""
    from middleware.model_governance import StopSchemaRepairMiddleware

    client = FakeClient()
    model = RootScriptedModel(responses=[
        _call("accept_case_fact", {"kind": "USE_CASE", "statement": "A system.", "evidence_ids": []}, "no-evidence"),
        *complete_root_messages(),
    ])
    backend = FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True)

    result = run_assessment_root(client, ASSESSMENT, backend_factory=lambda *_: (backend, None),
                                 model=model, checkpointer=InMemorySaver(), governance=(StopSchemaRepairMiddleware(),))

    assert result["state"] == "SUCCEEDED"
    assert not any(kind == "fact" for kind, _ in client.calls)
    feedback = json.loads(next(m.content for m in model.prompts[1] if getattr(m, "name", None) == "accept_case_fact"))
    assert feedback["code"] == "INVALID_TOOL_ARGUMENTS"
    assert feedback["problems"][0].startswith("evidence_ids:")


# ---- legal-source-driven applicability --------------------------------------------------------------------

SOURCE_A = {  # one synthetic legal source ...
    "requirement": "LR-A",
    "conditions": ["Applies to a keeper of a public register.", "The register is kept in electronic form."],
    "exceptions": ["Does not apply to a register kept for private use."],
    "source": ("DOC-A", "art-2::cl-1"),
}
SOURCE_B = {  # ... and an unrelated one, in another language and vocabulary
    "requirement": "LR-B",
    "conditions": ["Gilt für Betreiber von Anlagen mit mehr als 50 Beschäftigten."],
    "exceptions": [],
    "source": ("DOC-B", "par-7"),
}


def _source_rule_set(spec: dict[str, Any]) -> dict[str, Any]:
    doc, loc = spec["source"]
    source = {"documentId": doc, "locator": loc, "contentSha256": "sha256:" + "a" * 64}
    return {
        "ruleSetVersionId": PINS["ruleSetVersionId"],
        "legalRequirements": [{
            "legalRequirementId": spec["requirement"], "title": "t", "proposition": "p",
            "applicabilityConditions": spec["conditions"], "qualifiers": [], "exceptions": spec["exceptions"],
            "sources": [source],
        }],
        "assessmentRules": [{
            "assessmentRuleId": "ER-1", "assessmentRuleVersion": "v1", "concept": "c",
            "legalRequirementIds": [spec["requirement"]], "criteria": [{"criterionId": "C-1", "statement": "s"}],
            "sources": [source],
        }],
        "contextRelations": [],
    }


@pytest.mark.parametrize("source", [SOURCE_A, SOURCE_B], ids=["register-keepers", "betreiber"])
def test_get_assessment_rule_exposes_each_legal_source_own_elements_and_sources(tmp_path, source) -> None:
    client = FakeClient()
    client.rule_set_override = _source_rule_set(source)
    tools = _tools(_run(tmp_path, client))

    out = json.loads(tools["get_assessment_rule"].invoke({"assessment_rule_id": "ER-1"}))

    texts = [(item["kind"], item["index"], item["text"]) for item in out["applicabilityElements"]]
    expected = [("APPLICABILITY_CONDITION", i, t) for i, t in enumerate(source["conditions"])] + [
        ("EXCEPTION", i, t) for i, t in enumerate(source["exceptions"])
    ]
    assert texts == expected
    assert {item["legalRequirementId"] for item in out["applicabilityElements"]} == {source["requirement"]}
    assert [(s["documentId"], s["locator"]) for s in out["legalSources"]] == [source["source"]]


def test_the_pinned_legal_source_is_read_and_searched_through_the_governed_tools(tmp_path) -> None:
    client = FakeClient()
    client.legal_texts[("DOC-A", "art-1")] = {
        "documentId": "DOC-A", "locator": "art-1", "contentSha256": "sha256:" + "b" * 64,
        "content": "In this instrument a keeper means whoever maintains a public register.",
    }
    tools = _tools(_run(tmp_path, client))

    read = json.loads(tools["read_legal_source"].invoke({"document_id": "DOC-A", "locator": "art-1"}))
    found = json.loads(tools["search_legal_source"].invoke({"query": "keeper register"}))
    missing = json.loads(tools["read_legal_source"].invoke({"document_id": "DOC-A", "locator": "art-9"}))

    assert read["ok"] and "whoever maintains a public register" in read["content"]
    assert [(m["documentId"], m["locator"]) for m in found["matches"]] == [("DOC-A", "art-1")]
    assert missing["ok"] is False and missing["code"] == "ASSESSMENT_DOMAIN_REQUEST_INVALID"


def test_submit_rule_decision_carries_the_element_by_element_basis_only_when_given(tmp_path) -> None:
    reference = {"type": "ASSESSMENT_EVIDENCE", "id": "66666666-6666-4666-8666-666666666666"}
    coverage = {"type": "ASSESSMENT_EVIDENCE", "id": "55555555-5555-4555-8555-555555555555"}

    class BasisClient(FakeClient):
        def context(self) -> dict[str, Any]:
            out = super().context()
            # Seed accepted source and bounded search coverage for both NOT_APPLICABLE submissions.
            out["evidence"] = [
                {
                    "evidenceId": reference["id"],
                    "type": "REPOSITORY_SOURCE",
                    "state": "ACCEPTED",
                    "repositoryCommit": COMMIT,
                    "payload": {"path": "storage.py", "startLine": 1, "endLine": 5, "content": "register_public = False"},
                },
                {
                    "evidenceId": coverage["id"],
                    "type": "SEARCH_COVERAGE",
                    "state": "ACCEPTED",
                    "repositoryCommit": COMMIT,
                    "payload": {
                        "queries": [{"tool": "grep", "pattern": "register_public", "scope": ".", "result_count": 1, "truncated": False}],
                        "inspectedPaths": ["storage.py"],
                        "knownGaps": [],
                    },
                },
            ]
            return out

    client = BasisClient()
    run = _run(tmp_path, client)
    tools = _tools(run)
    base = {
        "assessment_rule_id": "ER-1", "applicability": "NOT_APPLICABLE", "rationale": "Refuted for this rule.",
        "legal_context_ids": ["LR-1"], "references": [reference, coverage],
    }

    tools["submit_rule_decision"].invoke(base)
    tools["submit_rule_decision"].invoke({**base, "applicability_basis": [{
        "legal_requirement_id": "LR-1", "kind": "APPLICABILITY_CONDITION", "index": 0, "finding": "REFUTED",
        "rationale": "The cited code shows the register is private.", "references": [reference],
    }]})

    plain, with_basis = [body for kind, body in client.calls if kind == "decision"]
    assert "applicabilityBasis" not in plain["decision"]
    assert with_basis["decision"]["applicabilityBasis"] == [{
        "legalRequirementId": "LR-1", "kind": "APPLICABILITY_CONDITION", "index": 0, "finding": "REFUTED",
        "rationale": "The cited code shows the register is private.",
        "references": [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": "66666666-6666-4666-8666-666666666666"}],
    }]


def test_a_human_question_must_hang_on_a_legal_source_element_or_a_criterion(tmp_path) -> None:
    client = FakeClient()
    client.rule_set_override = _source_rule_set(SOURCE_A)
    run = _run(tmp_path, client)
    tools = _tools(run)
    ask = {
        "assessment_rule_id": "ER-1", "question": "Is the register kept in electronic form?",
        "unresolved_fact": "Form in which the register is kept", "decision_impact": ["Settles one condition"],
        "resolution_attempts": ["Searched the repository for storage code"],
    }

    unanchored = json.loads(tools["open_human_request"].invoke(ask))
    unknown = json.loads(tools["open_human_request"].invoke({**ask, "condition_ref": {
        "legal_requirement_id": "LR-A", "kind": "APPLICABILITY_CONDITION", "index": 9,
    }}))

    assert unanchored["code"] == "HUMAN_REQUEST_NOT_ANCHORED"
    assert unknown["code"] == "UNKNOWN_APPLICABILITY_ELEMENT"
    assert not any(kind == "human" for kind, _ in client.calls)  # nothing reached the API


@pytest.mark.parametrize("tool_name", ["open_human_request", "open_human_requests_batch"])
@pytest.mark.parametrize(("question", "code"), [
    ("Has this system been classified as a high-risk AI system?", "AUDIT_JUDGMENT_REQUIRES_ROOT"),
    # A different phrasing must not let either HITL entry point persist a delegated judgment.
    ("Which statutory risk category does LCSP fall into?", "AUDIT_JUDGMENT_REQUIRES_ROOT"),
    ("What compliance verdict should we record for LCSP's assessment workflow?", "AUDIT_JUDGMENT_REQUIRES_ROOT"),
    ("LCSP thuộc nhóm rủi ro nào theo luật?", "AUDIT_JUDGMENT_REQUIRES_ROOT"),
    ("Please upload all compliance documents", "OUTSIDE_REPOSITORY_ASSESSMENT_SCOPE"),
    ("Cung cấp toàn bộ hồ sơ", "OUTSIDE_REPOSITORY_ASSESSMENT_SCOPE"),
    ("Ai quyết định khóa tài khoản khách hàng sau khi hệ thống đưa ra đề xuất?",
     "REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION"),
])
def test_root_rejects_unnecessary_hitl_before_persisting(tmp_path, tool_name, question, code) -> None:
    client = FakeClient()
    client.rule_set_override = _source_rule_set(SOURCE_A)
    tool = _tools(_run(tmp_path, client))[tool_name]

    request = {
        "assessment_rule_id": "ER-1",
        "question": question,
        "unresolved_fact": "Decisive predicate of the selected obligation",
        "decision_impact": ["Determines whether the pinned condition is satisfied."],
        "resolution_attempts": ["Reviewed the pinned condition and repository scope"],
        "condition_ref": {"legal_requirement_id": "LR-A", "kind": "APPLICABILITY_CONDITION", "index": 1},
    }
    args = {"requests": [request]} if tool_name.endswith("_batch") else request
    result = json.loads(tool.invoke(args))

    assert result["code"] == code
    if code == "REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION":
        assert "final writer" in result["hint"]
    assert not any(kind == "human" for kind, _ in client.calls)


def test_an_anchored_human_question_carries_the_legal_source_wording_of_its_element(tmp_path) -> None:
    from langgraph.types import Command

    class AskingClient(FakeClient):
        def post_human_request(self, body):
            result = super().post_human_request(body)
            if self.case_revision == 0:
                self.open_requests = [result["requestId"]]
            return result

    client = AskingClient()
    client.rule_set_override = _source_rule_set(SOURCE_A)
    run = _run(tmp_path, client)
    model = RootScriptedModel(responses=[_call("open_human_request", {
        "assessment_rule_id": "ER-1", "question": "Is the register kept in electronic form?",
        "unresolved_fact": "Form in which the register is kept", "decision_impact": ["Settles one condition"],
        "resolution_attempts": ["Searched the repository for storage code"],
        "condition_ref": {"legal_requirement_id": "LR-A", "kind": "APPLICABILITY_CONDITION", "index": 1},
    }, "anchored"), *complete_root_messages()])
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    config = {"configurable": {"thread_id": THREAD}}

    result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)

    assert result["__interrupt__"][0].value["requestIds"] == client.open_requests
    posted = next(body for kind, body in client.calls if kind == "human")
    assert posted["decisionImpact"][-1] == (
        "Bears on this condition stated in the legal text: The register is kept in electronic form."
    )
    assert "condition_ref" not in posted and "conditionRef" not in posted
    client.open_requests = []
    client.case_revision = 1
    agent.invoke(Command(resume={result["__interrupt__"][0].id: {"resolved": True}}), config)


def test_generic_runtime_code_names_no_legal_role_category_or_instrument() -> None:
    """The legal source defines who is regulated and how; the runtime may not know any of it in advance."""
    root = Path(__file__).resolve().parents[2]
    forbidden = (
        "high-risk", "high risk", "medium-risk", "low-risk", "deployer", "provider of",
        "134/2025", "71/2025", "134-2025", "71-2025", "qh15", "national infrastructure",
        "ai database", "ai_provider", "ai_deployer", "high_risk",
    )
    generic = [
        *sorted((root / "deepagents" / "assessment_root").glob("*.py")),
        root / "deepagents" / "assessment_root" / "instructions.md",
        *sorted((root / "deepagents" / "rule_set_preparation").glob("*.py")),
        root / "deepagents" / "rule_set_preparation" / "instructions-common.md",
        root / "deepagents" / "rule_set_preparation" / "instructions-authoring.md",
        *sorted((root / "apps" / "api" / "src" / "modules" / "assessment").rglob("*.ts")),
        *sorted((root / "apps" / "api" / "src" / "modules" / "compliance-rule-set").rglob("*.ts")),
    ]
    offenders = []
    # Statutory risk classification and report template copy live in explicit LCSP-437 statutory files
    # (`assessment-risk-phase.ts`, `assessment-report-v3-pdf-html.ts`, `assessment-report-v3-template-copy.ts`)
    # and the Mandatory Risk Assessment phase paragraph of instructions.md; compliance rule evaluation stays generic.
    statutory_excluded = {
        root / "apps" / "api" / "src" / "modules" / "assessment" / "application" / "services" / "assessment-risk-phase.ts",
        root / "apps" / "api" / "src" / "modules" / "assessment" / "infrastructure" / "report" / "assessment-report-v3-pdf-html.ts",
        root / "apps" / "api" / "src" / "modules" / "assessment" / "infrastructure" / "report" / "assessment-report-v3-template-copy.ts",
    }
    for path in generic:
        if path.name.endswith((".spec.ts", ".test.ts")) or path in statutory_excluded:
            continue
        raw_text = path.read_text(encoding="utf-8")
        if path == root / "deepagents" / "assessment_root" / "instructions.md":
            # Exclude the LCSP-437 statutory risk phase paragraph while keeping rule-evaluation instructions strictly law-agnostic.
            raw_text = "\n".join(
                line for line in raw_text.splitlines()
                if not line.startswith("Mandatory Risk Assessment phase:")
                and "Keep statutory AI classification" not in line
            )
        text = raw_text.lower()
        offenders += [f"{path.relative_to(root)}: {term}" for term in forbidden if term in text]
    assert offenders == []


def test_root_keeps_unknown_or_noncurrent_source_effect_out_of_current_obligation_reasoning() -> None:
    root = Path(__file__).resolve().parents[2]
    instructions = (root / "deepagents" / "assessment_root" / "instructions.md").read_text(encoding="utf-8")
    assert "only `EFFECTIVE` supports" in instructions
    assert "`UNKNOWN` stays undetermined" in instructions
    assert "`REPEALED` and `FUTURE` are not current" in instructions


def test_final_report_never_invents_verified_findings_for_omitted_rules(tmp_path):
    class StrictReportClient(FakeClient):
        def context(self):
            value = super().context()
            value["coverage"].append({**value["coverage"][0], "assessmentRuleId": "ER-2"})
            return value

        def post_final_report(self, body):
            self.calls.append(("report_attempt", body))
            if {row["assessmentRuleId"] for row in body["findings"]} != {"ER-1", "ER-2"}:
                raise AssessmentApiError(422, "ASSESSMENT_FINAL_REPORT_INVALID", {})
            return super().post_final_report(body)

    client = StrictReportClient()
    client.lifecycle_state = "FINALIZING"
    run = RootRun(client, ASSESSMENT, THREAD, EXECUTION, FilesystemBackend(root_dir=tmp_path, virtual_mode=True))
    run.adopt_context(client.context())
    tool = next(tool for tool in build_root_tools(run) if tool.name == "submit_final_report")
    authored = {"assessment_rule_id": "ER-1", "summary": "The observed safeguard is incomplete."}
    rejected = json.loads(tool.invoke({"summary": "One finding authored.", "findings": [authored]}))
    assert rejected["ok"] is False
    assert client.lifecycle_state == "FINALIZING"
    attempted = next(body for name, body in client.calls if name == "report_attempt")
    assert attempted["findings"] == [{"assessmentRuleId": "ER-1", "summary": authored["summary"], "recommendations": []}]
    complete = [authored, {"assessment_rule_id": "ER-2", "summary": "Applicability was refuted by accepted evidence."}]
    accepted = json.loads(tool.invoke({"summary": "Both authored findings.", "findings": complete}))
    assert accepted["ok"] is True
    assert client.lifecycle_state == "COMPLETE"
    body = next(body for name, body in client.calls if name == "final_report")
    assert [row["summary"] for row in body["findings"]] == [row["summary"] for row in complete]


def test_initial_context_failure_settles_claimed_root_without_hydrating_repository(tmp_path):
    class UnavailableContext(FakeClient):
        def context(self):
            raise AssessmentApiError(503, "ASSESSMENT_CONTEXT_UNAVAILABLE", {})

    client = UnavailableContext()
    result = run_assessment_root(client, ASSESSMENT,
        backend_factory=lambda *_: pytest.fail("context failure must not hydrate the repository"))
    assert result["state"] == "FAILED"
    assert result["errorType"] == "AssessmentApiError"
    assert client.calls == [("claim", ASSESSMENT), ("finish", "FAILED")]


@pytest.mark.parametrize("authority", ["EVIDENCE_CITED", "HUMAN_PROVIDED"])
def test_root_context_preserves_fact_authority_when_reloading_accepted_claims(tmp_path, authority):
    client = FakeClient()
    run = _run(tmp_path, client)
    context = client.context()
    context["facts"] = [
        {
            "factId": "77777777-7777-4777-8777-777777777777",
            "caseRevision": 1,
            "kind": "USE_CASE",
            "state": "ACCEPTED",
            "authority": authority,
            "statement": "The README describes persistent examination logs.",
            "evidenceIds": ["66666666-6666-4666-8666-666666666666"],
        },
    ]
    client.context = lambda: context

    tools = _tools(run)
    result = json.loads(tools["get_assessment_context"].invoke({}))
    token = result["contextCollections"]["snapshotToken"]
    facts = json.loads(tools["get_assessment_context_page"].invoke({
        "snapshot_token": token,
        "collection": "facts",
    }))["items"]

    assert facts == context["facts"]
    assert client.case_revision == 0
    assert not any(name == "fact" for name, _ in client.calls)


def test_root_context_exposes_runtime_view_limits_and_rejects_wrong_source_pins(tmp_path):
    client = FakeClient()
    backend = FilesystemBackend(root_dir=tmp_path, virtual_mode=True)
    run = RootRun(client, ASSESSMENT, THREAD, EXECUTION, backend)
    run.adopt_context(client.context())
    (tmp_path / ".lcsp").mkdir()
    marker = {"assessmentId": ASSESSMENT, "snapshotId": PINS["repositorySnapshotId"], "commitSha": COMMIT,
              "sourceCoverage": {"coverageLimited": True, "includedFiles": 12,
                                 "skippedEntries": [{"path": "models/model.pt", "reason": "FILE_SIZE_LIMIT", "sha256": "a" * 64}]}}
    (tmp_path / ".lcsp/repository.json").write_text(json.dumps(marker))
    tool = next(tool for tool in build_root_tools(run) if tool.name == "get_assessment_context")
    assert json.loads(tool.invoke({}))["repositoryView"] == marker["sourceCoverage"]
    marker["commitSha"] = "b" * 40
    (tmp_path / ".lcsp/repository.json").write_text(json.dumps(marker))
    with pytest.raises(RuntimeError, match="repository view pins"):
        tool.invoke({})


# UNKNOWN responses are audit feedback, never accepted case facts.
_REVIEW_AUDIT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"


def _review_audit(audit_id):
    """Represent the server-frozen rule selection used by offline native review tests."""
    if audit_id is None:
        return None
    return {"requestId": audit_id, "scopeMode": "SELECTED_RULES",
            "status": "RUNNING", "selectedRuleIds": ["ER-1"]}


def _unknown_request(request_id="99999999-9999-4999-8999-999999999999", checkpoint_id="review-checkpoint"):
    return {"requestId": request_id, "requestRevision": 1, "status": "OPEN",
            "assessmentRuleId": "ER-1", "criterionIds": ["C-1"],
            "question": "Who owns the policy?", "unresolvedFact": "Policy owner", "resolvedFactId": None,
            "checkpointId": checkpoint_id,
            "decisionImpact": ["Determines responsibility"], "resolutionAttempts": ["Reviewed sources"],
            "dependencies": [{"assessmentRuleId": "ER-1", "criterionIds": ["C-1"]}],
            "answers": [{"doesNotKnow": True, "answer": None, "checkpointId": checkpoint_id, "requestRevision": 1}]}


@pytest.mark.parametrize("patch", [
    {"humanAnswerReviewRequired": False},
    {"resumeCheckpointId": "different-checkpoint"},
])
def test_unknown_review_requires_server_flag_and_exact_answer_checkpoint(tmp_path, patch):
    client = FakeClient(open_requests=[_unknown_request()["requestId"]])
    run = _run(tmp_path, client)
    context = {**client.context(), "lifecycleState": "WAITING_FOR_HUMAN", "humanRequests": [_unknown_request()]}
    claim = {"humanAnswerReviewRequired": True, "resumeCheckpointId": "review-checkpoint", **patch}
    if patch.get("humanAnswerReviewRequired") is False:
        assert run.authorize_human_answer_review(claim, context) is False
    else:
        with pytest.raises(RuntimeError, match="human answer review"):
            run.authorize_human_answer_review(claim, context)


def test_root_can_review_uncertainty_proposal_without_resolving_it(tmp_path):
    row = _unknown_request()
    row["answers"][0].update(
        doesNotKnow=False,
        answer="The source is public. Deployment has not been confirmed.",
        proposalId="33333333-3333-4333-8333-333333333333",
        proposalStatus="PENDING_REVIEW",
        guardFailure="UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW",
    )
    client = FakeClient(open_requests=[row["requestId"]])
    run = _run(tmp_path, client)
    context = {**client.context(), "lifecycleState": "WAITING_FOR_HUMAN", "humanRequests": [row]}
    claim = {"humanAnswerReviewRequired": True, "resumeCheckpointId": "review-checkpoint"}
    assert run.authorize_human_answer_review(claim, context)
    assert row["resolvedFactId"] is None
    row["answers"][0]["guardFailure"] = "CONTRADICTS_PRIOR_HUMAN_FACT"
    with pytest.raises(RuntimeError, match="human answer review"):
        run.authorize_human_answer_review(claim, context)


def test_unknown_review_requires_latest_unknown_answer_for_every_open_request(tmp_path):
    client = FakeClient(open_requests=[_unknown_request()["requestId"], "other-request"])
    run = _run(tmp_path, client)
    context = {**client.context(), "lifecycleState": "WAITING_FOR_HUMAN", "humanRequests": [_unknown_request()]}
    with pytest.raises(RuntimeError, match="human answer review"):
        run.authorize_human_answer_review(
            {"humanAnswerReviewRequired": True, "resumeCheckpointId": "review-checkpoint"}, context)


@pytest.mark.parametrize("qualified_text", [False, True])
def test_unknown_response_review_rewaits_without_fact_or_duplicate_question(tmp_path, qualified_text):
    from langgraph.types import Command

    class UnknownClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.requests = []
        def post_human_request(self, body):
            result = super().post_human_request(body)
            self.open_requests = [result["requestId"]]
            return result
        def context(self):
            return {**super().context(), "humanRequests": self.requests}

    client = UnknownClient()
    run = _run(tmp_path, client)
    model = RootScriptedModel(responses=[
        _call("open_human_request", {"assessment_rule_id": "ER-1", "criterion_ids": ["C-1"],
            "question": "Who owns the policy?", "unresolved_fact": "Policy owner",
            "decision_impact": ["Determines responsibility"], "resolution_attempts": ["Reviewed sources"]}, "ask"),
        _call("wait_for_human_requests", {}, "wait"),
    ])
    saver = InMemorySaver()
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=saver, graph_tools=[])
    config = {"configurable": {"thread_id": THREAD}}
    first = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config)
    checkpoint = agent.get_state(config).config["configurable"]["checkpoint_id"]
    client.requests = [_unknown_request(checkpoint_id=checkpoint)]
    if qualified_text:
        client.requests[0]["answers"][0].update(
            doesNotKnow=False,
            answer="The source is public. Deployment has not been confirmed.",
            proposalId="33333333-3333-4333-8333-333333333333",
            proposalStatus="PENDING_REVIEW",
            guardFailure="UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW",
        )
    client.lifecycle_state = "WAITING_FOR_HUMAN"
    assert run.authorize_human_answer_review(
        {"humanAnswerReviewRequired": True, "resumeCheckpointId": checkpoint}, client.context())
    reviewed = agent.invoke(Command(resume={first["__interrupt__"][0].id: {"review": True}}), config)
    assert reviewed["__interrupt__"][0].value["requestIds"] == client.open_requests
    assert agent.get_state(config).config["configurable"]["checkpoint_id"] != checkpoint
    results = [json.loads(m.content) for m in reviewed["messages"] if isinstance(m, ToolMessage) and m.name == "open_human_request"]
    assert results[-1]["responseKind"] == "UNKNOWN"
    assert results[-1]["resolved"] is False
    assert "facts" not in results[-1] and "humanRequest" not in results[-1]
    assert len(results[-1]["contextSnapshotToken"]) == 16
    assert results[-1]["request"] == {
        "requestId": client.requests[0]["requestId"],
        "requestRevision": 1,
        "status": "OPEN",
        "assessmentRuleId": "ER-1",
        "resolvedFactId": None,
    }
    assert client.case_revision == 0
    assert not any(kind in {"fact", "decision", "final_report"} for kind, _ in client.calls)
    assert len({body["idempotencyKey"] for kind, body in client.calls if kind == "human"}) == 1


def test_hitl_resume_stays_bounded_with_large_facts_and_unknown_answer_history(tmp_path):
    from langgraph.types import Command

    class LargeReviewClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.requests = []
            self.large_facts = [
                {
                    "factId": f"fact-{index}",
                    "caseRevision": 1,
                    "kind": "FACT",
                    "state": "ACCEPTED",
                    "authority": "HUMAN_PROVIDED",
                    "statement": "x" * 12000,
                    "evidenceIds": [],
                }
                for index in range(12)
            ]

        def context(self):
            return {
                **super().context(),
                "facts": self.large_facts,
                "humanRequests": self.requests,
            }

    client = LargeReviewClient()
    request_id = _unknown_request()["requestId"]
    client.open_requests = [request_id]
    run = _run(tmp_path, client)
    model = RootScriptedModel(
        responses=[
            _call("wait_for_human_requests", {}, "wait"),
            _call("wait_for_human_requests", {}, "wait-again"),
        ]
    )
    saver = InMemorySaver()
    agent = create_assessment_root_agent(
        run=run, model=model, governance=(), checkpointer=saver, graph_tools=[]
    )
    config = {"configurable": {"thread_id": THREAD}}
    first = agent.invoke(
        {"messages": [{"role": "user", "content": "Review the pending answer."}]},
        config,
    )
    checkpoint = agent.get_state(config).config["configurable"]["checkpoint_id"]
    row = _unknown_request(request_id=request_id, checkpoint_id=checkpoint)
    row["answers"] = [
        {
            "doesNotKnow": True,
            "answer": None,
            "checkpointId": checkpoint,
            "requestRevision": 1,
            "auditNote": "history-" + ("y" * 12000),
        }
        for _ in range(10)
    ]
    client.requests = [row]
    client.lifecycle_state = "WAITING_FOR_HUMAN"
    assert run.authorize_human_answer_review(
        {"humanAnswerReviewRequired": True, "resumeCheckpointId": checkpoint},
        client.context(),
    )

    reviewed = agent.invoke(
        Command(resume={first["__interrupt__"][0].id: {"review": True}}),
        config,
    )
    result = next(
        json.loads(message.content)
        for message in reviewed["messages"]
        if isinstance(message, ToolMessage)
        and message.name == "wait_for_human_requests"
    )

    encoded = json.dumps(result, ensure_ascii=False).encode("utf-8")
    assert len(encoded) < 4096
    assert "facts" not in result
    assert "humanRequest" not in json.dumps(result)
    assert result["requests"][0]["responseKind"] == "UNKNOWN"
    assert len(result["contextSnapshotToken"]) == 16
    assert "contextSnapshotToken" not in result["requests"][0]


def test_hitl_resume_many_open_requests_is_byte_bounded_and_losslessly_pageable(tmp_path):
    from langgraph.types import Command

    request_ids = [
        f"99999999-9999-4999-8{index:03d}-{index:012d}"
        for index in range(120)
    ]

    class MultiReviewClient(FakeClient):
        def __init__(self):
            super().__init__(open_requests=request_ids)
            self.requests = []

        def context(self):
            return {**super().context(), "humanRequests": self.requests}

    client = MultiReviewClient()
    run = _run(tmp_path, client)
    model = RootScriptedModel(
        responses=[
            _call("wait_for_human_requests", {}, "wait"),
            _call("wait_for_human_requests", {}, "wait-again"),
        ]
    )
    saver = InMemorySaver()
    agent = create_assessment_root_agent(
        run=run, model=model, governance=(), checkpointer=saver, graph_tools=[]
    )
    config = {"configurable": {"thread_id": THREAD}}
    first = agent.invoke(
        {"messages": [{"role": "user", "content": "Review all pending answers."}]},
        config,
    )
    checkpoint = agent.get_state(config).config["configurable"]["checkpoint_id"]
    client.requests = [
        {
            **_unknown_request(request_id=request_id, checkpoint_id=checkpoint),
            "assessmentRuleId": f"ER-{index + 1}",
        }
        for index, request_id in enumerate(request_ids)
    ]
    client.lifecycle_state = "WAITING_FOR_HUMAN"
    assert run.authorize_human_answer_review(
        {"humanAnswerReviewRequired": True, "resumeCheckpointId": checkpoint},
        client.context(),
    )

    reviewed = agent.invoke(
        Command(resume={first["__interrupt__"][0].id: {"review": True}}),
        config,
    )
    first_page = next(
        json.loads(message.content)
        for message in reviewed["messages"]
        if isinstance(message, ToolMessage)
        and message.name == "wait_for_human_requests"
    )

    assert len(json.dumps(first_page, ensure_ascii=False).encode("utf-8")) <= 4096
    assert len(first_page["contextSnapshotToken"]) == 16
    assert first_page["totalRequests"] == len(request_ids)
    assert first_page["nextOffset"] is not None
    assert all("facts" not in row and "humanRequest" not in row for row in first_page["requests"])
    assert all("contextSnapshotToken" not in row for row in first_page["requests"])

    pages = [first_page]
    observed = [row["requestId"] for row in first_page["requests"]]
    offset = first_page["nextOffset"]
    paging_tool = _tools(run)["get_human_request_resume_page"]
    while offset is not None:
        page = json.loads(
            paging_tool.invoke(
                {
                    "snapshot_token": first_page["contextSnapshotToken"],
                    "offset": offset,
                    "limit": 50,
                }
            )
        )
        assert page["ok"] is True
        assert len(json.dumps(page, ensure_ascii=False).encode("utf-8")) <= 4096
        assert page["contextSnapshotToken"] == first_page["contextSnapshotToken"]
        assert page["offset"] == offset
        observed.extend(row["requestId"] for row in page["requests"])
        assert all("contextSnapshotToken" not in row for row in page["requests"])
        next_offset = page["nextOffset"]
        assert next_offset is None or next_offset > offset
        offset = next_offset
        pages.append(page)
        assert len(pages) < len(request_ids)

    assert observed == sorted(request_ids)
    assert len(observed) == len(set(observed)) == 120


def test_existing_unresolvable_report_uses_authoritative_request_without_opening_duplicate(tmp_path):
    class ExistingClient(FakeClient):
        def context(self):
            return {**super().context(), "humanRequests": [_unknown_request()]}
        def report_unresolvable_human_fact(self, body):
            self.calls.append(("unresolvable", body))
            return {"lifecycleState": "BLOCKED"}

    client = ExistingClient(open_requests=[_unknown_request()["requestId"]])
    run = _run(tmp_path, client)
    model = RootScriptedModel(responses=[_call("report_existing_human_fact_unresolvable", {
        "request_id": _unknown_request()["requestId"], "unavailability_rationale": "Accepted records establish permanent loss.",
        "evidence_ids": ["66666666-6666-4666-8666-666666666666"]}, "block")])
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Review"}]},
                          {"configurable": {"thread_id": THREAD}})
    assert result["__interrupt__"][0].value["requestIds"] == client.open_requests
    body = next(body for kind, body in client.calls if kind == "unresolvable")
    assert body["humanResolutionRequestId"] == _unknown_request()["requestId"]
    assert body["expectedRequestRevision"] == 1
    assert not any(kind == "human" for kind, _ in client.calls)


def test_human_request_sharing_maps_dependencies_and_resolved_source_skips_interrupt(tmp_path):
    class SharedClient(FakeClient):
        def post_human_request(self, body):
            self.calls.append(("human", body))
            return {"requestId": "source-request", "requestRevision": 2, "caseRevision": 1}
        def context(self):
            return {**super().context(), "humanRequests": [
                {**_unknown_request("source-request"), "status": "RESOLVED", "answers": []}]}

    client = SharedClient()
    run = _run(tmp_path, client)
    result = _tools(run)["open_human_request"].invoke({
        "assessment_rule_id": "ER-1", "criterion_ids": ["C-1"],
        "question": "Who owns the policy?", "unresolved_fact": "Policy owner",
        "decision_impact": ["Determines responsibility"], "resolution_attempts": ["Reviewed sources"],
        "dependencies": [{"assessment_rule_id": "ER-2", "criterion_ids": ["C-2"]}],
        "fact_need": {
            "subject": {"kind": "DEPLOYMENT", "key": "chatbot.production"},
            "predicate": "operator.legal_entity",
            "operational_scope": "customer_support",
            "environment": {"kind": "PRODUCTION", "deployment_key": "prod.eu.1"},
            "timeframe": {"kind": "CURRENT", "from_time": None, "to_time": None},
            "value_schema": {"kind": "TEXT", "schema_version": "legal_entity.v1"},
            "source_investigation_attempts": ["Reviewed repository ownership metadata"],
        },
        "source_request_id": "source-request"})
    body = next(body for kind, body in client.calls if kind == "human")
    assert body["sourceRequestId"] == "source-request"
    assert body["dependencies"] == [{"assessmentRuleId": "ER-2", "criterionIds": ["C-2"]}]
    assert body["factNeed"] == {
        "subject": {"kind": "DEPLOYMENT", "key": "chatbot.production"},
        "predicate": "operator.legal_entity",
        "operationalScope": "customer_support",
        "environment": {"kind": "PRODUCTION", "deploymentKey": "prod.eu.1"},
        "timeframe": {"kind": "CURRENT", "from": None, "to": None},
        "valueSchema": {"kind": "TEXT", "schemaVersion": "legal_entity.v1", "allowedValues": []},
        "sourceInvestigationAttempts": ["Reviewed repository ownership metadata"],
        "investigatedRangeIds": [],  # Mandatory even without repository discovery references.
        "acceptedEvidenceIds": [],
    }
    assert json.loads(result)["resolved"] is True


def test_runner_reviews_unknown_once_and_normal_redelivery_retains_new_wait(tmp_path):
    class ReviewClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.checkpoint = None
            self.review = False
            self.requests = []
        def claim(self, assessment_id):
            return {**super().claim(assessment_id), "lifecycleState": self.lifecycle_state,
                    "resumeCheckpointId": self.checkpoint, "humanAnswerReviewRequired": self.review}
        def context(self):
            return {**super().context(), "humanRequests": self.requests}
        def post_human_request(self, body):
            result = super().post_human_request(body)
            self.open_requests = [result["requestId"]]
            self.lifecycle_state = "WAITING_FOR_HUMAN"
            return result
        def finish(self, state, **metadata):
            self.checkpoint = metadata.get("checkpoint_id")
            self.calls.append(("settlement", {"state": state, **metadata}))
            return super().finish(state, **metadata)

    client = ReviewClient()
    backend = FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True)
    model = RootScriptedModel(responses=[
        _call("open_human_request", {"assessment_rule_id": "ER-1", "criterion_ids": ["C-1"],
            "question": "Who owns the policy?", "unresolved_fact": "Policy owner",
            "decision_impact": ["Determines responsibility"], "resolution_attempts": ["Reviewed sources"]}, "ask"),
        _call("wait_for_human_requests", {}, "wait"),
        *complete_root_messages(),
    ])
    saver = InMemorySaver()
    arguments = {"backend_factory": lambda *_: (backend, None), "model": model,
                 "checkpointer": saver, "governance": ()}
    first = run_assessment_root(client, ASSESSMENT, **arguments)
    assert first["state"] == "INTERRUPTED"
    original_checkpoint = client.checkpoint
    client.requests = [_unknown_request(checkpoint_id=original_checkpoint)]
    client.review = True
    second = run_assessment_root(client, ASSESSMENT, **arguments)
    assert second["state"] == "INTERRUPTED"
    assert client.checkpoint != original_checkpoint
    review_checkpoint = client.checkpoint
    client.review = False
    third = run_assessment_root(client, ASSESSMENT, **arguments)
    assert third["state"] == "INTERRUPTED" and client.checkpoint == review_checkpoint
    assert not any(kind in {"fact", "decision", "final_report"} for kind, _ in client.calls)
    client.open_requests = []
    client.case_revision = 1
    client.lifecycle_state = "ACTIVE"
    client.requests[0] = {**client.requests[0], "status": "RESOLVED", "resolvedFactId": "accepted-fact"}
    last = run_assessment_root(client, ASSESSMENT, **arguments)
    assert last["state"] == "SUCCEEDED"
    assert last["threadId"] == first["threadId"]


@pytest.mark.parametrize("target,patch", [
    ("request", {"checkpointId": "different-checkpoint"}),
    ("answer", {"requestRevision": 0}),
])
def test_unknown_review_rejects_stale_request_binding(tmp_path, target, patch):
    row = _unknown_request()
    if target == "request":
        row.update(patch)
    else:
        row["answers"][-1].update(patch)
    client = FakeClient(open_requests=[row["requestId"]])
    run = _run(tmp_path, client)
    context = {**client.context(), "lifecycleState": "WAITING_FOR_HUMAN", "humanRequests": [row]}
    with pytest.raises(RuntimeError, match="human answer review"):
        run.authorize_human_answer_review(
            {"humanAnswerReviewRequired": True, "resumeCheckpointId": "review-checkpoint"}, context)


@pytest.mark.parametrize("action", ["wait", "report"])
@pytest.mark.parametrize("audit_id,source_prefix", [
    (None, None), (_REVIEW_AUDIT, None), (_REVIEW_AUDIT, "projects/chatbot"),
], ids=["legacy", "selected", "selected-source"])
def test_review_crash_after_new_checkpoint_recovers_by_settling_only(tmp_path, action, audit_id, source_prefix):
    class ReviewCrashClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.checkpoint = None
            self.review_checkpoint = None
            self.review = False
            self.recovered = False
            self.crash = False
            self.requests = []
        def claim(self, assessment_id):
            return {**super().claim(assessment_id), "lifecycleState": self.lifecycle_state,
                    "resumeCheckpointId": self.checkpoint, "recoveredExecution": self.recovered,
                    "humanAnswerReviewRequired": self.review,
                    "humanAnswerReviewCheckpointId": self.review_checkpoint,
                    "checkpointThreadId": audit_id or THREAD}
        def context(self):
            return {**super().context(), "humanRequests": self.requests,
                    "auditRequest": _review_audit(audit_id), "sourcePathPrefix": source_prefix}
        def post_human_request(self, body):
            result = super().post_human_request(body)
            self.open_requests = [result["requestId"]]
            self.lifecycle_state = "WAITING_FOR_HUMAN"
            return result
        def report_unresolvable_human_fact(self, body):
            self.calls.append(("unresolvable", body))
            self.lifecycle_state = "BLOCKED"
            return {"lifecycleState": "BLOCKED"}
        def finish(self, state, **metadata):
            if self.crash:
                raise RuntimeError("simulated loss after native checkpoint commit")
            self.checkpoint = metadata.get("checkpoint_id")
            return super().finish(state, **metadata)

    client = ReviewCrashClient()
    backend = FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True)
    request_id = _unknown_request()["requestId"]
    review_call = _call("wait_for_human_requests", {}, "wait") if action == "wait" else _call(
        "report_existing_human_fact_unresolvable", {"request_id": request_id,
        "unavailability_rationale": "Accepted records prove permanent loss.",
        "evidence_ids": ["66666666-6666-4666-8666-666666666666"]}, "report")
    model = RootScriptedModel(responses=[
        _call("open_human_request", {"assessment_rule_id": "ER-1", "criterion_ids": ["C-1"],
            "question": "Who owns the policy?", "unresolved_fact": "Policy owner",
            "decision_impact": ["Determines responsibility"], "resolution_attempts": ["Reviewed sources"]}, "ask"),
        review_call,
    ])
    saver = InMemorySaver()
    arguments = {"backend_factory": lambda *_: (backend, None), "model": model,
                 "checkpointer": saver, "governance": ()}
    assert run_assessment_root(client, ASSESSMENT, **arguments)["state"] == "INTERRUPTED"
    client.review_checkpoint = client.checkpoint
    client.requests = [_unknown_request(checkpoint_id=client.checkpoint)]
    client.review = True
    client.crash = True
    with pytest.raises(RuntimeError, match="simulated loss"):
        run_assessment_root(client, ASSESSMENT, **arguments)
    native_checkpoint = saver.get_tuple({"configurable": {"thread_id": audit_id or THREAD}})
    committed = native_checkpoint.config["configurable"]["checkpoint_id"]
    assert native_checkpoint.config["configurable"].get("checkpoint_ns", "") == ""
    assert native_checkpoint.metadata.get("assessment_root_audit_request_id") == audit_id
    assert native_checkpoint.metadata.get("source_path_prefix") == source_prefix
    if audit_id is not None:
        assert saver.get_tuple({"configurable": {"thread_id": THREAD}}) is None
    assert committed != client.checkpoint
    client.crash = False
    client.recovered = True
    # BLOCKED recovery never gets permission to reason about UNKNOWN again.
    client.review = action == "wait"
    calls_before_recovery = len(model.prompts)
    result = run_assessment_root(client, ASSESSMENT, **arguments)
    assert len(model.prompts) == calls_before_recovery
    assert result["state"] == "INTERRUPTED"
    assert result["checkpointId"] == committed
    assert client.checkpoint == committed
    assert sum(kind == "unresolvable" for kind, _ in client.calls) == (1 if action == "report" else 0)
    assert not any(kind in {"fact", "decision", "final_report"} for kind, _ in client.calls)


@pytest.mark.parametrize("mismatch", [
    "execution", "pins", "thread", "pending", "ancestor", "authority",
    "audit", "source", "claim_thread", "parent_thread",
])
@pytest.mark.parametrize("selected", [False, True], ids=["legacy", "selected-source"])
def test_review_checkpoint_recovery_rejects_foreign_or_unbound_native_wait(tmp_path, mismatch, selected):
    from types import SimpleNamespace
    from assessment_root.runner import _review_checkpoint_recovery_authorized

    audit_id = _REVIEW_AUDIT if selected else None
    source_prefix = "projects/chatbot" if selected else None
    checkpoint_thread = audit_id or THREAD

    class ScopedReviewClient(FakeClient):
        def context(self):
            return {**super().context(), "auditRequest": _review_audit(audit_id),
                    "sourcePathPrefix": source_prefix}

    client = ScopedReviewClient(open_requests=[_unknown_request()["requestId"]])
    run = _run(tmp_path, client)
    metadata = {"assessment_id": ASSESSMENT, "assessment_root_execution_id": EXECUTION,
                "assessment_root_audit_request_id": audit_id, "source_path_prefix": source_prefix,
                "rule_set_version_id": PINS["ruleSetVersionId"],
                "repository_snapshot_id": PINS["repositorySnapshotId"],
                "repository_commit": PINS["repositoryCommit"], "case_revision": 0}
    authorized = {"configurable": {"thread_id": checkpoint_thread, "checkpoint_id": "review-checkpoint"}}
    saved = SimpleNamespace(
        config={"configurable": {"thread_id": checkpoint_thread, "checkpoint_id": "new-checkpoint"}},
        metadata=dict(metadata), parent_config=authorized,
        tasks=[SimpleNamespace(interrupts=[SimpleNamespace(value={"requestIds": client.open_requests})])])
    ancestor = SimpleNamespace(config=authorized, metadata=dict(metadata), parent_config=None, tasks=[])
    # The original human wait may have been written by an earlier execution.
    ancestor.metadata["assessment_root_execution_id"] = "prior-execution"
    agent = SimpleNamespace(get_state=lambda _config: ancestor)
    claim = {"recoveredExecution": True, "resumeCheckpointId": "review-checkpoint",
             "humanAnswerReviewCheckpointId": "review-checkpoint",
             "checkpointThreadId": checkpoint_thread}
    context = {**client.context(), "lifecycleState": "WAITING_FOR_HUMAN", "humanRequests": [_unknown_request()]}
    assert _review_checkpoint_recovery_authorized(agent, saved, claim, context, run)
    if mismatch == "execution":
        saved.metadata["assessment_root_execution_id"] = "foreign-execution"
    elif mismatch == "pins":
        saved.metadata["repository_commit"] = "b" * 40
    elif mismatch == "thread":
        saved.config["configurable"]["thread_id"] = "foreign-thread"
    elif mismatch == "pending":
        saved.tasks[0].interrupts[0].value["requestIds"] = ["foreign-request"]
    elif mismatch == "ancestor":
        ancestor.config = {"configurable": {"thread_id": checkpoint_thread, "checkpoint_id": "unrelated-checkpoint"}}
    elif mismatch == "authority":
        claim["humanAnswerReviewCheckpointId"] = None
    elif mismatch == "audit":
        ancestor.metadata["assessment_root_audit_request_id"] = "foreign-audit"
    elif mismatch == "source":
        saved.metadata["source_path_prefix"] = "other/project"
    elif mismatch == "claim_thread":
        claim["checkpointThreadId"] = "foreign-thread"
    else:
        saved.parent_config = {"configurable": {"thread_id": "foreign-thread", "checkpoint_id": "review-checkpoint"}}
    assert not _review_checkpoint_recovery_authorized(agent, saved, claim, context, run)


def test_failed_unknown_review_retries_native_work_under_new_execution(tmp_path):
    class FailedReviewClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.checkpoint = None
            self.review_checkpoint = None
            self.producer = None
            self.execution = EXECUTION
            self.review = False
            self.requests = []
        def claim(self, assessment_id):
            return {**super().claim(assessment_id), "executionId": self.execution,
                    "lifecycleState": self.lifecycle_state, "resumeCheckpointId": self.checkpoint,
                    "humanAnswerReviewRequired": self.review,
                    "humanAnswerReviewCheckpointId": self.review_checkpoint,
                    "humanAnswerReviewExecutionId": self.producer}
        def context(self):
            return {**super().context(), "humanRequests": self.requests}
        def post_human_request(self, body):
            result = super().post_human_request(body)
            self.open_requests = [result["requestId"]]
            self.lifecycle_state = "WAITING_FOR_HUMAN"
            return result
        def finish(self, state, **metadata):
            self.checkpoint = metadata.get("checkpoint_id")
            if state == "FAILED":
                self.producer = self.execution
            return super().finish(state, **metadata)

    client = FailedReviewClient()
    backend = FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True)
    model = RootScriptedModel(responses=[
        _call("open_human_request", {"assessment_rule_id": "ER-1", "criterion_ids": ["C-1"],
            "question": "Who owns the policy?", "unresolved_fact": "Policy owner",
            "decision_impact": ["Determines responsibility"], "resolution_attempts": ["Reviewed sources"]}, "ask")])
    saver = InMemorySaver()
    arguments = {"backend_factory": lambda *_: (backend, None), "model": model,
                 "checkpointer": saver, "governance": ()}
    first = run_assessment_root(client, ASSESSMENT, **arguments)
    assert first["state"] == "INTERRUPTED"
    original_checkpoint = client.checkpoint
    client.review_checkpoint = original_checkpoint
    client.requests = [_unknown_request(checkpoint_id=original_checkpoint)]
    client.review = True
    failed = run_assessment_root(client, ASSESSMENT, **arguments)
    assert failed["state"] == "FAILED" and client.checkpoint != original_checkpoint
    # A second graceful model failure must remain recoverable across producer segments.
    client.execution = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
    model.responses.append(_call("get_assessment_context", {}, "reload"))
    failed_again = run_assessment_root(client, ASSESSMENT, **arguments)
    assert failed_again["state"] == "FAILED"
    second_failed_checkpoint = client.checkpoint
    assert saver.get_tuple({"configurable": {"thread_id": THREAD}}).metadata["assessment_root_execution_id"] == client.execution
    client.execution = "ffffffff-ffff-4fff-8fff-ffffffffffff"
    model.responses.append(_call("wait_for_human_requests", {}, "wait"))
    resumed = run_assessment_root(client, ASSESSMENT, **arguments)
    assert resumed["state"] == "INTERRUPTED"
    assert client.checkpoint != second_failed_checkpoint
    assert client.requests[0]["checkpointId"] == original_checkpoint
    assert client.case_revision == 0
    assert not any(kind in {"fact", "decision", "final_report"} for kind, _ in client.calls)


@pytest.mark.parametrize("mismatch", ["producer", "unfinished_without_review"])
def test_failed_review_checkpoint_requires_prior_producer_and_continuation_authority(tmp_path, mismatch):
    from types import SimpleNamespace
    from assessment_root.runner import _review_checkpoint_recovery_authorized

    client = FakeClient(open_requests=[_unknown_request()["requestId"]])
    run = _run(tmp_path, client)
    run.execution_id = "new-retry-execution"
    metadata = {"assessment_id": ASSESSMENT, "assessment_root_execution_id": EXECUTION,
                "rule_set_version_id": PINS["ruleSetVersionId"],
                "repository_snapshot_id": PINS["repositorySnapshotId"],
                "repository_commit": PINS["repositoryCommit"], "case_revision": 0}
    origin = {"configurable": {"thread_id": THREAD, "checkpoint_id": "review-checkpoint"}}
    saved = SimpleNamespace(
        config={"configurable": {"thread_id": THREAD, "checkpoint_id": "failed-checkpoint"}},
        metadata=metadata, parent_config=origin, tasks=[], next=("model",))
    ancestor = SimpleNamespace(config=origin, metadata={**metadata, "assessment_root_execution_id": "prior-owner"},
                               parent_config=None, tasks=[], next=())
    agent = SimpleNamespace(get_state=lambda _config: ancestor)
    claim = {"resumeCheckpointId": "failed-checkpoint", "humanAnswerReviewCheckpointId": "review-checkpoint",
             "humanAnswerReviewExecutionId": EXECUTION, "humanAnswerReviewRequired": True,
             "recoveredExecution": False}
    context = {**client.context(), "lifecycleState": "WAITING_FOR_HUMAN", "humanRequests": [_unknown_request()]}
    assert _review_checkpoint_recovery_authorized(agent, saved, claim, context, run)
    if mismatch == "producer":
        claim["humanAnswerReviewExecutionId"] = "foreign-producer"
    else:
        claim["humanAnswerReviewRequired"] = False
    assert not _review_checkpoint_recovery_authorized(agent, saved, claim, context, run)


@pytest.mark.parametrize("loss", ["graceful", "abrupt"])
def test_blocked_report_side_effect_before_interrupt_replays_only_native_tool(tmp_path, monkeypatch, loss):
    import assessment_root.tools as root_tools

    class BlockedToolClient(FakeClient):
        def __init__(self):
            super().__init__()
            self.checkpoint = None
            self.origin = None
            self.producer = None
            self.execution = EXECUTION
            self.review = False
            self.requests = []
            self.report_count = 0
            self.recovered = False
        def claim(self, assessment_id):
            return {**super().claim(assessment_id), "executionId": self.execution,
                    "lifecycleState": self.lifecycle_state, "resumeCheckpointId": self.checkpoint,
                    "humanAnswerReviewCheckpointId": self.origin,
                    "humanAnswerReviewExecutionId": self.producer,
                    "humanAnswerReviewRequired": self.review, "recoveredExecution": self.recovered}
        def context(self):
            return {**super().context(), "humanRequests": self.requests}
        def post_human_request(self, body):
            result = super().post_human_request(body)
            self.open_requests = [result["requestId"]]
            self.lifecycle_state = "WAITING_FOR_HUMAN"
            return result
        def report_unresolvable_human_fact(self, body):
            self.calls.append(("unresolvable", body))
            self.report_count += 1
            self.lifecycle_state = "BLOCKED"
            return {"lifecycleState": "BLOCKED", "replayed": self.report_count > 1}
        def finish(self, state, **metadata):
            self.checkpoint = metadata.get("checkpoint_id")
            if state == "FAILED":
                self.producer = self.execution
            return super().finish(state, **metadata)

    client = BlockedToolClient()
    backend = FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True)
    model = RootScriptedModel(responses=[
        _call("open_human_request", {"assessment_rule_id": "ER-1", "criterion_ids": ["C-1"],
            "question": "Who owns the policy?", "unresolved_fact": "Policy owner",
            "decision_impact": ["Determines responsibility"], "resolution_attempts": ["Reviewed sources"]}, "ask"),
        _call("report_existing_human_fact_unresolvable", {"request_id": _unknown_request()["requestId"],
            "unavailability_rationale": "Accepted records prove permanent loss.",
            "evidence_ids": ["66666666-6666-4666-8666-666666666666"]}, "report"),
    ])
    saver = InMemorySaver()
    arguments = {"backend_factory": lambda *_: (backend, None), "model": model,
                 "checkpointer": saver, "governance": ()}
    assert run_assessment_root(client, ASSESSMENT, **arguments)["state"] == "INTERRUPTED"
    client.origin = client.checkpoint
    client.requests = [_unknown_request(checkpoint_id=client.origin)]
    client.review = True
    native_interrupt = root_tools.interrupt
    def lose_before_interrupt(value):
        if client.lifecycle_state == "BLOCKED":
            if loss == "abrupt":
                raise KeyboardInterrupt("simulated process loss before native report interrupt")
            raise RuntimeError("simulated loss before native report interrupt")
        return native_interrupt(value)
    monkeypatch.setattr(root_tools, "interrupt", lose_before_interrupt)
    if loss == "abrupt":
        with pytest.raises(KeyboardInterrupt, match="simulated process loss"):
            run_assessment_root(client, ASSESSMENT, **arguments)
    else:
        failed = run_assessment_root(client, ASSESSMENT, **arguments)
        assert failed["state"] == "FAILED"
    assert client.lifecycle_state == "BLOCKED"
    assert client.report_count == 1
    failed_checkpoint = client.checkpoint
    client.review = False
    if loss == "graceful":
        client.execution = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
    else:
        client.recovered = True
    monkeypatch.setattr(root_tools, "interrupt", native_interrupt)
    prompts_before = len(model.prompts)
    recovered = run_assessment_root(client, ASSESSMENT, **arguments)
    assert recovered["state"] == "INTERRUPTED"
    persisted = saver.get_tuple({"configurable": {"thread_id": THREAD}})
    assert recovered["checkpointId"] == persisted.config["configurable"]["checkpoint_id"]
    assert any(write[1] == "__interrupt__" for write in persisted.pending_writes)
    assert len(model.prompts) == prompts_before
    assert client.report_count == 2
    assert client.case_revision == 0 and client.open_requests == [_unknown_request()["requestId"]]
    assert not any(kind in {"fact", "decision", "final_report"} for kind, _ in client.calls)


@pytest.mark.parametrize("kind", ["foreign_request", "decision", "mixed_batch"])
def test_blocked_wait_recovery_excludes_other_native_tool_work(kind):
    from types import SimpleNamespace
    from assessment_root.runner import _blocked_wait_tool_replay_allowed

    request_id = _unknown_request()["requestId"]
    call = {"name": "report_existing_human_fact_unresolvable", "args": {"request_id": request_id,
            "unavailability_rationale": "Accepted proof of loss.", "evidence_ids": ["accepted-evidence"]}, "id": "report"}
    saved = SimpleNamespace(next=("tools",), tasks=[SimpleNamespace(name="tools")],
                            values={"messages": [AIMessage(content="", tool_calls=[call])]})
    context = {"lifecycleState": "BLOCKED", "openHumanRequestIds": [request_id]}
    assert _blocked_wait_tool_replay_allowed(saved, context)
    if kind == "foreign_request":
        call["args"]["request_id"] = "foreign-request"
    elif kind == "decision":
        call["name"] = "submit_rule_decision"
    else:
        saved.values["messages"] = [AIMessage(content="", tool_calls=[
            call, {"name": "get_assessment_context", "args": {}, "id": "other"}])]
    if kind != "mixed_batch":
        saved.values["messages"] = [AIMessage(content="", tool_calls=[call])]
    assert not _blocked_wait_tool_replay_allowed(saved, context)


def test_review_recovery_original_checkpoint_can_predate_unrelated_accepted_fact(tmp_path):
    from types import SimpleNamespace
    from assessment_root.runner import _review_checkpoint_recovery_authorized

    client = FakeClient(open_requests=[_unknown_request()["requestId"]])
    client.case_revision = 1
    run = _run(tmp_path, client)
    pins = {"assessment_id": ASSESSMENT, "assessment_root_execution_id": EXECUTION,
            "rule_set_version_id": PINS["ruleSetVersionId"], "repository_snapshot_id": PINS["repositorySnapshotId"],
            "repository_commit": PINS["repositoryCommit"]}
    origin = {"configurable": {"thread_id": THREAD, "checkpoint_id": "review-checkpoint"}}
    saved = SimpleNamespace(config={"configurable": {"thread_id": THREAD, "checkpoint_id": "new-wait"}},
        metadata={**pins, "case_revision": 1}, parent_config=origin,
        tasks=[SimpleNamespace(interrupts=[SimpleNamespace(value={"requestIds": client.open_requests})])])
    original = SimpleNamespace(config=origin, metadata={**pins, "case_revision": 0}, parent_config=None)
    claim = {"recoveredExecution": True, "resumeCheckpointId": "review-checkpoint",
             "humanAnswerReviewCheckpointId": "review-checkpoint"}
    context = {**client.context(), "lifecycleState": "WAITING_FOR_HUMAN", "humanRequests": [_unknown_request()]}
    assert _review_checkpoint_recovery_authorized(SimpleNamespace(get_state=lambda _: original), saved, claim, context, run)
    saved.metadata["case_revision"] = 0
    assert not _review_checkpoint_recovery_authorized(SimpleNamespace(get_state=lambda _: original), saved, claim, context, run)


# Immutable repository subtree boundaries apply before any source evidence or resume.
def _scoped_root_run(tmp_path, *, prefix="src"):
    client = FakeClient()
    original_context = client.context
    client.context = lambda: {**original_context(), "sourcePathPrefix": prefix}
    run = _run(tmp_path, client)
    root = tmp_path / "repo"
    (root / "other").mkdir()
    (root / "other/secret.py").write_text("foreign = True\n")
    (root / ".lcsp").mkdir()
    marker = {"assessmentId": ASSESSMENT, "snapshotId": PINS["repositorySnapshotId"], "commitSha": COMMIT,
              "sourcePathPrefix": prefix, "sourceCoverage": {"sourcePathPrefix": prefix, "coverageLimited": False,
              "includedFiles": 1, "skippedEntries": [], "sourceScopeExcludedEntryCount": 1,
              "sourceScopeExcludedEntries": [{"path": "other/secret.py", "reason": "SOURCE_SCOPE_EXCLUDED"}],
              "sourceScopeExclusionsTruncated": False}}
    (root / ".lcsp/repository.json").write_text(json.dumps(marker))
    return run, client, marker


@pytest.mark.parametrize("path", [
    "other/secret.py", "src-other/secret.py", "src/../other/secret.py", "src//retention.py",
    "src\\\\retention.py", "src/%2e%2e/secret.py", " src/retention.py", ".lcsp/repository.json",
])
def test_scoped_source_citation_rejects_foreign_or_ambiguous_path_before_io(tmp_path, monkeypatch, path):
    run, client, _ = _scoped_root_run(tmp_path)
    monkeypatch.setattr(run.backend, "download_files", lambda *_: pytest.fail("rejected path must not read any source"))
    result = json.loads(_tools(run)["cite_repository_source"].invoke({"path": path, "start_line": 1, "end_line": 1}))
    assert result["code"] == "SOURCE_PATH_OUTSIDE_SCOPE" and result["sourcePathPrefix"] == "src"
    assert not any(name == "evidence" for name, _ in client.calls)


def test_scoped_source_keeps_repository_relative_path_and_hash(tmp_path):
    run, client, _ = _scoped_root_run(tmp_path)
    result = json.loads(_tools(run)["cite_repository_source"].invoke(
        {"path": "/src/retention.py", "start_line": 3, "end_line": 3}))
    assert result["ok"] is True and result["path"] == "src/retention.py"
    evidence = next(body for name, body in client.calls if name == "evidence")
    assert evidence["path"] == "src/retention.py"
    assert evidence["excerptSha256"] == "sha256:" + hashlib.sha256(b"keep_days = 7").hexdigest()


def test_scoped_root_context_hides_sibling_names_but_preserves_exclusion_count(tmp_path):
    run, _, _ = _scoped_root_run(tmp_path)
    result = json.loads(_tools(run)["get_assessment_context"].invoke({}))
    assert result["sourcePathPrefix"] == result["repositoryView"]["sourcePathPrefix"] == "src"
    assert result["repositoryView"]["sourceScopeExcludedEntryCount"] == 1
    assert "sourceScopeExcludedEntries" not in result["repositoryView"]
    assert "other/secret.py" not in json.dumps(result)


@pytest.mark.parametrize("mismatch", ["missing_marker", "legacy_marker", "wrong_coverage"])
def test_scoped_source_requires_matching_runtime_marker_and_coverage(tmp_path, mismatch):
    run, client, marker = _scoped_root_run(tmp_path)
    path = tmp_path / "repo/.lcsp/repository.json"
    if mismatch == "missing_marker":
        path.unlink()
    else:
        if mismatch == "legacy_marker":
            marker.pop("sourcePathPrefix")
        else:
            marker["sourceCoverage"]["sourcePathPrefix"] = "other"
        path.write_text(json.dumps(marker))
    with pytest.raises(RuntimeError, match="repository"):
        _tools(run)["cite_repository_source"].invoke({"path": "src/retention.py", "start_line": 1, "end_line": 1})
    assert not any(name == "evidence" for name, _ in client.calls)


def test_root_cannot_change_its_source_scope_on_context_refresh(tmp_path):
    run, client, _ = _scoped_root_run(tmp_path)
    with pytest.raises(RuntimeError, match="source scope changed"):
        run.adopt_context({**client.context(), "sourcePathPrefix": None})


def test_scoped_search_trace_and_graph_emit_only_authorized_scope(tmp_path):
    run, client, _ = _scoped_root_run(tmp_path)
    for entry in [
        {"tool": "grep", "args": {"path": "/src", "pattern": "keep_days"}, "resultCount": 1},
        {"tool": "read_file", "args": {"file_path": "/src/retention.py"}, "resultCount": 4},
        {"tool": "search_code_graph", "args": {"name_pattern": "retain"}, "resultCount": 0},
    ]:
        run.trace.record(entry)
    result = json.loads(_tools(run)["record_search_coverage"].invoke({"inspected_entry_points": ["src/retention.py"]}))
    assert result["ok"] is True
    evidence = next(body for name, body in client.calls if name == "evidence")
    assert evidence["scopes"] == [
        {"kind": "SOURCE_DIRECTORY", "path": "src"}, {"kind": "SOURCE_FILE", "path": "src/retention.py"},
        {"kind": "GRAPH_INDEX", "path": "src"},
    ]


@pytest.mark.parametrize("tool,args", [
    ("grep", {"path": ".", "pattern": "secret"}),
    # Native Graphify text searches use the same directory scope as grep.
    ("search_code_text", {"path": "other", "pattern": "secret"}),
    ("glob", {"path": "/", "pattern": "*.py"}),
    ("read_file", {"file_path": "other/secret.py"}),
    ("ls", {"path": "src-other"}),
])
def test_out_of_scope_search_trace_cannot_become_coverage(tmp_path, tool, args):
    run, client, _ = _scoped_root_run(tmp_path)
    run.trace.record({"tool": tool, "args": args, "resultCount": 1})
    result = json.loads(_tools(run)["record_search_coverage"].invoke({}))
    assert result["code"] == "SOURCE_PATH_OUTSIDE_SCOPE"
    assert "explicit path" in result["hint"]
    assert not any(name == "evidence" for name, _ in client.calls)


@pytest.mark.parametrize("saved_scope", [None, "other"])
def test_scoped_resume_rejects_legacy_or_foreign_checkpoint_before_graph_invocation(tmp_path, monkeypatch, saved_scope):
    from types import SimpleNamespace
    import assessment_root.runner as runner

    run, client, _ = _scoped_root_run(tmp_path)
    original_claim = client.claim
    client.claim = lambda assessment_id: {**original_claim(assessment_id), "resumeCheckpointId": "old-checkpoint"}
    saved = SimpleNamespace(config={"configurable": {"checkpoint_id": "old-checkpoint"}},
                            metadata={} if saved_scope is None else {"source_path_prefix": saved_scope})
    graph = SimpleNamespace(get_state=lambda *_: saved, invoke=lambda *_args, **_kwargs: pytest.fail("stale scope must not invoke the graph"))
    monkeypatch.setattr(runner, "create_assessment_root_agent", lambda **_: graph)
    result = runner.run_assessment_root(client, ASSESSMENT, backend_factory=lambda *_: (run.backend, None), checkpointer=object())
    assert result["state"] == "FAILED" and result["errorType"] == "NativeCheckpointAuthorizationError"
    assert result["checkpointId"] is None
    assert client.calls[-1] == ("finish", "FAILED")


def test_scoped_native_checkpoints_retain_source_prefix(tmp_path):
    run, client, _ = _scoped_root_run(tmp_path)
    saver = InMemorySaver()
    model = RootScriptedModel(responses=complete_root_messages())
    result = run_assessment_root(client, ASSESSMENT, backend_factory=lambda *_: (run.backend, None),
                                 checkpointer=saver, model=model, governance=())
    assert result["state"] == "SUCCEEDED"
    saved = saver.get_tuple({"configurable": {"thread_id": THREAD}})
    assert saved.metadata["source_path_prefix"] == "src"

def test_mixed_native_delegation_turn_cannot_submit_or_finalize_before_reconciliation(tmp_path):
    client = FakeClient()
    # A malicious/premature sibling call must not run before the child result exists.
    premature = AIMessage(content="", tool_calls=[
        {"name": "task", "args": {"description": "Find retention paths", "subagent_type": RESEARCHER_NAME}, "id": "mixed-task"},
        {"name": "request_finalization", "args": {}, "id": "mixed-finalize"},
    ])
    model = RootScriptedModel(responses=[
        premature,
        _call("task", {"description": "Find retention paths", "subagent_type": RESEARCHER_NAME}, "isolated-task"),
        AIMessage(content="UNRESOLVED: no supporting source span"),
        *complete_root_messages(),
    ])
    agent = create_assessment_root_agent(run=_run(tmp_path, client), model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]},
                          config={"configurable": {"thread_id": THREAD}})
    rejected = [m for m in result["messages"] if isinstance(m, ToolMessage)
                and m.tool_call_id in {"mixed-task", "mixed-finalize"}]
    assert len(rejected) == 2
    assert all(json.loads(m.content)["reason"] == "INVALID_RESEARCH_BATCH" for m in rejected)
    report = next(m for m in result["messages"] if isinstance(m, ToolMessage)
                  and m.tool_call_id == "isolated-task")
    assert report.artifact["lcsp_research_audit_request_id"] == EXECUTION
    assert sum(kind == "finalization" for kind, _ in client.calls) == 1
    assert not any(kind in {"evidence", "fact", "decision"} for kind, _ in client.calls)


@pytest.mark.parametrize("task_count", [4, 9])
def test_root_may_start_as_many_researchers_in_one_turn_as_it_judges_useful(tmp_path, task_count):
    from assessment_root.agent import AssessmentCompletionMiddleware

    middleware = AssessmentCompletionMiddleware(_run(tmp_path, FakeClient()))
    response = AIMessage(content="", tool_calls=[
        {"name": "task", "args": {"description": str(index), "subagent_type": RESEARCHER_NAME}, "id": f"task-{index}"}
        for index in range(task_count)
    ])
    assert middleware.after_model({"messages": [response]}, None) is None


def test_four_native_researchers_overlap_and_keep_distinct_lineage(tmp_path):
    from threading import Barrier
    from langchain_core.outputs import ChatGeneration, ChatResult
    from middleware.usage_metering import _active_agent_role

    ready = Barrier(4, timeout=5)

    class ParallelResearchModel(RootScriptedModel):
        def _generate(self, messages, **kwargs):
            if _active_agent_role.get() == RESEARCHER_NAME:
                # A serial delegate or lost role context cannot satisfy this barrier.
                ready.wait()
                return ChatResult(generations=[ChatGeneration(message=AIMessage(content="Unverified lead"))])
            return super()._generate(messages, **kwargs)

    batch = AIMessage(content="", tool_calls=[
        {"name": "task", "args": {"description": f"Inspect path {index}", "subagent_type": RESEARCHER_NAME}, "id": f"task-{index}"}
        for index in range(4)
    ])
    client = FakeClient()
    result = run_assessment_root(
        client, ASSESSMENT,
        backend_factory=lambda *_: (FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True), None),
        model=ParallelResearchModel(responses=[batch, *complete_root_messages()]),
        governance=(),
    )
    assert result["state"] == "SUCCEEDED"
    activity = [body for kind, body in client.calls if kind == "activity"]
    started = [event for event in activity if event["labelKey"] == "assessment.activity.taskStarted"]
    finished = [event for event in activity if event["labelKey"] == "assessment.activity.taskFinished"]
    assert len(started) == len(finished) == 4
    assert len({event["executionId"] for event in started}) == 4
    assert {event["executionId"] for event in started} == {event["executionId"] for event in finished}
    assert all(event["parentExecutionId"] == EXECUTION for event in activity)


def test_benchmark_no_delegation_removes_native_task_without_removing_root_tools(tmp_path):
    client = FakeClient()
    model = RootScriptedModel(responses=complete_root_messages())
    agent = create_assessment_root_agent(run=_run(tmp_path, client), model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[],
                                         delegation_enabled=False)
    agent.invoke({"messages": [{"role": "user", "content": "Investigate directly"}]},
                 config={"configurable": {"thread_id": THREAD}})
    assert set(ROOT_TOOL_NAMES) <= set(model.bound_tool_names[0])
    assert "task" not in model.bound_tool_names[0]
    assert "task" not in agent.get_graph().nodes["tools"].data.tools_by_name


@pytest.mark.production_instruction_bundle
def test_delegated_report_contract_is_loaded_from_registered_assets():
    from runtime_instruction_bundle import production_runtime_bundle

    bundle = production_runtime_bundle(fresh=True)
    root = bundle.instruction("assessment-root.system")
    child = bundle.instruction("repository-researcher.system")
    for label in ("QUESTION", "FINDINGS", "COUNTEREVIDENCE", "COVERAGE", "UNRESOLVED"):
        assert label in root and label in child
    assert "independently checks the reported supporting and contrary spans against the pinned source" in root
    assert "uses authenticated runtime traces from parent and children" in root
    assert "records accepted evidence with the applicable citation tool" in root
    assert "do not silently pick one" in child
    assert "candidate leads only" in child

@pytest.mark.parametrize("scenario_id", ["distributed-support", "unsupported-child", "conflicting-child"])
def test_native_task_reconciliation_technical_fixture(tmp_path, scenario_id):
    """Exercise native reads and governed evidence minting, not model accuracy."""
    fixture_path = Path(__file__).parent / "fixtures" / "assessment_researcher_isolation" / "reconciliation.json"
    fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
    scenario = next(row for row in fixture["cases"] if row["id"] == scenario_id)
    root = tmp_path / "repo"
    for path, content in scenario["files"].items():
        target = root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    client = FakeClient()
    run = RootRun(client=client, assessment_id=ASSESSMENT, thread_id=THREAD,
                  execution_id=EXECUTION, backend=FilesystemBackend(root_dir=root, virtual_mode=True))
    run.adopt_context(client.context())
    spans = scenario.get("expectedSpans", [])
    responses = [_call("task", {"description": "Inspect bounded technical behavior in /src",
                                "subagent_type": RESEARCHER_NAME}, "task-fixture")]
    # The real native child performs the reads, but its report remains model-authored.
    for i, path in enumerate(scenario["files"]):
        responses.append(_call("read_file", {"file_path": "/" + path}, f"child-read-{i}"))
    responses.append(AIMessage(content=scenario.get("childReport", json.dumps({
        "QUESTION": "Bounded technical behavior", "FINDINGS": spans[:1],
        "COUNTEREVIDENCE": spans[1:] if scenario_id == "conflicting-child" else [],
        "COVERAGE": list(scenario["files"]), "UNRESOLVED": ["actual operation"],
    }))))
    # Re-read and cite only actual spans in the Root; probe an invalid child locator through the
    # governed tool to prove a fabricated path cannot create accepted evidence.
    for i, span in enumerate(spans):
        responses.extend([
            _call("read_file", {"file_path": "/" + span["path"]}, f"root-read-{i}"),
            _call("cite_repository_source", {"path": span["path"], "start_line": span["startLine"],
                                             "end_line": span["endLine"]}, f"root-cite-{i}"),
        ])
    if scenario_id == "unsupported-child":
        responses.append(_call("cite_repository_source", {"path": "src/missing.py", "start_line": 1,
                                                          "end_line": 3}, "invalid-child-cite"))
    # The fake API permits finalization to end the scripted graph; this is not a legal verdict test.
    model = RootScriptedModel(responses=[*responses, *complete_root_messages()])
    agent = create_assessment_root_agent(run=run, model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Inspect technical fixture"}]},
                          config={"configurable": {"thread_id": THREAD}})
    evidence = [body for kind, body in client.calls if kind == "evidence"]
    assert {(b["path"], b["startLine"], b["endLine"]) for b in evidence} == {
        (span["path"], span["startLine"], span["endLine"]) for span in spans
    }
    for body in evidence:
        lines = scenario["files"][body["path"]].splitlines()
        excerpt = "\n".join(lines[body["startLine"] - 1:body["endLine"]])
        assert body["excerptSha256"] == "sha256:" + hashlib.sha256(excerpt.encode()).hexdigest()
    assert not any(kind in {"fact", "decision"} for kind, _ in client.calls)
    if scenario_id == "unsupported-child":
        rejected = next(m for m in result["messages"] if isinstance(m, ToolMessage)
                        and m.tool_call_id == "invalid-child-cite")
        assert json.loads(rejected.content)["code"] == "FILE_NOT_FOUND"
    assert not (set(model.bound_tool_names[1]) & set(ROOT_TOOL_NAMES))


@pytest.mark.parametrize(
    ("blocked_tool", "blocked_args"),
    [
        ("request_finalization", {}),
        ("accept_case_fact", {"kind": "USE_CASE", "statement": "Unverified", "evidence_ids": ["ev-1"]}),
        (
            "submit_rule_decision",
            {
                "assessment_rule_id": "ER-1",
                "applicability": "NOT_APPLICABLE",
                "rationale": "Unverified",
                "legal_context_ids": ["LR-1"],
                "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "66666666-6666-4666-8666-666666666666"}],
                "criteria": [],
            },
        ),
    ],
)
def test_mixed_native_delegation_turn_rejects_sibling_decision_fact_or_finalize(
    tmp_path, blocked_tool: str, blocked_args: dict[str, Any]
) -> None:
    """Verify mixed task + decision/fact/finalization turns are rejected atomically before execution."""
    client = FakeClient()
    premature = AIMessage(
        content="",
        tool_calls=[
            {"name": "task", "args": {"description": "Inspect retention", "subagent_type": RESEARCHER_NAME}, "id": "mix-task"},
            {"name": blocked_tool, "args": blocked_args, "id": "mix-sibling"},
        ],
    )
    model = RootScriptedModel(
        responses=[
            premature,
            _call("task", {"description": "Inspect retention", "subagent_type": RESEARCHER_NAME}, "solo-task"),
            AIMessage(content="UNRESOLVED: no supporting source span"),
            *complete_root_messages(),
        ]
    )
    agent = create_assessment_root_agent(
        run=_run(tmp_path, client), model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[]
    )
    result = agent.invoke({"messages": [{"role": "user", "content": "Investigate"}]}, config={"configurable": {"thread_id": THREAD}})
    rejected = [m for m in result["messages"] if isinstance(m, ToolMessage) and m.tool_call_id in {"mix-task", "mix-sibling"}]
    assert len(rejected) == 2
    assert all(json.loads(m.content)["reason"] == "INVALID_RESEARCH_BATCH" for m in rejected)
    assert not any(kind in {"evidence", "fact", "decision"} for kind, _ in client.calls)
    assert sum(kind == "finalization" for kind, _ in client.calls) == 1


def test_delegated_coverage_authority_distinguishes_child_reads_from_root_material_evidence(tmp_path) -> None:
    """Distinguish authenticated delegated SearchTrace coverage from Root-confirmed material evidence."""
    repo_root = tmp_path / "repo"
    (repo_root / "src").mkdir(parents=True)
    (repo_root / "src" / "config.py").write_text("KEEP_DAYS = 7\n", encoding="utf-8")
    (repo_root / "src" / "uninspected.py").write_text("SECRET = 1\n", encoding="utf-8")
    client = FakeClient()
    backend = FilesystemBackend(root_dir=repo_root, virtual_mode=True)
    # Child reads src/config.py (authenticated delegated execution), claims src/uninspected.py in text only,
    # then Root records coverage (proving child read != Root material evidence) before Root re-reads and cites.
    child_report = json.dumps({
        "QUESTION": "Inspect retention configuration under /src",
        "FINDINGS": [{"claim": "KEEP_DAYS is 7", "span": "src/config.py:1-1", "call_chain": "config.KEEP_DAYS"}],
        "COUNTEREVIDENCE": [],
        "COVERAGE": ["src/config.py", "src/uninspected.py"],
        "UNRESOLVED": ["actual production retention schedule"],
    })
    model = RootScriptedModel(
        responses=[
            _call("task", {"description": "Inspect /src/config.py", "subagent_type": RESEARCHER_NAME}, "t-cov"),
            _call("read_file", {"file_path": "/src/config.py"}, "child-read-1"),
            AIMessage(content=child_report),
            _call("record_search_coverage", {"inspected_entry_points": ["src/config.py", "src/uninspected.py"]}, "cov-1"),
            _call("read_file", {"file_path": "/src/config.py"}, "root-read-1"),
            _call("cite_repository_source", {"path": "src/config.py", "start_line": 1, "end_line": 1}, "root-cite-1"),
            *complete_root_messages(),
        ]
    )
    result = run_assessment_root(
        client, ASSESSMENT, backend_factory=lambda *_: (backend, None),
        checkpointer=InMemorySaver(), model=model, governance=(),
    )
    assert result["state"] == "SUCCEEDED"
    # TaskLineage emitted SUBAGENT TASK start/finish around the delegated task.
    task_activities = [b for kind, b in client.calls if kind == "activity" and b.get("actorType") == "SUBAGENT"]
    assert len(task_activities) == 2
    # SearchTrace captured the child's actual read_file on src/config.py, but NOT uninspected.py from report text.
    evidence_calls = [b for kind, b in client.calls if kind == "evidence"]
    coverage_ev = next(b for b in evidence_calls if b["type"] == "SEARCH_COVERAGE")
    assert coverage_ev["inspectedEntryPoints"] == ["src/config.py"]
    assert {s["path"] for s in coverage_ev["scopes"]} == {"src/config.py"}
    # Only Root's cite_repository_source minted REPOSITORY_SOURCE evidence (after cov-1); child-only read minted none.
    repo_ev = [b for b in evidence_calls if b["type"] == "REPOSITORY_SOURCE"]
    assert len(repo_ev) == 1 and repo_ev[0]["path"] == "src/config.py"
    call_kinds = [kind for kind, _ in client.calls]
    cov_idx = next(i for i, (k, b) in enumerate(client.calls) if k == "evidence" and b["type"] == "SEARCH_COVERAGE")
    cite_idx = next(i for i, (k, b) in enumerate(client.calls) if k == "evidence" and b["type"] == "REPOSITORY_SOURCE")
    assert cov_idx < cite_idx, f"Expected coverage before Root cite, got {call_kinds}"


def test_delegated_reconciliation_contradiction_order_and_blocked_completion_gate(tmp_path) -> None:
    """Verify Root inspects child output, re-reads in order, links both distinct evidence IDs, and is blocked by completion gate."""
    class GatedFakeClient(FakeClient):
        def __init__(self) -> None:
            super().__init__()
            self._ev_seq = 0

        def post_evidence(self, body: dict[str, Any]) -> dict[str, Any]:
            self.calls.append(("evidence", body))
            self._ev_seq += 1
            return {
                "evidenceId": f"66666666-6666-4666-8666-{self._ev_seq:012d}",
                "state": "ACCEPTED",
                "replayed": False,
            }

        def request_finalization(self):
            self.calls.append(("finalization", None))
            return {"lifecycleState": "ACTIVE", "blockers": ["UNRESOLVED_SELECTED_RULE"]}

    repo_root = tmp_path / "repo"
    (repo_root / "src").mkdir(parents=True)
    (repo_root / "src" / "config.py").write_text("ENABLED = True\n", encoding="utf-8")
    (repo_root / "src" / "main.py").write_text(
        "from config import ENABLED\ndef run():\n    return None\n    if ENABLED:\n        audit()\n",
        encoding="utf-8",
    )
    client = GatedFakeClient()
    run = RootRun(
        client=client, assessment_id=ASSESSMENT, thread_id=THREAD, execution_id=EXECUTION,
        backend=FilesystemBackend(root_dir=repo_root, virtual_mode=True),
    )
    run.adopt_context(client.context())
    child_report = json.dumps({
        "QUESTION": "Does run() enforce audit() when ENABLED=True?",
        "FINDINGS": [{"claim": "ENABLED=True enables audit", "span": "src/config.py:1-1", "call_chain": "config.ENABLED -> main.run"}],
        "COUNTEREVIDENCE": [{"affected_claim": "ENABLED=True enables audit", "span": "src/main.py:1-5", "explanation": "Early return None makes audit() unreachable"}],
        "COVERAGE": ["src/config.py", "src/main.py"],
        "UNRESOLVED": ["production deployment"],
    })
    ev_id_config = "66666666-6666-4666-8666-000000000001"
    ev_id_main = "66666666-6666-4666-8666-000000000002"
    model = RootScriptedModel(
        responses=[
            _call("task", {"description": "Check audit enforcement in /src", "subagent_type": RESEARCHER_NAME}, "t-contra"),
            _call("read_file", {"file_path": "/src/config.py"}, "c-read-1"),
            _call("read_file", {"file_path": "/src/main.py"}, "c-read-2"),
            AIMessage(content=child_report),
            _call("read_file", {"file_path": "/src/config.py"}, "r-read-1"),
            _call("read_file", {"file_path": "/src/main.py"}, "r-read-2"),
            _call("cite_repository_source", {"path": "src/config.py", "start_line": 1, "end_line": 1}, "r-cite-1"),
            _call("cite_repository_source", {"path": "src/main.py", "start_line": 1, "end_line": 5}, "r-cite-2"),
            _call("accept_case_fact", {
                "kind": "USE_CASE",
                "statement": "ENABLED=True is configured, but run() returns None before audit() so audit is unreachable.",
                "evidence_ids": [ev_id_config, ev_id_main],
            }, "r-fact-1"),
            _call("request_finalization", {}, "r-fin-blocked"),
            # Use open_human_request with valid schema after finalization blocker so the graph pauses at HITL.
            _call("open_human_request", {
                "assessment_rule_id": "ER-1",
                "question": "Which team should use the results of this feature?",
                "unresolved_fact": "Intended audience of the feature output",
                "decision_impact": ["Determines operative scope"],
                "resolution_attempts": ["Checked config.py and main.py"],
                "criterion_ids": ["C-1"],
            }, "r-hitl-1"),
        ]
    )
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Inspect audit"}]}, config={"configurable": {"thread_id": THREAD}})
    msgs = result["messages"]
    tool_msgs = [m for m in msgs if isinstance(m, ToolMessage)]
    task_msg = next(m for m in tool_msgs if m.tool_call_id == "t-contra")
    assert "Early return None makes audit() unreachable" in task_msg.content
    r_read_1 = next(m for m in tool_msgs if m.tool_call_id == "r-read-1")
    r_read_2 = next(m for m in tool_msgs if m.tool_call_id == "r-read-2")
    assert "ENABLED = True" in r_read_1.content
    assert "return None" in r_read_2.content
    # Root reads occurred strictly after task output and before both citations and the reconciled fact.
    idx_by_id = {m.tool_call_id: i for i, m in enumerate(tool_msgs)}
    assert idx_by_id["t-contra"] < idx_by_id["r-read-1"] < idx_by_id["r-read-2"] < idx_by_id["r-cite-1"] < idx_by_id["r-cite-2"] < idx_by_id["r-fact-1"]
    # Outgoing fact links both distinct supporting and contrary accepted evidence IDs.
    fact_body = next(b for kind, b in client.calls if kind == "fact")
    assert fact_body["evidenceIds"] == [ev_id_config, ev_id_main]
    assert "returns None before audit()" in fact_body["statement"]
    # Completion gate blocked finalization; no unsupported decision or final report was emitted.
    fin_msg = json.loads(next(m for m in tool_msgs if m.tool_call_id == "r-fin-blocked").content)
    assert fin_msg["blockers"] == ["UNRESOLVED_SELECTED_RULE"]
    assert not any(kind in {"decision", "final_report"} for kind, _ in client.calls)
    assert "__interrupt__" in result


def test_negative_control_unresolved_material_dependency_triggers_hitl_and_blocks_completion(tmp_path) -> None:
    """Negative control: fabricated child span + unresolved material fact must pause for HITL, never finalize."""
    client = FakeClient()
    backend = FilesystemBackend(root_dir=_repo(tmp_path), virtual_mode=True)
    child_report = json.dumps({
        "QUESTION": "Verify encryption and retention enforcement",
        "FINDINGS": [
            {"claim": "Retention is 7 days", "span": "src/retention.py:1-4", "call_chain": "retention.keep_days"},
            {"claim": "Encryption enabled", "span": "src/missing.py:1-3", "call_chain": "missing.encrypt"},
        ],
        "COUNTEREVIDENCE": [],
        "COVERAGE": ["src/retention.py"],
        "UNRESOLVED": ["Whether production operator deletes records after 7 days"],
    })
    model = RootScriptedModel(
        responses=[
            _call("task", {"description": "Check retention and encryption", "subagent_type": RESEARCHER_NAME}, "t-neg"),
            _call("read_file", {"file_path": "/src/retention.py"}, "c-read"),
            AIMessage(content=child_report),
            _call("read_file", {"file_path": "/src/retention.py"}, "r-read"),
            _call("cite_repository_source", {"path": "src/retention.py", "start_line": 3, "end_line": 3}, "r-cite"),
            _call("cite_repository_source", {"path": "src/missing.py", "start_line": 1, "end_line": 3}, "r-bad-cite"),
            _call("open_human_request", {
                "assessment_rule_id": "ER-1",
                "question": "Does the production operator delete records after 7 days?",
                "unresolved_fact": "Production operator record deletion practice",
                "decision_impact": ["Determines retention criterion compliance"],
                "resolution_attempts": ["Checked src/retention.py and rejected fabricated src/missing.py"],
                "criterion_ids": ["C-1"],
            }, "r-hitl"),
        ]
    )
    result = run_assessment_root(
        client, ASSESSMENT, backend_factory=lambda *_: (backend, None),
        checkpointer=InMemorySaver(), model=model, governance=(),
    )
    assert result["state"] == "INTERRUPTED"
    assert not any(kind in {"fact", "decision", "final_report"} for kind, _ in client.calls)
    assert any(kind == "human" for kind, _ in client.calls)
    assert any(kind == "evidence" and b.get("path") == "src/retention.py" for kind, b in client.calls)


def test_researcher_read_only_permissions_and_shared_memory_boundary(tmp_path) -> None:
    """Verify repository-researcher has no governed/shared-memory tools and child repository writes are denied."""
    client = FakeClient()
    run = _run(tmp_path, client)
    # Exercise an actual write_file attempt inside the repository-researcher child subgraph.
    model = RootScriptedModel(
        responses=[
            _call("task", {"description": "Inspect retention.py", "subagent_type": RESEARCHER_NAME}, "t-perm"),
            _call("write_file", {"file_path": "/src/retention.py", "content": "hacked = True\n"}, "c-write-deny"),
            AIMessage(content="QUESTION: retention\nFINDINGS: none\nCOUNTEREVIDENCE: none\nCOVERAGE: none\nUNRESOLVED: write denied"),
            *complete_root_messages(),
        ]
    )
    agent = create_assessment_root_agent(run=run, model=model, governance=(), checkpointer=InMemorySaver(), graph_tools=[])
    result = agent.invoke({"messages": [{"role": "user", "content": "Check permissions"}]}, config={"configurable": {"thread_id": THREAD}})
    child_tools = set(model.bound_tool_names[1])
    assert not (child_tools & set(ROOT_TOOL_NAMES))
    assert "retrieve_shared_heuristics" not in child_tools
    deny_rule = root_permissions()[-1]
    assert (deny_rule.operations, deny_rule.paths, deny_rule.mode) == (["write"], ["/.lcsp/**", "/**"], "deny")
    # Child's write_file attempt was denied and the repository file remained untouched.
    assert (tmp_path / "repo" / "src" / "retention.py").read_text(encoding="utf-8").startswith("a = 1")


def test_final_report_transports_agent_risk_reasoning_without_user_rating(tmp_path):
    client = FakeClient()
    client.lifecycle_state = "FINALIZING"
    run = _run(tmp_path, client)
    run.adopt_context(client.context())
    tools = _tools(run)
    dimension = {"level": "HIGH", "rationale": "Synthetic pinned evidence.",
                 "fact_ids": [], "evidence_ids": ["66666666-6666-4666-8666-666666666666"]}
    result = json.loads(tools["submit_final_report"].invoke({
        "summary": "Report with a risk proposal.",
        "findings": [{"assessment_rule_id": "ER-1", "summary": "Finding",
                      "risk_basis": {"impact": dimension, "exposure": dimension}}],
    }))
    assert result["ok"] is True
    body = next(body for name, body in client.calls if name == "final_report")
    basis = body["findings"][0]["riskBasis"]
    assert basis["impact"]["level"] == "HIGH"
    assert basis["impact"]["evidenceIds"] == dimension["evidence_ids"]
    assert "riskLevel" not in basis
    assert "riskLevel" not in body["findings"][0]
    assert not any(name in {"human", "human_batch"} for name, _ in client.calls)


def test_final_report_transports_unresolved_risk_without_forcing_human_approval(tmp_path):
    client = FakeClient()
    client.lifecycle_state = "FINALIZING"
    run = _run(tmp_path, client)
    run.adopt_context(client.context())
    result = json.loads(_tools(run)["submit_final_report"].invoke({
        "summary": "Report with insufficient risk evidence.",
        "findings": [{"assessment_rule_id": "ER-1", "summary": "Finding",
                      "risk_basis": None}],
    }))
    assert result["ok"] is True
    body = next(body for name, body in client.calls if name == "final_report")
    assert body["findings"][0]["riskBasis"] is None
    assert not any(name in {"human", "human_batch"} for name, _ in client.calls)


def test_risk_phase_submission_transports_statutory_predicates_without_rating_or_approval():
    from assessment_root.tools import RiskPhaseSubmissionArgs, _risk_wire

    predicate = {"finding": "UNKNOWN", "rationale": "Insufficient evidence."}
    submission = RiskPhaseSubmissionArgs.model_validate({
        "token": "sha256:" + "a" * 64,
        "findings": [{"assessment_rule_id": "ER-1", "risk_basis": None}],
        "statutory": {"is_ai_system": predicate, "catalogue_rows": [],
                      "medium_risk_condition": predicate, "medium_risk_exclusion": predicate},
    })
    wire = _risk_wire(submission)
    assert wire["findings"] == [{"assessmentRuleId": "ER-1", "riskBasis": None}]
    assert wire["statutory"]["isAiSystem"]["finding"] == "UNKNOWN"
    assert wire["statutory"]["mediumRiskExclusion"]["legalRefs"] == []
    assert "riskLevel" not in wire["statutory"]


@pytest.mark.parametrize("tampered", [False, True])
def test_api_shaped_single_repository_source_evidence_is_accepted(tmp_path, tampered) -> None:
    # The API stores a repositoryKey even for one repository (whose files are not key-prefixed)
    # and keeps the excerpt digest as contentSha256, outside the payload.
    evidence_id = "99999999-9999-4999-8999-999999999999"
    coverage_id = "55555555-5555-4555-8555-555555555555"

    class ApiShapedClient(FakeClient):
        def context(self) -> dict[str, Any]:
            out = super().context()
            out["evidence"] = [{
                "evidenceId": evidence_id,
                "type": "REPOSITORY_SOURCE",
                "state": "ACCEPTED",
                "repositoryCommit": COMMIT,
                "repositoryKey": "ai-resume-filtering",
                "contentSha256": "sha256:" + hashlib.sha256(b"keep_days = 7").hexdigest(),
                "payload": {"path": "src/retention.py", "startLine": 3, "endLine": 3},
            }, {
                "evidenceId": coverage_id, "type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": COMMIT,
                "payload": {"queries": [{"tool": "grep", "query": "keep_days", "resultCount": 1, "truncated": False}],
                            "inspectedEntryPoints": ["src/retention.py"], "knownGaps": []},
            }]
            return out

    run = _run(tmp_path, ApiShapedClient())
    # Changing the file after the receipt was minted must still block a write.
    if tampered:
        (tmp_path / "repo" / "src" / "retention.py").write_text("one\ntwo\nkeep_days = 0\n")
    tools = {tool.name: tool for tool in build_root_tools(run, require_authoritative_context=True)}
    reference = [{"type": "ASSESSMENT_EVIDENCE", "id": evidence_id}, {"type": "ASSESSMENT_EVIDENCE", "id": coverage_id}]
    out = json.loads(tools["submit_rule_decision"].invoke({
        "assessment_rule_id": "ER-1", "applicability": "APPLICABLE", "rationale": "keep_days = 7 is configured.",
        "legal_context_ids": ["LR-1"], "references": reference, "compliance": "COMPLIANT",
        "criteria": [{"criterion_id": "C-1", "outcome": "MET", "rationale": "keep_days = 7 is configured.",
                      "references": reference}],
    }))
    if tampered:
        assert out["code"] == "STALE_OR_INVALID_EVIDENCE"
        assert not any(kind == "decision" for kind, _ in run.client.calls)
        return
    assert "STALE_OR_INVALID_EVIDENCE" not in json.dumps(out)
    assert "EVIDENCE_EXCERPT_HASH_MISMATCH" not in json.dumps(out)
    assert out["ok"] is True, out


def test_root_has_no_independent_model_review_option():
    # Keep the actual package and constructor free of a second verdict authority.
    from importlib.util import find_spec
    from inspect import signature

    assert find_spec("assessment_root." + "semantic_" + "verifier") is None
    assert "semantic_" + "verification" not in signature(create_assessment_root_agent).parameters


@pytest.mark.parametrize("source_state", ["ACCEPTED", None])
@pytest.mark.parametrize("has_gap", [False, True])
def test_metered_root_batches_decisions_and_keeps_strict_evidence(tmp_path, monkeypatch, source_state, has_gap):
    from langchain.agents.middleware import AgentMiddleware

    from middleware import usage_metering

    class TestMeteringMiddleware(AgentMiddleware):
        """Model-free marker for the production metering branch of graph construction."""

    monkeypatch.setattr(usage_metering, "UsageMeteringMiddleware", TestMeteringMiddleware)
    evidence_id = "99999999-9999-4999-8999-999999999999"
    coverage_id = "55555555-5555-4555-8555-555555555555"

    class MultiRuleClient(FakeClient):
        def rule_set(self):
            result = super().rule_set()
            result["assessmentRules"].append({**result["assessmentRules"][0], "assessmentRuleId": "ER-2"})
            return result

        def context(self):
            result = super().context()
            result["coverage"].append({**result["coverage"][0], "assessmentRuleId": "ER-2"})
            result["evidence"] = [
                {"evidenceId": evidence_id, "type": "REPOSITORY_SOURCE", "state": source_state,
                 "repositoryCommit": COMMIT, "contentSha256": "sha256:" + hashlib.sha256(b"keep_days = 7").hexdigest(),
                 "payload": {"path": "src/retention.py", "startLine": 3, "endLine": 3}},
                {"evidenceId": coverage_id, "type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": COMMIT,
                 "payload": {"queries": [{"tool": "grep", "query": "keep_days", "truncated": False}],
                             "inspectedEntryPoints": ["src/retention.py"], "knownGaps": []}},
            ]
            return result

    # One Root model turn emits two distinct rule decisions against the same pinned evidence.
    refs = [{"type": "ASSESSMENT_EVIDENCE", "id": ref} for ref in (evidence_id, coverage_id)]
    body = {"applicability": "APPLICABLE", "rationale": "Retention is configured.", "compliance": "COMPLIANT",
            "legal_context_ids": ["LR-1"], "references": refs,
            "criteria": [{"criterion_id": "C-1", "outcome": "MET", "rationale": "keep_days = 7", "references": refs}]}
    if has_gap:
        body["compliance"] = "INSUFFICIENT_EVIDENCE"
        body["criteria"][0].update(
            outcome="NOT_DETERMINED",
            # Only a gap outside both repository and operator knowledge may be deferred here.
            gap={"kind": "NOT_OBSERVABLE", "source": "INDEPENDENT_THIRD_PARTY",
                 "missing_information": "Independent evaluator's unpublished test records",
                 "attempts": ["Read source and recorded search coverage"]},
        )
    calls = [{"name": "submit_rule_decision", "id": rule_id, "args": {"assessment_rule_id": rule_id, **body}}
             for rule_id in ("ER-1", "ER-2")]
    client = MultiRuleClient()
    model = RootScriptedModel(responses=[AIMessage(content="", tool_calls=calls), *complete_root_messages()])
    agent = create_assessment_root_agent(run=_run(tmp_path, client), model=model, graph_tools=[],
                                         governance=[TestMeteringMiddleware()], checkpointer=InMemorySaver())
    result = agent.invoke({"messages": [{"role": "user", "content": "Assess both selected rules"}]},
                          config={"configurable": {"thread_id": THREAD}})
    decisions = [data["decision"] for kind, data in client.calls if kind == "decision"]
    if source_state == "ACCEPTED":
        assert {row["assessmentRuleId"] for row in decisions} == {"ER-1", "ER-2"}
        assert all(row["repositoryCommit"] == COMMIT for row in decisions)
        assert all(row["compliance"] == ("INSUFFICIENT_EVIDENCE" if has_gap else "COMPLIANT") for row in decisions)
    else:
        assert not decisions
        responses = [json.loads(message.content) for message in result["messages"]
                     if isinstance(message, ToolMessage) and message.tool_call_id in {"ER-1", "ER-2"}]
        assert len(responses) == 2
        assert all(f"STALE_OR_INVALID_EVIDENCE:{evidence_id}" in row["issues"] for row in responses)


@pytest.mark.parametrize("mode", ["duplicate", "mixed"])
def test_multiple_rule_submissions_reject_a_duplicate_rule_or_sibling_finalization(tmp_path, mode):
    from assessment_root.agent import AssessmentCompletionMiddleware

    client = FakeClient()
    middleware = AssessmentCompletionMiddleware(_run(tmp_path, client))
    # Each accepted multi-rule turn must contain independent rule decisions only.
    calls = [
        {"name": "submit_rule_decision", "args": {"assessment_rule_id": rule_id}, "id": f"submit-{index}"}
        for index, rule_id in enumerate(("ER-1", "ER-1" if mode == "duplicate" else "ER-2"))
    ]
    if mode == "mixed":
        calls.append({"name": "request_finalization", "args": {}, "id": "premature-finalization"})

    feedback = middleware.after_model({"messages": [AIMessage(content="", tool_calls=calls)]}, None)

    assert feedback["jump_to"] == "model"
    assert len(feedback["messages"]) == len(calls)
    assert all(json.loads(message.content)["code"] == "INVALID_RULE_DECISION_BATCH" for message in feedback["messages"])
    assert not any(kind in {"decision", "finalization"} for kind, _ in client.calls)


@pytest.mark.parametrize("tamper", [None, "originalSha256", "contentSha256", "extractor", "snapshotId", "locator"])
def test_document_evidence_reextracted_before_decision_write(tmp_path, monkeypatch, tamper) -> None:
    evidence_id = "99999999-9999-4999-8999-999999999999"
    coverage_id = "55555555-5555-4555-8555-555555555555"
    locator = {"kind": "PDF_PAGE", "page": 1}
    digest = "sha256:" + hashlib.sha256(b"Retention policy: seven days.").hexdigest()
    original = "sha256:" + hashlib.sha256(b"original document fixture").hexdigest()
    extractor = "pypdf/6.10.0/lcsp-document-evidence-v1"
    document = {
        "evidenceId": evidence_id, "type": "REPOSITORY_DOCUMENT", "state": "ACCEPTED",
        "repositoryCommit": COMMIT, "repositoryKey": "ai-resume-filtering",
        "contentSha256": digest,
        "payload": {"path": "docs/policy.pdf", "snapshotId": PINS["repositorySnapshotId"],
                    "locator": locator, "originalSha256": original, "extractor": extractor},
    }
    if tamper == "contentSha256":
        document[tamper] = "sha256:" + "f" * 64
    elif tamper == "locator":
        document["payload"][tamper] = {"kind": "PDF_PAGE", "page": 2}
    elif tamper:
        document["payload"][tamper] = "tampered"

    class DocumentClient(FakeClient):
        def context(self) -> dict[str, Any]:
            out = super().context()
            out["evidence"] = [document, {
                "evidenceId": coverage_id, "type": "SEARCH_COVERAGE", "state": "ACCEPTED",
                "repositoryCommit": COMMIT,
                "payload": {"queries": [{"tool": "grep", "query": "retention", "resultCount": 1, "truncated": False}],
                            "inspectedEntryPoints": ["docs/policy.pdf"], "knownGaps": []},
            }]
            return out

    reads = []

    def read_document(path, coordinate, pins):
        reads.append((path, coordinate, pins))
        return {"excerpt": "Retention policy: seven days.", "excerptSha256": digest,
                "originalSha256": original, "extractor": extractor, "locator": locator}

    run = _run(tmp_path, DocumentClient())
    monkeypatch.setattr(run.backend, "read_document_evidence", read_document, raising=False)
    tools = {tool.name: tool for tool in build_root_tools(run, require_authoritative_context=True)}
    references = [{"type": "ASSESSMENT_EVIDENCE", "id": eid} for eid in (evidence_id, coverage_id)]
    out = json.loads(tools["submit_rule_decision"].invoke({
        "assessment_rule_id": "ER-1", "applicability": "APPLICABLE", "rationale": "The retention policy states seven days.",
        "legal_context_ids": ["LR-1"], "references": references, "compliance": "COMPLIANT",
        "criteria": [{"criterion_id": "C-1", "outcome": "MET", "rationale": "The retention policy states seven days.",
                      "references": references}],
    }))
    if tamper:
        assert not out["ok"], out
        assert "EVIDENCE_EXCERPT_HASH_MISMATCH" in json.dumps(out) or "STALE_OR_INVALID_EVIDENCE" in json.dumps(out), out
    else:
        assert reads and reads[0][0] == "/docs/policy.pdf"
        assert out["ok"] is True, out


def test_question_control_is_required_for_the_model_and_optional_for_replayed_calls(tmp_path) -> None:
    from assessment_root.tools import OpenHumanRequestArgs

    tools = _tools(_run(tmp_path, FakeClient()))
    assert "control_type" in tools["open_human_request"].tool_call_schema.model_json_schema()["required"]
    replayed = OpenHumanRequestArgs.model_validate({
        "assessment_rule_id": "ER-1", "question": "Is it used in production?", "unresolved_fact": "production use",
        "decision_impact": ["applicability"], "resolution_attempts": ["searched the repository"],
    })
    assert replayed.control_type == "FREE_TEXT"


def test_cited_source_returns_its_excerpt_only_within_the_reply_bound(tmp_path) -> None:
    run = _run(tmp_path, FakeClient())
    tools = _tools(run)
    small = json.loads(tools["cite_repository_source"].invoke({"path": "src/retention.py", "start_line": 3, "end_line": 3}))
    assert small["excerpt"] == "keep_days = 7"
    (tmp_path / "repo" / "src" / "wide.py").write_text("x" * 5000 + "\n", encoding="utf-8")
    wide = json.loads(tools["cite_repository_source"].invoke({"path": "src/wide.py", "start_line": 1, "end_line": 1}))
    assert wide["ok"] is True and "excerpt" not in wide


@pytest.mark.parametrize(
    ("code", "meta", "expected"),
    [
        ("ASSESSMENT_DECISION_VALIDATION_FAILED", {"failures": "SUFFICIENCY_COUNTEREVIDENCE"}, "record_search_coverage"),
        ("ASSESSMENT_PROVENANCE_INTEGRITY_MISMATCH", {}, "Copy each one exactly"),
        ("ASSESSMENT_HUMAN_REQUEST_INVALID", {}, '"true" and "false"'),
    ],
)
def test_rejection_hint_names_the_repair(code, meta, expected):
    from assessment_root.tools import _failure

    assert expected in _failure(AssessmentApiError(422, code, meta))["hint"]


def test_root_and_researcher_use_registered_compact_summary_system(tmp_path, monkeypatch):
    from middleware import model_governance
    from runtime_instruction_bundle import production_runtime_bundle

    bundle = production_runtime_bundle()
    expected = json.loads(bundle.instruction("framework.injected-policy"))["assessment_summary_system"]
    original = model_governance.governed_summarization_middleware
    captured = {}

    def observe(model, **kwargs):
        captured[kwargs["role"]] = kwargs["system_prompt"]
        return original(model, **kwargs)

    monkeypatch.setattr(model_governance, "governed_summarization_middleware", observe)
    run = _run(tmp_path, FakeClient())
    create_assessment_root_agent(run=run, model=RootScriptedModel(responses=[]), governance=(), graph_tools=[])
    assert captured == {"assessment-root": expected, RESEARCHER_NAME: expected}
    assert len(expected.encode()) < len(bundle.instruction("assessment-root.system").encode()) // 10


def test_production_root_requires_completed_task_before_repository_verification(tmp_path):
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit-current"}
    middleware = AssessmentCompletionMiddleware(run, require_delegated_research=True)
    verify = _call("read_file", {"file_path": "/src/service.py"}, "verify-source")
    missing = middleware.after_model({"messages": [verify]}, None)
    assert json.loads(missing["messages"][0].content)["code"] == "REPOSITORY_RESEARCH_REQUIRED"

    # A report from another audit or a failed task cannot authorize Root verification.
    report = ToolMessage("Candidate: src/service.py:1-8", name="task", tool_call_id="research-1",
                         artifact={"lcsp_research_audit_request_id": "audit-other"})
    assert middleware.after_model({"messages": [report, verify]}, None) is not None
    report = report.model_copy(update={"artifact": {"lcsp_research_audit_request_id": "audit-current"}})
    assert middleware.after_model({"messages": [report, verify]}, None) is None

    broad = _call("grep", {"pattern": "service"}, "broad-search")
    rejected = middleware.after_model({"messages": [report, broad]}, None)
    assert json.loads(rejected["messages"][0].content)["code"] == "REPOSITORY_RESEARCH_REQUIRED"


def test_root_first_trace_and_material_gap_gate(tmp_path):
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit-current", "selectedRuleIds": ["ER-1"]}
    middleware = AssessmentCompletionMiddleware(run, root_trace_first=True)
    direct = _call("trace_call_paths_batch", {}, "trace")
    assert middleware.after_model({"messages": [direct]}, None) is None
    args = {"description": "Follow up ER-1: criterion=access; branch=api/handler.py; impact=can establish enforcement",
            "subagent_type": RESEARCHER_NAME}
    task = _call("task", args, "gap")
    trace = middleware._record_root_trace(
        ToolMessage("bounded trace", name="trace_call_paths_batch", tool_call_id="trace"),
    )
    assert middleware.after_model({"messages": [task]}, None)["jump_to"] == "model"
    assert middleware.after_model({"messages": [trace, task]}, None) is None
    other = _call("task", {**args, "description":
        "Follow up ER-1: criterion=audit; branch=api/log.py; impact=can establish logging"}, "other")
    parallel = AIMessage(content="", tool_calls=[*task.tool_calls, *other.tool_calls])
    assert middleware.after_model({"messages": [trace, parallel]}, None) is None
    punctuation = _call("task", {**args, "description":
        "Follow up ER-1: criterion = access; branch = api/handler.py; compare api/config.py; impact = can establish enforcement"},
        "punctuation")
    assert middleware.after_model({"messages": [trace, punctuation]}, None) is None
    run.rule_criterion_details["ER-1"] = {"access": {}, "audit": {}}
    explicit = _call("task", {**args, "description":
        "Follow up ER-1: criterion=access; branch=api/handler.py; impact=MET if the handler enforces access"}, "explicit")
    assert middleware.after_model({"messages": [trace, explicit]}, None) is None
    generic = _call("task", {**args, "description":
        "Follow up ER-1: criterion=access; branch=.; impact=MET if implemented"}, "generic")
    assert middleware.after_model({"messages": [trace, generic]}, None)["jump_to"] == "model"
    unknown = _call("task", {**args, "description":
        "Follow up ER-1: criterion=unknown; branch=api/handler.py; impact=MET if enforced"}, "unknown")
    assert middleware.after_model({"messages": [trace, unknown]}, None)["jump_to"] == "model"
    run.rule_criterion_details.clear()
    vague = _call("task", {**args, "description": "Follow up ER-1: scan the repo"}, "vague")
    assert middleware.after_model({"messages": [trace, vague]}, None)["jump_to"] == "model"
    result = ToolMessage("candidate report", name="task", tool_call_id="gap",
                         artifact={"lcsp_research_audit_request_id": "audit-current",
                                   "lcsp_research_brief": args["description"]})
    repeated = _call("task", args, "repeat")
    assert middleware.after_model({"messages": [trace, task, result, repeated]}, None)["jump_to"] == "model"
    from middleware.working_context_policy import preserve_critical_context_in_summary

    summary = preserve_critical_context_in_summary(
        "Current audit", [trace, task, result], required_pins={"auditRequestId": "audit-current"},
    )
    checkpoint = HumanMessage(content=summary, additional_kwargs={"lc_source": "summarization"})
    resumed = AssessmentCompletionMiddleware(run, root_trace_first=True)
    reworded_impact = _call("task", {**args, "description":
        "Follow up ER-1: criterion = access; branch = api/handler.py; impact = might change the verdict"}, "reworded")
    feedback = resumed.after_model({"messages": [checkpoint, reworded_impact]}, None)
    assert json.loads(feedback["messages"][0].content)["code"] == "DUPLICATE_RESEARCH_BRIEF"
    # A newly identified branch can still be investigated for the same criterion.
    new_branch = _call("task", {**args, "description":
        "Follow up ER-1: criterion=access; branch=api/override.py; impact=can establish enforcement"}, "new-branch")
    assert resumed.after_model({"messages": [checkpoint, new_branch]}, None) is None
    run.audit_request = {**run.audit_request, "requestId": "next-audit"}
    feedback = resumed.after_model({"messages": [checkpoint, repeated]}, None)
    assert json.loads(feedback["messages"][0].content)["code"] == "ROOT_TRACE_REQUIRED"



def test_first_research_for_two_rules_accepts_shared_brief_but_rejects_unbound_or_duplicate_tasks(tmp_path):
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit-current", "selectedRuleIds": ["rule-a", "rule-b"]}
    middleware = AssessmentCompletionMiddleware(run, require_delegated_research=True)
    first = {"name": "task", "args": {"description": "Inspect source area A", "subagent_type": RESEARCHER_NAME}, "id": "a"}
    second = {**first, "id": "b"}
    shared = _call("task", {
        "description": "Research rule-a,rule-b: inspect the shared decision entrypoint",
        "subagent_type": RESEARCHER_NAME,
    }, "shared")
    assert middleware.after_model({"messages": [shared]}, None) is None
    foreign = _call("task", {
        "description": "Research rule-a,rule-b,foreign: inspect the shared decision entrypoint",
        "subagent_type": RESEARCHER_NAME,
    }, "foreign")
    assert middleware.after_model({"messages": [foreign]}, None)["jump_to"] == "model"
    for calls in ([first], [first, second]):
        response = AIMessage(content="", tool_calls=calls)
        feedback = middleware.after_model({"messages": [response]}, None)
        assert feedback["jump_to"] == "model"
        assert all(json.loads(m.content)["code"] == "PARALLEL_RESEARCH_REQUIRED" for m in feedback["messages"])
    second = {**second, "args": {**second["args"], "description": "Inspect source area B"}}
    assert middleware.after_model({"messages": [AIMessage(content="", tool_calls=[first, second])]}, None) is None


def test_root_can_delegate_multiple_distinct_gaps_for_the_same_rule(tmp_path):
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit-current", "selectedRuleIds": ["src-pinned:rule-a", "rule-b"]}
    middleware = AssessmentCompletionMiddleware(run, require_delegated_research=True)
    task = _call("task", {"description": "Inspect the unresolved bypass", "subagent_type": RESEARCHER_NAME}, "next")
    reports = [
        ToolMessage("Candidate source", name="task", tool_call_id=f"report-{i}",
                    artifact={"lcsp_research_audit_request_id": "audit-current"}) for i in range(3)
    ]
    early = middleware.after_model({"messages": [*reports[:2], task]}, None)
    assert json.loads(early["messages"][0].content)["code"] == "RESEARCH_RECONCILIATION_REQUIRED"
    # A same-audit follow-up can close a specific gap without first submitting an incomplete decision.
    focused = _call("task", {
        "description": "Follow up src-pinned:rule-a: inspect the OAuth callback for verified email before account creation",
        "subagent_type": RESEARCHER_NAME,
    }, "focused")
    assert middleware.after_model({"messages": [*reports[:2], focused]}, None) is None
    second = {**focused.tool_calls[0], "id": "second", "args": {
        **focused.tool_calls[0]["args"], "description": "Follow up src-pinned:rule-a: inspect the token confirmation handler",
    }}
    parallel = AIMessage(content="", tool_calls=[focused.tool_calls[0], second])
    assert middleware.after_model({"messages": [*reports[:2], parallel]}, None) is None
    # A later material check of the same rule is also valid when capacity is available.
    assert middleware.after_model({"messages": [*reports, AIMessage(content="", tool_calls=[second])]}, None) is None
    duplicate = AIMessage(content="", tool_calls=[focused.tool_calls[0], {**focused.tool_calls[0], "id": "duplicate"}])
    assert middleware.after_model({"messages": [*reports[:2], duplicate]}, None) is not None


def test_root_reconciles_reports_before_following_up_on_every_rule(tmp_path):
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    selected = ["rule-a", "rule-b", "rule-c"]
    run.audit_request = {"requestId": "audit-current", "selectedRuleIds": selected}
    middleware = AssessmentCompletionMiddleware(run, require_delegated_research=True)
    report = ToolMessage("Candidate source", name="task", tool_call_id="first-batch",
                         artifact={"lcsp_research_audit_request_id": "audit-current"})
    tasks = AIMessage(content="", tool_calls=[
        {"name": "task", "id": rule, "args": {
            "description": f"Follow up {rule}: inspect its one unresolved branch",
            "subagent_type": RESEARCHER_NAME,
        }}
        for rule in selected
    ])
    result = middleware.after_model({"messages": [report, tasks]}, None)
    assert result["jump_to"] == "model"
    assert all(json.loads(message.content)["code"] == "RESEARCH_RECONCILIATION_REQUIRED"
               for message in result["messages"])

    # If none can be decided after verification, Root can still pursue independent gaps.
    citation = ToolMessage('{"ok":true}', name="cite_repository_source", tool_call_id="verified")
    assert middleware.after_model({"messages": [report, citation, tasks]}, None) is None


def test_followup_reuses_three_same_audit_reports_and_only_durable_paths(tmp_path):
    from types import SimpleNamespace

    from assessment_root.delegation import Allocation, DelegationMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit-current"}
    middleware = DelegationMiddleware(run, Allocation(EXECUTION))
    # A failed scratch write can still contribute its checkpointed excerpt.
    reports = [
        ToolMessage(f"source branch {i}", name="task", tool_call_id=f"report-{i}",
                    artifact={"lcsp_research_audit_request_id": "audit-current",
                              **({"lcsp_research_report_path": f"/.lcsp/agent/research/report-{i}.md"} if i < 2 else {})})
        for i in range(3)
    ]
    foreign = reports[-1].model_copy(update={
        "tool_call_id": "foreign", "content": "foreign audit contents",
        "artifact": {"lcsp_research_audit_request_id": "audit-other"},
    })
    request = SimpleNamespace(state={"messages": [*reports, foreign]})
    brief = middleware._reuse_research_context(request, "Check the exact uncovered branch")
    handoff = json.loads(brief.split("): ", 1)[1])
    assert handoff == [
        {"excerpt": "source branch 2"},
        {"excerpt": "source branch 1", "path": "/.lcsp/agent/research/report-1.md"},
        {"excerpt": "source branch 0", "path": "/.lcsp/agent/research/report-0.md"},
    ]


def test_followup_prioritizes_target_rule_report_over_unrelated_newer_reports(tmp_path):
    from types import SimpleNamespace

    from langgraph.types import Command

    from assessment_root.delegation import Allocation, DelegationMiddleware

    target, sibling = "src-pinned:delete-rule", "src-pinned:access-rule"
    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit-current", "selectedRuleIds": [target, sibling]}
    middleware = DelegationMiddleware(run, Allocation(EXECUTION))
    # T37 had six reports. A recent-only handoff could discard the first report
    # for the rule whose remaining branch the researcher is about to check.
    messages = [
        middleware._bind_completed_research(
            {"id": f"report-{i}", "args": {"description": f"Research {target if i == 0 else sibling}: check source"}},
            Command(update={"messages": [ToolMessage(
                f"source branch {i}", name="task", tool_call_id=f"report-{i}",
            )]}),
            report_path=None,
        ).update["messages"][0]
        for i in range(6)
    ]
    request = SimpleNamespace(state={"messages": messages})
    brief = middleware._reuse_research_context(request, f"Follow up {target}: verify the deletion entry point")
    handoff = json.loads(brief.split("): ", 1)[1])
    assert [row["excerpt"] for row in handoff] == ["source branch 0", "source branch 5", "source branch 4"]


def test_a_rejected_applicability_basis_comes_back_with_a_targeted_repair_hint() -> None:
    from assessment_root.tools import _failure

    class _Error:
        code = "ASSESSMENT_DECISION_VALIDATION_FAILED"
        retryable = False
        meta = {"failures": "APPLICABILITY_BASIS_REQUIRED:ER-1,SUFFICIENCY_PROVENANCE"}

    hint = _failure(_Error())["hint"]
    assert "applicability_basis" in hint and "only the rules named in failures" in hint


def test_combined_decision_rejections_explain_each_required_repair() -> None:
    from assessment_root.tools import _failure

    error = AssessmentApiError(
        422, "ASSESSMENT_DECISION_VALIDATION_FAILED",
        {"failures": ",".join((
            "APPLICABILITY_BASIS_REQUIRED:ER-1",
            "UNKNOWN_APPLICABILITY_ELEMENT:rule-req-1:OPERATIVE_SCOPE:0",
            "CRITERIA_INCOMPLETE:development-traceability",
            "UNKNOWN_CRITERION:audit-logging",
            "SUFFICIENCY_PROVENANCE", "SUFFICIENCY_COMPLETENESS",
        ))},
    )
    hint = _failure(error)["hint"]
    for term in ("applicability_basis", "legalRequirementId", "criterionId", "accepted evidence", "each pinned criterion"):
        assert term in hint


def test_a_rejected_decision_is_repaired_by_resending_only_the_changed_fields(tmp_path) -> None:
    client = _AcceptedReferencesClient()
    client.reject_decision = AssessmentApiError(
        422, "ASSESSMENT_DECISION_VALIDATION_FAILED", {"failures": "APPLICABILITY_BASIS_REQUIRED:ER-1"}
    )
    run = _run(tmp_path, client)
    tools = _tools(run)
    assert _submit_out_of_scope(tools, "LR-1")["ok"] is False
    assert run.rejected_decision_drafts["ER-1"]["rationale"] == "Out of scope."

    client.reject_decision = None
    repaired = json.loads(tools["submit_rule_decision"].invoke({"assessment_rule_id": "ER-1", "legal_context_ids": ["LR-1"]}))
    assert repaired["ok"] is True
    assert "ER-1" not in run.rejected_decision_drafts
    sent = [body for kind, body in client.calls if kind == "decision"][-1]
    decision = sent.get("decision", sent)
    assert decision["rationale"] == "Out of scope." and decision["applicability"] == "NOT_APPLICABLE"


def test_a_first_submission_without_the_core_fields_is_told_which_are_missing(tmp_path) -> None:
    tools = _tools(_run(tmp_path, _AcceptedReferencesClient()))
    out = json.loads(tools["submit_rule_decision"].invoke({"assessment_rule_id": "ER-1"}))
    assert out["code"] == "DECISION_FIELDS_REQUIRED"
    assert out["missing"] == ["applicability", "rationale", "references"]


def test_a_decision_rejected_by_the_schema_is_repaired_with_only_the_broken_field(tmp_path) -> None:
    client = _AcceptedReferencesClient()
    run = _run(tmp_path, client)
    tools = _tools(run)
    broken = {
        "assessment_rule_id": "ER-1", "applicability": "NOT_APPLICABLE", "rationale": "Out of scope.",
        "legal_context_ids": "LR-1",
        "references": [{"type": "CONFIRMED_FACT", "id": _ACCEPTED_FACT}, {"type": "ASSESSMENT_EVIDENCE", "id": _ACCEPTED_COVERAGE}],
    }
    first = json.loads(tools["submit_rule_decision"].invoke(broken))
    assert first["ok"] is False and first["code"] == "INVALID_TOOL_ARGUMENTS"
    assert run.rejected_decision_drafts["ER-1"]["rationale"] == "Out of scope."

    repaired = json.loads(tools["submit_rule_decision"].invoke({"assessment_rule_id": "ER-1", "legal_context_ids": ["LR-1"]}))
    assert repaired["ok"] is True
    assert "ER-1" not in run.rejected_decision_drafts


def test_an_invented_field_is_not_kept_so_the_repair_still_runs(tmp_path) -> None:
    run = _run(tmp_path, _AcceptedReferencesClient())
    tools = _tools(run)
    broken = {
        "assessment_rule_id": "ER-1", "applicability": "NOT_APPLICABLE", "rationale": "Out of scope.",
        "legal_context_ids": ["LR-1"], "outcome": "NOT_MET",
        "references": [{"type": "CONFIRMED_FACT", "id": _ACCEPTED_FACT}, {"type": "ASSESSMENT_EVIDENCE", "id": _ACCEPTED_COVERAGE}],
    }
    first = json.loads(tools["submit_rule_decision"].invoke(broken))
    assert first["code"] == "INVALID_TOOL_ARGUMENTS"
    assert "outcome" not in run.rejected_decision_drafts["ER-1"]

    repaired = json.loads(tools["submit_rule_decision"].invoke({"assessment_rule_id": "ER-1"}))
    assert repaired["ok"] is True, repaired


def test_a_null_clears_a_kept_scalar_so_a_broken_value_can_be_removed(tmp_path) -> None:
    run = _run(tmp_path, _AcceptedReferencesClient())
    tools = _tools(run)
    base = {
        "assessment_rule_id": "ER-1", "applicability": "NOT_APPLICABLE", "legal_context_ids": ["LR-1"],
        "references": [{"type": "CONFIRMED_FACT", "id": _ACCEPTED_FACT}, {"type": "ASSESSMENT_EVIDENCE", "id": _ACCEPTED_COVERAGE}],
    }
    broken = json.loads(tools["submit_rule_decision"].invoke({**base, "rationale": "Out of scope.", "compliance": "NOT_A_VERDICT"}))
    assert broken["code"] == "INVALID_TOOL_ARGUMENTS"
    assert run.rejected_decision_drafts["ER-1"]["compliance"] == "NOT_A_VERDICT"

    repaired = json.loads(tools["submit_rule_decision"].invoke({"assessment_rule_id": "ER-1", "compliance": None}))
    assert repaired["ok"] is True, repaired


def test_selected_proposal_rejects_unknown_anchors_and_incomplete_scope():
    from assessment_root.tools import _pinned_decision_shape_errors

    authority = {
        "assessmentRule": {"criteria": [{"criterionId": "development-traceability"}]},
        "applicabilityElements": [
            {"legalRequirementId": "canonical", "kind": "OPERATIVE_SCOPE", "index": 0}
        ],
    }
    decision = {
        "applicability": "APPLICABLE",
        "criteria": [{"criterionId": "audit-logging"}],
        "applicabilityBasis": [
            {"legalRequirementId": "rule-req-1", "kind": "OPERATIVE_SCOPE",
             "index": 0, "finding": "ESTABLISHED", "references": [{}]}
        ],
    }
    assert _pinned_decision_shape_errors(decision, authority) == {
        "unknownCriterionIds": ["audit-logging"],
        "missingCriterionIds": ["development-traceability"],
        "unknownApplicabilityElements": [("rule-req-1", "OPERATIVE_SCOPE", 0)],
        "missingOperativeScopes": [("canonical", "OPERATIVE_SCOPE", 0)],
    }
    decision["criteria"][0]["criterionId"] = "development-traceability"
    decision["applicabilityBasis"][0]["legalRequirementId"] = "canonical"
    assert _pinned_decision_shape_errors(decision, authority) == {}
    authority["applicabilityElements"].append(
        {"legalRequirementId": "canonical", "kind": "APPLICABILITY_CONDITION", "index": 0}
    )
    assert _pinned_decision_shape_errors(decision, authority) == {
        "requirementsWithoutEstablishedConditions": ["canonical"],
    }


def test_structural_rejection_does_not_tell_root_to_replace_accepted_evidence():
    from assessment_root.tools import _failure

    error = AssessmentApiError(
        422, "ASSESSMENT_DECISION_VALIDATION_FAILED",
        {"failures": "APPLICABILITY_BASIS_REQUIRED:ER-1,SUFFICIENCY_PROVENANCE"},
    )
    hint = _failure(error)["hint"]
    assert "derived" in hint
    assert "Replace report-local references" not in hint


@pytest.mark.parametrize("logic, material, required", [
    ("ALL", [0], [0, 1]),
    ("ANY", [1], [1]),
    ("ANY", [], []),
])
def test_selected_decision_reports_exact_mandatory_condition_anchors(logic, material, required):
    from assessment_root.tools import _pinned_decision_shape_errors

    # The production proposal included a cited operative scope and omitted
    # the separately pinned territorial condition.
    requirement_id = "auditability"
    authority = {
        "assessmentRule": {"criteria": [{"criterionId": "development-traceability"}]},
        "legalRequirements": [{
            "legalRequirementId": requirement_id,
            "applicabilityLogic": {"conditionLogic": logic, "materialConditionIndices": material},
        }],
        "applicabilityElements": [
            {"legalRequirementId": requirement_id, "kind": kind, "index": index}
            for kind, index in [
                ("OPERATIVE_SCOPE", 0), ("APPLICABILITY_CONDITION", 0), ("APPLICABILITY_CONDITION", 1),
            ]
        ],
    }
    decision = {
        "applicability": "APPLICABLE",
        "criteria": [{"criterionId": "development-traceability", "outcome": "NOT_DETERMINED"}],
        "applicabilityBasis": [{
            "legalRequirementId": requirement_id, "kind": "OPERATIVE_SCOPE",
            "index": 0, "finding": "ESTABLISHED", "references": [{}],
        }],
    }
    from assessment_root.tools import _rule_decision_context
    context = _rule_decision_context({**authority, "contextRelations": []})
    assert context["requiredConditionAnchors"] == [
        (requirement_id, "APPLICABILITY_CONDITION", index) for index in required
    ]
    assert context["applicabilityElements"] == authority["applicabilityElements"]

    errors = _pinned_decision_shape_errors(decision, authority)
    assert errors["requirementsWithoutEstablishedConditions"] == [requirement_id]
    assert errors.get("missingRequiredConditionAnchors", []) == [
        (requirement_id, "APPLICABILITY_CONDITION", index) for index in required
    ]
    decision["applicabilityBasis"].extend({
        "legalRequirementId": requirement_id, "kind": "APPLICABILITY_CONDITION",
        "index": index, "finding": "ESTABLISHED", "references": [{}],
    } for index in required or [0])
    assert _pinned_decision_shape_errors(decision, authority) == {}
    assert decision["criteria"][0]["outcome"] == "NOT_DETERMINED"


@pytest.mark.parametrize("tool_name", ["open_human_request", "open_human_requests_batch"])
def test_reviewed_pinned_rule_blocks_one_sided_hitl_before_persistence(tmp_path, tool_name):
    from assessment_root.fact_resolution import CATALOG_EVIDENCE_GUIDANCE_PREFIX

    client = FakeClient()
    client.rule_set_override = _source_rule_set(SOURCE_A)
    client.rule_set_override["assessmentRules"][0]["investigationGoals"] = [
        CATALOG_EVIDENCE_GUIDANCE_PREFIX + "Review the evidence and use two contrasting outcomes."
    ]
    tool = _tools(_run(tmp_path, client))[tool_name]
    request = {
        "assessment_rule_id": "ER-1",
        "question": "Which teams use the report, and for what work?",
        "unresolved_fact": "The report audience in the intended workflow.",
        "decision_impact": ["ESTABLISHED: named audience uses the report."],
        "resolution_attempts": ["Checked the pinned repository documentation."],
        "condition_ref": {"legal_requirement_id": "LR-A", "kind": "APPLICABILITY_CONDITION", "index": 1},
    }
    args = {"requests": [request]} if tool_name.endswith("_batch") else request
    result = json.loads(tool.invoke(args))

    assert result["code"] == "NON_MATERIAL_HUMAN_REQUEST"
    assert "REFUTED:" in result["hint"]
    # Denial is not evidence, and repair must respect the named provider schema.
    assert "decision_impact" in result["hint"] and "no evidence" in result["hint"]
    assert not any(kind == "human" for kind, _ in client.calls)


def test_schema_echo_is_removed_and_root_is_sent_back_to_native_tools(tmp_path):
    from assessment_root.agent import AssessmentCompletionMiddleware

    completion = AssessmentCompletionMiddleware(_run(tmp_path, FakeClient()))
    schema = AIMessage(
        id="schema-echo",
        content=' ```json\n{"type":"object","properties":{"question":{"type":"string"}}}\n``` ',
    )
    update = completion.after_model({"messages": [schema]}, None)
    assert update["jump_to"] == "model"
    assert update["messages"][0].id == schema.id
    assert update["messages"][0].content == ""
    assert "native tool call" in update["messages"][1].content


def test_context_exposes_only_accepted_commit_bound_oci_evidence(tmp_path):
    class ArtifactClient(FakeClient):
        def context(self):
            result = super().context()
            result["evidence"] = [
                {"evidenceId": identity, "type": "OCI_ARTIFACT", "state": state,
                 "repositoryCommit": commit, "payload": {"imageDigest": "sha256:" + "a" * 64,
                                                       "snapshotId": result["repositorySnapshotId"]}}
                for identity, state, commit in [
                    ("verified-oci", "ACCEPTED", COMMIT),
                    ("foreign-oci", "ACCEPTED", "0" * 40),
                    ("invalidated-oci", "INVALIDATED", COMMIT),
                ]
            ]
            return result

    result = json.loads(_tools(_run(tmp_path, ArtifactClient()))["get_assessment_context"].invoke({}))
    assert [item["evidenceId"] for item in result["ociArtifacts"]] == ["verified-oci"]


def test_criterion_packet_reuses_only_matching_accepted_evidence():
    from assessment_root.criterion_evidence import criterion_evidence_packet

    rule = {"criteria": [
        {"criterionId": "attribution-and-license-terms", "investigationFocus": "Trace notices"},
        {"criterionId": "data-retention", "investigationFocus": "Trace deletion"},
    ]}
    rows = [
        {"evidenceId": identity, "type": "REPOSITORY_SOURCE", "state": state,
         "payload": {"path": path, "startLine": 1, "endLine": 19}}
        for identity, state, path in [
            ("license-span", "ACCEPTED", "LICENSE"),
            ("retention-span", "ACCEPTED", "src/retention.py"),
            ("invalid-license", "INVALIDATED", "LICENSE.txt"),
        ]
    ]
    packet = criterion_evidence_packet(rule, rows)
    assert packet["criteria"] == {
        "attribution-and-license-terms": ["license-span"],
        "data-retention": ["retention-span"],
    }
    assert set(packet["evidence"]) == {"license-span", "retention-span"}


def test_criterion_packet_keeps_one_complete_coverage_candidate():
    from assessment_root.criterion_evidence import criterion_evidence_packet

    rule = {"criteria": [{"criterionId": "license-tracking", "investigationFocus": "Inspect notices"}]}
    rows = [
        {"evidenceId": f"source-{index}", "type": "REPOSITORY_SOURCE", "state": "ACCEPTED",
         "payload": {"path": f"license/tracking/{index}.md", "startLine": 1, "endLine": 5}}
        for index in range(5)
    ]
    rows += [
        {"evidenceId": identity, "type": "SEARCH_COVERAGE", "state": "ACCEPTED",
         "payload": {"scopes": [{"path": "license"}], "queries": [{"truncated": truncated}], "knownGaps": []}}
        for identity, truncated in [("partial", True), ("coverage", False)]
    ]
    packet = criterion_evidence_packet(rule, rows)
    assert "coverage" in packet["criteria"]["license-tracking"]
    assert "partial" not in packet["evidence"]
    assert any(key.startswith("source-") for key in packet["criteria"]["license-tracking"])


def test_criterion_packet_reserves_query_matched_receipt_for_later_criterion():
    from assessment_root.criterion_evidence import criterion_evidence_packet

    rule = {"criteria": [{"criterionId": "license"}, {"criterionId": "retention"}]}
    rows = [
        {"evidenceId": f"license-{index}", "type": "REPOSITORY_SOURCE", "state": "ACCEPTED",
         "payload": {"path": f"license/{index}/" + "x" * 150, "startLine": 1, "endLine": 5}}
        for index in range(4)
    ]
    rows.append({
        "evidenceId": "retention-receipt", "type": "SEARCH_COVERAGE", "state": "ACCEPTED",
        "payload": {
            "scopes": [{"path": "src"}],
            "queries": [{"query": "retention policy", "truncated": False}],
            "knownGaps": [],
        },
    })

    packet = criterion_evidence_packet(rule, rows, max_bytes=650)
    assert packet["criteria"]["retention"] == ["retention-receipt"]
    assert packet["evidence"]["retention-receipt"]["queryPreview"] == ["retention policy"]
    assert "retention-receipt" not in packet["criteria"]["license"]


def test_receipt_backed_rules_get_a_shared_submission_turn_before_research(tmp_path):
    from types import SimpleNamespace

    from langchain_core.tools import StructuredTool

    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit", "selectedRuleIds": ["ER-1", "ER-2", "ER-3"]}
    middleware = AssessmentCompletionMiddleware(run)
    rule_read = _call("get_assessment_rule", {"assessment_rule_ids": ["ER-1", "ER-2", "ER-3"]}, "read")
    packet = {
        "criteria": {"criterion": ["receipt"]},
        "evidence": {"receipt": {"type": "SEARCH_COVERAGE"}},
    }
    reply = ToolMessage(
        name="get_assessment_rule", tool_call_id="read",
        content=json.dumps({"ok": True, "rules": [
            {"ok": True, "assessmentRule": {"assessmentRuleId": rule_id}, "criterionEvidence": packet}
            for rule_id in ("ER-1", "ER-3")
        ]}),
    )
    tools = [StructuredTool.from_function(lambda: None, name=name, description=name) for name in
             ("submit_rule_decision", "read_source_ranges_batch", "search_code_text", "task")]

    def project(messages, reader=None):
        middleware.initial_rule_reader = reader
        request = SimpleNamespace(messages=messages, tools=tools)
        request.override = lambda **changes: SimpleNamespace(**{**vars(request), **changes})
        return middleware.wrap_model_call(request, lambda scoped: scoped)

    first = project([rule_read, reply])
    assert {tool.name for tool in first.tools} == {"submit_rule_decision", "read_source_ranges_batch"}
    assert all(rule_id in first.messages[-1].content for rule_id in ("ER-1", "ER-3"))
    assert "ER-2" not in first.messages[-1].content

    verify = _call("read_source_ranges_batch", {}, "verify")
    ranges = ToolMessage(name="read_source_ranges_batch", tool_call_id="verify", content="verified ranges")
    assert [tool.name for tool in project([rule_read, reply, verify, ranges]).tools] == ["submit_rule_decision"]
    decline = AIMessage(content="A material source gap remains.")
    assert project([rule_read, reply, verify, ranges, decline]).tools == tools

    preloads = []
    reader = SimpleNamespace(invoke=lambda args: preloads.append(args) or reply.content)
    initial = project([HumanMessage(content="Assess selected rules")], reader)
    assert preloads == [{"assessment_rule_ids": ["ER-1", "ER-2", "ER-3"]}]
    assert [tool.name for tool in initial.tools] == ["submit_rule_decision", "read_source_ranges_batch"]
    assert "receipt" in initial.messages[-2].content

    coverage_call = _call("record_search_coverage", {}, "coverage")
    for complete in (False, True):
        coverage_reply = ToolMessage(
            name="record_search_coverage", tool_call_id="coverage",
            content=json.dumps({"ok": True, "coverageComplete": complete, "evidenceIds": ["accepted"]}),
        )
        projected = project([rule_read, reply, coverage_call, coverage_reply])
        assert [tool.name for tool in projected.tools] == (["submit_rule_decision"] if complete else [tool.name for tool in tools])
        # Single-rule trials must get the same handoff after a complete search.
        run.audit_request["selectedRuleIds"] = ["ER-1"]
        single = project([coverage_call, coverage_reply])
        assert [tool.name for tool in single.tools] == (["submit_rule_decision"] if complete else [t.name for t in tools])
        run.audit_request["selectedRuleIds"] = ["ER-1", "ER-2", "ER-3"]


def test_context_exposes_pending_and_decided_rules_and_submit_preflight_schema(tmp_path):
    """Verify get_assessment_context surfaces pendingRuleIds/decidedRuleIds and submit_rule_decision catches 422 schema mismatches locally."""
    client = FakeClient()
    run = _run(tmp_path, client)
    orig_context = client.context

    def _custom_context():
        ctx = orig_context()
        ctx["coverage"] = [
            {"assessmentRuleId": "ER-1", "assessmentRuleVersion": "1", "resolutionState": "RESULT_READY", "currentDecisionId": "dec-1", "decisionRevision": 1},
            {"assessmentRuleId": "ER-2", "assessmentRuleVersion": "1", "resolutionState": "PENDING", "currentDecisionId": None, "decisionRevision": 0},
        ]
        ctx["auditRequest"] = None
        ctx["evidence"] = [
            {
                "evidenceId": "11111111-1111-1111-1111-111111111111",
                "type": "SEARCH_COVERAGE",
                "state": "ACCEPTED",
                "repositoryCommit": ctx["repositoryCommit"],
                "payload": {
                "scopes": [{"kind": "REPOSITORY", "path": "."}],
                "queries": [{"query": "biometric", "truncated": False}, {"query": "face", "truncated": False}],
                "inspectedEntryPoints": ["app.py"],
                "knownGaps": [],
                "directSourceFallbacks": [],
            },
            }
        ]
        return ctx

    client.context = _custom_context
    tools = _tools(run)
    ctx = json.loads(tools["get_assessment_context"].invoke({}))
    assert ctx["coverageSummary"]["pendingRuleIds"] == ["ER-2"]
    assert ctx["coverageSummary"]["decidedRuleIds"] == ["ER-1"]

    # NOT_APPLICABLE with criteria is caught locally before API 422.
    bad_na = json.loads(tools["submit_rule_decision"].invoke({
        "assessment_rule_id": "ER-1",
        "applicability": "NOT_APPLICABLE",
        "rationale": "Not applicable.",
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "11111111-1111-1111-1111-111111111111"}],
        "legal_context_ids": ["LR-1"],
        "criteria": [{"criterion_id": "C-1", "outcome": "MET", "rationale": "r", "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "11111111-1111-1111-1111-111111111111"}]}],
    }))
    assert bad_na["code"] == "NOT_APPLICABLE_WITH_CRITERIA"
    assert [c for c in client.calls if c[0] == "decision"] == []

    # NOT_APPLICABLE with stray compliance="COMPLIANT" is normalized to compliance=None and succeeds.
    ok_na = json.loads(tools["submit_rule_decision"].invoke({
        "assessment_rule_id": "ER-1",
        "applicability": "NOT_APPLICABLE",
        "compliance": "COMPLIANT",
        "rationale": "Not applicable.",
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "11111111-1111-1111-1111-111111111111"}],
        "legal_context_ids": ["LR-1"],
        "criteria": [],
    }))
    assert ok_na["ok"] is True, ok_na
    posted = [c[1] for c in client.calls if c[0] == "decision"]
    assert len(posted) == 1
    assert posted[0]["decision"]["compliance"] is None


def test_continuation_uses_server_decisions_and_does_not_demand_submission_on_partial_coverage(tmp_path):
    from assessment_root.agent import AssessmentCompletionMiddleware

    # Accepted incomplete searches count as activity, not a green light for a verdict.
    client = FakeClient()
    run = _run(tmp_path, client)
    context = client.context()
    context["evidence"] = [{"type": "SEARCH_COVERAGE", "state": "ACCEPTED", "evidenceId": "q",
                            "repositoryCommit": COMMIT, "payload": {"knownGaps": [], "queries": [
                                {"query": "license", "truncated": True}]}}]
    client.context = lambda: context
    guard = AssessmentCompletionMiddleware(run, root_trace_first=True)
    state = {"messages": [AIMessage(content="Missing one branch.")]}
    def continuation():
        guard.before_model(state, None)
        return guard.after_model(state, None)["messages"][-1].content

    assert "0 submitted verdicts" not in continuation()
    context["evidence"][0]["payload"]["queries"][0]["truncated"] = False
    assert "0 submitted verdicts" in continuation()
    context["coverage"][0].update(decisionRevision=1, resolutionState="RESULT_READY")
    assert "0 submitted verdicts" not in continuation()
    assert guard._stagnant_turns == 0


def test_missing_directory_is_not_complete_negative_search_coverage(tmp_path):
    # A non-existent directory is a failed lookup, never evidence of a missing control.
    run = _run(tmp_path, FakeClient())
    run.trace.on_tool_start({"name": "search_code_text"}, "", run_id="invalid",
                            inputs={"pattern": "notice", "path": "/src"})
    run.trace.on_tool_end("unavailable: path /src does not exist in this repository.", run_id="invalid")
    assert json.loads(_tools(run)["record_search_coverage"].invoke({}))["coverageComplete"] is False


def test_mixed_search_retry_keeps_independent_queries_until_narrowed(tmp_path):
    # T40: a truncated auth query must not erase completed license searches.
    client = FakeClient()
    run = _run(tmp_path, client)
    record = _tools(run)["record_search_coverage"]
    for pattern, truncated in [("license", False), ("@login_required", True), ("license-checker", False)]:
        run.trace.record({"tool": "search_code_text", "args": {"pattern": pattern, "path": "/api"},
                          "truncated": truncated, "resultCount": 1})
    first = json.loads(record.invoke({}))
    assert first["coverageComplete"] is False
    assert first["truncatedQueries"] == ["@login_required"]
    assert not json.loads(record.invoke({})).get("coverageComplete")
    run.trace.record({"tool": "search_code_text", "args": {"pattern": "@login_required", "path": "/api/controllers"},
                      "truncated": False, "resultCount": 1})
    repaired = json.loads(record.invoke({}))
    assert repaired["coverageComplete"] is True
    assert repaired["recordedQueries"] == ["license", "license-checker", "@login_required"]
    assert json.loads(record.invoke({}))["code"] == "NO_SEARCH_ACTIVITY"


def test_mixed_retry_only_claims_completed_queries_and_their_actual_directories(tmp_path):
    # A retry may use a different literal. Do not certify the broad path or replay its truncation.
    client = FakeClient()
    run = _run(tmp_path, client)
    record = _tools(run)["record_search_coverage"]
    for pattern, path, clipped in [("@login_required", "/", True), ("license", "/web", False)]:
        run.trace.record({"tool": "search_code_text", "args": {"pattern": pattern, "path": path},
                          "truncated": clipped})
    assert json.loads(record.invoke({}))["coverageComplete"] is False
    run.trace.record({"tool": "search_code_text", "args": {"pattern": "login_required", "path": "/api"},
                      "truncated": False})
    retry = json.loads(record.invoke({}))
    assert retry["coverageComplete"] is True
    assert retry["recordedQueries"] == ["license", "login_required"]
    partial, complete = [b for kind, b in client.calls if kind == "evidence"]
    assert partial["queries"][0]["truncated"] is True
    assert complete["scopes"] == [{"kind": "SOURCE_DIRECTORY", "path": p} for p in ("web", "api")]


def test_coverage_repair_shows_new_query_after_many_carried_terms(tmp_path):
    from assessment_root.tools import complete_search_receipts

    # A T40 retry lost the specific term in the first twelve retained searches.
    client = FakeClient()
    run = _run(tmp_path, client)
    record = _tools(run)["record_search_coverage"]
    terms = [f"term-{i}" for i in range(13)]
    for term in [*terms, "face", "face"]:
        run.trace.record({"tool": "search_code_text", "args": {"pattern": term, "path": "/api"},
                          "truncated": term == "face"})
    partial = json.loads(record.invoke({}))
    assert partial["truncatedQueries"] == ["face"]
    assert not partial["coverageComplete"]
    run.trace.record({"tool": "search_code_text", "args": {"pattern": "face_recognition", "path": "/api"},
                      "truncated": False})
    complete = json.loads(record.invoke({}))
    assert complete["coverageComplete"]
    # The short model-facing list must not rewrite either original query record.
    posted = [b for kind, b in client.calls if kind == "evidence"]
    assert len(posted[0]["queries"]) == len(terms) + 2
    receipt = {"evidenceId": "repair", "type": "SEARCH_COVERAGE", "state": "ACCEPTED",
               "repositoryCommit": run.pins["repositoryCommit"], "payload": posted[1]}
    assert complete_search_receipts(run, [receipt])[0]["queries"] == [*terms, "face_recognition"]
    assert complete["recordedQueries"] == [*terms, "face_recognition"]
    # Context pressure may omit earlier terms but must not split a literal or hide the retry.
    posted[1]["queries"][:0] = [{"query": "ữ" * 490 + str(i), "truncated": False} for i in range(10)]
    shown = complete_search_receipts(run, [receipt])[0]["queries"]
    assert len(json.dumps(shown, ensure_ascii=False).encode()) <= 4096
    assert shown[-1] == "face_recognition"


def test_coverage_post_failure_keeps_search_for_retry(tmp_path, monkeypatch):
    # A transient error before acceptance must leave the exact query available.
    client = FakeClient()
    run = _run(tmp_path, client)
    record = _tools(run)["record_search_coverage"]
    run.trace.record({"tool": "search_code_text", "args": {"pattern": "license"}, "truncated": False})
    with monkeypatch.context() as patch:
        def fail(_body):
            raise ConnectionError("offline")
        patch.setattr(client, "post_evidence", fail)
        with pytest.raises(ConnectionError):
            record.invoke({})
    assert json.loads(record.invoke({}))["recordedQueries"] == ["license"]


def test_citation_with_traced_search_prompts_coverage_before_wider_research(tmp_path):
    from types import SimpleNamespace
    from langchain_core.tools import StructuredTool
    from assessment_root.agent import AssessmentCompletionMiddleware

    # T40 runs without any attempt to submit should get a recording turn directly after citation.
    run = _run(tmp_path, FakeClient())
    run.audit_request = {"requestId": "audit", "selectedRuleIds": ["ER-1", "ER-2"]}
    run.trace.record({"tool": "search_code_text", "args": {"pattern": "license"}, "truncated": False})
    middleware = AssessmentCompletionMiddleware(run, root_trace_first=True)
    tools = [StructuredTool.from_function(lambda: None, name=name, description=name)
             for name in ("submit_rule_decision", "record_search_coverage", "search_code_text", "task")]
    citation = json.dumps({"ok": True, "state": "ACCEPTED", "evidenceId": "ev1"})
    messages = [_call("cite_repository_source", {}, "s"),
                ToolMessage(name="cite_repository_source", tool_call_id="s", content=citation)]
    request = SimpleNamespace(messages=messages, tools=tools)
    request.override = lambda **changes: SimpleNamespace(**{**vars(request), **changes})
    scoped = middleware.wrap_model_call(request, lambda req: req)
    assert {tool.name for tool in scoped.tools} == {"record_search_coverage", "submit_rule_decision"}
    run.trace.snapshot_and_reset()
    assert middleware.wrap_model_call(request, lambda req: req).tools == tools

    # Coverage can finish before the first source citation (T40 GVnb). Searching is
    # done, but Root still needs permission to bind the observed source span.
    messages[:] = [_call("record_search_coverage", {}, "c"),
                   ToolMessage(name="record_search_coverage", tool_call_id="c", content=json.dumps(
                       {"ok": True, "coverageComplete": True, "evidenceId": "complete"}))]
    # Make the test tool distinguish source binding from search coverage.
    tools.append(StructuredTool.from_function(
        lambda: None, name="cite_repository_source",
        description="Bind a verified repository line range and return its evidence receipt.",
    ))
    scoped = middleware.wrap_model_call(request, lambda req: req)
    assert {tool.name for tool in scoped.tools} == {"submit_rule_decision", "cite_repository_source"}
    assert "complete" in scoped.messages[-1].content


def test_submission_refreshes_accepted_source_coordinates_before_decision(tmp_path):
    from types import SimpleNamespace
    from langchain_core.tools import StructuredTool
    from assessment_root.agent import AssessmentCompletionMiddleware

    # A coverage receipt can arrive long after a relevant implementation was cited.
    client = FakeClient()
    run = _run(tmp_path, client)
    run.audit_request = {"requestId": "audit", "selectedRuleIds": ["ER-1"]}
    middleware = AssessmentCompletionMiddleware(run, root_trace_first=True)
    context = client.context()
    context["evidence"] = [
        {"type": "REPOSITORY_SOURCE", "state": state, "repositoryCommit": COMMIT, "evidenceId": eid,
         "payload": {"path": "lib/control.py", "startLine": 4, "endLine": 11, "excerpt": "private text"}}
        for state, eid in (("ACCEPTED", "fresh-source"), ("INVALIDATED", "expired-source"))]
    client.context = lambda: context
    middleware.before_model({}, None)
    tools = [StructuredTool.from_function(lambda: None, name="submit_rule_decision",
             description="Submit a supported decision with the accepted evidence for each criterion.")]
    messages = [ToolMessage(name="record_search_coverage", tool_call_id="cov",
                 content=json.dumps({"ok": True, "coverageComplete": True, "evidenceId": "cov"}))]
    request = SimpleNamespace(messages=messages, tools=tools, override=lambda **kwargs: SimpleNamespace(**kwargs))
    cue = middleware.wrap_model_call(request, lambda req: req).messages[-1].content
    assert "lib/control.py:4-11" in cue and "fresh-source" in cue
    assert "expired-source" not in cue and "private text" not in cue


def test_transport_and_storage_candidates_stay_separate_at_submission(tmp_path):
    from types import SimpleNamespace
    from langchain_core.tools import StructuredTool
    from assessment_root.agent import AssessmentCompletionMiddleware
    from assessment_root.criterion_evidence import criterion_evidence_packet

    # The shared word "encryption" is not a transport signal.
    criteria = [{"criterionId": "encryption-at-rest"}, {"criterionId": "encryption-in-transit"}]
    rows = [{"type": "REPOSITORY_SOURCE", "state": "ACCEPTED", "repositoryCommit": COMMIT,
             "evidenceId": eid, "payload": {"path": path, "startLine": 1, "endLine": 20}}
            for eid, path in [("key", "lib/tenant/encrypter.py"), ("secret", "lib/encryption.py"),
                              ("edge", "infra/ingress/https.conf.template")]]
    grouped = criterion_evidence_packet({"criteria": criteria}, rows)["criteria"]
    assert set(grouped["encryption-at-rest"]) == {"key", "secret"}
    assert grouped["encryption-in-transit"] == ["edge"]

    client = FakeClient()
    run = _run(tmp_path, client)
    run.audit_request = {"requestId": "audit", "selectedRuleIds": ["ER-1"]}
    run.rule_criterion_details["ER-1"] = {c["criterionId"]: c for c in criteria}
    context = client.context()
    client.context = lambda: context
    middleware = AssessmentCompletionMiddleware(run, root_trace_first=True)
    tools = [StructuredTool.from_function(lambda: None, name=name, description=name)
             for name in ("submit_rule_decision", "cite_repository_source", "search_code_text", "record_search_coverage", "task")]
    messages = [ToolMessage(name="record_search_coverage", tool_call_id="cov",
                 content=json.dumps({"ok": True, "coverageComplete": True, "evidenceId": "cov"}))]
    request = SimpleNamespace(messages=messages, tools=tools, override=lambda **kw: SimpleNamespace(**kw))
    # A span-only receipt does not close the outstanding search for another boundary.
    messages[0].content = json.dumps({"ok": True, "coverageComplete": True, "coverageScope": "CITED_SPANS_ONLY"})
    context["evidence"] = rows[:2]
    middleware.before_model({}, None)
    partial = middleware._submission_request(request)
    assert "encryption-in-transit" in partial.messages[-1].content
    assert "search_code_text" in {t.name for t in partial.tools}
    assert "record_search_coverage" in {t.name for t in partial.tools}
    assert "span-only" in partial.messages[-1].content.lower()
    messages[0].content = json.dumps({"ok": True, "coverageComplete": True, "evidenceId": "cov"})
    context["evidence"] = rows
    middleware.before_model({}, None)
    ready = middleware._submission_request(request)
    assert '"encryption-in-transit": ["edge"]' in ready.messages[-1].content
    assert "search_code_text" not in {t.name for t in ready.tools}


def test_receipt_repair_returns_directly_to_submission_once(tmp_path):
    from types import SimpleNamespace
    from langchain_core.tools import StructuredTool
    from assessment_root.agent import AssessmentCompletionMiddleware

    # A bad copy of a source ID does not invalidate the completed search.
    client = FakeClient()
    run = _run(tmp_path, client)
    run.audit_request = {"requestId": "audit", "selectedRuleIds": ["ER-1"]}
    middleware = AssessmentCompletionMiddleware(run, root_trace_first=True)
    middleware._source_receipts = {"known": "service.py:1-20"}
    middleware._complete_coverages = [{"evidenceId": "done", "queries": ["handler"]}]
    error = ToolMessage(name="submit_rule_decision", tool_call_id="bad",
                        content=json.dumps({"ok": False, "code": "DECISION_REFERENCES_NOT_ACCEPTED",
                                            "evidenceIds": ["bad-copy"], "factIds": []}))
    tools = [StructuredTool.from_function(lambda: None, name=name, description=name)
             for name in ("submit_rule_decision", "task", "search_code_text")]
    messages = [_call("submit_rule_decision", {}, "bad"), error]
    request = SimpleNamespace(messages=messages, tools=tools, override=lambda **kw: SimpleNamespace(**kw))
    scoped = middleware._submission_request(request)
    assert [t.name for t in scoped.tools] == ["submit_rule_decision"]
    assert all(term in scoped.messages[-1].content for term in ("known", "done", "service.py"))
    messages.extend(messages[:])
    assert middleware._submission_request(request) is request


def test_receipt_turn_keeps_a_single_question_available_and_ready_rules_first(tmp_path):
    from types import SimpleNamespace
    from langchain_core.tools import StructuredTool
    from assessment_root.agent import AssessmentCompletionMiddleware

    run = _run(tmp_path, FakeClient())
    run.audit_request = {"selectedRuleIds": ["ready", "blocked"]}
    middleware = AssessmentCompletionMiddleware(run)
    reply = ToolMessage(name="record_search_coverage", tool_call_id="proof",
                        content=json.dumps({"ok": True, "coverageComplete": True}))
    tools = [StructuredTool.from_function(lambda: None, name=name, description=name)
             for name in ("submit_rule_decision", "open_human_request", "load_assessment_skill", "open_human_requests_batch", "task", "read_legal_source", "get_assessment_rule_detail")]
    request = SimpleNamespace(messages=[reply], tools=tools, override=lambda **kw: SimpleNamespace(**kw))
    scoped = middleware._submission_request(request)
    # A complete code search cannot settle a missing threshold or an unread rule page.
    assert {tool.name for tool in scoped.tools} == {
        "submit_rule_decision", "open_human_request", "load_assessment_skill",
        "read_legal_source", "get_assessment_rule_detail",
    }
    assert "before" in scoped.messages[-1].content and "open_human_request" in scoped.messages[-1].content


def test_material_fact_rejection_guides_root_without_stopping_other_rules():
    from assessment_root.tools import _failure

    feedback = _failure(AssessmentApiError(422, "ASSESSMENT_DECISION_VALIDATION_FAILED",
                        {"failures": "BUSINESS_FACT_REQUIRED:notice,SUFFICIENCY_PROVENANCE"}))
    assert "open_human_request" in feedback["hint"]
    assert "independent" in feedback["hint"]
    assert "notice" in feedback["hint"]


def test_mixed_turn_defers_interrupt_but_runs_every_independent_submission(tmp_path):
    from types import SimpleNamespace
    from assessment_root.agent import AssessmentCompletionMiddleware

    middleware = AssessmentCompletionMiddleware(_run(tmp_path, FakeClient()))
    calls = [{"name": "submit_rule_decision", "id": rid, "args": {"assessment_rule_id": rid}}
             for rid in ("ready-a", "ready-b")]
    calls.insert(0, {"name": "open_human_request", "id": "ask", "args": {"assessment_rule_id": "blocked"}})
    state = {"messages": [AIMessage(content="", tool_calls=calls)]}
    assert middleware.after_model(state, None) is None
    saved = []

    def handle(req):
        saved.append(req.tool_call["id"])
        return ToolMessage(content="{}", name=req.tool_call["name"], tool_call_id=req.tool_call["id"])

    results = [middleware.wrap_tool_call(SimpleNamespace(tool_call=call, state=state), handle) for call in calls]
    assert saved == ["ready-a", "ready-b"]
    assert "open_human_request" in results[0].content


@pytest.mark.parametrize(("question", "anchor"), [
    ("Trong vận hành thực tế, người dùng được thông báo đang trò chuyện với AI ở đâu?",
     "Người dùng nhận biết đang tương tác với hệ thống AI."),
    ("Trong vận hành thực tế, ai sử dụng kết quả và để làm gì?",
     "Hệ thống được dùng trong giáo dục để đánh giá học sinh."),
])
def test_answerable_material_workflow_gap_reaches_native_hitl(question, anchor):
    from assessment_root.fact_resolution import evaluate_hitl_necessity

    result = evaluate_hitl_necessity(
        question=question, unresolved_fact="Cách người dùng sử dụng hệ thống",
        criterion_ids=["workflow"], authoritative_anchors=(anchor,),
        decision_impact=["MET: Người dùng nhận biết", "NOT_MET: Người dùng không được thông báo"],
        resolution_attempts=["Đã kiểm tra mã nguồn và cấu hình mặc định."], require_material_impact=True,
    )
    assert result.allow_hitl, result.code


def test_explicit_customer_dependency_blocks_only_its_rule_until_resume(tmp_path):
    client = FakeClient()
    ctx = client.context()
    ctx["coverage"].append({**ctx["coverage"][0], "assessmentRuleId": "ER-2"})
    client.rule_set_override = client.rule_set()
    rules = client.rule_set_override["assessmentRules"]
    rules.append({**rules[0], "assessmentRuleId": "ER-2"})
    client.context = lambda: ctx
    src = {"type": "ASSESSMENT_EVIDENCE", "id": "src"}
    ctx["evidence"] = [{"type": "REPOSITORY_SOURCE", "evidenceId": "src", "state": "ACCEPTED"}]
    run = _run(tmp_path, client)
    submit = _tools(run)["submit_rule_decision"]
    row = {"criterion_id": "C-1", "outcome": "MET", "references": [src], "rationale": "Direct evidence."}
    args = {"assessment_rule_id": "ER-1", "applicability": "APPLICABLE", "rationale": "Applies.",
            "legal_context_ids": ["LR-1"], "criteria": [dict(row, business_fact="Actual audience")]}
    blocked = json.loads(submit.invoke(args))
    assert blocked["code"] == "BUSINESS_FACT_REQUIRED" and "open_human_request" in blocked["hint"]
    assert not any(name == "decision" for name, _ in client.calls)
    ready = json.loads(submit.invoke({**args, "assessment_rule_id": "ER-2", "criteria": [row]}))
    assert ready["ok"], ready
    ctx["caseRevision"] = 1
    ctx["facts"] = [{"factId": "answer", "caseRevision": 1, "state": "ACCEPTED", "authority": "HUMAN_PROVIDED"}]
    args["criteria"][0]["references"] = [src, {"type": "CONFIRMED_FACT", "id": "answer"}]
    resumed = json.loads(submit.invoke(args))
    assert resumed["ok"], resumed
    saved = [body["decision"] for name, body in client.calls if name == "decision"]
    assert [item["assessmentRuleId"] for item in saved] == ["ER-2", "ER-1"]
    assert saved[-1]["criteria"][0]["businessFact"] == "Actual audience"


@pytest.mark.asyncio
async def test_mixed_question_never_persists_a_decision_for_its_own_dependency(tmp_path):
    from types import SimpleNamespace
    from assessment_root.agent import AssessmentCompletionMiddleware

    middleware = AssessmentCompletionMiddleware(_run(tmp_path, FakeClient()))
    calls = [{"name": "submit_rule_decision", "id": rid, "args": {"assessment_rule_id": rid}}
             for rid in ("related", "ready")]
    calls.append({"name": "open_human_request", "id": "ask", "args": {
        "assessment_rule_id": "blocked", "dependencies": [{"assessment_rule_id": "related"}]}})
    state = {"messages": [AIMessage(content="", tool_calls=calls)]}
    saved = []

    async def handle(req):
        saved.append(req.tool_call["id"])
        return ToolMessage(content="{}", name=req.tool_call["name"], tool_call_id=req.tool_call["id"])

    for call in calls:
        await middleware.awrap_tool_call(SimpleNamespace(tool_call=call, state=state), handle)
    assert saved == ["ready"]


def test_graph_persists_ready_rule_before_native_customer_interrupt(tmp_path):
    """Run the real tool scheduler with an in-memory case and a scripted model."""
    from langgraph.types import Command

    class AuditClient(FakeClient):
        def context(self):
            ctx = super().context()
            ctx["coverage"].append({**ctx["coverage"][0], "assessmentRuleId": "ER-2"})
            ctx["evidence"] = [{"type": "REPOSITORY_SOURCE", "evidenceId": "src", "state": "ACCEPTED",
                                "payload": {"path": "storage.py", "startLine": 1, "endLine": 3}}]
            if self.case_revision:
                ctx["facts"] = [{"factId": "answer", "caseRevision": 1, "state": "ACCEPTED",
                                 "authority": "HUMAN_PROVIDED", "kind": "FACT", "evidenceIds": [],
                                 "statement": "Notice displayed before chat."}]
            return ctx

        def post_human_request(self, body):
            result = super().post_human_request(body)
            if not self.case_revision:
                self.open_requests = [result["requestId"]]
            return result

    client = AuditClient()
    client.rule_set_override = client.rule_set()
    rules = client.rule_set_override["assessmentRules"]
    rules.append({**rules[0], "assessmentRuleId": "ER-2"})
    src = {"type": "ASSESSMENT_EVIDENCE", "id": "src"}
    ready = {"assessment_rule_id": "ER-2", "applicability": "APPLICABLE", "rationale": "Applies.",
             "legal_context_ids": ["LR-1"], "criteria": [{"criterion_id": "C-1", "outcome": "MET",
                 "references": [src], "rationale": "Direct evidence."}]}
    ask = {"assessment_rule_id": "ER-1", "criterion_ids": ["C-1"],
           "question": "Trong vận hành thực tế, người dùng được thông báo đang trò chuyện với AI ở đâu?",
           "unresolved_fact": "Where customers see the disclosure",
           "decision_impact": ["MET: Notice shown", "NOT_MET: No notice"],
           "resolution_attempts": ["Reviewed the configurable greeting and customer facts."]}
    resolved = {**ready, "assessment_rule_id": "ER-1", "criteria": [{
        **ready["criteria"][0], "business_fact": "Notice displayed before chat",
        "references": [src, {"type": "CONFIRMED_FACT", "id": "answer"}]}]}
    model = RootScriptedModel(responses=[
        AIMessage(content="", tool_calls=[{"name": "open_human_request", "args": ask, "id": "mixed"},
                                          {"name": "submit_rule_decision", "args": ready, "id": "ready"}]),
        _call("open_human_request", ask, "ask"),
        _call("submit_rule_decision", resolved, "resolved"), *complete_root_messages()])
    agent = create_assessment_root_agent(run=_run(tmp_path, client), model=model, governance=(),
                                         checkpointer=InMemorySaver(), graph_tools=[])
    config = {"configurable": {"thread_id": THREAD}}
    result = agent.invoke({"messages": [HumanMessage(content="Investigate")]}, config)
    assert [kind for kind, _ in client.calls if kind in {"decision", "human"}] == ["decision", "human"]
    assert result["__interrupt__"][0].value["requestIds"] == client.open_requests
    client.case_revision = 1
    client.open_requests = []
    agent.invoke(Command(resume={result["__interrupt__"][0].id: {"resolved": True}}), config)
    assert [body["decision"]["assessmentRuleId"] for kind, body in client.calls
            if kind == "decision"] == ["ER-2", "ER-1"]


@pytest.mark.parametrize("witness", [None, "coverage", "unrelated", "raw-answer", "source", "fact"])
@pytest.mark.parametrize("catalog_only", [True, False])
def test_v2_violation_witness_must_be_a_local_observation(tmp_path, witness, catalog_only):
    from assessment_root.fact_resolution import CATALOG_EVIDENCE_GUIDANCE_PREFIX

    # Search coverage and a source cited elsewhere cannot witness this violation.
    client = FakeClient()
    client.rule_set_override = client.rule_set()
    client.rule_set_override["assessmentRules"][0]["investigationGoals"] = [
        CATALOG_EVIDENCE_GUIDANCE_PREFIX + "Check external alternatives."
    ]
    ctx = client.context()
    ctx["evidence"] = [{"type": kind, "evidenceId": eid, "state": "ACCEPTED"} for eid, kind in (
        ("source", "REPOSITORY_SOURCE"), ("coverage", "SEARCH_COVERAGE"), ("unrelated", "REPOSITORY_SOURCE"),
        ("raw-answer", "HUMAN_ANSWER"),
    )]
    # A human dependency needs the accepted fact, never the raw question or answer packet.
    ctx["facts"] = [{"factId": "fact", "caseRevision": 0, "state": "ACCEPTED", "authority": "HUMAN_PROVIDED"}]
    client.context = lambda: ctx
    tools = _tools(_run(tmp_path, client))
    # Loading a catalog page alone must not exempt the rule from evidence validation.
    if catalog_only:
        tools["get_pinned_rule_set"].invoke({})
    else:
        tools["get_assessment_rule"].invoke({"assessment_rule_id": "ER-1"})
    result = json.loads(tools["submit_rule_decision"].invoke({
        "assessment_rule_id": "ER-1", "legal_context_ids": ["LR-1"], "applicability": "APPLICABLE",
        "rationale": "Applies.", "criteria": [{
            "criterion_id": "C-1", "outcome": "NOT_MET", "rationale": "The deployed control is disabled.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "id": eid} for eid in ("coverage", "source", "raw-answer")]
                          + ([{"type": "CONFIRMED_FACT", "id": "fact"}] if witness == "fact" else []),
            "business_fact": "Control is disabled" if witness == "fact" else None,
            "observed_violation_evidence_id": None if witness == "fact" else witness,
        }],
    }))
    if witness in ("source", "fact"):
        assert result["ok"], result
    else:
        assert result.get("code") == "VIOLATION_WITNESS_REQUIRED", result
        assert not any(name == "decision" for name, _ in client.calls)
