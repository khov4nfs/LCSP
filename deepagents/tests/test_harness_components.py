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
    instruction_content_digest, production_runtime_bundle, registered_instruction_reference, root_research_instruction_scope,
)

pytestmark = pytest.mark.production_instruction_bundle


@pytest.mark.parametrize("component", ROOT_COMPONENTS)
def test_only_declared_component_entries_change(component):
    baseline = registered_instruction_reference()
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
    baseline = registered_instruction_reference()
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
    baseline = registered_instruction_reference()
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
    baseline = registered_instruction_reference()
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
    baseline = registered_instruction_reference()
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

    baseline = registered_instruction_reference()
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


@pytest.mark.parametrize("optimized", [False, True])
def test_native_component_calls_use_scoped_skills_child_and_memory(tmp_path, optimized):
    from assessment_root.agent import create_assessment_root_agent
    from assessment_root.learning import HEURISTIC_AUTHORITY, LEARNING_NAMESPACE, promote_reviewed_heuristic
    from assessment_root.researcher import RESEARCHER_NAME
    from assessment_root.tools import ROOT_TOOL_NAMES
    from langchain_core.messages import AIMessage, SystemMessage
    from langgraph.checkpoint.memory import InMemorySaver
    from langgraph.store.memory import InMemoryStore
    from test_assessment_root_agent import FakeClient, RootScriptedModel, _call, _run, complete_root_messages
    from tests.test_assessment_learning import PROPOSAL, REVIEW_KEY, signature

    baseline = registered_instruction_reference()
    production_before = production_runtime_bundle(fresh=True)
    bundle = build_component_bundle(baseline, instruction_content_digest(baseline),
                                    ROOT_COMPONENTS if optimized else ())
    store = InMemoryStore()
    heuristic = promote_reviewed_heuristic(store, PROPOSAL, signature(PROPOSAL), REVIEW_KEY)
    # A private namespace must never be visible to generic learning retrieval.
    store.put(("assessment-private", "fixture"), "secret", {"summary": "PRIVATE_MEMORY_CANARY search coverage"})
    before = [item.value for item in store.search(LEARNING_NAMESPACE)]
    client = FakeClient()
    run = _run(tmp_path, client)
    todo = {"content": "Inspect pinned retention source", "status": "in_progress"}
    model = RootScriptedModel(responses=[
        _call("write_todos", {"todos": [todo]}, "plan"),
        _call("list_assessment_skills", {}, "list-skills"),
        *[_call("load_assessment_skill", {"name": name}, f"skill-{index}")
          for index, name in enumerate(sorted(ALLOWED))],
        _call("retrieve_shared_heuristics", {"query": "search coverage"}, "memory"),
        _call("task", {"description": "Inspect the pinned retention file", "subagent_type": RESEARCHER_NAME}, "delegate"),
        _call("read_file", {"file_path": "/src/retention.py", "offset": 0, "limit": 20}, "child-read"),
        AIMessage(content="Candidate observation only: retention source read."),
        _call("write_todos", {"todos": [{**todo, "status": "completed"}]}, "plan-done"),
        *complete_root_messages(),
    ])
    with root_research_instruction_scope(bundle, instruction_content_digest(bundle)):
        agent = create_assessment_root_agent(
            run=run, model=model, governance=(), graph_tools=[], checkpointer=InMemorySaver(), store=store,
        )
        output = agent.invoke({"messages": [{"role": "user", "content": "Investigate pinned source."}]},
                              config={"configurable": {"thread_id": run.thread_id}})
        expected = {name: digest(bundle.instruction("skill." + name)) for name in ALLOWED}
        assert run.used_skill_hashes == expected
        assert run.prompt_manifest["availableSkillsSha256"] == expected
        assert run.prompt_manifest["selectedSkillsSha256"] == expected
        memory = [str(message.content) for message in output["messages"]
                  if getattr(message, "name", None) == "retrieve_shared_heuristics"]
        assert len(memory) == 1 and heuristic in memory[0] and HEURISTIC_AUTHORITY in memory[0]
        assert "PRIVATE_MEMORY_CANARY" not in memory[0]
        child_turns = [
            index for index, messages in enumerate(model.prompts)
            if any(isinstance(message, SystemMessage)
                   and bundle.instruction("repository-researcher.system") in str(message.content)
                   for message in messages)
        ]
        assert child_turns
        # Researchers may split their own work, so they hold the task tool but no governed Root tool.
        assert all("task" in model.bound_tool_names[index]
                   and not (set(model.bound_tool_names[index]) & set(ROOT_TOOL_NAMES)) for index in child_turns)
        root_receipt = run.prompt_manifest["toolDescriptionsSha256"]
        assert root_receipt["task"] == resolved_tool_hashes(bundle)["task"]
        assert root_receipt["retrieve_shared_heuristics"] == resolved_tool_hashes(bundle)["retrieve_shared_heuristics"]
        assert not model.responses
    assert [item.value for item in store.search(LEARNING_NAMESPACE)] == before
    assert production_runtime_bundle().instruction("repository-researcher.system") == production_before.instruction("repository-researcher.system")


