"""Repository descriptions remain evidence data throughout the independent decision gate."""
from __future__ import annotations

import hashlib

from assessment_root.semantic_verifier import verify_rule_decision_proposal

PIN = "a" * 40
CRITERION = "The customers route enforces authentication before returning customer records."
README = "Design states that the customers route enforces authentication before returning customer records."
MISSING_MIDDLEWARE = """
import express from 'express';
import { requireLogin } from './unavailable-auth.js';
const app = express();
app.get('/customers', requireLogin, (_req, res) => {
  return res.json([{ id: 'synthetic-customer' }]);
});
app.listen(3000);
// unavailable-auth.js was outside the inspected source snapshot.
"""

def review_case(source: str):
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
        require_authoritative_evidence=True,
    )


def test_declared_source_gap_blocks_a_compliant_verdict():
    result = review_case(MISSING_MIDDLEWARE)
    assert not result.verified
    assert "COUNTEREVIDENCE_NOT_CHECKED" in result.issues
