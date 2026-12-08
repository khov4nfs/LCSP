"""Provider-free instruction wiring regression; not a semantic accuracy benchmark."""
import json
from pathlib import Path

import pytest

from runtime_instruction_bundle import production_runtime_bundle, registered_instruction_reference

pytestmark = pytest.mark.production_instruction_bundle

ROOT = Path(__file__).resolve().parents[1]


def _norm_ws(text: str) -> str:
    return " ".join(text.split())


def test_registered_scope_guidance_preserves_historical_and_evidence_authority():
    # Verify the actual registered runtime assets and live runtime bundle, rather than only legacy Markdown.
    entries = {
        row["sourceId"]: row
        for row in json.loads((ROOT / "instructions/inventory.json").read_text(
            encoding="utf-8"
        ))["entries"]
    }
    bundle = production_runtime_bundle()
    reference = registered_instruction_reference()

    def english(source_id):
        candidate = (ROOT / entries[source_id]["englishCandidatePath"]).read_text(
            encoding="utf-8"
        )
        assert _norm_ws(reference.instruction(source_id)) == _norm_ws(candidate)
        active = bundle.instruction(source_id)
        # The owner-reviewed overlay is append-only for these text instructions.
        assert active.startswith(candidate)
        return active

    root = english("assessment-root.system")
    assert "canonical product scope is software and AI development activities" in root
    assert "historical rule-set pin, including FULL_SOURCE" in root
    assert "Do not infer NOT_APPLICABLE or NON_COMPLIANT merely from missing evidence" in root
    assert "use the existing human-fact path" in root
    researcher = english("repository-researcher.system")
    assert "production configuration" in _norm_ws(researcher)
    assert "without asking customers or deciding applicability or compliance" in _norm_ws(researcher)
    assert "without asking customers or deciding applicability or compliance" in researcher
    assert "observation time of its evidence" in english("skill.assessment-system-boundaries")
    selected = english("preparation.selected")
    assert "LCSP evaluates software and AI systems across development, deployment, and operation" in selected
    assert "NO_REQUIREMENT" in selected
    assert "semanticValidation" in selected
