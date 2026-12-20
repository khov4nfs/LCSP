"""Verify ordered assembly, fail-closed ownership and compiled runtime parity."""
import json

import pytest

from instruction_modules import compose_instruction_asset
from runtime_instruction_bundle import ApprovedEnglishRuntimeBundle, RuntimeInstructionBundleError
from runtime_instruction_bundle_build import SCHEMA_VERSION, compile_candidate


def _fixture(tmp_path):
    row = {"sourceId": "root", "vietnameseSourcePath": "vi.md",
           "englishCandidatePath": "en.md"}
    for locale, field in (("en", "englishModules"), ("vi", "vietnameseModules")):
        paths = [f"instructions/modules/{locale}/root/{name}.md"
                 for name in ("authority", "workflow")]
        row[field] = paths
        for path, content in zip(paths, ("Authority\n\n", "Workflow\n"), strict=True):
            target = tmp_path / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
        (tmp_path / f"{locale}.md").write_text("Authority\n\nWorkflow\n", encoding="utf-8")
    return row


def test_modules_are_ordered_and_compile_to_same_runtime(tmp_path):
    row = _fixture(tmp_path)
    inventory = tmp_path / "inventory.json"
    inventory.write_text(json.dumps({"schemaVersion": SCHEMA_VERSION, "entries": [row]}), encoding="utf-8")
    output = tmp_path / "compiled.json"
    manifest = compile_candidate(tmp_path, inventory, output)
    assert manifest["entries"][0]["englishModules"] == row["englishModules"]
    bundle = ApprovedEnglishRuntimeBundle.load(tmp_path, output)
    assert bundle.instruction("root") == "Authority\n\nWorkflow\n"


@pytest.mark.parametrize("mutation", ["duplicate", "reorder", "foreign", "blank", "missing", "stale"])
def test_malformed_modules_fail_closed(tmp_path, mutation):
    row = _fixture(tmp_path)
    if mutation == "duplicate":
        row["englishModules"].append(row["englishModules"][0])
    elif mutation == "reorder":
        row["englishModules"].reverse()
    elif mutation == "foreign":
        row["englishModules"][0] = row["vietnameseModules"][0]
    elif mutation == "blank":
        (tmp_path / row["englishModules"][0]).write_text(" ", encoding="utf-8")
    elif mutation == "missing":
        (tmp_path / row["englishModules"][0]).unlink()
    else:
        (tmp_path / "en.md").write_text("Stale", encoding="utf-8")
    with pytest.raises(RuntimeInstructionBundleError):
        compose_instruction_asset(tmp_path, row, "en", mirror_key="englishCandidatePath")


@pytest.mark.parametrize(
    ("source_id", "review_instruction"),
    [
        ("assessment-root.system", "assess the absence of the prohibited action in the criterion"),
        ("assessment-root.semantic-verifier", "PROHIBITION_SCOPE_CONFLATED_WITH_CRITERION"),
    ],
)
def test_prohibition_scope_guidance_reaches_registered_runtime(source_id, review_instruction):
    # The recorded impersonation decision used absence of the prohibited action to refute scope.
    from runtime_instruction_bundle import registered_instruction_reference

    instruction = registered_instruction_reference().instruction(source_id)
    assert "PROHIBITION" in instruction
    assert "OPERATIVE_SCOPE" in instruction
    assert review_instruction in instruction


def test_actual_inventory_composes_all_bilingual_assets_without_changing_runtime(tmp_path):
    from instruction_source_inventory import ROOT, INVENTORY, validate_inventory
    from runtime_instruction_bundle import registered_instruction_reference

    inventory = validate_inventory()
    reference = registered_instruction_reference()
    composed = [row for row in inventory["entries"] if "englishModules" in row]
    # All registered source identities must have a canonical bilingual owner.
    assert len(composed) == len(inventory["entries"])
    assert all(row["englishModules"] and row["vietnameseModules"] for row in composed)
    assert {"assessment-root.system", "repository-researcher.system", "preparation.common",
            "preparation.authoring", "preparation.discovery", "preparation.direct",
            "preparation.selected", "preparation.semantic-review", "preparation.development-overlay",
            "assessment-root.semantic-verifier"} <= {row["sourceId"] for row in composed}
    for row in composed:
        assert reference.instruction(row["sourceId"]) == (
            ROOT / row["englishCandidatePath"]
        ).read_text(encoding="utf-8")
        assert compose_instruction_asset(ROOT, row, "vi", mirror_key="vietnameseSourcePath") == (
            ROOT / row["vietnameseSourcePath"]
        ).read_text(encoding="utf-8")
    manifest = tmp_path / "manifest.json"
    compile_candidate(ROOT, INVENTORY, manifest)
    compiled = ApprovedEnglishRuntimeBundle.load(ROOT, manifest)
    assert compiled.entries.keys() == reference.entries.keys()
    assert all(compiled.instruction(key) == reference.instruction(key) for key in reference.entries)



