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


def test_actual_inventory_composes_all_bilingual_assets_without_changing_runtime(tmp_path):
    from instruction_source_inventory import ROOT, INVENTORY, validate_inventory
    from runtime_instruction_bundle import registered_instruction_reference

    inventory = validate_inventory()
    reference = registered_instruction_reference()
    composed = [row for row in inventory["entries"] if "englishModules" in row]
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
