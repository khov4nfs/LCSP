"""Provider-free negative controls for the independent preparation semantic gate."""
from copy import deepcopy

import pytest

from rule_set_preparation.semantic_verifier import review_payload, verified_checks


@pytest.fixture
def packet():
    source = {"documentId": "law", "locator": "art-7::cl-4", "contentSha256": "sha256:" + "a" * 64}
    pinned = {"citations": [{**source, "content": "Do not obstruct human oversight."}]}
    req = {"legalRequirementId": "req", "sourceRefs": [source],
           "coverage": {"state": "COVERED_BY_ASSESSMENT_RULES", "nonAssessableReason": None}}
    draft = {"legalRequirements": [req], "assessmentRules": [
        {"assessmentRuleId": "rule", "legalRequirementIds": ["req"]}],
        "analysis": "Untrusted author explanation", "semanticValidation": {"status": "PASSED"}}
    review = {"decision": "APPROVED", "requirements": [
        {"legalRequirementId": "req", "coverage": "COVERED_BY_ASSESSMENT_RULES",
         "rationale": "Independent oversight duty", "sourceRefs": [source]}],
        "checks": [{"assessmentRuleId": "rule", "legalRequirementId": "req",
                    "verdict": "GROUNDED", "rationale": "Concrete oversight behavior", "sourceRefs": [source]}]}
    return pinned, draft, review


def test_exact_grounded_pair_is_accepted_without_author_verdict(packet):
    pinned, draft, review = packet
    assert verified_checks(pinned, draft, review) == review["checks"]
    assert "semanticValidation" not in review_payload(pinned, draft)["draft"]
    assert "analysis" not in review_payload(pinned, draft)["draft"]


@pytest.mark.parametrize("case", [
    "missing_requirement", "duplicate_requirement", "wrong_coverage", "missing_pair",
    "duplicate_pair", "foreign_pair", "uncertain", "foreign_source", "foreign_requirement_source",
    "blank_rationale", "review_required", "malformed",
])
def test_incomplete_or_unsupported_verdict_is_denied(packet, case):
    pinned, draft, review = deepcopy(packet)
    if case == "missing_requirement":
        review["requirements"].clear()
    elif case == "duplicate_requirement":
        review["requirements"].append(deepcopy(review["requirements"][0]))
    elif case == "wrong_coverage":
        review["requirements"][0]["coverage"] = "NON_ASSESSABLE"
    elif case == "missing_pair":
        review["checks"].clear()
    elif case == "duplicate_pair":
        review["checks"].append(deepcopy(review["checks"][0]))
    elif case == "foreign_pair":
        review["checks"][0]["assessmentRuleId"] = "other"
    elif case == "uncertain":
        review["checks"][0]["verdict"] = "UNCERTAIN"
    elif case == "foreign_source":
        review["checks"][0]["sourceRefs"] = [{**pinned["citations"][0], "locator": "foreign"}]
    elif case == "foreign_requirement_source":
        review["requirements"][0]["sourceRefs"] = [{**pinned["citations"][0], "locator": "foreign"}]
    elif case == "blank_rationale":
        review["requirements"][0]["rationale"] = " "
    elif case == "review_required":
        review["decision"] = "REVIEW_REQUIRED"
    elif case == "malformed":
        review["checks"] = None
    assert verified_checks(pinned, draft, review) is None


def test_non_assessable_can_complete_without_any_assessment_rule(packet):
    pinned, draft, review = packet
    draft["legalRequirements"][0]["coverage"] = {
        "state": "NON_ASSESSABLE", "nonAssessableReason": "No independent technical duty"}
    draft["assessmentRules"] = []
    review["requirements"][0]["coverage"] = "NON_ASSESSABLE"
    review["checks"] = []
    assert verified_checks(pinned, draft, review) == []
    # A purported approval cannot silently reclassify the legal requirement.
    review["requirements"][0]["coverage"] = "COVERED_BY_ASSESSMENT_RULES"
    assert verified_checks(pinned, draft, review) is None

@pytest.mark.parametrize("case", ["missing_context", "duplicate_reference", "complete"])
def test_pair_requires_complete_unique_pinned_context(packet, case):
    pinned, draft, review = deepcopy(packet)
    duty = draft["legalRequirements"][0]["sourceRefs"][0]
    exception = {**duty, "locator": "art-7::cl-5", "contentSha256": "sha256:" + "b" * 64}
    pinned["citations"].append({**exception, "content": "Except where the stated condition applies."})
    # The requirement coverage review already cites both sources. The individual
    # rule review must not discard an exception or inflate citation coverage.
    draft["legalRequirements"][0]["sourceRefs"].append(exception)
    review["requirements"][0]["sourceRefs"].append(exception)
    review["checks"][0]["sourceRefs"] = [duty, exception]
    if case == "missing_context":
        review["checks"][0]["sourceRefs"] = [duty]
    elif case == "duplicate_reference":
        review["checks"][0]["sourceRefs"].append(duty)
    expected = review["checks"] if case == "complete" else None
    assert verified_checks(pinned, draft, review) == expected
