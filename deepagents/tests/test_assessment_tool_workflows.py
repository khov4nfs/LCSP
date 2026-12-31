"""EN/VI tool workflow and resume authority remain identical."""
import pytest
import json
from hashlib import sha256
from pathlib import Path

from assessment_root.tool_contracts import (
    TOOL_PLAYBOOKS_EN, TOOL_PLAYBOOKS_VI, CONTRACTS, GRAPH_CONTRACTS, describe_tool,
)
from assessment_root.agent import (
    ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI,
)
from assessment_root.skills import CATALOG, load_skill


@pytest.fixture
def isolated_english_skill_bundle(tmp_path, monkeypatch):
    """Synthetic approval exists only in this temporary, explicitly injected test dependency."""
    import runtime_instruction_bundle as runtime

    root = Path(__file__).resolve().parents[1]
    source_id = "skill." + CATALOG[0][0]
    inventory = json.loads((root / "instructions/inventory.json").read_text(encoding="utf-8"))
    entry = next(row for row in inventory["entries"] if row["sourceId"] == source_id)
    vi = (root / entry["vietnameseSourcePath"]).read_bytes()
    en = (root / entry["englishCandidatePath"]).read_bytes()
    (tmp_path / "source.vi.md").write_bytes(vi)
    (tmp_path / "runtime.en.md").write_bytes(en)
    digest = lambda value: sha256(value).hexdigest()
    aggregate = lambda content: digest(json.dumps([{"sourceId": source_id, "sha256": digest(content)}], separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    manifest = {
        "bundleSchemaVersion": "LCSP_EN_RUNTIME_BUNDLE_V1", "bundleId": "TEST_ONLY_SKILL_BUNDLE",
        "approvalStatus": "APPROVED", "approvalIdentity": "TEST_ONLY_REVIEWER", "approvalRevision": "TEST_ONLY_R1",
        "vietnameseInventorySha256": aggregate(vi), "englishBundleSha256": aggregate(en),
        "entries": [{"sourceId": source_id, "vietnameseSourcePath": "source.vi.md",
            "vietnameseSourceRevision": entry.get("vietnameseSourceRevision", "r1"), "vietnameseSourceSha256": digest(vi),
            "englishRuntimePath": "runtime.en.md", "englishRuntimeSha256": digest(en)}],
    }
    path = tmp_path / "test-only-manifest.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    bundle = runtime.ApprovedEnglishRuntimeBundle.load(tmp_path, path, expected_entry_ids={source_id},
        approval_verifier=lambda value: value["approvalIdentity"] == "TEST_ONLY_REVIEWER" and value["approvalRevision"] == "TEST_ONLY_R1")
    monkeypatch.setattr(runtime, "production_runtime_bundle", lambda: bundle)
    return bundle


def test_critical_tool_workflow_has_two_locales_and_no_schema_change():
    assert TOOL_PLAYBOOKS_EN.keys() == TOOL_PLAYBOOKS_VI.keys()
    assert set(TOOL_PLAYBOOKS_EN) == set(CONTRACTS) | set(GRAPH_CONTRACTS)
    assert len(TOOL_PLAYBOOKS_EN) == 22
    for name in TOOL_PLAYBOOKS_EN:
        for locale, keys in [("en", ("WHEN:", "READ:", "NEXT:", "FAILURE:")),
                             ("vi", ("KHI DÙNG:", "ĐỌC:", "TIẾP:", "LỖI:"))]:
            text = describe_tool(name, "Canonical typed API arguments", locale)
            assert text.startswith("Canonical typed API arguments")
            assert "TOOL WORKFLOW (non-normative)" in text
            assert all(token in text for token in keys)


def test_tool_instructions_do_not_grant_authority():
    for locale in ["en", "vi"]:
        context = describe_tool("get_assessment_context", "API query", locale)
        answer = describe_tool("submit_rule_decision", "API mutation", locale)
        human = describe_tool("open_human_request", "HITL interrupt", locale)
        assert ("checkpoint memory" in context if locale == "en" else "checkpoint memory" in context)
        assert ("HITL" in answer)
        assert ("legal verdict" in human if locale == "en" else "phán quyết pháp lý" in human)


@pytest.mark.parametrize("locale", ["en", "vi"])
def test_compaction_and_resume_keep_selected_locale_and_canonical_ids(locale, isolated_english_skill_bundle):
    root = ROOT_INSTRUCTIONS if locale == "en" else ROOT_INSTRUCTIONS_VI
    for key in ["get_assessment_context", "open_human_request",
                "cite_repository_source", "SELECTED_RULES", "FULL_RULE_SET"]:
        assert key in root
    for key in ["get_assessment_context", "submit_rule_decision"]:
        assert key in TOOL_PLAYBOOKS_EN and key in TOOL_PLAYBOOKS_VI
    # Presentation locale never selects model instruction language.
    skill = load_skill(CATALOG[0][0], locale)
    assert skill["locale"] == "en" and skill["authority"] == "NON_NORMATIVE_INVESTIGATION_GUIDANCE"
    assert skill["instructions"] == isolated_english_skill_bundle.instruction("skill." + CATALOG[0][0])
    assert skill["contentSha256"] == sha256(skill["instructions"].encode("utf-8")).hexdigest()
    assert skill == load_skill(CATALOG[0][0], "vi" if locale == "en" else "en")

@pytest.mark.parametrize("locale,keywords", [
    ("en", ("WHEN:", "READ:", "NEXT:", "FAILURE:")),
    ("vi", ("KHI DÙNG:", "ĐỌC:", "TIẾP:", "LỖI:")),
])
def test_every_governed_tool_has_actionable_bounded_playbook(locale, keywords):
    contracts = {**CONTRACTS, **GRAPH_CONTRACTS}
    for name in contracts:
        result = describe_tool(name, "Canonical schema and permissions.", locale)
        assert all(label in result for label in keywords), (locale, name)
        assert "Canonical schema and permissions." in result
        assert len(result) > 100
        assert "ASSESSMENT TOOL CONTRACT:" in result
    assert describe_tool("unknown-tool", "Keep original", locale) == "Keep original"


def test_both_locales_include_explicit_no_hallucination_decision_flow():
    for root in (ROOT_INSTRUCTIONS, ROOT_INSTRUCTIONS_VI):
        assert "get_assessment_context" in root
        assert "get_pinned_rule_set" in root
        assert "get_assessment_rule" in root
        assert "open_human_request" in root
        assert "NOT_ESTABLISHED" in root
        assert "record_search_coverage" in root
        assert "request_finalization" in root
    assert "Decision transaction" in ROOT_INSTRUCTIONS
    assert "Giao dịch ra quyết định" in ROOT_INSTRUCTIONS_VI


@pytest.mark.parametrize("locale", ["en", "vi"])
def test_decision_playbook_shows_schema_valid_nested_shapes(locale):
    import re

    from pydantic import ValidationError

    from assessment_root.tools import SubmitDecisionArgs

    # T31 supplied bare IDs, prose applicability, and criterion status/evidence_ids.
    valid_top_level = {
        "assessment_rule_id": "selected-rule",
        "applicability": "APPLICABLE",
        "rationale": "The pinned implementation supports this finding.",
        "legal_context_ids": ["linked-requirement"],
        "compliance": "COMPLIANT",
    }
    with pytest.raises(ValidationError):
        SubmitDecisionArgs.model_validate({
            **valid_top_level,
            "references": ["accepted-evidence"],
            "applicability_basis": "Operative scope is established.",
            "criteria": [{"criterion_id": "criterion", "status": "MET", "evidence_ids": ["accepted-evidence"]}],
        })

    playbook = describe_tool("submit_rule_decision", "API mutation", locale)
    example = re.search(r"DECISION_ARGUMENTS: (\{[^\n]+?\}) END_DECISION_ARGUMENTS", playbook)
    assert example is not None
    packet = SubmitDecisionArgs.model_validate({**valid_top_level, **json.loads(example[1])})
    assert packet.references[0].type == "ASSESSMENT_EVIDENCE"
    assert packet.applicability_basis[0].finding == "ESTABLISHED"
    assert packet.criteria[0].outcome == "MET"
    assert "INVALID_TOOL_ARGUMENTS" in playbook


def test_registered_root_decision_tool_exposes_the_schema_checked_example():
    from types import SimpleNamespace

    from assessment_root.tools import SubmitDecisionArgs, build_root_tools

    # Building the tool requires no API call. Check the actual production registration.
    tools = build_root_tools(SimpleNamespace(client=object()))
    decision_tool = next(tool for tool in tools if tool.name == "submit_rule_decision")
    example = decision_tool.description.split("DECISION_ARGUMENTS: ", 1)[1].split(" END_DECISION_ARGUMENTS", 1)[0]
    assert decision_tool.args_schema is SubmitDecisionArgs
    assert json.loads(example)["criteria"][0]["outcome"] == "MET"
    assert "INVALID_TOOL_ARGUMENTS" in decision_tool.description


def test_submit_rule_decision_counts_zero_revision_rules_as_pending(monkeypatch, tmp_path):
    # Regression test: adopt_context initializes decision_revisions with 0 for undecided rules.
    # remainingPendingCount and nextPendingRuleIds must treat revision <= 0 as pending.
    from assessment_root.tools import build_root_tools
    from test_assessment_root_agent import FakeClient, _run

    client = FakeClient()
    rs = client.rule_set()
    rs["assessmentRules"][0]["assessmentRuleId"] = "rule-1"
    rs["assessmentRules"][0]["criteria"] = [{"criterionId": "c1", "legalRequirementIds": ["lr-1"]}]
    rs["assessmentRules"][0]["legalContextIds"] = ["lr-1"]
    rs["legalRequirements"][0]["legalRequirementId"] = "lr-1"
    rs["legalRequirements"][0]["applicabilityConditions"] = ["cond-1"]
    client.rule_set_override = rs
    base_ctx = client.context()
    base_ctx["auditRequest"] = {
        "requestId": "req-1",
        "scopeMode": "SELECTED_RULES",
        "status": "ACTIVE",
        "selectedRuleIds": ["rule-1", "rule-2", "rule-3"],
    }
    base_ctx["coverage"] = [
        {"assessmentRuleId": rid, "decisionRevision": 0, "assessmentRuleVersion": "1"}
        for rid in ["rule-1", "rule-2", "rule-3"]
    ]
    base_ctx["evidence"] = [{"evidenceId": "ev-1", "type": "REPOSITORY_SOURCE", "state": "ACCEPTED"}]
    monkeypatch.setattr(client, "context", lambda: base_ctx)
    monkeypatch.setattr(
        client,
        "post_decision",
        lambda *_a, **_kw: {"decisionRevision": 1, "assessmentRuleId": "rule-1", "verdict": "COMPLIANT"},
    )
    run = _run(tmp_path, client)
    run.rule_criterion_details = {
        "rule-1": {"c1": {"criterionId": "c1", "legalRequirementIds": ["lr-1"]}},
    }
    run.rule_elements = {
        "rule-1": {("lr-1", "APPLICABILITY_CONDITION", 1): "cond-1"},
    }
    tools = {t.name: t for t in build_root_tools(run)}
    raw = tools["submit_rule_decision"].invoke({
        "assessment_rule_id": "rule-1",
        "applicability": "APPLICABLE",
        "compliance": "COMPLIANT",
        "rationale": "The pinned implementation supports this finding.",
        "legal_context_ids": ["lr-1"],
        "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
        "applicability_basis": [],
        "criteria": [{
            "criterion_id": "c1",
            "outcome": "MET",
            "rationale": "Implemented.",
            "references": [{"type": "ASSESSMENT_EVIDENCE", "id": "ev-1"}],
        }],
    })
    result = json.loads(raw) if isinstance(raw, str) else raw

    assert result["ok"] is True, result
    assert result["remainingPendingCount"] == 2
    assert result["nextPendingRuleIds"] == ["rule-2", "rule-3"]
    # Pending IDs alone do not contain the decision contract.
    assert "get_assessment_rule" in result["nextStep"] and "decisionBinding" in result["nextStep"]


@pytest.mark.parametrize("pair", [("MET", "NOT_MET"), ("ESTABLISHED", "REFUTED")])
def test_hitl_named_consequences_keep_legacy_checkpoint_wire(pair):
    # The model supplies explicit outcomes, never ordered prose whose meaning we must guess.
    from assessment_root.tools import OpenHumanRequestArgs, build_root_tools, _impact_lines
    from langchain_core.utils.function_calling import convert_to_openai_tool
    from types import SimpleNamespace
    from pydantic import ValidationError

    args = dict(assessment_rule_id="r", question="Where?", unresolved_fact="location",
                resolution_attempts=["checked deployment"], control_type="FREE_TEXT")
    impact = dict(zip(pair, ["local", "remote"], strict=True))
    wire = [f"{key}: {value}" for key, value in impact.items()]
    # Inspect the actual provider projection. LangChain can discard Field extras.
    tool = next(t for t in build_root_tools(SimpleNamespace(client=object())) if t.name == "open_human_request")
    schema = convert_to_openai_tool(tool)["function"]["parameters"]
    assert [v["required"] for v in schema["properties"]["decision_impact"]["anyOf"]] == [
        ["MET", "NOT_MET"], ["ESTABLISHED", "REFUTED"],
    ]
    assert _impact_lines(OpenHumanRequestArgs(**args, decision_impact=impact).decision_impact) == wire
    assert OpenHumanRequestArgs(**args, decision_impact=wire).decision_impact == wire
    with pytest.raises(ValidationError):
        OpenHumanRequestArgs(**args, decision_impact={pair[0]: "local"})


def test_root_first_call_example_is_complete_without_test_supplied_fields():
    # The previously partial example required test-only defaults for a first submission.
    from types import SimpleNamespace
    from assessment_root.tools import build_root_tools, SubmitDecisionArgs

    tools = {t.name: t for t in build_root_tools(SimpleNamespace(client=object()))}
    desc = tools["submit_rule_decision"].description
    data = json.loads(desc.split("DECISION_ARGUMENTS: ")[1].split(" END_DECISION_ARGUMENTS")[0])
    packet = SubmitDecisionArgs.model_validate(data)
    assert packet.applicability == "APPLICABLE" and packet.rationale and packet.criteria[0].rationale
    assert "recommendations" in desc and "risk_basis" in desc
    assert "REFUTED" in tools["open_human_request"].description