def test_packaged_skill_mirror_must_equal_canonical_modules(tmp_path):
    row = _fixture(tmp_path)
    row["sourceId"] = "skill.example"
    for locale, field in (("en", "englishModules"), ("vi", "vietnameseModules")):
        old = tmp_path / "instructions" / "modules" / locale / "root"
        old.rename(old.with_name("skill.example"))
        row[field] = [path.replace("/root/", "/skill.example/") for path in row[field]]
    package = tmp_path / "skills" / "example" / "SKILL.md"
    package.parent.mkdir(parents=True)
    package.write_text("Authority\n\nWorkflow\n", encoding="utf-8")
    assert compose_instruction_asset(tmp_path, row, "en", mirror_key="englishCandidatePath") == package.read_text(encoding="utf-8")
    package.write_text("Drift", encoding="utf-8")
    with pytest.raises(RuntimeInstructionBundleError, match="INSTRUCTION_MODULE_MIRROR_DRIFT"):
        compose_instruction_asset(tmp_path, row, "en", mirror_key="englishCandidatePath")
    # Regeneration reads canonical modules without treating a stale mirror as input.
    assert compose_instruction_asset(tmp_path, row, "en", mirror_key="englishCandidatePath", verify_mirror=False) == "Authority\n\nWorkflow\n"


@pytest.mark.parametrize("body", ['{"a":1,"a":2}', '{"a":', '[]'])
def test_json_catalog_modules_fail_closed_even_with_matching_mirror(tmp_path, body):
    row = _fixture(tmp_path)
    row["englishModuleFormat"] = "JSON_OBJECT"
    row["englishModules"] = row["englishModules"][:1]
    (tmp_path / row["englishModules"][0]).write_text(body, encoding="utf-8")
    (tmp_path / "en.md").write_text(body, encoding="utf-8")
    with pytest.raises(RuntimeInstructionBundleError, match="INSTRUCTION_MODULE_JSON_"):
        compose_instruction_asset(tmp_path, row, "en", mirror_key="englishCandidatePath")


def test_compiled_catalog_preserves_key_boundaries_and_format(tmp_path):
    row = _fixture(tmp_path)
    row["englishModuleFormat"] = "JSON_OBJECT"
    parts = ('{"first":"a", ', '"second":"b"}')
    # JSON is composed only after all fragments are read, including separators.
    for path, part in zip(row["englishModules"], parts, strict=True):
        (tmp_path / path).write_text(part, encoding="utf-8")
    (tmp_path / "en.md").write_text("".join(parts), encoding="utf-8")
    inventory = tmp_path / "inventory.json"
    inventory.write_text(json.dumps({"schemaVersion": SCHEMA_VERSION, "entries": [row]}), encoding="utf-8")
    output = tmp_path / "compiled.json"
    manifest = compile_candidate(tmp_path, inventory, output)
    assert manifest["entries"][0]["englishModuleFormat"] == "JSON_OBJECT"
    assert json.loads(ApprovedEnglishRuntimeBundle.load(tmp_path, output).instruction("root")) == {"first": "a", "second": "b"}


def test_production_inventory_rejects_missing_module_declarations(tmp_path):
    from instruction_source_inventory import ROOT, INVENTORY, validate_inventory

    inventory = json.loads(INVENTORY.read_text(encoding="utf-8"))
    inventory["entries"][0].pop("englishModules")
    inventory["entries"][0].pop("vietnameseModules")
    target = tmp_path / "inventory.json"
    target.write_text(json.dumps(inventory), encoding="utf-8")
    with pytest.raises(RuntimeInstructionBundleError, match="INSTRUCTION_MODULE_BILINGUAL_PAIR_REQUIRED"):
        validate_inventory(ROOT, target)


def test_question_tool_and_schema_guidance_agree_with_single_question_gate():
    from instruction_source_inventory import ROOT, INVENTORY

    inventory = json.loads(INVENTORY.read_text(encoding="utf-8"))
    entries = {row["sourceId"]: row for row in inventory["entries"]}
    for identity, key in (
        ("assessment-tools.upstream", "open_human_requests_batch"),
        ("tools.schema-guidance", "OpenHumanRequestsBatchArgs.requests"),
    ):
        row = entries[identity]
        en = json.loads(compose_instruction_asset(ROOT, row, "en", mirror_key="englishCandidatePath"))[key]
        vi = json.loads(compose_instruction_asset(ROOT, row, "vi", mirror_key="vietnameseSourcePath"))[key]
        assert "Legacy checkpoint replay only" in en and "open_human_request" in en
        assert "checkpoint cũ" in vi and "open_human_request" in vi