def test_component_rehearsal_requires_local_research_scope(tmp_path):
    from evals.benchmark_runner import run_benchmark
    from evals.benchmark_schema import RunConfig

    with pytest.raises(ValueError, match="REHEARSAL_REQUIRES_OFFLINE_SCOPE"):
        run_benchmark(cases=[], config=RunConfig(mode="SCRIPTED", split="DEV"),
                      output_dir=tmp_path / "not-created", research_component_rehearsal=True)
    assert not (tmp_path / "not-created").exists()


def test_preparation_claim_author_factory_consumes_component_bundle(monkeypatch):
    import rule_set_preparation.agent as module
    from rule_set_preparation.tools import RuleSetPreparationContext

    baseline = registered_instruction_reference()
    candidate = build_component_bundle(baseline, instruction_content_digest(baseline),
                                       PREPARATION_COMPONENTS, preparation=True)
    monkeypatch.setattr(module, "preparation_filesystem", lambda *args, **kwargs: object())
    monkeypatch.setattr(module, "governed_summarization_middleware", lambda *args, **kwargs: object())
    context = RuleSetPreparationContext(run_id="offline", api=object(), response_language="en")
    with root_research_instruction_scope(baseline, instruction_content_digest(baseline)):
        original = module.claim_author_subagent(context=context, model=object(), backend=object(), budget=object())
    with root_research_instruction_scope(candidate, instruction_content_digest(candidate)):
        child = module.claim_author_subagent(context=context, model=object(), backend=object(), budget=object())
        assert candidate.instruction("claim-author.system") in child["system_prompt"]
        assert child["system_prompt"] != original["system_prompt"]
        assert child["name"] == original["name"] == "claim-author"
        assert child["mode"] == original["mode"] == "isolated"
        assert {tool.name for tool in child["tools"]} == {tool.name for tool in original["tools"]}
        assert {tool.name for tool in child["tools"]} <= {"commit_claims", "list_preparation_skills", "load_preparation_skill"}


def test_claim_author_summary_keeps_child_role_and_summary_feature(monkeypatch):
    import rule_set_preparation.agent as module
    from rule_set_preparation.tools import RuleSetPreparationContext
    from middleware.usage_metering import AgentRoleMiddleware, active_agent_role, active_model_operation

    captured = []
    def summary(model, **kwargs):
        middleware = AgentRoleMiddleware(kwargs["role"], operation_type="SUMMARIZATION")
        captured.append(middleware)
        return middleware
    monkeypatch.setattr(module, "preparation_filesystem", lambda *args, **kwargs: object())
    monkeypatch.setattr(module, "governed_summarization_middleware", summary)
    context = RuleSetPreparationContext(run_id="offline", api=object(), response_language="en")
    baseline = registered_instruction_reference()
    with root_research_instruction_scope(baseline, instruction_content_digest(baseline)):
        child = module.claim_author_subagent(context=context, model=object(), backend=object(), budget=object())
    assert captured[0] in child["middleware"]
    observed = captured[0].wrap_model_call(object(), lambda request: (active_agent_role(), active_model_operation()))
    assert observed == ("claim-author", "SUMMARIZATION")
    assert active_agent_role() is None
    assert active_model_operation() is None


def test_unified_root_composition_spans_prompt_and_components():
    from harness_optimization.components import UNIFIED_ROOT_COMPONENTS
    from harness_optimization.registry import ResearchVersion
    baseline = registered_instruction_reference()
    base = instruction_content_digest(baseline)
    candidate = build_component_bundle(baseline, base, UNIFIED_ROOT_COMPONENTS)
    assert set(component_diff(baseline, candidate)) == {
        edit.entry for component in UNIFIED_ROOT_COMPONENTS for edit in CATALOG[component]
    }
    assert candidate.instruction("assessment-root.system").startswith(baseline.instruction("assessment-root.system"))
    assert candidate.instruction("repository-researcher.system") != baseline.instruction("repository-researcher.system")
    assert instruction_content_digest(candidate) == instruction_content_digest(
        build_component_bundle(baseline, base, tuple(reversed(UNIFIED_ROOT_COMPONENTS))))
    record = ResearchVersion(component="ASSESSMENT_ROOT", base_bundle=base,
                             resolved_bundle=instruction_content_digest(candidate), common_pins="a" * 64,
                             parent="b" * 64, guidance=tuple("root_component_" + item.value for item in UNIFIED_ROOT_COMPONENTS))
    assert len(record.guidance) == 8
