"""Exercise the native selected graph against real worker HTTP with a provider-free model."""
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import instruction_source_inventory
import runtime_instruction_bundle as instructions
from rule_set_preparation import selected_rule
from test_selected_rule_preparation import SelectedFixtureModel
from tools.common.capabilities.platform.api_client import WorkerApiClient


def main():
    base, key, run_id, revision, outcome = sys.argv[1:6]
    # The official-source vertical supplies the already source-bound technical control packet.
    # Keep the generic selected-rule fixture for its existing synthetic callers.
    packet = (
        json.loads(Path(sys.argv[6]).read_text(encoding="utf-8"))
        if len(sys.argv) > 6 else None
    )
    api = WorkerApiClient(base, key)
    model = SelectedFixtureModel()
    # Only provider governance and event transport are faked. Claims, receipts and completions use real HTTP.
    selected_rule.MODEL_GOVERNANCE_MIDDLEWARE = []
    selected_rule.publish_agent_stream_event = lambda *args, **kwargs: None
    if outcome == "FAILED":
        def fail(*args, **kwargs):
            model.calls.append("scripted failure")
            raise RuntimeError("Provider-free partial failure fixture")
        model._generate = fail
    else:
        from langchain_core.messages import AIMessage
        from langchain_core.outputs import ChatGeneration, ChatResult

        def succeed(messages, stop=None, run_manager=None, **kwargs):
            model.calls.append(messages)
            claim_input = next(
                json.loads(m.content)
                for m in messages
                if isinstance(getattr(m, "content", None), str) and '"ruleId"' in m.content
            )
            # The verifier has its own prompt, schema and pinned payload; the
            # fixture must exercise both native graphs rather than bypass either.
            if "pinnedInput" in claim_input:
                draft = claim_input["draft"]
                requirements = draft["legalRequirements"]
                by_id = {req["legalRequirementId"]: req for req in requirements}
                review = {
                    "decision": "APPROVED",
                    "requirements": [
                        {"legalRequirementId": req["legalRequirementId"],
                         "coverage": req["coverage"]["state"],
                         "rationale": "Provider-free fixture classification.",
                         "sourceRefs": req["sourceRefs"]}
                        for req in requirements
                    ],
                    "checks": [
                        {"assessmentRuleId": rule["assessmentRuleId"],
                         "legalRequirementId": req_id,
                         "verdict": "GROUNDED",
                         "rationale": "Provider-free fixture verifies the pinned duty.",
                         "sourceRefs": by_id[req_id]["sourceRefs"]}
                        for rule in draft["assessmentRules"]
                        for req_id in rule["legalRequirementIds"]
                    ],
                }
                return ChatResult(generations=[ChatGeneration(message=AIMessage(
                    content="", tool_calls=[{
                        "name": "IndependentSelectedSemanticReview",
                        "id": "fixture-review", "args": review,
                    }],
                ))])
            rule_id = claim_input["ruleId"]
            citation = claim_input["citations"][0]
            ref = {
                "documentId": citation["documentId"],
                "locator": citation["locator"],
                "contentSha256": citation["contentSha256"],
            }
            req_id = f"{rule_id}:req-1"
            ar_id = f"{rule_id}:rule-1"
            args = {
                "analysis": "Fixture semantic analysis for selected canonical rule.",
                "legalRequirements": [
                    {
                        "legalRequirementId": req_id,
                        "title": claim_input.get("title", "Selected rule"),
                        "proposition": "System must satisfy the cited requirement.",
                        "applicabilityMode": "UNCONDITIONAL",
                        "applicabilityConditions": [],
                        "qualifiers": [],
                        "exceptions": [],
                        "nonRepositoryDuty": False,
                        "operativePropositions": [
                            {
                                "actor": "System provider",
                                "modality": "DUTY",
                                "action": "Implement required control",
                                "sourceRefs": [ref],
                            }
                        ],
                        "sourceRefs": [ref],
                        "coverage": {
                            "state": "COVERED_BY_ASSESSMENT_RULES",
                            "nonAssessableReason": None,
                        },
                    }
                ],
                "assessmentRules": [
                    {
                        "assessmentRuleId": ar_id,
                        "concept": "Selected control verification",
                        "legalRequirementIds": [req_id],
                        "criteria": [
                            {
                                "criterionId": f"{ar_id}:c-1",
                                "legalRequirementIds": [req_id],
                            }
                        ],
                        "investigationGoals": ["Verify implementation"],
                        "startingNodeTypes": [],
                        "targetNodeTypes": [],
                        "edgeStrategies": [],
                        "graphQueries": [],
                        "keywords": [],
                        "commonApis": [],
                        "commonLibraries": [],
                        "patterns": [],
                        "requiredEvidence": ["Source or config evidence"],
                        "supportingEvidence": [],
                        "negativeEvidence": [],
                        "sourceRefs": [ref],
                    }
                ],
                "contextRelations": [],
                "semanticValidation": {
                    "status": "PASSED",
                    "verifier": "DEEP_AGENT_SEMANTIC_VALIDATOR",
                    "checks": [
                        {
                            "assessmentRuleId": ar_id,
                            "legalRequirementId": req_id,
                            "verdict": "GROUNDED",
                            "rationale": "Criterion directly verifies the cited requirement.",
                            "sourceRefs": [ref],
                        }
                    ],
                },
            }
            if packet is not None:
                args = dict(packet)
            # Author output may not self-attest; the second graph supplies the verdict.
            args.pop("semanticValidation", None)
            return ChatResult(
                generations=[
                    ChatGeneration(
                        message=AIMessage(
                            content="",
                            tool_calls=[
                                {
                                    "name": "SelectedPreparationRuleResult",
                                    "id": "fixture-result",
                                    "args": args,
                                }
                            ],
                        )
                    )
                ]
            )

        model._generate = succeed
    if packet is not None:
        # Use the registered instructions and real worker callbacks for the official-source vertical.
        result = selected_rule.run_selected_rule_preparation(api, run_id, model=model)
        assert result["state"] == outcome, result
        assert len(model.calls) == (2 if outcome == "SUCCEEDED" else 1)
        return
    with TemporaryDirectory(prefix="lcsp369-instructions-") as directory:
        instruction_source_inventory.ROOT = Path(directory)
        asset = Path(directory, "instructions/candidates/r1/preparation.selected.txt")
        asset.parent.mkdir(parents=True)
        asset.write_text("Stale process-cached instruction", encoding="utf-8")
        vi_source = Path(directory, "instructions/vi/preparation-selected.md")
        vi_source.parent.mkdir(parents=True, exist_ok=True)
        vi_source.write_text("Nguồn hướng dẫn tiếng Việt", encoding="utf-8")
        (vi_source.parent / "preparation-semantic-review.md").write_text("Kiểm chứng độc lập", encoding="utf-8")
        (asset.parent / "preparation.semantic-review.txt").write_text("Independent reviewer fixture", encoding="utf-8")
        (Path(directory) / "instructions/inventory.json").write_text(json.dumps({
            "schemaVersion": "LCSP_EN_RUNTIME_BUNDLE_V1",
            "bundleId": "selected-vertical-fixture",
            "requiredSourceIds": ["preparation.selected", "preparation.semantic-review"],
            "entries": [{
                "sourceId": "preparation.selected",
                "vietnameseSourcePath": "instructions/vi/preparation-selected.md",
                "englishCandidatePath": "instructions/candidates/r1/preparation.selected.txt",
            }, {
                "sourceId": "preparation.semantic-review",
                "vietnameseSourcePath": "instructions/vi/preparation-semantic-review.md",
                "englishCandidatePath": "instructions/candidates/r1/preparation.semantic-review.txt",
            }],
        }), encoding="utf-8")
        instructions.clear_runtime_bundle_cache()
        stale = instructions.production_runtime_bundle()
        asset.write_text(f"Selected preparation instruction {revision}", encoding="utf-8")
        result = selected_rule.run_selected_rule_preparation(api, run_id, model=model)
        assert result["state"] == outcome, result
        assert len(model.calls) == (2 if outcome == "SUCCEEDED" else 1)
        duplicate = selected_rule.run_selected_rule_preparation(api, run_id, model=model)
        assert duplicate["state"] == "ALREADY_CLAIMED", duplicate
        assert len(model.calls) == (2 if outcome == "SUCCEEDED" else 1), "Duplicate delivery must not invoke the model"
        assert instructions.production_runtime_bundle() is stale
        print(json.dumps({"state": result["state"], "calls": len(model.calls), "duplicate": duplicate["state"]}))


if __name__ == "__main__":
    main()
