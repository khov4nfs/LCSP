"""Canonical bilingual assets shared by selected-preparation offline fixtures."""
import json
from pathlib import Path


def create_selected_instruction_fixture(root: Path, selected_text: str) -> Path:
    """Create a minimal production-loader-compatible inventory in the test root."""
    entries = []
    for identity, vi_text, en_text in (
        ("preparation.selected", "Hướng dẫn gốc", selected_text),
        ("preparation.semantic-review", "Kiểm chứng độc lập", "Independent reviewer fixture"),
    ):
        vi_path = f"instructions/vi/{identity.replace('.', '-')}.md"
        en_path = f"instructions/candidates/r1/{identity}.txt"
        vi_module = f"instructions/modules/vi/{identity}/01-fixture.md"
        en_module = f"instructions/modules/en/{identity}/01-fixture.md"
        # A fixture must pass the same canonical-module/mirror gate as production.
        for relative, body in ((vi_path, vi_text), (vi_module, vi_text),
                               (en_path, en_text), (en_module, en_text)):
            path = root / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(body, encoding="utf-8")
        entries.append({
            "sourceId": identity,
            "vietnameseSourcePath": vi_path,
            "englishCandidatePath": en_path,
            "vietnameseModules": [vi_module],
            "englishModules": [en_module],
        })
    (root / "instructions/inventory.json").write_text(json.dumps({
        "schemaVersion": "LCSP_EN_RUNTIME_BUNDLE_V1",
        "bundleId": "selected-instruction-fixture",
        "requiredSourceIds": [row["sourceId"] for row in entries],
        "entries": entries,
    }), encoding="utf-8")
    return root / "instructions/candidates/r1/preparation.selected.txt"


def replace_selected_instruction(mirror: Path, text: str) -> None:
    """Simulate an operator editing the canonical module and regenerating its mirror."""
    root = mirror.parents[3]
    # Both assets change; editing only the generated output must remain invalid.
    (root / "instructions/modules/en/preparation.selected/01-fixture.md").write_text(text, encoding="utf-8")
    mirror.write_text(text, encoding="utf-8")
