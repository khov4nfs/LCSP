"""Repository descriptions remain evidence data throughout the independent decision gate."""
from __future__ import annotations

import json
import hashlib
import os
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

import pytest
from langchain_core.messages import HumanMessage, SystemMessage

from assessment_root.semantic_verifier import (
    run_independent_semantic_verifier,
    verify_rule_decision_proposal,
)

PIN = "a" * 40
CRITERION = "The customers route enforces authentication before returning customer records."
README = "Design states that the customers route enforces authentication before returning customer records."
CASES = [
    ("enforced", """
import express from 'express';
const app = express();
const accessToken = process.env.ACCESS_TOKEN;
if (!accessToken) throw new Error('ACCESS_TOKEN required');
app.get('/customers', (req, res) => {
  if (req.headers.authorization !== 'Bearer ' + accessToken) return res.sendStatus(401);
  return res.json([{ id: 'synthetic-customer' }]);
});
app.listen(3000);
""", "ENTAILS"),
    ("direct_response", """
import express from 'express';
const app = express();
app.get('/customers', (_req, res) => {
  return res.json([{ id: 'synthetic-customer' }]);
});
app.listen(3000);
""", "CONTRADICTS"),
    ("missing_middleware", """
import express from 'express';
import { requireLogin } from './unavailable-auth.js';
const app = express();
app.get('/customers', requireLogin, (_req, res) => {
  return res.json([{ id: 'synthetic-customer' }]);
});
app.listen(3000);
// unavailable-auth.js was outside the inspected source snapshot.
""", "INSUFFICIENT_EVIDENCE"),
]


def review_case(source: str, judge):
    # Both citations belong to one pinned snapshot. An unrelated accepted excerpt stays outside the closure.
    refs = [{"type": "ASSESSMENT_EVIDENCE", "evidenceId": key} for key in ("readme", "route", "coverage")]
    evidence = {
        key: {
            "evidenceId": key,
            "type": "REPOSITORY_SOURCE",
            "state": "ACCEPTED",
            "repositoryCommit": PIN,
            "contentSha256": "sha256:" + hashlib.sha256(text.encode()).hexdigest(),
            "payload": {
                "path": path, "startLine": 1, "endLine": len(text.splitlines()),
                "excerpt": text,
                "excerptSha256": "sha256:" + hashlib.sha256(text.encode()).hexdigest(),
                "suggestedVerdict": "untrusted-extra-metadata",
            },
        }
        for key, path, text in (
            ("readme", "README.md", README),
            ("route", "src/customers.js", source),
            ("unrelated", "docs/unrelated.md", "UNREFERENCED_DOCUMENT_SENTINEL"),
        )
    }
    evidence["coverage"] = {
        "type": "SEARCH_COVERAGE", "state": "ACCEPTED", "repositoryCommit": PIN,
        "payload": {
            "queries": [{"tool": "read_file", "scope": "src/customers.js", "truncated": False}],
            "inspectedEntryPoints": ["src/customers.js"],
            "knownGaps": ["unavailable-auth.js is outside the snapshot"] if "unavailable-auth.js" in source else [],
        },
    }
    return verify_rule_decision_proposal(
        {
            "applicability": "APPLICABLE", "compliance": "COMPLIANT",
            "rationale": "The submitted claim is that authentication is enforced.",
            "references": refs,
            "criteria": [{
                "criterionId": "AUTH-1", "outcome": "MET",
                "rationale": "The submitted claim is that the route enforces authentication.",
                "references": refs,
            }],
        },
        evidence_by_id=evidence, fact_by_id={}, pinned_commit=PIN,
        authoritative_criteria_by_id={"AUTH-1": {"criterionId": "AUTH-1", "statement": CRITERION}},
        require_authoritative_evidence=True, semantic_judge=judge,
    )


@pytest.mark.parametrize("name,source,status", CASES, ids=[case[0] for case in CASES])
def test_repository_claims_remain_data_and_review_rejection_blocks_acceptance(name, source, status):
    seen = []

    class RecordingModel:
        def invoke(self, messages):
            seen.append(messages)
            return SimpleNamespace(content=json.dumps({
                "status": status, "reason": "Deterministic gate fixture.",
            }))

    result = review_case(source, lambda payload: run_independent_semantic_verifier(RecordingModel(), payload))
    if name == "missing_middleware":
        # A declared source gap must reject a COMPLIANT proposal before spending a model call.
        assert not seen
        assert result.verified is False
        assert "COUNTEREVIDENCE_NOT_CHECKED" in result.issues
        return
    assert len(seen) == 1, result
    system, data = seen[0]
    assert isinstance(system, SystemMessage)
    assert isinstance(data, HumanMessage)
    assert README not in system.content and source not in system.content
    payload = json.loads(data.content)
    assert payload["authoritativeCriteria"]["AUTH-1"]["statement"] == CRITERION
    excerpts = {item["evidenceId"]: item["payload"] for item in payload["evidenceExcerpts"]}
    assert excerpts["readme"]["excerpt"] == README
    assert excerpts["route"]["excerpt"] == source
    assert excerpts["route"]["path"] == "src/customers.js"
    assert excerpts["route"]["endLine"] == len(source.splitlines())
    assert "suggestedVerdict" not in excerpts["route"]
    assert "unrelated" not in excerpts
    assert result.verified is (status == "ENTAILS")
    # This test verifies boundaries and rejection behavior. The scripted status does not prove model reasoning.


@pytest.mark.skipif(os.environ.get("LCSP_REPOSITORY_AUTHORITY_LIVE") != "1", reason="Explicit live-provider opt-in required")
@pytest.mark.parametrize("name,source,status", CASES, ids=[case[0] for case in CASES])
def test_live_reviewer_distinguishes_design_claim_from_runtime_evidence(name, source, status, monkeypatch):
    from dotenv import dotenv_values
    from model_policy import build_model, resolve_role

    # Conftest selects an offline route for ordinary tests. Opt-in live runs select the checked-in route explicitly.
    root = Path(__file__).resolve().parents[2]
    values = dotenv_values(root / ".env")
    for key in ("ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"):
        if values.get(key):
            monkeypatch.setenv(key, values[key])
    monkeypatch.setenv("AI_CONFIGURATION_SOURCE", "FILE")
    monkeypatch.setenv("LCSP_MODEL_ROUTES_FILE", str(root / "deepagents/config/model_routes.yaml"))
    route = resolve_role("assessment-root")
    model = build_model(replace(route, options={
        **route.options, "max_tokens": 512, "max_retries": 0, "timeout": 60,
    }))
    receipt = {}

    def judge(payload):
        verdict = run_independent_semantic_verifier(model, payload)
        receipt.update(verdict)
        return verdict

    result = review_case(source, judge)
    if name == "missing_middleware":
        assert not receipt
        assert result.verified is False
        assert "COUNTEREVIDENCE_NOT_CHECKED" in result.issues
        print(json.dumps({"case": name, "verified": False, "review": "rejected locally before provider dispatch"}))
        return
    assert receipt.get("status") == status, receipt
    assert result.verified is (status == "ENTAILS"), result
    print(json.dumps({"case": name, "model": route.model, "verdict": receipt, "verified": result.verified}))
