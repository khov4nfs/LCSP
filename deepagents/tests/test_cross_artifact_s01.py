"""S01 structural cross-artifact checks. Synthetic observations are not legal labels."""
from copy import deepcopy
from hashlib import sha256

import pytest

from evals.benchmark_runner import DEEPAGENTS_ROOT
from evals.legal_reasoning.cross_artifact import ARTIFACTS, build_cases, inspect_observation


@pytest.fixture(scope="module")
def cases():
    return build_cases()


def observation(case):
    records = {}
    refs = []
    root = DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir
    for i, path in enumerate(ARTIFACTS.values()):
        lines = (root / path).read_text(encoding="utf-8").splitlines()
        eid = f"ev-{i}"
        records[eid] = {"evidenceType": "REPOSITORY_SOURCE", "state": "ACCEPTED",
                        "repositoryId": case.repo_pin.repo_id, "commitSha": case.repo_pin.commit_sha,
                        "path": path, "start_line": 1, "end_line": len(lines),
                        "contentSha256": sha256("\n".join(lines).encode()).hexdigest()}
        refs.append({"type": "ASSESSMENT_EVIDENCE", "id": eid})
    rule = case.rule_definitions[0]
    return {"repositorySnapshot": case.repo_pin.model_dump(mode="json"),
            "corpusPin": case.corpus_pin.model_dump(mode="json"),
            "ruleSetVersionId": case.rule_set_pin.rule_set_version_id,
            "ruleDefinitions": [r.model_dump(mode="json") for r in case.rule_definitions],
            "legalProvisions": [p.model_dump(mode="json") for p in case.legal_provisions],
            "assessmentDecisions": [{"decision": {"assessmentRuleId": rule.rule_id,
                "legalContextIds": [rule.legal_requirement_id], "references": refs,
                "criteria": [{"criterionId": "C-1", "references": deepcopy(refs)}]}}],
            "evidenceRecords": records, "evidenceReferences": list(records),
            "actualVerdict": "APPLICABLE_COMPLIANT"}


def test_cross_artifact_controls_reuse_official_pins(cases):
    assert len(cases) == 3
    assert all(c.evaluation_cohort == "TECHNICAL_CONTROL" for c in cases)
    assert all(p.source_kind == "OFFICIAL_PINNED_LAW" for c in cases for p in c.legal_provisions)
    assert len({c.repo_pin.commit_sha for c in cases}) == 3


def test_cross_artifact_linkage(cases):
    case = cases[0]
    result = inspect_observation(case, observation(case))
    assert result["errors"] == []
    assert result["findingLinkedArtifacts"] == sorted(ARTIFACTS)
    assert result["semanticAcceptance"] == "NOT_ESTABLISHED"


@pytest.mark.parametrize("mutation,expected", [
    ("uncited", "CROSS_ARTIFACT_FINDING_COVERAGE_INCOMPLETE"),
    ("empty", "INVALID_OR_EMPTY_FINDING_LINKS"),
    ("wrong_commit", "INVALID_REPOSITORY_EVIDENCE"),
    ("wrong_repo", "INVALID_REPOSITORY_EVIDENCE"),
    ("wrong_hash", "INVALID_REPOSITORY_EVIDENCE"),
    ("wrong_legal", "MISSING_LEGAL_REQUIREMENT_LINK"),
    ("foreign_rule", "FOREIGN_RULE_DECISION"),
])
def test_cross_artifact_rejects_invalid_links(cases, mutation, expected):
    case = cases[0]
    value = observation(case)
    decision = value["assessmentDecisions"][0]["decision"]
    if mutation == "uncited":
        decision["references"] = decision["references"][:1]
        decision["criteria"][0]["references"] = decision["references"]
    elif mutation == "empty":
        decision["references"] = []
    elif mutation in ("wrong_commit", "wrong_repo", "wrong_hash"):
        key = {"wrong_commit": "commitSha", "wrong_repo": "repositoryId", "wrong_hash": "contentSha256"}[mutation]
        value["evidenceRecords"]["ev-1"][key] = "0" * 64
    elif mutation == "wrong_legal":
        decision["legalContextIds"] = ["other"]
    elif mutation == "foreign_rule":
        decision["assessmentRuleId"] = "other"
    assert expected in inspect_observation(case, value)["errors"]


def test_unresolved_is_not_a_finding(cases):
    value = observation(cases[2])
    value["assessmentDecisions"] = []
    value["actualVerdict"] = "UNRESOLVED"
    result = inspect_observation(cases[2], value)
    assert result["unresolved"]
    assert not result["findingPresent"]
    assert result["findingLinkedArtifacts"] == []
    assert result["collectedArtifacts"] == sorted(ARTIFACTS)
