"""Owner-reviewed canonical runtime composition, distinct from independent legal acceptance."""
import json

import pytest

from harness_optimization.components import (
    CATALOG, UNIFIED_ROOT_COMPONENTS, UNIFIED_PREPARATION_COMPONENTS,
    build_component_bundle, component_diff,
)
from runtime_instruction_bundle import (
    instruction_content_digest, production_runtime_bundle, registered_instruction_reference,
    root_research_instruction_scope,
)
from instruction_source_inventory import INVENTORY

pytestmark = pytest.mark.production_instruction_bundle


def test_normal_runtime_uses_owner_reviewed_complete_composition():
    inventory = json.loads(INVENTORY.read_text(encoding="utf-8"))
    assert all(row["reviewStatus"] == "OWNER_REVIEWED" for row in inventory["entries"])
    assert inventory["harnessRelease"]["independentLegalAcceptance"] == "NOT_ESTABLISHED"
    reference = registered_instruction_reference()
    root = build_component_bundle(reference, instruction_content_digest(reference), UNIFIED_ROOT_COMPONENTS)
    expected = build_component_bundle(root, instruction_content_digest(root),
                                      UNIFIED_PREPARATION_COMPONENTS, preparation=True)
    active = production_runtime_bundle(fresh=True)
    assert instruction_content_digest(active) == instruction_content_digest(expected)
    assert active.english_bundle_sha256 == instruction_content_digest(active)
    assert active.approval_identity == "OWNER_ATTESTED_REVIEW"
    assert set(component_diff(reference, active)) == {
        edit.entry for component in (*UNIFIED_ROOT_COMPONENTS, *UNIFIED_PREPARATION_COMPONENTS)
        for edit in CATALOG[component]
    }
    with root_research_instruction_scope(reference, instruction_content_digest(reference)):
        assert production_runtime_bundle() is reference
    assert instruction_content_digest(production_runtime_bundle()) == instruction_content_digest(active)
