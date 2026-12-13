"""Provider-free instruction wiring regression; not a semantic accuracy benchmark."""
import json
import re
from pathlib import Path

import pytest

from runtime_instruction_bundle import production_runtime_bundle, registered_instruction_reference

pytestmark = pytest.mark.production_instruction_bundle

ROOT = Path(__file__).resolve().parents[1]


def test_registered_model_instructions_do_not_expose_legacy_scope_modes():
    entries = json.loads((ROOT / "instructions/inventory.json").read_text(encoding="utf-8"))["entries"]
    active = production_runtime_bundle(fresh=True)
    mode = re.compile(r"\b(?:FULL_SOURCE|DEVELOPMENT_ONLY)\b", re.IGNORECASE)

    # Check the resolved English runtime as well as the registered Vietnamese sources.
    for entry in entries:
        source_id = entry["sourceId"]
        assert mode.search(active.instruction(source_id)) is None, source_id
        assert mode.search((ROOT / entry["vietnameseSourcePath"]).read_text(encoding="utf-8")) is None, source_id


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
    assert "Assess only rules authorized by the API, including historical pins" in root
    assert "Determine the regulated actor, lifecycle stage, operative action, qualifiers and exceptions from the pinned rule" in root
    assert "Do not infer NOT_APPLICABLE or NON_COMPLIANT merely from missing evidence" in root
    assert "use the existing human-fact path" in root
    assert "can be requested as a document or reference" not in root
    assert "Có thể xin tài liệu hoặc số tham chiếu" not in (ROOT / "assessment_root/instructions.vi.md").read_text(encoding="utf-8")
    researcher = english("repository-researcher.system")
    assert "production configuration" in _norm_ws(researcher)
    # The researcher records external limits and gaps for Root; it never asks customers or decides the verdict.
    assert "do not ask customers or decide applicability or compliance" in _norm_ws(researcher)
    assert "observation time of its evidence" in english("skill.assessment-system-boundaries")
    selected = english("preparation.selected")
    assert "LCSP evaluates software and AI systems across development, deployment, and operation" in selected
    assert "NO_REQUIREMENT" in selected
    assert "semanticValidation" in selected


def test_runtime_bundle_assigns_risk_dependent_scope_to_root_before_hitl():
    bundle = production_runtime_bundle()
    root = bundle.instruction("assessment-root.system")
    guidance = bundle.instruction("assessment-tool.open_human_request.guidance")
    skill = bundle.instruction("skill.assessment-system-boundaries")

    assert "evaluate that predicate during rule investigation" in root
    assert "SELECTED_RULES runs" in root
    assert "Follow fetch, curl, generic HTTP clients" in root
    assert "configured gateways and proxy routes" in _norm_ws(bundle.instruction("repository-researcher.system"))
    assert "recommended=true" in guidance and "MULTI_SELECT" in guidance
    assert "Trace decision authority from the entrypoint to the state change" in root
    assert "enforced approval or bypass" in bundle.instruction("repository-researcher.system")
    assert "Root evaluates the rule’s applicability, compliance and risk itself." in guidance
    assert "AUDIT_JUDGMENT_REQUIRES_ROOT" in guidance
    assert "pinned classification conditions and exceptions during rule investigation" in skill
