"""Provider-free legal-context gate controls: structural readiness is not legal acceptance."""
from copy import deepcopy

from assessment_root.legal_context_gate import inspect_legal_context


def _packet():
    source = {"documentId": "doc", "locator": "Article 1 Clause 1",
              "contentSha256": "sha256:" + "a" * 64, "legalEffectStatus": "EFFECTIVE"}
    requirement = {
        "legalRequirementId": "lr", "sources": [source],
        "operativePropositions": [{"actor": "provider", "modality": "OBLIGATION", "action": "notify"}],
        "applicabilityConditions": ["uses AI"], "qualifiers": [], "exceptions": [],
    }
    rule = {"legalRequirementIds": ["lr"], "criteria": [
        {"criterionId": "c", "statement": "notify", "legalRequirementIds": ["lr"]},
    ], "sources": [source]}
    return {"legalSourceVersionId": "v"}, rule, [requirement], []


def test_complete_rule_first_requires_no_original_read():
    result = inspect_legal_context(*_packet(), lambda *_: (_ for _ in ()).throw(AssertionError("unexpected read")))
    assert result == {"status": "STRUCTURED_READY", "issues": [], "fallbackReasons": [], "sourceReads": []}


def test_source_only_dependency_reads_exact_pinned_coordinate():
    packet, rule, requirements, relations = _packet()
    source = {"documentId": "doc", "locator": "Article 2", "contentSha256": "sha256:" + "b" * 64}
    relations.append({"relationId": "r", "fromLegalRequirementId": "lr",
                      "toLegalRequirementId": None, "toSourceRef": source})
    rule["contextRelationIds"] = ["r"]
    calls = []

    def read(document_id, locator):
        calls.append((document_id, locator))
        return {**source, "content": "Original exception", "legalEffectStatus": "EFFECTIVE"}

    result = inspect_legal_context(packet, rule, requirements, relations, read)
    assert calls == [("doc", "Article 2")]
    assert result["status"] == "PINNED_SOURCE_REVIEW"
    assert result["sourceReads"][0]["content"] == "Original exception"


def test_mismatched_original_and_missing_dependency_block():
    packet, rule, requirements, relations = _packet()
    rule["contextRelationIds"] = ["missing"]
    assert inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})["status"] == "BLOCKED"
    rule.pop("contextRelationIds")
    requirements[0].pop("operativePropositions")
    wrong = {**deepcopy(requirements[0]["sources"][0]), "contentSha256": "sha256:" + "c" * 64,
             "content": "Changed provision"}
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: wrong)
    assert result["status"] == "BLOCKED"
    assert "ORIGINAL_PROVISION_PROVENANCE_MISMATCH" in result["issues"]


def test_criterion_binding_cannot_import_an_unselected_requirement():
    packet, rule, requirements, relations = _packet()
    rule["criteria"][0]["legalRequirementIds"] = ["unrelated"]
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "INVALID_CRITERION_BINDING" in result["issues"]


def test_unknown_effect_is_not_resolved_by_fetching_the_same_unknown_source():
    packet, rule, requirements, relations = _packet()
    source = requirements[0]["sources"][0]
    source["legalEffectStatus"] = "UNKNOWN"
    result = inspect_legal_context(
        packet, rule, requirements, relations,
        lambda *_: {**source, "content": "Original text"},
    )
    assert result["status"] == "BLOCKED"
    assert "LEGAL_SOURCE_EFFECT_UNRESOLVED" in result["issues"]


def test_invalid_source_effect_never_establishes_structural_readiness():
    packet, rule, requirements, relations = _packet()
    requirements[0]["sources"][0]["legalEffectStatus"] = "INVALID"
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "INVALID_LEGAL_SOURCE_EFFECT" in result["issues"]


def test_null_source_effect_requires_exact_pinned_read():
    packet, rule, requirements, relations = _packet()
    source = requirements[0]["sources"][0]
    source["legalEffectStatus"] = None
    calls = []

    def read(document_id, locator):
        calls.append((document_id, locator))
        return {**source, "content": "Original text", "legalEffectStatus": "EFFECTIVE"}

    result = inspect_legal_context(packet, rule, requirements, relations, read)
    assert calls == [("doc", "Article 1 Clause 1")]
    assert result["status"] == "PINNED_SOURCE_REVIEW"
    result = inspect_legal_context(
        packet, rule, requirements, relations,
        lambda *_: {**source, "content": "Original text", "legalEffectStatus": "INVALID"},
    )
    assert result["status"] == "BLOCKED"
    assert "ORIGINAL_PROVISION_PROVENANCE_MISMATCH" in result["issues"]


def test_context_relation_identity_and_origin_must_be_valid():
    packet, rule, requirements, relations = _packet()
    relation = {"relationId": "r", "fromLegalRequirementId": "unrelated",
                "toLegalRequirementId": "lr", "toSourceRef": None}
    relations.extend([relation, dict(relation)])
    rule["contextRelationIds"] = ["r"]
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "MISSING_OR_DUPLICATE_CONTEXT_RELATION" in result["issues"]
    assert "INVALID_CONTEXT_RELATION_ORIGIN" in result["issues"]


