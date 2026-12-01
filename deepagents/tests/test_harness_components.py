"""Prove component overlays reach canonical runtime consumers without changing permissions."""
from __future__ import annotations

import json

import pytest

from assessment_root.researcher import researcher_subagent
from assessment_root.skills import ALLOWED, list_skills, load_skill
from evals.harness_component_probe import resolved_tool_hashes, run_component_probe
from evals.run_manifest import digest
from harness_optimization.components import (
    CATALOG, ROOT_COMPONENTS, PREPARATION_COMPONENTS, Component, build_component_bundle, component_diff,
)
from middleware.approved_instructions import approved_tool_specs
from rule_set_preparation.preparation_skills import read_preparation_skill
from runtime_instruction_bundle import (
    instruction_content_digest, production_runtime_bundle, root_research_instruction_scope,
)

pytestmark = pytest.mark.production_instruction_bundle


@pytest.mark.parametrize("component", ROOT_COMPONENTS)
def test_only_declared_component_entries_change(component):
    baseline = production_runtime_bundle(fresh=True)
    base = instruction_content_digest(baseline)
    candidate = build_component_bundle(baseline, base, (component,))
    assert set(component_diff(baseline, candidate)) == {edit.entry for edit in CATALOG[component]}
    assert instruction_content_digest(candidate) != base
    for edit in CATALOG[component]:
        if edit.key:
            before, after = (json.loads(bundle.instruction(edit.entry)) for bundle in (baseline, candidate))
            assert before.keys() == after.keys()
            changed_keys = {item.key for item in CATALOG[component] if item.entry == edit.entry}
            assert all(before[key] == after[key] for key in before if key not in changed_keys)
            assert after[edit.key].startswith(before[edit.key])
        else:
            assert candidate.instruction(edit.entry).startswith(baseline.instruction(edit.entry))
    assert instruction_content_digest(baseline) == base
    if component == Component.SKILLS:
        assert {edit.entry for edit in CATALOG[component] if edit.entry.startswith("skill.")} == {
            "skill." + name for name in ALLOWED
        }


def test_actual_skill_loader_and_subagent_contract():
    baseline = production_runtime_bundle(fresh=True)
    candidate = build_component_bundle(baseline, instruction_content_digest(baseline),
                                       (Component.SKILLS, Component.SUBAGENT))
    original = researcher_subagent([], middleware=())
    with root_research_instruction_scope(candidate, instruction_content_digest(candidate)):
        skill = load_skill("assessment-system-boundaries")
        assert skill["authority"] == "NON_NORMATIVE_INVESTIGATION_GUIDANCE"
        assert skill["contentSha256"] == digest(candidate.instruction("skill.assessment-system-boundaries"))
        assert skill["instructions"] != baseline.instruction("skill.assessment-system-boundaries")
        assert {item["name"] for item in list_skills()} == ALLOWED
        assert load_skill("../private")["ok"] is False
        researcher = researcher_subagent([], middleware=())
        assert researcher["system_prompt"] == candidate.instruction("repository-researcher.system")
        for key in ("name", "mode", "description", "tools", "permissions"):
            assert researcher[key] == original[key]
    assert production_runtime_bundle().instruction("repository-researcher.system") == original["system_prompt"]


def test_tool_projection_preserves_schema_and_changes_only_selected_descriptions():
    baseline = production_runtime_bundle(fresh=True)
    candidate = build_component_bundle(baseline, instruction_content_digest(baseline),
                                       (Component.TOOL_GUIDANCE, Component.DELEGATION, Component.MEMORY))
    before, after = resolved_tool_hashes(baseline), resolved_tool_hashes(candidate)
    assert {name for name in before if before[name] != after[name]} == {
        "search_code_text", "record_search_coverage", "task", "retrieve_shared_heuristics", "read_file",
    }
    spec = [{"type": "function", "function": {"name": "search_code_text", "description": "original",
             "parameters": {"type": "object", "properties": {"query": {"type": "string"}},
                            "required": ["query"], "additionalProperties": False}}}]
    old, new = (approved_tool_specs(spec, bundle)[0]["function"] for bundle in (baseline, candidate))
    assert old["parameters"] == new["parameters"]
    assert old["name"] == new["name"]
    assert old["description"] != new["description"]


