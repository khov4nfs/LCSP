"""Instruction loading without reviewer approval or SHA-256 requirements."""
import json
from pathlib import Path
import pytest
from runtime_instruction_bundle import (
    ApprovedEnglishRuntimeBundle,
    RuntimeInstructionBundleError,
    production_runtime_bundle,
)


def write_bundle(tmp_path, *, source="Nguồn tiếng Việt", english="English instruction", disabled=False):
    (tmp_path / "source.vi.md").write_text(source, encoding="utf-8")
    (tmp_path / "runtime.en.md").write_text(english, encoding="utf-8")
    payload = {
        "bundleSchemaVersion": "LCSP_EN_RUNTIME_BUNDLE_V1",
        "bundleId": "bundle-1",
        "approvalRequired": False,
        "entries": [{
            "sourceId": "root",
            "vietnameseSourcePath": "source.vi.md",
            "englishRuntimePath": "runtime.en.md",
        }],
    }
    if disabled:
        payload["approvalStatus"] = "REVOKED"
    path = tmp_path / "bundle.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_bundle_loads_without_human_approval_and_hashes(tmp_path):
    bundle = ApprovedEnglishRuntimeBundle.load(
        tmp_path, write_bundle(tmp_path), expected_entry_ids={"root"}
    )
    assert bundle.instruction("root") == "English instruction"
    assert bundle.manifest_metadata()["approvalRequired"] is False
    assert "runtimeInstructionSha256" not in bundle.manifest_metadata()


def test_edit_english_without_digest_update_is_allowed(tmp_path):
    path = write_bundle(tmp_path)
    (tmp_path / "runtime.en.md").write_text("Changed instruction", encoding="utf-8")
    bundle = ApprovedEnglishRuntimeBundle.load(tmp_path, path)
    assert bundle.instruction("root") == "Changed instruction"


def test_change_vietnamese_without_human_approval_is_allowed(tmp_path):
    path = write_bundle(tmp_path)
    (tmp_path / "source.vi.md").write_text("Nguồn tiếng Việt cập nhật", encoding="utf-8")
    assert ApprovedEnglishRuntimeBundle.load(tmp_path, path).instruction("root")


def test_root_starts_with_product_context_before_rule_specific_external_questions():
    # Check the actual runtime assets so edits to reference-only prompts cannot
    # leave the startup or HITL instructions on the old operations-first path.
    bundle = production_runtime_bundle(fresh=True)
    startup = bundle.instruction("assessment-root.resume")
    system = bundle.instruction("assessment-root.system")
    guidance = bundle.instruction("assessment-tool.open_human_request.guidance")
    assert "reuse accepted Discovery answers" in startup
    assert system.index("## Initial product context") < system.index("## Decision transaction")
    initial = system.split("## Initial product context", 1)[1].split("\n## ", 1)[0]
    assert "intended users, business workflow, or use of AI output" in initial
    assert "A material, answerable external fact" in initial
    assert "Never request bulk dossiers" in initial
    assert "legalContextGate" in system
    assert "after the initial repository pass" in guidance
    assert "production login-log retention" not in system
    transaction = system.split("## Decision transaction", 1)[1].split("\n## ", 1)[0]
    # The selected rule supplies evaluation criteria. Only a decision-relevant gap calls for the exact pinned provision.
    assert "Start from the pinned Assessment Rule" in transaction
    assert "only when a precise, decision-relevant gap remains" in transaction
    assert "Investigate independent selected rules concurrently" in transaction
    # Each ready rule can reach the governed write while another remains under investigation.
    assert "submit it as soon as it is ready" in transaction
    assert "Batch submissions only for rules already ready together" in system
    assert "reuse its accepted evidence ID for every supported finding" in system
    # The direct path still needs the accepted coverage required by the decision gate.
    assert "Record and cite a complete `SEARCH_COVERAGE`" in transaction
    assert "including positive findings" in transaction


def test_rejects_missing_or_unsafe_assets_and_duplicates(tmp_path):
    path = write_bundle(tmp_path)
    with pytest.raises(RuntimeInstructionBundleError, match="SOURCE_INVENTORY_MISMATCH"):
        ApprovedEnglishRuntimeBundle.load(tmp_path, path, expected_entry_ids={"root", "other"})
    manifest = json.loads(path.read_text(encoding="utf-8"))
    manifest["entries"][0]["englishRuntimePath"] = "../outside.md"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(RuntimeInstructionBundleError, match="RUNTIME_MISSING_OR_INVALID"):
        ApprovedEnglishRuntimeBundle.load(tmp_path, path)
    manifest["entries"][0]["englishRuntimePath"] = "runtime.en.md"
    manifest["entries"].append(dict(manifest["entries"][0]))
    path.write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(RuntimeInstructionBundleError, match="DUPLICATE_SOURCE_ID"):
        ApprovedEnglishRuntimeBundle.load(tmp_path, path)


def test_disabled_or_empty_english_instruction_fails_closed(tmp_path):
    path = write_bundle(tmp_path, disabled=True)
    with pytest.raises(RuntimeInstructionBundleError, match="REVOKED"):
        ApprovedEnglishRuntimeBundle.load(tmp_path, path)
    path = write_bundle(tmp_path, english=" ")
    with pytest.raises(RuntimeInstructionBundleError, match="RUNTIME_MISSING_OR_INVALID"):
        ApprovedEnglishRuntimeBundle.load(tmp_path, path)