def _claim_derived_packet():
    packet, rule, requirements, relations = _packet()
    anchor = {"claimId": "duty", "claimType": "DUTY", "state": "RELEVANT",
              "semanticAuthority": "LEGAL_NORMATIVE", "legalSourceVersionId": "v",
              "sourceNodeIds": ["a" * 64]}
    exception = {**anchor, "claimId": "exception", "claimType": "EXCEPTION",
                 "sourceNodeIds": ["b" * 64]}
    unrelated = {**exception, "claimId": "unrelated"}
    packet["ruleSetVersionId"] = "rules"
    packet["semanticGraph"] = {
        "contractVersion": "LEGAL_GRAPH_V3", "legalSourceVersionId": "v",
        "materializationId": "m" * 64, "targetDate": "2026-12-11",
        "claims": [anchor, exception, unrelated],
        "relations": [{"relationId": "exception-to-duty", "kind": "EXCEPTION_TO",
                       "fromClaimId": "exception", "toClaimId": "duty", "referenceId": None}],
    }
    packet["claimSourceVerification"] = {
        "ruleSetVersionId": "rules", "legalSourceVersionId": "v",
        "materializationId": "m" * 64, "targetDate": "2026-12-11", "effectIssues": [],
        "claims": [
            {"claimId": claim["claimId"], "issues": [], "spanVerified": True,
             "nodes": [{"nodeId": claim["sourceNodeIds"][0], "documentId": "doc",
                        "structuralPath": "article/1", "contentFingerprint": "c" * 64,
                        "contentSha256": "d" * 64, "rawContentVerification": "RAW_WINDOWS_VERIFIED",
                        "recordedEffectStatus": "EFFECTIVE",
                        "effectiveStatus": "EFFECTIVE", "legalStatusSourceRefs": ["official source"]}]}
            for claim in (anchor, exception, unrelated)
        ],
    }
    rule["semanticAuthority"] = "CLAIM_DERIVED"
    requirements[0]["exceptions"] = ["Specific exception"]
    requirements[0]["claimBindings"] = [
        {"claimId": "duty", "role": "OPERATIVE_PROPOSITION", "index": 0},
        {"claimId": "exception", "role": "EXCEPTION", "index": 0},
    ]
    return packet, rule, requirements, relations


def test_claim_derived_complete_typed_closure_preserves_rule_first():
    result = inspect_legal_context(
        *_claim_derived_packet(), lambda *_: (_ for _ in ()).throw(AssertionError("unexpected read")),
    )
    assert result["status"] == "STRUCTURED_READY"
    assert not result["sourceReads"]


def test_claim_derived_missing_exception_cannot_be_replaced_by_unrelated_claim():
    packet, rule, requirements, relations = _claim_derived_packet()
    requirements[0]["claimBindings"][1]["claimId"] = "unrelated"
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "INCOMPLETE_SEMANTIC_CLOSURE" in result["issues"]
    assert "BINDING_OUTSIDE_SEMANTIC_CLOSURE" in result["issues"]


def test_claim_derived_wrong_role_blocks_even_with_correct_claim_id():
    packet, rule, requirements, relations = _claim_derived_packet()
    requirements[0]["claimBindings"][1]["role"] = "CONTEXT"
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "INCOMPLETE_SEMANTIC_CLOSURE" in result["issues"]
    assert "BINDING_OUTSIDE_SEMANTIC_CLOSURE" in result["issues"]


def test_claim_derived_missing_bindings_or_foreign_graph_blocks():
    packet, rule, requirements, relations = _claim_derived_packet()
    requirements[0].pop("claimBindings")
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "MISSING_CLAIM_BINDINGS" in result["issues"]

    packet, rule, requirements, relations = _claim_derived_packet()
    packet["semanticGraph"]["legalSourceVersionId"] = "foreign"
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "INVALID_PINNED_SEMANTIC_GRAPH" in result["issues"]


def test_claim_derived_duplicate_binding_cannot_collapse_to_a_valid_set():
    packet, rule, requirements, relations = _claim_derived_packet()
    requirements[0]["claimBindings"].append(dict(requirements[0]["claimBindings"][0]))
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "DUPLICATE_CLAIM_BINDING" in result["issues"]


def test_node_only_claims_require_independent_source_receipt():
    packet, rule, requirements, relations = _claim_derived_packet()
    rule["sources"] = []
    requirements[0]["sources"] = []
    assert inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})["status"] == "STRUCTURED_READY"
    packet.pop("claimSourceVerification")
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "CLAIM_SOURCE_VERIFICATION_UNAVAILABLE" in result["issues"]


def test_claim_source_receipt_rejects_hash_effect_and_stale_pins():
    for mutation, expected in (
        ({"contentSha256": "invalid"}, "INVALID_CLAIM_NODE_HASH"),
        ({"rawContentVerification": "RAW_WINDOWS_MISMATCH"}, "CLAIM_NODE_RAW_CONTENT_UNVERIFIED"),
        ({"effectiveStatus": "REPEALED"}, "CLAIM_SOURCE_NOT_EFFECTIVE"),
        ({"legalStatusSourceRefs": []}, "SOURCE_STATUS_PROVENANCE_MISSING"),
    ):
        packet, rule, requirements, relations = _claim_derived_packet()
        packet["claimSourceVerification"]["claims"][0]["nodes"][0].update(mutation)
        result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
        assert result["status"] == "BLOCKED" and expected in result["issues"]
    packet, rule, requirements, relations = _claim_derived_packet()
    packet["claimSourceVerification"]["materializationId"] = "other"
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "CLAIM_SOURCE_VERIFICATION_UNAVAILABLE" in result["issues"]


def test_claim_source_span_and_effect_inputs_must_be_verified():
    packet, rule, requirements, relations = _claim_derived_packet()
    packet["claimSourceVerification"]["claims"][0]["spanVerified"] = False
    packet["claimSourceVerification"]["effectIssues"] = ["UNVERIFIED_LEGAL_EFFECT_CLAIM:amendment"]
    result = inspect_legal_context(packet, rule, requirements, relations, lambda *_: {})
    assert result["status"] == "BLOCKED"
    assert "CLAIM_SOURCE_SPAN_UNVERIFIED" in result["issues"]
    assert "UNVERIFIED_LEGAL_EFFECT_CLAIM:amendment" in result["issues"]