def test_composition_and_invalid_mutation_fail_closed(tmp_path):
    baseline = production_runtime_bundle(fresh=True)
    base = instruction_content_digest(baseline)
    candidate = build_component_bundle(baseline, base, ROOT_COMPONENTS)
    assert set(component_diff(baseline, candidate)) == {
        edit.entry for component in ROOT_COMPONENTS for edit in CATALOG[component]
    }
    # Canonical order must not depend on editor response order.
    assert instruction_content_digest(candidate) == instruction_content_digest(
        build_component_bundle(baseline, base, tuple(reversed(ROOT_COMPONENTS))))
    for components in ((Component.CLAIM_AUTHOR,), ("scripts",), (Component.SKILLS, Component.SKILLS)):
        with pytest.raises(ValueError, match="OUTSIDE_SCOPE"):
            build_component_bundle(baseline, base, components)
    with pytest.raises(ValueError, match="BASELINE_DRIFT"):
        build_component_bundle(baseline, "0" * 64, ROOT_COMPONENTS)
    with pytest.raises(ValueError, match="BUDGET"):
        run_component_probe(tmp_path / "probe", repeats=4)
    assert not (tmp_path / "probe").exists()


def test_preparation_component_inventory_is_separate():
    baseline = production_runtime_bundle(fresh=True)
    candidate = build_component_bundle(baseline, instruction_content_digest(baseline),
                                       PREPARATION_COMPONENTS, preparation=True)
    assert set(component_diff(baseline, candidate)) == {
        edit.entry for component in PREPARATION_COMPONENTS for edit in CATALOG[component]
    }
    from rule_set_preparation.preparation_skills import _SKILLS
    assert {edit.entry for edit in CATALOG[Component.PREPARATION_SKILLS]} == {"skill." + name for name in _SKILLS}
    # The Preparation reader consumes the same registered bundle. No native
    # Preparation execution or production promotion is performed here.
    with root_research_instruction_scope(candidate, instruction_content_digest(candidate)):
        skill = read_preparation_skill("rule-preparation-material-context")
        assert skill["sha256"] == digest(candidate.instruction("skill.rule-preparation-material-context"))
        assert skill["body"] != baseline.instruction("skill.rule-preparation-material-context")


def test_native_root_receipt_binds_component_guidance(tmp_path):
    from assessment_root.agent import create_assessment_root_agent
    from langgraph.checkpoint.memory import InMemorySaver
    from test_assessment_root_agent import FakeClient, RootScriptedModel, _run, complete_root_messages

    baseline = production_runtime_bundle(fresh=True)
    candidate = build_component_bundle(baseline, instruction_content_digest(baseline),
                                       (Component.SKILLS, Component.TOOL_GUIDANCE, Component.DELEGATION))
    with root_research_instruction_scope(candidate, instruction_content_digest(candidate)):
        run = _run(tmp_path, FakeClient())
        agent = create_assessment_root_agent(
            run=run, model=RootScriptedModel(responses=complete_root_messages()),
            governance=(), graph_tools=[], checkpointer=InMemorySaver(),
        )
        agent.invoke({"messages": [{"role": "user", "content": "Assess the pinned fixture."}]},
                     config={"configurable": {"thread_id": run.thread_id}})
        receipt = run.prompt_manifest
        assert "resolved_system_message" in receipt["promptsSha256"]
        assert receipt["availableSkillsSha256"] == {
            name: digest(candidate.instruction("skill." + name)) for name in ALLOWED
        }
        expected = resolved_tool_hashes(candidate)
        for name in ("record_search_coverage", "task", "load_assessment_skill"):
            assert receipt["toolDescriptionsSha256"][name] == expected[name]


def test_component_registry_uses_closed_component_guidance(tmp_path):
    from harness_optimization.registry import DiagnosticLesson, ResearchRegistry, ResearchVersion

    registry = ResearchRegistry(tmp_path)
    baseline = ResearchVersion(component="ASSESSMENT_ROOT", base_bundle="a" * 64,
                               resolved_bundle="a" * 64, common_pins="b" * 64, guidance=())
    baseline_id = registry.put_version(baseline)
    candidate = baseline.model_copy(update={"parent": baseline_id, "resolved_bundle": "c" * 64,
                                            "guidance": ("root_component_skills", "root_component_subagent")})
    candidate_id = registry.put_version(candidate)
    lesson = DiagnosticLesson(version=candidate_id, guidance="root_component_skills",
                              evidence="d" * 64, common_pins="b" * 64)
    registry.put_lesson(lesson)
    assert registry.matching_lessons(baseline) == (lesson,)
