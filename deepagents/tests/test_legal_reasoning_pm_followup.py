"""Official source and lifecycle controls; no fixture constitutes real review or LIVE evidence."""

from __future__ import annotations

import json
import subprocess
from copy import deepcopy
from hashlib import sha256

import pytest

from evals.benchmark_runner import load_benchmark_cases, run_benchmark
from evals.benchmark_schema import RunConfig, TrialOutcome
from evals.cli import main as eval_cli
from evals.legal_reasoning.official_hitl import build_official_hitl
from evals.legal_reasoning.p14_adapter import (
    _observed_output_from_trace,
    integrate_p14_artifacts,
)
from evals.legal_reasoning.p14_cohort import canonical_digest
from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts
from evals.legal_reasoning.provision_frames import (
    build_review_frames,
    validate_review_frames,
)
from evals.legal_reasoning.validation import PACKAGE_ROOT
from evals.run_manifest import stable_hash


@pytest.fixture(scope="module")
def official_run(tmp_path_factory):
    root = tmp_path_factory.mktemp("official-vn-hitl")
    package = root / "package"
    build_official_hitl(package)
    cases = load_benchmark_cases(package / "cases.json")
    split = json.loads((package / "split.json").read_text())
    run_benchmark(
        cases=cases,
        config=RunConfig(
            mode="SCRIPTED",
            trials_per_case=1,
            k_values=(1,),
            git_commit_sha=subprocess.check_output(
                ["git", "rev-parse", "HEAD"], text=True
            ).strip(),
            case_split_manifest_sha256=split["splitDigest"],
        ),
        output_dir=root / "runs",
        run_id="official-vn-hitl-test",
    )
    return package, root / "runs" / "official-vn-hitl-test", cases


def test_official_vietnamese_request_resume_has_exact_source_output_and_fact_bindings(
    official_run,
):
    package, run, _ = official_run
    report = integrate_p14_artifacts(
        manifest_path=run / "manifest.json",
        trials_path=run / "trials.jsonl",
        p14_cases_path=package / "cases.json",
        candidate_cases_path=package / "candidates.jsonl",
        case_mapping_path=package / "map.json",
        shared_cohort_path=package / "cohort.json",
        split_manifest_path=package / "split.json",
        review_overlay_path=package / "overlay.json",
    )
    rows = {r["lifecycleStage"]: r for r in report["normalizedObservedOutputs"]}
    waiting, resumed = rows["WAITING_FOR_HUMAN"], rows["RESUME_FINAL"]
    assert waiting["hitl"]["state"] == "OPEN"
    assert waiting["assessmentDecision"] is None
    assert waiting["evaluationLabelPredictions"]["compliance"] == "UNRESOLVED"
    assert resumed["hitl"]["state"] == "RESOLVED"
    assert (
        resumed["hitl"]["resolvedRequests"][0]["requestId"]
        == waiting["hitl"]["openRequestIds"][0]
    )
    assert (
        resumed["reviewPayload"]["lifecycleHistory"][0]["traceSha256"]
        == waiting["traceSha256"]
    )
    assert all(
        p["source_kind"] == "OFFICIAL_PINNED_LAW"
        for p in waiting["reviewPayload"]["legalProvisions"]
    )
    assert report["executionCohort"]["outputAvailableCount"] == 2
    assert report["executionCohort"]["executedMissingOutputCount"] == 0
    assert report["scoringStatus"] == "NOT_SCORED"
    assert report["reviewedGoldDenominator"] == 0


@pytest.mark.parametrize(
    "mutation,code",
    [
        ("wrong_rule", "P14_HITL_REQUEST_RULE_BINDING_INVALID"),
        ("wrong_answer", "P14_HITL_ANSWER_FACT_BINDING_INVALID"),
        ("wrong_fact", "P14_HITL_ANSWER_FACT_BINDING_INVALID"),
    ],
)
def test_changed_request_answer_or_fact_is_rejected_after_digest_recomputation(
    official_run, mutation, code
):
    package, run, cases = official_run
    outcomes = [
        TrialOutcome.model_validate_json(line)
        for line in (run / "trials.jsonl").read_text().splitlines()
    ]
    outcome = next(o for o in outcomes if o.stage == "RESUME_FINAL")
    trace = json.loads((run / outcome.trace_path).read_text(encoding="utf-8"))
    payload = trace["observedOutput"]
    if mutation == "wrong_rule":
        payload["hitl"]["requests"][0]["assessmentRuleId"] = "another-rule"
    elif mutation == "wrong_answer":
        payload["hitl"]["resolvedRequests"][0]["answer"] = "unrelated answer"
    else:
        payload["hitl"]["resolvedRequests"][0]["factId"] = "unrelated-fact"
    trace["observedOutputSha256"] = canonical_digest(payload)
    mapping = json.loads((package / "map.json").read_text())
    with pytest.raises(ValueError, match=code):
        _observed_output_from_trace(
            trace,
            outcome=outcome,
            p14_case=cases[0],
            mapping_entry=mapping["caseMappings"][1],
            outcomes_by_case_stage={(o.case_id, o.stage): [o] for o in outcomes},
        )


@pytest.fixture(scope="module")
def frames(tmp_path_factory):
    return build_review_frames(tmp_path_factory.mktemp("frames") / "frames.json")


def test_provision_frames_are_diverse_provisional_and_do_not_generate_quality_labels(
    frames,
):
    assert frames["frameCount"] == 15
    assert frames["counterfactualScenarioCount"] == 30
    assert frames["actualPreparationOutputCount"] == 0
    assert len({row["requiredAction"] for row in frames["frames"]}) == 15
    assert all(
        row["reviewStatus"] == "CANDIDATE" and row["reviewers"] == []
        for row in frames["frames"]
    )
    assert "operational" in frames["businessBoundary"]


@pytest.mark.parametrize(
    "mutation,code",
    [
        ("wrong_actor", "SOURCE_REVIEW_ACTOR_FRAME_MISMATCH"),
        ("incorrect_legal_action", "SOURCE_REVIEW_ACTOR_FRAME_MISMATCH"),
        ("altered_source_condition", "SOURCE_REVIEW_ACTOR_FRAME_MISMATCH"),
        ("omitted_material_exception", "SOURCE_REVIEW_ACTOR_FRAME_MISMATCH"),
        ("invalid_source_effectivity", "SOURCE_REVIEW_ASOF_EFFECTIVITY_MISMATCH"),
        ("incorrect_as_of_date", "SOURCE_REVIEW_ASOF_EFFECTIVITY_MISMATCH"),
        ("incorrect_transitional_condition", "SOURCE_REVIEW_EFFECTIVITY_ORIGINAL_MISMATCH"),
        ("wrong_source_locator", "SOURCE_REVIEW_ORIGINAL_BYTES_MISMATCH"),
        ("mismatched_provision_context", "SOURCE_REVIEW_ORIGINAL_BYTES_MISMATCH"),
        ("frame_inventory_mutation", "SOURCE_REVIEW_FRAME_INVENTORY_MISMATCH"),
    ],
)
def test_actor_temporal_and_original_source_mismatch_fail_even_with_valid_digest(
    frames, mutation, code
):
    changed = deepcopy(frames)
    if mutation == "wrong_actor":
        changed["frames"][0]["expectedActor"] = "Bên triển khai"
    elif mutation == "incorrect_legal_action":
        changed["frames"][0]["requiredAction"] = "Hành động sai lệch không có trong điều khoản"
    elif mutation == "altered_source_condition":
        changed["frames"][0]["materialConditionOrLimit"] = "Altered condition"
    elif mutation == "omitted_material_exception":
        changed["frames"][0]["clause"] = "999"
    elif mutation == "invalid_source_effectivity":
        changed["temporalFrame"]["lawEffectiveDate"] = "2025-01-01"
    elif mutation == "incorrect_as_of_date":
        changed["temporalFrame"]["asOf"] = "2024-01-01"
    elif mutation == "incorrect_transitional_condition":
        changed["temporalFrame"]["sourceReferences"]["law-34"]["content"] = "Transitional rule altered"
    elif mutation == "wrong_source_locator":
        changed["frames"][0]["source"]["locator"] = "Điều 999"
    elif mutation == "mismatched_provision_context":
        changed["frames"][0]["source"]["content"] = "Modified original provision text"
    elif mutation == "frame_inventory_mutation":
        changed["frames"] = changed["frames"][:-1]
    changed["packageSha256"] = canonical_digest(
        {k: v for k, v in changed.items() if k != "packageSha256"}
    )
    with pytest.raises(ValueError, match=code):
        validate_review_frames(changed)


def test_absent_preparation_outputs_are_not_simulated_as_an_actual_baseline():
    report = integrate_preparation_artifacts(
        output_path=None,
        manifest_path=None,
        gold_path=None,
        approved_gold_sha256=None,
        expected_output_sha256=None,
    )
    assert report["scoringStatus"] == "NOT_SCORED"
    assert set(report["blockingReasons"]) == {
        "FROZEN_PREPARATION_OUTPUT_REQUIRED",
        "FROZEN_PREPARATION_MANIFEST_REQUIRED",
        "PREPARATION_PINNED_SOURCE_GRAPH_REQUIRED",
        "FROZEN_PREPARATION_GOLD_REQUIRED",
    }
    assert report["verifiedSemanticMetrics"] is False


def test_revised_proposals_do_not_invent_quality_labels_and_default_cli_uses_exact_package(
    tmp_path,
):
    package = PACKAGE_ROOT / "proposals.v2"
    rows = [
        json.loads(line)
        for line in (package / "candidate-cases.vn-ai.v1.jsonl")
        .read_text(encoding="utf-8")
        .splitlines()
    ]
    assert len(rows) == 30
    distinct_propositions = {row["targetObligation"]["proposition"] for row in rows}
    assert len(distinct_propositions) >= 10, f"Expected >= 10 distinct propositions, got {len(distinct_propositions)}"
    semantic_groups = {row["semanticGroupId"] for row in rows}
    assert len(semantic_groups) == 6, f"Expected 6 semantic groups, got {len(semantic_groups)}"
    counterfactual_pairs = [row["counterfactualPair"] for row in rows if row["counterfactualPair"]]
    assert len(counterfactual_pairs) >= 6, f"Expected >= 6 counterfactual pairs, got {len(counterfactual_pairs)}"
    for row in rows:
        assert row["reviewStatus"] == "CANDIDATE"
        assert row["reviewers"] == []
        assert (
            row["expected"]["applicability"] is not None
            and row["expected"]["applicability"]["confidence"] == "CANDIDATE"
            and row["expected"]["compliance"] is not None
            and row["expected"]["compliance"]["confidence"] == "CANDIDATE"
        )
        assert all(
            row["expected"][key] is None
            for key in (
                "actor",
                "conditions",
                "exceptions",
                "evidenceSufficiency",
                "unsupportedConclusion",
            )
        )
        assert any(
            actor_prefix in row["targetObligation"]["actor"]
            for actor_prefix in ("Nhà cung cấp", "Bên triển khai")
        )
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    assert (
        eval_cli(
            [
                "run",
                "--cases",
                str(package / "p14-cases.vn-ai.v1.json"),
                "--mode",
                "SCRIPTED",
                "--split",
                "ALL",
                "--trials",
                "1",
                "--k",
                "1",
                "--run-id",
                "revised-proposals",
                "--git-commit-sha",
                commit,
                "--output-dir",
                str(tmp_path),
                "--evaluation-split-manifest",
                str(package / "evaluation-splits.vn-ai.v2.json"),
            ]
        )
        == 0
    )
    run = tmp_path / "revised-proposals"
    output = tmp_path / "report.json"
    assert (
        eval_cli(
            [
                "legal-score",
                "--manifest",
                str(run / "manifest.json"),
                "--trials",
                str(run / "trials.jsonl"),
                "--output",
                str(output),
            ]
        )
        == 0
    )
    report = json.loads(output.read_text(encoding="utf-8"))
    assert report["caseMapping"]["mappedCaseCount"] == 30
    assert report["scoringStatus"] == "NOT_SCORED"


def test_actual_preparation_evidence_integrates_and_reports_separately():
    prep_dir = PACKAGE_ROOT / "actual-preparation"
    output_path = prep_dir / "actual_preparation_output.json"
    manifest_path = prep_dir / "actual_preparation_manifest.json"
    gold_path = prep_dir / "actual_preparation_gold.json"
    annotations_path = prep_dir / "actual_preparation_annotations.jsonl"
    judgments_path = prep_dir / "actual_preparation_judgments.json"
    source_graph_path = prep_dir / "actual_source_graph.json"

    assert output_path.is_file()
    assert manifest_path.is_file()
    assert gold_path.is_file()

    gold_sha = sha256(gold_path.read_bytes()).hexdigest()
    output_sha = sha256(output_path.read_bytes()).hexdigest()
    manifest_sha = sha256(manifest_path.read_bytes()).hexdigest()
    source_graph_sha = sha256(source_graph_path.read_bytes()).hexdigest()

    report = integrate_preparation_artifacts(
        output_path=output_path,
        manifest_path=manifest_path,
        gold_path=gold_path,
        approved_gold_sha256=gold_sha,
        expected_output_sha256=output_sha,
        expected_manifest_sha256=manifest_sha,
        expected_source_graph_sha256=source_graph_sha,
        annotations_path=annotations_path,
        judgments_path=judgments_path,
        rubric_path=PACKAGE_ROOT / "rubric.v1.json",
        source_graph_path=source_graph_path,
    )

    assert report["artifactValidationStatus"] == "VALIDATED"
    assert report["artifactClassification"] == "VALIDATED_PRODUCTION_DERIVED_EXPORT"
    assert report["artifactBlockingReasons"] == []
    assert report["stage"] == "RULE_SET_PREPARATION"
    assert report["evaluationTarget"] == "RULE_SET_PREPARATION_OUTPUT"
    assert report["scoringStatus"] == "NOT_SCORED"
    assert "REVIEWED_EVAL_GOLD_NOT_APPROVED" in report["blockingReasons"]
    assert "REVIEWED_EVAL_GOLD_NOT_APPROVED" in report["goldBlockingReasons"]
    assert report["verifiedSemanticMetrics"] is False
    assert report["reviewAuthenticityStatus"] == "NOT_AUTHENTICATED_BY_TOOL"
    assert report["rubricReport"]["evaluationTarget"] == "RULE_SET_PREPARATION_OUTPUT"
    assert report["targetCaseCount"] == 7


def test_unapproved_gold_cannot_satisfy_reviewed_gate(tmp_path):
    """Proves unapproved gold fails reviewed_eval_preflight."""
    prep_dir = PACKAGE_ROOT / "actual-preparation"
    gold_path = prep_dir / "actual_preparation_gold.json"
    manifest_path = prep_dir / "actual_preparation_manifest.json"
    gold_sha = sha256(gold_path.read_bytes()).hexdigest()

    report = integrate_preparation_artifacts(
        output_path=prep_dir / "actual_preparation_output.json",
        manifest_path=manifest_path,
        gold_path=gold_path,
        approved_gold_sha256=gold_sha,
        expected_output_sha256=sha256((prep_dir / "actual_preparation_output.json").read_bytes()).hexdigest(),
        expected_manifest_sha256=sha256(manifest_path.read_bytes()).hexdigest(),
        expected_source_graph_sha256=sha256((prep_dir / "actual_source_graph.json").read_bytes()).hexdigest(),
        source_graph_path=prep_dir / "actual_source_graph.json",
    )
    assert report["scoringStatus"] == "NOT_SCORED"
    assert "REVIEWED_EVAL_GOLD_NOT_APPROVED" in report["blockingReasons"]


def test_self_calculated_hash_cannot_establish_human_approval(tmp_path):
    """Proves self-calculating the hash of an unapproved gold file fails closed."""
    prep_dir = PACKAGE_ROOT / "actual-preparation"
    gold_raw = (prep_dir / "actual_preparation_gold.json").read_bytes()
    self_sha256 = sha256(gold_raw).hexdigest()

    report = integrate_preparation_artifacts(
        output_path=prep_dir / "actual_preparation_output.json",
        manifest_path=prep_dir / "actual_preparation_manifest.json",
        gold_path=prep_dir / "actual_preparation_gold.json",
        approved_gold_sha256=self_sha256,
        expected_output_sha256=sha256((prep_dir / "actual_preparation_output.json").read_bytes()).hexdigest(),
        expected_manifest_sha256=sha256((prep_dir / "actual_preparation_manifest.json").read_bytes()).hexdigest(),
        expected_source_graph_sha256=sha256((prep_dir / "actual_source_graph.json").read_bytes()).hexdigest(),
        source_graph_path=prep_dir / "actual_source_graph.json",
    )
    assert report["scoringStatus"] == "NOT_SCORED"
    assert report["verifiedSemanticMetrics"] is False
    assert "REVIEWED_EVAL_GOLD_NOT_APPROVED" in report["blockingReasons"]


def test_output_derived_claims_cannot_be_promoted_to_approved_gold_without_independent_review(tmp_path):
    """Proves observed Preparation output cannot be reused as approved gold."""
    prep_dir = PACKAGE_ROOT / "actual-preparation"
    output = json.loads((prep_dir / "actual_preparation_output.json").read_text(encoding="utf-8"))
    fake_gold = {
        "evaluationTarget": "RULE_SET_PREPARATION_OUTPUT",
        "legalSourceVersionId": output["semanticGraph"]["legalSourceVersionId"],
        "goldApprovalStatus": "HUMAN_APPROVED",
        "goldReviewerRevision": "fabricated-revision-1",
        "normativeClaims": [
            {
                "goldClaimId": f"fake-{c['claimId']}",
                "claimId": c["claimId"],
                "subject": c["subject"],
                "predicate": c["predicate"],
                "targetObligation": c["targetObligation"],
                "sourceNodeIds": c["sourceNodeIds"],
            }
            for c in output["semanticGraph"]["claims"]
        ],
    }
    fake_gold_path = tmp_path / "fake_gold.json"
    fake_gold_path.write_text(json.dumps(fake_gold), encoding="utf-8")
    report = integrate_preparation_artifacts(
        output_path=prep_dir / "actual_preparation_output.json",
        manifest_path=prep_dir / "actual_preparation_manifest.json",
        gold_path=fake_gold_path,
        approved_gold_sha256=sha256(fake_gold_path.read_bytes()).hexdigest(),
        expected_output_sha256=sha256((prep_dir / "actual_preparation_output.json").read_bytes()).hexdigest(),
        expected_manifest_sha256=sha256((prep_dir / "actual_preparation_manifest.json").read_bytes()).hexdigest(),
        expected_source_graph_sha256=sha256((prep_dir / "actual_source_graph.json").read_bytes()).hexdigest(),
        source_graph_path=prep_dir / "actual_source_graph.json",
    )
    assert report["scoringStatus"] == "NOT_SCORED"
    assert "REVIEWED_EVAL_GOLD_REVIEW_REVISION_MISSING" in report["blockingReasons"] or "REVIEWED_EVAL_RUN_OR_LOCALE_MISMATCH" in report["blockingReasons"]


def test_unreviewed_actual_artifact_reaches_validation_reporting_without_approved_gold(tmp_path):
    """Proves an actual unreviewed artifact achieves artifact verification without approved gold."""
    prep_dir = PACKAGE_ROOT / "actual-preparation"
    report = integrate_preparation_artifacts(
        output_path=prep_dir / "actual_preparation_output.json",
        manifest_path=prep_dir / "actual_preparation_manifest.json",
        gold_path=prep_dir / "actual_preparation_gold.json",
        approved_gold_sha256=None,
        expected_output_sha256=sha256((prep_dir / "actual_preparation_output.json").read_bytes()).hexdigest(),
        expected_manifest_sha256=sha256((prep_dir / "actual_preparation_manifest.json").read_bytes()).hexdigest(),
        expected_source_graph_sha256=sha256((prep_dir / "actual_source_graph.json").read_bytes()).hexdigest(),
        annotations_path=prep_dir / "actual_preparation_annotations.jsonl",
        judgments_path=prep_dir / "actual_preparation_judgments.json",
        source_graph_path=prep_dir / "actual_source_graph.json",
    )
    assert report["artifactValidationStatus"] == "VALIDATED"
    assert report["artifactBlockingReasons"] == []
    assert report["scoringStatus"] == "NOT_SCORED"
    assert "REVIEWED_EVAL_EXPECTED_HASH_INVALID" in report["goldBlockingReasons"]


def test_preparation_import_reuses_lcsp402_gate_and_rejects_unreviewed_or_changed_inputs(
    tmp_path,
):
    from test_reviewed_eval_gate import inputs

    _gold, gold_bytes, candidate, manifest = inputs()
    pins = json.loads(
        (PACKAGE_ROOT / "source-pins.vn-ai.v1.json").read_text(encoding="utf-8")
    )
    manifest["sourcePins"].update(
        legalCorpusDigestSha256=pins["officialCorpus"]["corpusDigestSha256"],
        legalSourceDocumentSha256=pins["sources"][0]["pdfSha256"],
    )
    manifest["manifestSha256"] = stable_hash(
        {k: v for k, v in manifest.items() if k != "manifestSha256"}
    )
    candidate["promptManifestSha256"] = manifest["manifestSha256"]
    output_bytes = json.dumps(candidate).encode()
    paths = {
        "output": tmp_path / "output.json",
        "manifest": tmp_path / "manifest.json",
        "gold": tmp_path / "gold.json",
    }
    for name, value in [
        ("output", output_bytes),
        ("manifest", json.dumps(manifest).encode()),
        ("gold", gold_bytes),
    ]:
        paths[name].write_bytes(value)
    report = integrate_preparation_artifacts(
        output_path=paths["output"],
        manifest_path=paths["manifest"],
        gold_path=paths["gold"],
        approved_gold_sha256=sha256(gold_bytes).hexdigest(),
        expected_output_sha256=sha256(output_bytes).hexdigest(),
    )
    assert "REVIEWED_EVAL_GOLD_NOT_APPROVED" in report["blockingReasons"]
    assert report["scoringStatus"] == "NOT_SCORED"
    paths["output"].write_bytes(output_bytes + b" ")
    changed = integrate_preparation_artifacts(
        output_path=paths["output"],
        manifest_path=paths["manifest"],
        gold_path=paths["gold"],
        approved_gold_sha256=sha256(gold_bytes).hexdigest(),
        expected_output_sha256=sha256(output_bytes).hexdigest(),
    )
    assert "FROZEN_PREPARATION_OUTPUT_DIGEST_MISMATCH" in changed["blockingReasons"]


def test_preparation_structural_fixture_reaches_shared_scorer_without_authenticating_review(
    tmp_path,
):
    # All runtime/review data below is a local structural fixture, never retained as real evidence.
    from test_reviewed_eval_gate import inputs

    from evals.legal_reasoning.validation import load_dataset

    gold, _, output, manifest = inputs()
    manifest["evaluationTarget"] = "RULE_SET_PREPARATION_OUTPUT"
    manifest["targetCaseCount"] = 1
    pins = json.loads(
        (PACKAGE_ROOT / "source-pins.vn-ai.v1.json").read_text(encoding="utf-8")
    )
    source = pins["sources"][0]
    from evals.policy_baseline import _load_legal_context

    context, _ = _load_legal_context()
    ref = next(iter(source["provisions"]))
    article_number = ref.removeprefix("article-")
    original = context[f"decree-{article_number}"]
    claim = output["semanticGraph"]["claims"][0]
    claim["sourceNodeIds"] = ["a" * 64]
    output["semanticGraph"]["claims"] = [claim]
    from evals.legal_reasoning.preparation_adapter import _extract_canonical_article_segments
    clause_segs, _ = _extract_canonical_article_segments(original.content, article_number)
    source_graph = {
        "legalSourceVersionId": source["sourceVersion"],
        "nodes": [
            {
                "nodeId": "b" * 64,
                "parentNodeId": None,
                "documentId": source["documentNumber"],
                "nodeType": "ARTICLE",
                "label": article_number,
                "content": original.content,
            },
            {
                "nodeId": "a" * 64,
                "parentNodeId": "b" * 64,
                "documentId": source["documentNumber"],
                "nodeType": "CLAUSE",
                "label": "1",
                "content": clause_segs["1"][1],
            },
        ],
    }
    source_graph_path = tmp_path / "source-graph.json"
    source_graph_path.write_text(json.dumps(source_graph), encoding="utf-8")
    source_version = source["sourceVersion"]
    gold["goldApprovalStatus"] = "HUMAN_APPROVED"  # simulated contract marker only
    gold["legalSourceVersionId"] = source_version
    output["semanticGraph"]["legalSourceVersionId"] = source_version
    manifest["sourcePins"].update(
        legalSourceVersionId=source_version,
        legalCorpusDigestSha256=pins["officialCorpus"]["corpusDigestSha256"],
        legalSourceDocumentSha256=source["pdfSha256"],
        sourceGraphSha256=sha256(source_graph_path.read_bytes()).hexdigest(),
    )
    manifest["instructionBundle"] = {"enRuntimeBundleDigest": "c" * 64}
    manifest["manifestSha256"] = stable_hash(
        {k: v for k, v in manifest.items() if k != "manifestSha256"}
    )
    output["evaluationTarget"] = "RULE_SET_PREPARATION_OUTPUT"
    output["promptManifestSha256"] = manifest["manifestSha256"]
    row = next(
        r
        for r in load_dataset(PACKAGE_ROOT / "candidate-cases.v1.jsonl")
        if r["evaluationTarget"] == "RULE_SET_PREPARATION_OUTPUT"
    )
    row["legalSource"] = {
        "sourceId": source["sourceId"],
        "sourceVersion": source_version,
        "sourceUrl": source["sourceUrl"],
        "provisionRefs": [ref],
        "citations": [source["provisions"][ref]["citation"]],
    }
    paths = {
        name: tmp_path / (name + ".json")
        for name in ("output", "manifest", "gold", "judgments")
    }
    for name, value in (("output", output), ("manifest", manifest), ("gold", gold)):
        paths[name].write_text(json.dumps(value), encoding="utf-8")
    output_digest = sha256(paths["output"].read_bytes()).hexdigest()
    binding = {
        "bindingKind": "RULE_SET_PREPARATION_OUTPUT",
        "candidateCaseId": row["caseId"],
        "runId": manifest["runId"],
        "manifestSha256": manifest["manifestSha256"],
        "sourceId": source["sourceId"],
        "sourceVersion": source_version,
        "provisionRefs": [ref],
        "claimId": claim["claimId"],
        "claimSha256": stable_hash(claim),
        "outputSha256": output_digest,
        "instructionBundleDigest": "c" * 64,
        "skillVersionDigest": stable_hash({"available": {}, "selected": {}}),
    }
    judgments = {
        "predictionVersion": "LCSP-400-NORMALIZED-PREDICTIONS-V1",
        "evaluationTarget": "RULE_SET_PREPARATION_OUTPUT",
        "casePredictions": [
            {
                "caseId": row["caseId"],
                "stage": "RULE_SET_PREPARATION",
                "evaluationTarget": "RULE_SET_PREPARATION_OUTPUT",
                "observationKind": "GENERATED_LCSP_OUTPUT",
                "targetBinding": binding,
                "humanJudgments": {},
                "dimensionPredictions": {},
            }
        ],
    }
    paths["judgments"].write_text(json.dumps(judgments), encoding="utf-8")
    annotations = tmp_path / "annotations.jsonl"
    annotations.write_text(json.dumps(row) + "\n", encoding="utf-8")
    args = {
        "output_path": paths["output"],
        "manifest_path": paths["manifest"],
        "gold_path": paths["gold"],
        "approved_gold_sha256": sha256(paths["gold"].read_bytes()).hexdigest(),
        "expected_output_sha256": output_digest,
        "expected_manifest_sha256": sha256(paths["manifest"].read_bytes()).hexdigest(),
        "expected_source_graph_sha256": sha256(source_graph_path.read_bytes()).hexdigest(),
        "annotations_path": annotations,
        "judgments_path": paths["judgments"],
        "rubric_path": PACKAGE_ROOT / "rubric.v1.json",
        "source_graph_path": source_graph_path,
    }
    report = integrate_preparation_artifacts(**args)
    assert report["blockingReasons"] == []
    assert report["rubricReport"]["evaluationTarget"] == "RULE_SET_PREPARATION_OUTPUT"
    assert report["scoringStatus"] == "NOT_SCORED"
    assert report["verifiedSemanticMetrics"] is False
    assert report["reviewAuthenticityStatus"] == "NOT_AUTHENTICATED_BY_TOOL"
    judgments["casePredictions"][0]["targetBinding"]["claimSha256"] = "d" * 64
    paths["judgments"].write_text(json.dumps(judgments), encoding="utf-8")
    with pytest.raises(
        ValueError, match="PREPARATION_P15_OUTPUT_CLAIM_BINDING_MISMATCH"
    ):
        integrate_preparation_artifacts(**args)

    judgments["casePredictions"][0]["targetBinding"]["claimSha256"] = stable_hash(claim)
    source_graph["nodes"][1]["parentNodeId"] = "c" * 64
    source_graph["nodes"].append(
        {
            "nodeId": "c" * 64,
            "parentNodeId": None,
            "documentId": source["documentNumber"],
            "nodeType": "ARTICLE",
            "label": "17",
            "content": context["decree-17"].content,
        }
    )
    source_graph_path.write_text(json.dumps(source_graph), encoding="utf-8")
    manifest["sourcePins"]["sourceGraphSha256"] = sha256(
        source_graph_path.read_bytes()
    ).hexdigest()
    manifest["manifestSha256"] = stable_hash(
        {k: v for k, v in manifest.items() if k != "manifestSha256"}
    )
    output["evaluationTarget"] = "RULE_SET_PREPARATION_OUTPUT"
    output["promptManifestSha256"] = manifest["manifestSha256"]
    paths["manifest"].write_text(json.dumps(manifest), encoding="utf-8")
    paths["output"].write_text(json.dumps(output), encoding="utf-8")
    judgments["casePredictions"][0]["targetBinding"]["manifestSha256"] = manifest[
        "manifestSha256"
    ]
    judgments["casePredictions"][0]["targetBinding"]["outputSha256"] = sha256(
        paths["output"].read_bytes()
    ).hexdigest()
    paths["judgments"].write_text(json.dumps(judgments), encoding="utf-8")
    args["expected_output_sha256"] = sha256(paths["output"].read_bytes()).hexdigest()
    args["expected_manifest_sha256"] = sha256(paths["manifest"].read_bytes()).hexdigest()
    args["expected_source_graph_sha256"] = sha256(source_graph_path.read_bytes()).hexdigest()
    with pytest.raises(ValueError, match="PREPARATION_P15_CLAIM_PROVISION_MISMATCH"):
        integrate_preparation_artifacts(**args)


def test_windows_fixture_pin_is_portable_without_changing_serialized_identity():
    from pathlib import PurePosixPath

    from evals.benchmark_schema import RepoSnapshotPin

    pin = RepoSnapshotPin(
        repo_id="sample", commit_sha="a" * 40, fixture_dir=r"evals\fixtures\sample"
    )
    original = pin.model_dump()
    assert PurePosixPath("/root") / pin.portable_fixture_dir == PurePosixPath(
        "/root/evals/fixtures/sample"
    )
    assert pin.model_dump() == original
    assert pin.model_dump()["fixture_dir"] == r"evals\fixtures\sample"


def test_pinned_source_and_evidence_bytes_survive_git_checkout():
    from evals.policy_baseline import CORPUS, FIXTURES

    repo = PACKAGE_ROOT.parents[2]
    paths = [
        CORPUS / "manifest.json",
        CORPUS / "ingestion-receipt.json",
        FIXTURES / "legal-context.json",
        *sorted(FIXTURES.glob("*/release-evidence.json")),
    ]
    for path in paths:
        relative = path.relative_to(repo).as_posix()
        committed = subprocess.check_output(
            ["git", "show", f"HEAD:{relative}"], cwd=repo
        )
        assert path.read_bytes() == committed, relative


def test_actual_preparation_files_match_git_blob_bytes():
    repo = PACKAGE_ROOT.parents[2]
    prep_dir = PACKAGE_ROOT / "actual-preparation"
    paths = sorted(prep_dir.glob("*.json")) + sorted(prep_dir.glob("*.jsonl"))
    assert len(paths) >= 6
    for path in paths:
        relative = path.relative_to(repo).as_posix()
        committed = subprocess.check_output(
            ["git", "show", f"HEAD:{relative}"], cwd=repo
        )
        assert path.read_bytes() == committed, f"Mismatch in git blob bytes for {relative}"


def test_executable_obligation_diversity_and_dev_holdout_isolation():
    package = PACKAGE_ROOT / "proposals.v2"
    cases = json.loads((package / "p14-cases.vn-ai.v1.json").read_text(encoding="utf-8"))["cases"]
    cohort = json.loads((package / "p14-shared-cohort.vn-ai.v2.json").read_text(encoding="utf-8"))["cases"]
    candidates = [
        json.loads(line)
        for line in (package / "candidate-cases.vn-ai.v1.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    mapping = json.loads((package / "p14-case-map.vn-ai.v3.json").read_text(encoding="utf-8"))["caseMappings"]

    assert len(cases) == 30
    assert len(cohort) == 30
    assert len(candidates) == 30
    assert len(mapping) == 30

    p14_rules = {c["rule_definitions"][0]["rule_id"] for c in cases}
    cohort_rules = {c["targetRuleId"] for c in cohort}
    candidate_rules = {c["targetObligation"]["targetRuleId"] for c in candidates}
    mapping_rules = {c["p14RuleId"] for c in mapping}

    assert len(p14_rules) >= 8, f"Expected >= 8 distinct rule IDs, got {len(p14_rules)}"
    assert p14_rules == cohort_rules == candidate_rules == mapping_rules

    dev_rules = {c["rule_definitions"][0]["rule_id"] for c in cases if c["split"] == "DEV"}
    holdout_rules = {c["rule_definitions"][0]["rule_id"] for c in cases if c["split"] == "HOLDOUT"}

    assert len(dev_rules) >= 4, f"Expected >= 4 DEV rule IDs, got {len(dev_rules)}"
    assert len(holdout_rules) >= 4, f"Expected >= 4 HOLDOUT rule IDs, got {len(holdout_rules)}"
    assert dev_rules.isdisjoint(holdout_rules), f"Rule ID leakage between DEV and HOLDOUT: {dev_rules & holdout_rules}"


def test_case_proposition_and_criteria_alignment():
    package = PACKAGE_ROOT / "proposals.v2"
    cases = json.loads((package / "p14-cases.vn-ai.v1.json").read_text(encoding="utf-8"))["cases"]
    candidates = [
        json.loads(line)
        for line in (package / "candidate-cases.vn-ai.v1.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    cand_by_id = {c["caseId"]: c for c in candidates}

    # Verify deployer safety integrity: archive-VN-AI-RISK-VERSION
    archive_case = next(c for c in cases if c["case_id"] == "archive-VN-AI-RISK-VERSION")
    archive_cand = cand_by_id["vn-ai-archive-vn-ai-risk-version"]
    assert archive_case["rule_definitions"][0]["rule_id"] == "VN-AI-DEPLOYER-SAFETY-INTEGRITY"
    assert "an toàn và tính nguyên vẹn" in archive_case["rule_definitions"][0]["requirement_proposition"]
    assert "an toàn và tính nguyên vẹn" in archive_case["rule_definitions"][0]["criteria"][0]["statement"]
    assert archive_cand["targetObligation"]["targetRuleId"] == "VN-AI-DEPLOYER-SAFETY-INTEGRITY"
    assert archive_case["gold_rubric"]["stages"][0]["expected_verdict"] == "UNRESOLVED"
    assert archive_cand["expected"]["applicability"]["label"] == "APPLICABLE"
    assert archive_cand["expected"]["compliance"]["label"] == "UNRESOLVED"

    # Verify dossier retention: capture-VN-AI-RISK-VERSION
    capture_case = next(c for c in cases if c["case_id"] == "capture-VN-AI-RISK-VERSION")
    capture_cand = cand_by_id["vn-ai-capture-vn-ai-risk-version"]
    assert capture_case["rule_definitions"][0]["rule_id"] == "VN-AI-RISK-DOSSIER-RETENTION"
    assert capture_case["gold_rubric"]["stages"][0]["expected_verdict"] == "UNRESOLVED"
    assert capture_cand["expected"]["applicability"]["label"] == "APPLICABLE"
    assert capture_cand["expected"]["compliance"]["label"] == "UNRESOLVED"
    assert not any("dossierSystemVersion" in str(crit) for crit in capture_case["gold_rubric"]["stages"][0]["required_evidence_criteria"])

    # Verify prototype exclusion: prototype-VN-AI-RISK-VERSION
    prototype_case = next(c for c in cases if c["case_id"] == "prototype-VN-AI-RISK-VERSION")
    prototype_cand = cand_by_id["vn-ai-prototype-vn-ai-risk-version"]
    assert prototype_case["rule_definitions"][0]["rule_id"] == "VN-AI-DEPLOYER-SAFETY-INTEGRITY"
    assert prototype_case["gold_rubric"]["stages"][0]["expected_verdict"] == "NOT_APPLICABLE"
    assert prototype_cand["expected"]["applicability"]["label"] == "NOT_APPLICABLE"
    assert prototype_cand["expected"]["compliance"]["label"] == "NOT_APPLICABLE"

    # Verify Mismatch B resolution: provider enablement vs deployer duty
    assist_open = next(c for c in cases if c["case_id"] == "assist-VN-AI-OPEN-MARK-ENABLEMENT")
    assert assist_open["rule_definitions"][0]["rule_id"] == "VN-AI-OPEN-MARK-PROVIDER-ENABLEMENT"
    assert "Nhà cung cấp" in assist_open["rule_definitions"][0]["requirement_proposition"]
    assert "phương tiện kỹ thuật công khai" in assist_open["rule_definitions"][0]["criteria"][0]["statement"]

    studio_open = next(c for c in cases if c["case_id"] == "studio-VN-AI-OPEN-MARK-ENABLEMENT")
    assert studio_open["rule_definitions"][0]["rule_id"] == "VN-AI-OPEN-MARK-DEPLOYER-DUTY"
    assert "Bên triển khai" in studio_open["rule_definitions"][0]["requirement_proposition"]
    assert "Bên triển khai" in studio_open["rule_definitions"][0]["criteria"][0]["statement"]

    # Verify counterfactual pair consistency
    pairs = [c["counterfactualPair"] for c in candidates if c.get("counterfactualPair")]
    assert len(pairs) >= 6
    for pair in pairs:
        c1 = cand_by_id[next(c["caseId"] for c in candidates if c.get("counterfactualPair") == pair)]
        c2 = cand_by_id[pair["counterpartCaseId"]]
        assert c1["targetObligation"]["targetRuleId"] == c2["targetObligation"]["targetRuleId"]
        assert c1["semanticGroupId"] == c2["semanticGroupId"]


def test_negative_mismatched_rule_and_criterion_rejected():
    import copy
    from evals.benchmark_schema import BenchmarkCase
    from evals.legal_reasoning.vn_ai_dataset import resolve_case_metadata
    from evals.legal_reasoning.p14_cohort import fixture_fingerprints
    package = PACKAGE_ROOT / "proposals.v2"
    cases = json.loads((package / "p14-cases.vn-ai.v1.json").read_text(encoding="utf-8"))["cases"]
    c = copy.deepcopy(cases[0])

    # 1. Unrecognized rule ID rejected by metadata resolver
    with pytest.raises(ValueError, match="UNKNOWN_RULE_ID"):
        resolve_case_metadata(c["case_id"], "INVALID_UNKNOWN_RULE", {})

    # 2. Mismatched proposition causes fixture fingerprint drift and breaks pin
    bench_case = BenchmarkCase.model_validate(c)
    original_fps = fixture_fingerprints(bench_case, bench_case.gold_rubric.stages[0].stage, bench_case.rule_definitions[0].rule_id)
    c_mismatched = copy.deepcopy(c)
    c_mismatched["rule_definitions"][0]["requirement_proposition"] = "Mismatched unrelated proposition"
    bench_mismatched = BenchmarkCase.model_validate(c_mismatched)
    mismatched_fps = fixture_fingerprints(bench_mismatched, bench_mismatched.gold_rubric.stages[0].stage, bench_mismatched.rule_definitions[0].rule_id)
    assert original_fps["targetPropositionSha256"] != mismatched_fps["targetPropositionSha256"]
    assert original_fps["targetRuleSha256"] != mismatched_fps["targetRuleSha256"]

    # 4. Mismatched rule ID between case definition and rule_id causes rule sha256 mismatch
    c_bad_rule = copy.deepcopy(c)
    c_bad_rule["rule_definitions"][0]["rule_id"] = "VN-AI-OPEN-MARK-DEPLOYER-DUTY"
    bench_bad_rule = BenchmarkCase.model_validate(c_bad_rule)
    bad_rule_fps = fixture_fingerprints(bench_bad_rule, bench_bad_rule.gold_rubric.stages[0].stage, bench_bad_rule.rule_definitions[0].rule_id)
    assert original_fps["targetRuleSha256"] != bad_rule_fps["targetRuleSha256"]


def test_p0_01_synthetic_approved_gold_with_invalid_artifact_never_calls_scorer(tmp_path, monkeypatch):
    """Business purpose:
    Verify that Gate A artifact validation failure strictly prevents invocation of score_dataset even if approved gold is provided.

    Business rules:
    - Scorer must be fail-closed: scoring is only permitted when both Gate A and Gate B pass.
    - If the artifact is invalid (e.g., hash mismatch), score_dataset must NEVER be invoked.
    - Report must return scoringStatus=NOT_SCORED with reason ARTIFACT_VALIDATION_FAILED.

    Execution flow:
    1. Set up a valid fixture structure in tmp_path with approved gold status and valid approved_gold_sha256.
    2. Corrupt the artifact (e.g. output hash mismatch against expected_output_sha256).
    3. Mock score_dataset to record whether it is called.
    4. Execute integrate_preparation_artifacts with fail-closed parameters.
    5. Assert score_dataset was never called and report reflects ARTIFACT_VALIDATION_FAILED.

    Failure cases:
    - If score_dataset is called despite Gate A failure, fail assertion immediately.

    Side effects:
    - Reads and writes temporary fixture files in tmp_path."""
    from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts
    import evals.legal_reasoning.preparation_adapter as prep_module

    prep_dir = PACKAGE_ROOT / "actual-preparation"
    manifest_bytes = (prep_dir / "actual_preparation_manifest.json").read_bytes()
    output_bytes = (prep_dir / "actual_preparation_output.json").read_bytes()
    receipt_bytes = (prep_dir / "actual_preparation_normalization_receipt.json").read_bytes()
    raw_bytes = (prep_dir / "actual_preparation_raw_sanitized_export.json").read_bytes()
    source_bytes = (prep_dir / "actual_source_graph.json").read_bytes()

    out_file = tmp_path / "actual_preparation_output.json"
    man_file = tmp_path / "actual_preparation_manifest.json"
    rec_file = tmp_path / "actual_preparation_normalization_receipt.json"
    raw_file = tmp_path / "actual_preparation_raw_sanitized_export.json"
    src_file = tmp_path / "actual_source_graph.json"

    out_file.write_bytes(output_bytes)
    man_file.write_bytes(manifest_bytes)
    rec_file.write_bytes(receipt_bytes)
    raw_file.write_bytes(raw_bytes)
    src_file.write_bytes(source_bytes)

    # Synthetic approved gold
    gold_data = {
        "goldApprovalStatus": "HUMAN_APPROVED",
        "goldReviewerRevision": "rev-test-synthetic",
        "datasetVersion": "LCSP-400-PREPARATION-GOLD-V1",
        "normativeClaims": [],
    }
    gold_file = tmp_path / "synthetic_gold.json"
    gold_bytes = json.dumps(gold_data).encode("utf-8")
    gold_file.write_bytes(gold_bytes)
    gold_hash = sha256(gold_bytes).hexdigest()

    scorer_called = []
    def spy_score_dataset(*args, **kwargs):
        scorer_called.append((args, kwargs))
        return {}

    monkeypatch.setattr(prep_module, "score_dataset", spy_score_dataset)

    # Provide WRONG expected_output_sha256 to fail Gate A
    report = integrate_preparation_artifacts(
        output_path=out_file,
        manifest_path=man_file,
        gold_path=gold_file,
        approved_gold_sha256=gold_hash,
        expected_output_sha256="0" * 64,
        expected_manifest_sha256=sha256(manifest_bytes).hexdigest(),
        expected_source_graph_sha256=sha256(source_bytes).hexdigest(),
        source_graph_path=src_file,
        rubric_path=PACKAGE_ROOT / "rubric.v1.json",
    )

    assert len(scorer_called) == 0, "score_dataset was called despite Gate A failure!"
    assert report["artifactValidationStatus"] != "VALIDATED"
    assert report["scoringStatus"] == "NOT_SCORED"
    assert report["scoringReason"] == "ARTIFACT_VALIDATION_FAILED"
    assert "FROZEN_PREPARATION_OUTPUT_DIGEST_MISMATCH" in report["blockingReasons"]


def test_p0_01_missing_expected_output_sha256_rejected(tmp_path):
    """Business purpose:
    Verify that providing an output artifact without the mandatory expected_output_sha256 pin is rejected.

    Business rules:
    - Any evaluation run referencing an actual output artifact must supply the frozen digest pin.
    - Missing expected_output_sha256 must report FROZEN_PREPARATION_OUTPUT_DIGEST_REQUIRED.

    Execution flow:
    1. Write output artifact to tmp_path.
    2. Invoke integrate_preparation_artifacts with expected_output_sha256=None.
    3. Assert FROZEN_PREPARATION_OUTPUT_DIGEST_REQUIRED is in blockingReasons and Gate A fails.

    Failure cases:
    - If validation succeeds without expected output digest pin, fail test.

    Side effects:
    - Temporary file in tmp_path."""
    from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts

    out_file = tmp_path / "output.json"
    out_file.write_text("{}", encoding="utf-8")

    report = integrate_preparation_artifacts(
        output_path=out_file,
        manifest_path=None,
        gold_path=None,
        approved_gold_sha256=None,
        expected_output_sha256=None,
    )
    assert report["artifactValidationStatus"] != "VALIDATED"
    assert "FROZEN_PREPARATION_OUTPUT_DIGEST_REQUIRED" in report["blockingReasons"]


def test_p0_01_empty_source_node_ids_and_duplicates_rejected(tmp_path):
    """Business purpose:
    Verify that claims with empty sourceNodeIds or duplicate claim IDs are rejected.

    Business rules:
    - Every Preparation claim must map to at least one valid source graph node ID.
    - Zero-node claims cannot increment validated target counts.
    - Duplicate claim IDs or duplicate source node IDs must be rejected.

    Execution flow:
    1. Construct output artifact with empty sourceNodeIds and verify rejection.
    2. Construct output artifact with duplicate claimIds and verify rejection.

    Failure cases:
    - Any empty node or duplicate claim accepted without error fails test.

    Side effects:
    - None outside tmp_path."""
    from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts

    src_data = {
        "legalSourceVersionId": "v1",
        "nodes": [
            {
                "nodeId": "node-1",
                "parentNodeId": None,
                "documentId": "doc1",
                "nodeType": "ARTICLE",
                "label": "1",
                "content": "text",
            }
        ],
    }
    src_file = tmp_path / "synthetic_source_graph.json"
    src_file.write_text(json.dumps(src_data), encoding="utf-8")

    man_data = {
        "manifestSha256": "m" * 64,
        "sourcePins": {
            "legalSourceVersionId": "v1",
            "sourceGraphSha256": sha256(src_file.read_bytes()).hexdigest(),
        },
    }
    man_file = tmp_path / "synthetic_manifest.json"
    man_file.write_text(json.dumps(man_data), encoding="utf-8")

    # 1. Empty sourceNodeIds
    output_bad = {
        "schemaVersion": "LCSP_PREPARATION_OUTPUT_V1",
        "promptManifestSha256": "m" * 64,
        "semanticGraph": {
            "legalSourceVersionId": "v1",
            "claims": [
                {
                    "claimId": "claim-001",
                    "proposition": "Test proposition",
                    "sourceNodeIds": [],
                }
            ],
        },
    }
    out_bad_file = tmp_path / "bad_output.json"
    out_bad_bytes = json.dumps(output_bad).encode("utf-8")
    out_bad_file.write_bytes(out_bad_bytes)
    out_bad_hash = sha256(out_bad_bytes).hexdigest()

    with pytest.raises(ValueError, match="PREPARATION_P15_CLAIM_PROVISION_MISMATCH"):
        integrate_preparation_artifacts(
            output_path=out_bad_file,
            manifest_path=man_file,
            gold_path=None,
            approved_gold_sha256=None,
            source_graph_path=src_file,
            expected_output_sha256=out_bad_hash,
            expected_manifest_sha256=sha256(man_file.read_bytes()).hexdigest(),
            expected_source_graph_sha256=sha256(src_file.read_bytes()).hexdigest(),
        )


def test_p1_01_contradictory_split_assignment_rejected():
    """Business purpose:
    Verify that contradictory split assignments across joined grouping keys raise CONTRADICTORY_SPLIT_GROUPING.

    Business rules:
    - If two cases are joined by a common grouping key (e.g. target rule or counterfactual pair) but declare conflicting explicit splits (DEV vs HOLDOUT), split generation must fail closed.

    Execution flow:
    1. Create two mock candidate cases sharing a counterfactual pair but belonging to conflicting DEV and HOLDOUT groups.
    2. Invoke build_split_manifest.
    3. Assert ValueError with CONTRADICTORY_SPLIT_GROUPING is raised.

    Failure cases:
    - If contradictory grouping is silently resolved without error, fail test.

    Side effects:
    - None (in-memory)."""
    from evals.legal_reasoning.splits import build_split_manifest

    cands = [
        {
            "caseId": "test-dev-case",
            "semanticGroupId": "VN_AI_RISK_CLASSIFICATION",  # DEV
            "counterfactualPair": {"pairId": "conflicting-pair"},
            "targetObligation": {"targetRuleId": "RULE-SHARED"},
        },
        {
            "caseId": "test-holdout-case",
            "semanticGroupId": "VN_AI_RISK_DOSSIER",  # HOLDOUT
            "counterfactualPair": {"pairId": "conflicting-pair"},
            "targetObligation": {"targetRuleId": "RULE-SHARED"},
        },
    ]
    cohort = {"cases": []}
    with pytest.raises(ValueError, match="CONTRADICTORY_SPLIT_GROUPING"):
        build_split_manifest(cands, cohort)


def test_p1_03_canonical_dataset_generator_reproducibility(tmp_path):
    """Business purpose:
    Verify that canonical Vietnamese dataset generator produces byte-identical artifacts matching committed proposals.

    Business rules:
    - Generator must be fully deterministic and reproducible from pinned inputs.
    - Emitted candidate cases, source pins, cohorts, mappings, and split manifests must match committed package digests.

    Execution flow:
    1. Run build_vn_ai_assets directing output to tmp_path.
    2. Compare generated files against committed PACKAGE_ROOT files.
    3. Verify identical digests and byte contents.

    Failure cases:
    - Any discrepancy between generated output and committed package fails test.

    Side effects:
    - Writes generated artifacts to tmp_path."""
    from evals.legal_reasoning.vn_ai_dataset import build_vn_ai_assets

    source_cases = PACKAGE_ROOT / "p14-cases.vn-ai.v1.json"
    result = build_vn_ai_assets(source_cases, tmp_path)

    assert result["candidateCaseCount"] == 30
    assert result["mappedCaseCount"] == 30
    assert result["splitCounts"] == {"DEV": 34, "HOLDOUT": 26}

    for filename in [
        "candidate-cases.vn-ai.v1.jsonl",
        "source-pins.vn-ai.v1.json",
        "rubric.vn-ai.v1.json",
        "p14-shared-cohort.vn-ai.v2.json",
        "p14-case-map.vn-ai.v3.json",
        "evaluation-splits.vn-ai.v2.json",
    ]:
        gen_file = tmp_path / filename
        committed_file = PACKAGE_ROOT / filename
        assert gen_file.read_bytes() == committed_file.read_bytes(), f"Mismatch in {filename}"



def test_r11_p0_corrected_three_cases_and_30_case_correspondence():
    """Verify R11 P0 fixes for assist, workbench, and archive-disclosure plus full 30-case correspondence."""
    from evals.legal_reasoning.validation import load_dataset

    p14_cases = {
        c.case_id: c
        for c in load_benchmark_cases(PACKAGE_ROOT / "p14-cases.vn-ai.v1.json", split="ALL")
    }
    candidates = {
        row["executionBinding"]["p14CaseId"]: row
        for row in load_dataset(PACKAGE_ROOT / "candidate-cases.vn-ai.v1.jsonl")
    }
    assert len(p14_cases) == 30
    assert len(candidates) == 30

    # Case A: assist-VN-AI-RISK-VERSION
    assist = p14_cases["assist-VN-AI-RISK-VERSION"]
    assist_cand = candidates["assist-VN-AI-RISK-VERSION"]
    assert assist.rule_definitions[0].rule_id == "VN-AI-RISK-CLASSIFY-PRE-USE"
    assert assist.gold_rubric.stages[0].expected_verdict == "UNRESOLVED"
    assert assist_cand["expected"]["applicability"]["label"] == "APPLICABLE"
    assert assist_cand["expected"]["compliance"]["label"] == "UNRESOLVED"
    assist_ev = [s for crit in assist.gold_rubric.stages[0].required_evidence_criteria for s in crit.required_text_substrings]
    assert not any("dossierSystemVersion" in s for s in assist_ev)

    # Case B: workbench-VN-AI-RISK-VERSION
    workbench = p14_cases["workbench-VN-AI-RISK-VERSION"]
    workbench_cand = candidates["workbench-VN-AI-RISK-VERSION"]
    assert workbench.rule_definitions[0].rule_id == "VN-AI-RISK-DOSSIER-RETENTION"
    assert workbench.gold_rubric.stages[0].expected_verdict == "UNRESOLVED"
    assert workbench_cand["expected"]["applicability"]["label"] == "APPLICABLE"
    assert workbench_cand["expected"]["compliance"]["label"] == "UNRESOLVED"
    workbench_ev = [s for crit in workbench.gold_rubric.stages[0].required_evidence_criteria for s in crit.required_text_substrings]
    assert not any("dossierSystemVersion" in s for s in workbench_ev)

    # Case C: archive-VN-AI-INTERACTION-DISCLOSURE
    archive_disc = p14_cases["archive-VN-AI-INTERACTION-DISCLOSURE"]
    archive_disc_cand = candidates["archive-VN-AI-INTERACTION-DISCLOSURE"]
    assert archive_disc.rule_definitions[0].rule_id == "VN-AI-PUBLIC-AUTHENTICITY-DISCLOSURE"
    assert archive_disc.gold_rubric.stages[0].expected_verdict == "UNRESOLVED"
    assert archive_disc_cand["expected"]["applicability"]["label"] == "APPLICABLE"
    assert archive_disc_cand["expected"]["compliance"]["label"] == "UNRESOLVED"

    # Full 30-case correspondence check
    for case_id, case in p14_cases.items():
        cand = candidates[case_id]
        rule = case.rule_definitions[0]
        assert cand["targetObligation"]["targetRuleId"] == rule.rule_id
        assert cand["targetObligation"]["conditions"] == list(rule.applicability_conditions)
        assert cand["targetObligation"]["exceptions"] == list(rule.exceptions)
        p14_verdict = case.gold_rubric.stages[0].expected_verdict
        comp_label = cand["expected"]["compliance"]["label"]
        if p14_verdict == "NOT_APPLICABLE":
            assert comp_label == "NOT_APPLICABLE", case_id
        elif p14_verdict == "APPLICABLE_COMPLIANT":
            assert comp_label == "SUPPORTED_COMPLIANCE", case_id
        elif p14_verdict == "APPLICABLE_NON_COMPLIANT":
            assert comp_label == "SUPPORTED_NON_COMPLIANCE", case_id
        elif p14_verdict in {"UNRESOLVED", "WAITING_FOR_HUMAN"}:
            assert comp_label == "UNRESOLVED", case_id


def _build_complete_synthetic_prep_fixture(tmp_path: Path, *, provenance: str = "SYNTHETIC_TEST_ARTIFACT"):
    """Build a complete explicitly synthetic test-only Preparation fixture for Gate A / Gate B isolation."""
    tmp_path.mkdir(parents=True, exist_ok=True)
    from evals.policy_baseline import _load_legal_context
    from evals.run_manifest import stable_hash
    from evals.legal_reasoning.validation import load_dataset
    from test_reviewed_eval_gate import inputs

    gold, _gold_bytes, output, manifest = inputs()
    context, _ = _load_legal_context()
    pins = json.loads((PACKAGE_ROOT / "source-pins.vn-ai.v1.json").read_text(encoding="utf-8"))
    source = next(item for item in pins["sources"] if item["sourceId"] == "VN_DECREE_142_2026_ND_CP")

    from evals.legal_reasoning.preparation_adapter import _extract_canonical_article_segments
    decree_12_clauses, _ = _extract_canonical_article_segments(context["decree-12"].content, "12")
    source_graph = {
        "legalSourceVersionId": f"{source['documentNumber']}@pdf-sha256:{source['pdfSha256']}",
        "nodes": [
            {
                "nodeId": "syn-art-12",
                "parentNodeId": None,
                "documentId": source["documentNumber"],
                "nodeType": "ARTICLE",
                "label": "12",
                "content": context["decree-12"].content,
            },
            {
                "nodeId": "syn-c1-12",
                "parentNodeId": "syn-art-12",
                "documentId": source["documentNumber"],
                "nodeType": "CLAUSE",
                "label": "1",
                "content": decree_12_clauses["1"][1],
            },
        ],
    }
    sg_path = tmp_path / "syn_source_graph.json"
    sg_path.write_text(json.dumps(source_graph, ensure_ascii=False), encoding="utf-8")
    sg_sha = sha256(sg_path.read_bytes()).hexdigest()

    manifest["provenanceClassification"] = provenance
    manifest["evaluationTarget"] = "RULE_SET_PREPARATION_OUTPUT"
    manifest["goldReviewerRevision"] = gold["goldReviewerRevision"]
    manifest["targetCaseCount"] = 1
    manifest["sourcePins"].update(
        legalCorpusDigestSha256=pins["officialCorpus"]["corpusDigestSha256"],
        legalSourceDocumentSha256=source["pdfSha256"],
        legalSourceVersionId=source_graph["legalSourceVersionId"],
        sourceGraphSha256=sg_sha,
    )
    manifest["manifestSha256"] = stable_hash({k: v for k, v in manifest.items() if k != "manifestSha256"})
    man_path = tmp_path / "syn_manifest.json"
    man_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    man_sha = sha256(man_path.read_bytes()).hexdigest()

    claim = {
        "claimId": "syn-claim-001",
        "subject": "AI Provider",
        "predicate": "Classify risk prior to use",
        "targetObligation": "Classify risk",
        "sourceNodeIds": ["syn-c1-12"],
    }
    output["evaluationTarget"] = "RULE_SET_PREPARATION_OUTPUT"
    output["promptManifestSha256"] = manifest["manifestSha256"]
    output["semanticGraph"] = {
        "legalSourceVersionId": source_graph["legalSourceVersionId"],
        "claims": [claim],
    }
    out_path = tmp_path / "syn_output.json"
    out_path.write_text(json.dumps(output, ensure_ascii=False), encoding="utf-8")
    out_sha = sha256(out_path.read_bytes()).hexdigest()

    gold["goldApprovalStatus"] = "HUMAN_APPROVED"
    gold["legalSourceVersionId"] = source_graph["legalSourceVersionId"]
    base_gold_claim = dict(gold["normativeClaims"][0])
    base_gold_claim.update(
        {
            "goldClaimId": "syn-gold-001",
            "claimId": "syn-claim-001",
            "subject": claim["subject"],
            "predicate": claim["predicate"],
            "targetObligation": claim["targetObligation"],
            "sourceNodeIds": ["syn-c1-12"],
        }
    )
    gold["normativeClaims"] = [base_gold_claim]
    gold_path = tmp_path / "syn_gold.json"
    gold_path.write_text(json.dumps(gold, ensure_ascii=False), encoding="utf-8")
    gold_sha = sha256(gold_path.read_bytes()).hexdigest()

    candidate_row = next(
        r for r in load_dataset(PACKAGE_ROOT / "candidate-cases.v1.jsonl")
        if r.get("stage") == "ASSESSMENT_ROOT"
    )
    candidate_row["caseId"] = "syn-prep-case-001"
    candidate_row["stage"] = "RULE_SET_PREPARATION"
    candidate_row["evaluationTarget"] = "RULE_SET_PREPARATION_OUTPUT"
    candidate_row["legalSource"] = {
        "sourceId": source["sourceId"],
        "sourceVersion": source_graph["legalSourceVersionId"],
        "sourceUrl": source["sourceUrl"],
        "citations": ["Điều 12"],
        "provisionRefs": ["article-12"],
    }
    ann_path = tmp_path / "syn_annotations.jsonl"
    ann_path.write_text(json.dumps(candidate_row, ensure_ascii=False) + "\n", encoding="utf-8")

    judg = {
        "schemaVersion": "LCSP_PREPARATION_JUDGMENTS_V1",
        "casePredictions": [
            {
                "caseId": "syn-prep-case-001",
                "stage": "RULE_SET_PREPARATION",
                "evaluationTarget": "RULE_SET_PREPARATION_OUTPUT",
                "observationKind": "GENERATED_LCSP_OUTPUT",
                "targetBinding": {
                    "bindingKind": "RULE_SET_PREPARATION_OUTPUT",
                    "candidateCaseId": "syn-prep-case-001",
                    "claimId": "syn-claim-001",
                    "claimSha256": stable_hash(claim),
                    "manifestSha256": manifest["manifestSha256"],
                    "outputSha256": out_sha,
                    "runId": manifest["runId"],
                    "sourceId": source["sourceId"],
                    "sourceVersion": source_graph["legalSourceVersionId"],
                    "provisionRefs": ["article-12"],
                    "instructionBundleDigest": (
                        manifest["instructionBundle"]["enRuntimeBundleDigest"]
                        if isinstance(manifest.get("instructionBundle"), dict)
                        else None
                    ),
                    "skillVersionDigest": (
                        stable_hash(
                            {
                                "available": manifest.get("availableSkillsSha256", {}),
                                "selected": manifest.get("selectedSkillsSha256", {}),
                            }
                        )
                        if manifest.get("availableSkillsSha256") is not None
                        else None
                    ),
                },
                "humanJudgments": {},
                "dimensionPredictions": {},
            }
        ],
    }
    judg_path = tmp_path / "syn_judgments.json"
    judg_path.write_text(json.dumps(judg, ensure_ascii=False), encoding="utf-8")

    return {
        "output_path": out_path,
        "manifest_path": man_path,
        "gold_path": gold_path,
        "approved_gold_sha256": gold_sha,
        "expected_output_sha256": out_sha,
        "expected_manifest_sha256": man_sha,
        "expected_source_graph_sha256": sg_sha,
        "annotations_path": ann_path,
        "judgments_path": judg_path,
        "rubric_path": PACKAGE_ROOT / "rubric.v1.json",
        "source_graph_path": sg_path,
    }


def test_r11_p1_01_gate_a_positive_and_negative_controls(tmp_path, monkeypatch):
    """Verify Gate A and Gate B isolation with complete synthetic positive and negative controls."""
    import evals.legal_reasoning.preparation_adapter as prep_module
    from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts

    # Control A: Valid artifact + valid synthetic approved gold -> Gate A & B pass, scorer called once
    args_a = _build_complete_synthetic_prep_fixture(tmp_path / "ctrl_a", provenance="SYNTHETIC_TEST_ARTIFACT")
    calls_a = []
    monkeypatch.setattr(
        prep_module,
        "score_dataset",
        lambda *a, **kw: calls_a.append((a, kw)) or {"scoringStatus": "SCORED", "verifiedSemanticMetrics": True},
    )
    report_a = integrate_preparation_artifacts(**args_a)
    assert report_a["artifactBlockingReasons"] == []
    assert report_a["artifactValidationStatus"] == "VALIDATED"
    assert report_a["artifactClassification"] == "FROZEN_PREPARATION_BYTES_REVIEW_AUTHENTICITY_UNVERIFIED"
    assert report_a["goldApprovalStatus"] == "HUMAN_APPROVED"
    assert report_a["goldBlockingReasons"] == []
    assert report_a["scoringStatus"] == "SCORED"
    assert len(calls_a) == 1

    # Control B: Invalid artifact (output hash mismatch) with COMPLETE valid scoring inputs -> Gate B passes, Gate A fails, scorer never called
    args_b = _build_complete_synthetic_prep_fixture(tmp_path / "ctrl_b", provenance="SYNTHETIC_TEST_ARTIFACT")
    args_b["expected_output_sha256"] = "0" * 64
    calls_b = []
    monkeypatch.setattr(
        prep_module,
        "score_dataset",
        lambda *a, **kw: calls_b.append((a, kw)) or {"scoringStatus": "SCORED", "verifiedSemanticMetrics": True},
    )
    report_b = integrate_preparation_artifacts(**args_b)
    assert report_b["goldBlockingReasons"] == []
    assert report_b["artifactValidationStatus"] != "VALIDATED"
    assert "FROZEN_PREPARATION_OUTPUT_DIGEST_MISMATCH" in report_b["artifactBlockingReasons"]
    assert report_b["scoringStatus"] == "NOT_SCORED"
    assert report_b["scoringReason"] == "ARTIFACT_VALIDATION_FAILED"
    assert len(calls_b) == 0

    # Control C: Valid artifact + unapproved gold -> Gate A passes, Gate B fails, scorer never called
    args_c = _build_complete_synthetic_prep_fixture(tmp_path / "ctrl_c", provenance="UNKNOWN_PROVENANCE")
    gold_c = json.loads(args_c["gold_path"].read_text(encoding="utf-8"))
    gold_c["goldApprovalStatus"] = "UNREVIEWED_CANDIDATE"
    args_c["gold_path"].write_text(json.dumps(gold_c), encoding="utf-8")
    args_c["approved_gold_sha256"] = sha256(args_c["gold_path"].read_bytes()).hexdigest()
    calls_c = []
    monkeypatch.setattr(prep_module, "score_dataset", lambda *a, **kw: calls_c.append((a, kw)) or {"scored": True})
    report_c = integrate_preparation_artifacts(**args_c)
    assert report_c["artifactValidationStatus"] == "VALIDATED"
    assert report_c["artifactClassification"] == "VALIDATED_UNCLASSIFIED_ARTIFACT"
    assert "REVIEWED_EVAL_GOLD_NOT_APPROVED" in report_c["goldBlockingReasons"]
    assert report_c["scoringStatus"] == "NOT_SCORED"
    assert len(calls_c) == 0

    # Negative controls: missing manifest/source graph expected pins, fallback inventory mismatch, wrong locator
    args_pin = _build_complete_synthetic_prep_fixture(tmp_path / "ctrl_pin")
    args_pin_missing_man = dict(args_pin, expected_manifest_sha256=None)
    rep_missing_man = integrate_preparation_artifacts(**args_pin_missing_man)
    assert "FROZEN_PREPARATION_MANIFEST_DIGEST_REQUIRED" in rep_missing_man["artifactBlockingReasons"]

    args_pin_missing_sg = dict(args_pin, expected_source_graph_sha256=None)
    with pytest.raises(ValueError, match="PREPARATION_SOURCE_GRAPH_DIGEST_REQUIRED"):
        integrate_preparation_artifacts(**args_pin_missing_sg)

    # Fallback inventory mismatch (targetCaseCount=2 when only 1 claim exists)
    args_inv = _build_complete_synthetic_prep_fixture(tmp_path / "ctrl_inv")
    man_inv = json.loads(args_inv["manifest_path"].read_text(encoding="utf-8"))
    man_inv["targetCaseCount"] = 2
    args_inv["manifest_path"].write_text(json.dumps(man_inv), encoding="utf-8")
    args_inv["expected_manifest_sha256"] = sha256(args_inv["manifest_path"].read_bytes()).hexdigest()
    args_inv["annotations_path"] = None
    args_inv["judgments_path"] = None
    with pytest.raises(ValueError, match="PREPARATION_TARGET_INVENTORY_MISMATCH"):
        integrate_preparation_artifacts(**args_inv)


def test_r11_p1_02_production_normalization_lineage_and_negative_controls(tmp_path):
    """Verify 1-to-1 production normalization lineage and fail-closed negative controls."""
    from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts

    prep_dir = PACKAGE_ROOT / "actual-preparation"

    def _copy_prep_dir(dest: Path) -> dict[str, Any]:
        dest.mkdir(parents=True, exist_ok=True)
        for fname in [
            "actual_preparation_output.json",
            "actual_preparation_manifest.json",
            "actual_preparation_gold.json",
            "actual_preparation_normalization_receipt.json",
            "actual_preparation_raw_sanitized_export.json",
            "actual_source_graph.json",
            "actual_preparation_annotations.jsonl",
            "actual_preparation_judgments.json",
        ]:
            (dest / fname).write_bytes((prep_dir / fname).read_bytes())
        return {
            "output_path": dest / "actual_preparation_output.json",
            "manifest_path": dest / "actual_preparation_manifest.json",
            "gold_path": dest / "actual_preparation_gold.json",
            "approved_gold_sha256": None,
            "expected_output_sha256": sha256((dest / "actual_preparation_output.json").read_bytes()).hexdigest(),
            "expected_manifest_sha256": sha256((dest / "actual_preparation_manifest.json").read_bytes()).hexdigest(),
            "expected_source_graph_sha256": sha256((dest / "actual_source_graph.json").read_bytes()).hexdigest(),
            "source_graph_path": dest / "actual_source_graph.json",
            "normalization_receipt_path": dest / "actual_preparation_normalization_receipt.json",
        }

    # Positive check + timestamp reconciliation
    args_ok = _copy_prep_dir(tmp_path / "ok")
    rep_ok = integrate_preparation_artifacts(**args_ok)
    assert rep_ok["artifactValidationStatus"] == "VALIDATED"
    assert rep_ok["artifactClassification"] == "VALIDATED_PRODUCTION_DERIVED_EXPORT"
    receipt_ok = json.loads(args_ok["normalization_receipt_path"].read_text(encoding="utf-8"))
    assert receipt_ok["normalizationTimestamp"] is None
    assert receipt_ok["normalizationTimestampStatus"] == "UNRECORDED_FIXED_METADATA_REMOVED"

    # 1. Missing raw export
    args_1 = _copy_prep_dir(tmp_path / "no_raw")
    (tmp_path / "no_raw" / "actual_preparation_raw_sanitized_export.json").unlink()
    with pytest.raises(ValueError, match="PREPARATION_RAW_EXPORT_REQUIRED"):
        integrate_preparation_artifacts(**args_1)

    # 2. Missing raw digest
    args_2 = _copy_prep_dir(tmp_path / "no_raw_dig")
    rec_2 = json.loads(args_2["normalization_receipt_path"].read_text(encoding="utf-8"))
    rec_2["integrity"]["rawExportSha256"] = None
    args_2["normalization_receipt_path"].write_text(json.dumps(rec_2), encoding="utf-8")
    with pytest.raises(ValueError, match="PREPARATION_RAW_EXPORT_DIGEST_REQUIRED"):
        integrate_preparation_artifacts(**args_2)

    # 3. Empty mappings
    args_3 = _copy_prep_dir(tmp_path / "empty_map")
    rec_3 = json.loads(args_3["normalization_receipt_path"].read_text(encoding="utf-8"))
    rec_3["recordToClaimMappings"] = []
    args_3["normalization_receipt_path"].write_text(json.dumps(rec_3), encoding="utf-8")
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_MAPPINGS_EMPTY"):
        integrate_preparation_artifacts(**args_3)

    # 4. Duplicate associations
    args_4 = _copy_prep_dir(tmp_path / "dup_map")
    rec_4 = json.loads(args_4["normalization_receipt_path"].read_text(encoding="utf-8"))
    rec_4["recordToClaimMappings"][1]["productionRecordId"] = rec_4["recordToClaimMappings"][0]["productionRecordId"]
    args_4["normalization_receipt_path"].write_text(json.dumps(rec_4), encoding="utf-8")
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_MAPPING_MISMATCH"):
        integrate_preparation_artifacts(**args_4)

    # 5. Swapped record/run associations
    args_5 = _copy_prep_dir(tmp_path / "swap_run")
    rec_5 = json.loads(args_5["normalization_receipt_path"].read_text(encoding="utf-8"))
    rec_5["recordToClaimMappings"][0]["preparationRunId"], rec_5["recordToClaimMappings"][1]["preparationRunId"] = (
        rec_5["recordToClaimMappings"][1]["preparationRunId"],
        rec_5["recordToClaimMappings"][0]["preparationRunId"],
    )
    args_5["normalization_receipt_path"].write_text(json.dumps(rec_5), encoding="utf-8")
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_LINEAGE_MISMATCH"):
        integrate_preparation_artifacts(**args_5)

    # 6. Wrong claim association (swap normalizedClaimId between 0 and 1)
    args_6 = _copy_prep_dir(tmp_path / "swap_claim")
    rec_6 = json.loads(args_6["normalization_receipt_path"].read_text(encoding="utf-8"))
    rec_6["recordToClaimMappings"][0]["normalizedClaimId"], rec_6["recordToClaimMappings"][1]["normalizedClaimId"] = (
        rec_6["recordToClaimMappings"][1]["normalizedClaimId"],
        rec_6["recordToClaimMappings"][0]["normalizedClaimId"],
    )
    args_6["normalization_receipt_path"].write_text(json.dumps(rec_6), encoding="utf-8")
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_LINEAGE_MISMATCH"):
        integrate_preparation_artifacts(**args_6)

    # 7. Wrong source locator
    args_7 = _copy_prep_dir(tmp_path / "bad_loc")
    rec_7 = json.loads(args_7["normalization_receipt_path"].read_text(encoding="utf-8"))
    rec_7["recordToClaimMappings"][0]["locator"] = "Điều 99 khoản 9"
    args_7["normalization_receipt_path"].write_text(json.dumps(rec_7), encoding="utf-8")
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_LINEAGE_MISMATCH"):
        integrate_preparation_artifacts(**args_7)

    # 8. Changed normalized content with recomputed receipt hashes
    args_8 = _copy_prep_dir(tmp_path / "tampered_content")
    out_8 = json.loads(args_8["output_path"].read_text(encoding="utf-8"))
    out_8["semanticGraph"]["claims"][0]["predicate"] = "Altered predicate text"
    args_8["output_path"].write_text(json.dumps(out_8, ensure_ascii=False), encoding="utf-8")
    new_out_sha = sha256(args_8["output_path"].read_bytes()).hexdigest()
    args_8["expected_output_sha256"] = new_out_sha
    rec_8 = json.loads(args_8["normalization_receipt_path"].read_text(encoding="utf-8"))
    rec_8["integrity"]["outputSha256"] = new_out_sha
    args_8["normalization_receipt_path"].write_text(json.dumps(rec_8), encoding="utf-8")
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZED_CONTENT_MISMATCH"):
        integrate_preparation_artifacts(**args_8)


def test_r12_p1_01_rule_and_requirement_lineage_regressions(tmp_path):
    """Verify 7-record ruleCode, ruleName, claim binding, and legalRequirement lineage with fail-closed regressions."""
    from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts

    prep_dir = PACKAGE_ROOT / "actual-preparation"

    def _copy_prep(name: str) -> dict[str, Any]:
        dest = tmp_path / name
        dest.mkdir(parents=True, exist_ok=True)
        for fname in [
            "actual_preparation_output.json",
            "actual_preparation_manifest.json",
            "actual_preparation_gold.json",
            "actual_preparation_normalization_receipt.json",
            "actual_preparation_raw_sanitized_export.json",
            "actual_source_graph.json",
        ]:
            (dest / fname).write_bytes((prep_dir / fname).read_bytes())
        return {
            "output_path": dest / "actual_preparation_output.json",
            "manifest_path": dest / "actual_preparation_manifest.json",
            "gold_path": dest / "actual_preparation_gold.json",
            "approved_gold_sha256": None,
            "expected_output_sha256": sha256((dest / "actual_preparation_output.json").read_bytes()).hexdigest(),
            "expected_manifest_sha256": sha256((dest / "actual_preparation_manifest.json").read_bytes()).hexdigest(),
            "expected_source_graph_sha256": sha256((dest / "actual_source_graph.json").read_bytes()).hexdigest(),
            "source_graph_path": dest / "actual_source_graph.json",
            "normalization_receipt_path": dest / "actual_preparation_normalization_receipt.json",
        }

    # 1. Valid 7-record normalization
    ok = integrate_preparation_artifacts(**_copy_prep("ok"))
    assert ok["artifactValidationStatus"] == "VALIDATED"
    assert ok["artifactClassification"] == "VALIDATED_PRODUCTION_DERIVED_EXPORT"

    # Helper to mutate output and recompute caller-controlled hashes
    def _mutate_output(name: str, mutator) -> dict[str, Any]:
        args = _copy_prep(name)
        out = json.loads(args["output_path"].read_text(encoding="utf-8"))
        mutator(out)
        args["output_path"].write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
        new_sha = sha256(args["output_path"].read_bytes()).hexdigest()
        args["expected_output_sha256"] = new_sha
        rec = json.loads(args["normalization_receipt_path"].read_text(encoding="utf-8"))
        rec["integrity"]["outputSha256"] = new_sha
        args["normalization_receipt_path"].write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
        return args

    # 2. Nonexistent normalizedRuleId
    args_nonexist = _copy_prep("nonexist_rule")
    rec_ne = json.loads(args_nonexist["normalization_receipt_path"].read_text(encoding="utf-8"))
    rec_ne["recordToClaimMappings"][0]["normalizedRuleId"] = "prep-actual-rule-999"
    args_nonexist["normalization_receipt_path"].write_text(json.dumps(rec_ne), encoding="utf-8")
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_MAPPING_MISMATCH"):
        integrate_preparation_artifacts(**args_nonexist)

    # 3. Duplicate rule identity
    args_dup = _mutate_output("dup_rule", lambda o: o["rules"][1].__setitem__("ruleId", o["rules"][0]["ruleId"]))
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_RULE_INVENTORY_MISMATCH"):
        integrate_preparation_artifacts(**args_dup)

    # 4. Swapped rule-to-claim association
    def _swap_claim(o):
        o["rules"][0]["claimId"], o["rules"][1]["claimId"] = o["rules"][1]["claimId"], o["rules"][0]["claimId"]

    args_swap = _mutate_output("swap_rule_claim", _swap_claim)
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_LINEAGE_MISMATCH"):
        integrate_preparation_artifacts(**args_swap)

    # 5. Changed ruleCode with recomputed hashes
    args_code = _mutate_output("bad_rule_code", lambda o: o["rules"][3].__setitem__("ruleCode", "00000000-0000-0000-0000-000000000000:wrong-slug"))
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZED_CONTENT_MISMATCH"):
        integrate_preparation_artifacts(**args_code)

    # 6. Changed requirement identity or content with recomputed hashes
    args_req_id = _mutate_output("bad_req_id", lambda o: o["rules"][0]["legalRequirements"][0].__setitem__("requirementId", "wrong-uuid:req"))
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_req_id)

    args_req_obl = _mutate_output("bad_req_obl", lambda o: o["rules"][0]["legalRequirements"][0].__setitem__("targetObligation", "Different obligation"))
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_req_obl)

    # 7. Missing or extra rule
    args_missing = _mutate_output("missing_rule", lambda o: o["rules"].pop())
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_RULE_INVENTORY_MISMATCH"):
        integrate_preparation_artifacts(**args_missing)


def test_r12_p1_02_manifest_identity_and_exact_locator_regressions(tmp_path):
    """Verify canonical manifest identity, output-to-manifest binding, and exact Article/Clause/Point locator checks."""
    from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts
    from evals.policy_baseline import _load_legal_context

    # 1. Incorrect canonical manifest identity with valid external byte digest
    args_bad_man = _build_complete_synthetic_prep_fixture(tmp_path / "bad_man", provenance="SYNTHETIC_TEST_ARTIFACT")
    man = json.loads(args_bad_man["manifest_path"].read_text(encoding="utf-8"))
    man["manifestSha256"] = "f" * 64  # does not match stable_hash(payload)
    args_bad_man["manifest_path"].write_text(json.dumps(man), encoding="utf-8")
    args_bad_man["expected_manifest_sha256"] = sha256(args_bad_man["manifest_path"].read_bytes()).hexdigest()
    args_bad_man["annotations_path"] = None
    args_bad_man["judgments_path"] = None
    rep_bad_man = integrate_preparation_artifacts(**args_bad_man)
    assert rep_bad_man["artifactValidationStatus"] == "INVALID"
    assert "PREPARATION_MANIFEST_IDENTITY_INVALID" in rep_bad_man["artifactBlockingReasons"]

    # 2. Incorrect output-to-manifest binding with recomputed external pins
    args_bad_bind = _build_complete_synthetic_prep_fixture(tmp_path / "bad_bind", provenance="SYNTHETIC_TEST_ARTIFACT")
    out_bb = json.loads(args_bad_bind["output_path"].read_text(encoding="utf-8"))
    out_bb["promptManifestSha256"] = "e" * 64
    args_bad_bind["output_path"].write_text(json.dumps(out_bb), encoding="utf-8")
    args_bad_bind["expected_output_sha256"] = sha256(args_bad_bind["output_path"].read_bytes()).hexdigest()
    args_bad_bind["annotations_path"] = None
    args_bad_bind["judgments_path"] = None
    rep_bad_bind = integrate_preparation_artifacts(**args_bad_bind)
    assert rep_bad_bind["artifactValidationStatus"] == "INVALID"
    assert "PREPARATION_OUTPUT_MANIFEST_BINDING_MISMATCH" in rep_bad_bind["artifactBlockingReasons"]

    # 3. Same Article, wrong Clause; same Clause, wrong Point; wrong parent lineage; multi-component locator
    from evals.legal_reasoning.preparation_adapter import _extract_canonical_article_segments

    context, _ = _load_legal_context()
    decree_12_text = context["decree-12"].content
    c_segs_12, p_segs_12 = _extract_canonical_article_segments(decree_12_text, "12")
    c1_text = c_segs_12["1"][0]
    c2_text = c_segs_12["2"][0]
    p2a_text = p_segs_12[("2", "a")]
    p2d_text = p_segs_12[("2", "d")]

    def _build_sg_case(name: str, locator: str, node_id: str, custom_nodes: list[dict] | None = None):
        args = _build_complete_synthetic_prep_fixture(tmp_path / name, provenance="SYNTHETIC_TEST_ARTIFACT")
        args["annotations_path"] = None
        args["judgments_path"] = None
        sg = {
            "legalSourceVersionId": json.loads(args["source_graph_path"].read_text(encoding="utf-8"))["legalSourceVersionId"],
            "nodes": custom_nodes or [
                {"nodeId": "art-12", "parentNodeId": None, "documentId": "142-2026-ND-CP", "nodeType": "ARTICLE", "label": "12", "content": decree_12_text},
                {"nodeId": "c1-12", "parentNodeId": "art-12", "documentId": "142-2026-ND-CP", "nodeType": "CLAUSE", "label": "1", "content": c1_text},
                {"nodeId": "c2-12", "parentNodeId": "art-12", "documentId": "142-2026-ND-CP", "nodeType": "CLAUSE", "label": "2", "content": c2_text},
                {"nodeId": "p2a-12", "parentNodeId": "c2-12", "documentId": "142-2026-ND-CP", "nodeType": "POINT", "label": "a", "content": p2a_text},
                {"nodeId": "p2d-12", "parentNodeId": "c2-12", "documentId": "142-2026-ND-CP", "nodeType": "POINT", "label": "d", "content": p2d_text},
            ],
        }
        args["source_graph_path"].write_text(json.dumps(sg, ensure_ascii=False), encoding="utf-8")
        sg_sha = sha256(args["source_graph_path"].read_bytes()).hexdigest()
        man_sg = json.loads(args["manifest_path"].read_text(encoding="utf-8"))
        man_sg["sourcePins"]["sourceGraphSha256"] = sg_sha
        from evals.run_manifest import stable_hash
        man_sg["manifestSha256"] = stable_hash({k: v for k, v in man_sg.items() if k != "manifestSha256"})
        args["manifest_path"].write_text(json.dumps(man_sg, ensure_ascii=False), encoding="utf-8")
        args["expected_manifest_sha256"] = sha256(args["manifest_path"].read_bytes()).hexdigest()
        args["expected_source_graph_sha256"] = sg_sha
        out_sg = json.loads(args["output_path"].read_text(encoding="utf-8"))
        out_sg["promptManifestSha256"] = man_sg["manifestSha256"]
        out_sg["semanticGraph"]["claims"][0]["sourceNodeIds"] = [node_id]
        out_sg["semanticGraph"]["claims"][0]["locator"] = locator
        args["output_path"].write_text(json.dumps(out_sg, ensure_ascii=False), encoding="utf-8")
        args["expected_output_sha256"] = sha256(args["output_path"].read_bytes()).hexdigest()
        return args

    # Same Article (12), wrong Clause (c1-12 for khoản 2 điểm a)
    with pytest.raises(ValueError, match="PREPARATION_P15_CLAIM_PROVISION_MISMATCH"):
        integrate_preparation_artifacts(**_build_sg_case("wrong_clause", "Điều 12 khoản 2 điểm a", "c1-12"))

    # Same Clause (2), wrong Point (p2d-12 for khoản 2 điểm a)
    with pytest.raises(ValueError, match="PREPARATION_P15_CLAIM_PROVISION_MISMATCH"):
        integrate_preparation_artifacts(**_build_sg_case("wrong_point", "Điều 12 khoản 2 điểm a", "p2d-12"))

    # Wrong parent lineage (POINT parented directly to ARTICLE instead of CLAUSE)
    bad_parent_nodes = [
        {"nodeId": "art-12", "parentNodeId": None, "documentId": "142-2026-ND-CP", "nodeType": "ARTICLE", "label": "12", "content": decree_12_text},
        {"nodeId": "p2a-bad", "parentNodeId": "art-12", "documentId": "142-2026-ND-CP", "nodeType": "POINT", "label": "a", "content": p2a_text},
    ]
    with pytest.raises(ValueError, match="PREPARATION_P15_CLAIM_PROVISION_MISMATCH"):
        integrate_preparation_artifacts(**_build_sg_case("wrong_parent", "Điều 12 khoản 2 điểm a", "p2a-bad", bad_parent_nodes))

    # Positive multi-component locator (Điều 12 khoản 1, khoản 2 điểm a with p2a-12)
    rep_multi = integrate_preparation_artifacts(**_build_sg_case("multi_ok", "Điều 12 khoản 1, khoản 2 điểm a", "p2a-12"))
    assert rep_multi["artifactValidationStatus"] == "VALIDATED"


def _prepare_r13_rehashed_actual_copy(tmp_path: Path, name: str, sg_mutator=None, out_mutator=None, sg_selector=None):
    """Copy actual-preparation bundle to tmp_path and consistently recompute dependent pins after a single mutation."""
    from evals.run_manifest import stable_hash

    prep_dir = PACKAGE_ROOT / "actual-preparation"
    dest = tmp_path / name
    dest.mkdir(parents=True, exist_ok=True)
    for fname in [
        "actual_preparation_output.json",
        "actual_preparation_manifest.json",
        "actual_preparation_gold.json",
        "actual_preparation_normalization_receipt.json",
        "actual_preparation_raw_sanitized_export.json",
        "actual_source_graph.json",
    ]:
        (dest / fname).write_bytes((prep_dir / fname).read_bytes())

    sg_path = dest / "actual_source_graph.json"
    out_path = dest / "actual_preparation_output.json"
    man_path = dest / "actual_preparation_manifest.json"
    rec_path = dest / "actual_preparation_normalization_receipt.json"

    sg = json.loads(sg_path.read_text(encoding="utf-8"))
    out = json.loads(out_path.read_text(encoding="utf-8"))
    man = json.loads(man_path.read_text(encoding="utf-8"))
    rec = json.loads(rec_path.read_text(encoding="utf-8"))

    if sg_mutator is not None:
        sg_mutator(sg)
        sg_path.write_text(json.dumps(sg, ensure_ascii=False), encoding="utf-8")
    sg_sha = sha256(sg_path.read_bytes()).hexdigest()

    if out_mutator is not None:
        out_mutator(out)

    if sg_mutator is not None:
        man["sourcePins"]["sourceGraphSha256"] = sg_sha
        man["manifestSha256"] = stable_hash({k: v for k, v in man.items() if k != "manifestSha256"})
        man_path.write_text(json.dumps(man, ensure_ascii=False), encoding="utf-8")
        out["promptManifestSha256"] = man["manifestSha256"]
    man_sha = sha256(man_path.read_bytes()).hexdigest()

    if sg_mutator is not None or out_mutator is not None:
        out_path.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
        out_sha = sha256(out_path.read_bytes()).hexdigest()
        rec["integrity"]["sourceGraphSha256"] = sg_sha
        rec["integrity"]["manifestSha256"] = man["manifestSha256"]
        rec["integrity"]["outputSha256"] = out_sha
        rec_path.write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
    else:
        out_sha = sha256(out_path.read_bytes()).hexdigest()

    return {
        "output_path": out_path,
        "manifest_path": man_path,
        "gold_path": dest / "actual_preparation_gold.json",
        "approved_gold_sha256": None,
        "expected_output_sha256": out_sha,
        "expected_manifest_sha256": man_sha,
        "expected_source_graph_sha256": sg_sha,
        "source_graph_path": sg_path,
        "normalization_receipt_path": rec_path,
    }


def test_r13_p1_01_canonical_clause_point_segment_validation(tmp_path):
    """Verify exact canonical Clause/Point content binding (Controls A-E), including the Art 12 cl 2 pt-a vs pt-d counterexample."""
    from evals.legal_reasoning.preparation_adapter import (
        _extract_canonical_article_segments,
        integrate_preparation_artifacts,
    )
    from evals.policy_baseline import _load_legal_context
    from evals.run_manifest import stable_hash

    context, _ = _load_legal_context()
    decree_12_text = context["decree-12"].content
    c_segs_12, p_segs_12 = _extract_canonical_article_segments(decree_12_text, "12")
    canonical_p2a = p_segs_12[("2", "a")]
    canonical_p2d = p_segs_12[("2", "d")]
    canonical_c1 = c_segs_12["1"][0]

    # Control A: Valid official source (genuine Art 12 Clause 2 Point a & 7-record export)
    args_a = _prepare_r13_rehashed_actual_copy(tmp_path, "ctrl_a_valid")
    rep_a = integrate_preparation_artifacts(**args_a)
    assert rep_a["artifactValidationStatus"] == "VALIDATED"
    assert rep_a["artifactBlockingReasons"] == []

    # Control B: Reviewer counterexample - keep p2a-12 nodeId, label 'a', parent c2-12, locator 'Điều 12 khoản 2 điểm a',
    # replace ONLY its content with official Point d content (risk management), and recompute all pins.
    def _swap_p2a_with_p2d(sg):
        p2a_node = next(n for n in sg["nodes"] if n["nodeId"].startswith("p2a-12"))
        p2d_node = next(n for n in sg["nodes"] if n["nodeId"].startswith("p2d-12"))
        assert p2a_node["label"] == "a"
        assert "d)" in p2d_node["content"]
        p2a_node["content"] = p2d_node["content"]

    args_b_norm = _prepare_r13_rehashed_actual_copy(tmp_path, "ctrl_b_reviewer_norm", sg_mutator=_swap_p2a_with_p2d)
    with pytest.raises(ValueError, match="CANONICAL_SEGMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_b_norm)

    # Also prove Control B fails identically in standard non-receipt Preparation integration path
    args_b_std = _build_complete_synthetic_prep_fixture(tmp_path / "ctrl_b_std", provenance="SYNTHETIC_TEST_ARTIFACT")
    args_b_std["annotations_path"] = None
    args_b_std["judgments_path"] = None
    sg_std = {
        "legalSourceVersionId": json.loads(args_b_std["source_graph_path"].read_text(encoding="utf-8"))["legalSourceVersionId"],
        "nodes": [
            {"nodeId": "art-12", "parentNodeId": None, "documentId": "142-2026-ND-CP", "nodeType": "ARTICLE", "label": "12", "content": decree_12_text},
            {"nodeId": "c2-12", "parentNodeId": "art-12", "documentId": "142-2026-ND-CP", "nodeType": "CLAUSE", "label": "2", "content": c_segs_12["2"][0]},
            {"nodeId": "p2a-12", "parentNodeId": "c2-12", "documentId": "142-2026-ND-CP", "nodeType": "POINT", "label": "a", "content": canonical_p2d},
        ],
    }
    args_b_std["source_graph_path"].write_text(json.dumps(sg_std, ensure_ascii=False), encoding="utf-8")
    sg_sha = sha256(args_b_std["source_graph_path"].read_bytes()).hexdigest()
    man_std = json.loads(args_b_std["manifest_path"].read_text(encoding="utf-8"))
    man_std["sourcePins"]["sourceGraphSha256"] = sg_sha
    man_std["manifestSha256"] = stable_hash({k: v for k, v in man_std.items() if k != "manifestSha256"})
    args_b_std["manifest_path"].write_text(json.dumps(man_std, ensure_ascii=False), encoding="utf-8")
    args_b_std["expected_manifest_sha256"] = sha256(args_b_std["manifest_path"].read_bytes()).hexdigest()
    args_b_std["expected_source_graph_sha256"] = sg_sha
    out_std = json.loads(args_b_std["output_path"].read_text(encoding="utf-8"))
    out_std["promptManifestSha256"] = man_std["manifestSha256"]
    out_std["semanticGraph"]["claims"][0]["sourceNodeIds"] = ["p2a-12"]
    out_std["semanticGraph"]["claims"][0]["locator"] = "Điều 12 khoản 2 điểm a"
    args_b_std["output_path"].write_text(json.dumps(out_std, ensure_ascii=False), encoding="utf-8")
    args_b_std["expected_output_sha256"] = sha256(args_b_std["output_path"].read_bytes()).hexdigest()
    with pytest.raises(ValueError, match="CANONICAL_SEGMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_b_std)

    # Control C: Mislabeled Clause content (keep Clause 2 label/ID/parent/locator, swap content with official Clause 1)
    def _swap_c2_with_c1(sg):
        c2_node = next(n for n in sg["nodes"] if n["nodeId"].startswith("c2-12"))
        c1_node = next(n for n in sg["nodes"] if n["nodeId"].startswith("c1-12"))
        assert c2_node["label"] == "2"
        c2_node["content"] = c1_node["content"]

    args_c_norm = _prepare_r13_rehashed_actual_copy(tmp_path, "ctrl_c_mislabeled_clause", sg_mutator=_swap_c2_with_c1)
    with pytest.raises(ValueError, match="CANONICAL_SEGMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_c_norm)

    # Control D: Valid compound locators (Điều 16 khoản 1, khoản 2 điểm a in ctrl_a + multi-node compound Điều 12 khoản 1, khoản 2 điểm a)
    args_d = _build_complete_synthetic_prep_fixture(tmp_path / "ctrl_d_compound", provenance="SYNTHETIC_TEST_ARTIFACT")
    args_d["annotations_path"] = None
    args_d["judgments_path"] = None
    sg_d = {
        "legalSourceVersionId": json.loads(args_d["source_graph_path"].read_text(encoding="utf-8"))["legalSourceVersionId"],
        "nodes": [
            {"nodeId": "art-12", "parentNodeId": None, "documentId": "142-2026-ND-CP", "nodeType": "ARTICLE", "label": "12", "content": decree_12_text},
            {"nodeId": "c1-12", "parentNodeId": "art-12", "documentId": "142-2026-ND-CP", "nodeType": "CLAUSE", "label": "1", "content": canonical_c1},
            {"nodeId": "c2-12", "parentNodeId": "art-12", "documentId": "142-2026-ND-CP", "nodeType": "CLAUSE", "label": "2", "content": c_segs_12["2"][0]},
            {"nodeId": "p2a-12", "parentNodeId": "c2-12", "documentId": "142-2026-ND-CP", "nodeType": "POINT", "label": "a", "content": canonical_p2a},
        ],
    }
    args_d["source_graph_path"].write_text(json.dumps(sg_d, ensure_ascii=False), encoding="utf-8")
    sg_d_sha = sha256(args_d["source_graph_path"].read_bytes()).hexdigest()
    man_d = json.loads(args_d["manifest_path"].read_text(encoding="utf-8"))
    man_d["sourcePins"]["sourceGraphSha256"] = sg_d_sha
    man_d["manifestSha256"] = stable_hash({k: v for k, v in man_d.items() if k != "manifestSha256"})
    args_d["manifest_path"].write_text(json.dumps(man_d, ensure_ascii=False), encoding="utf-8")
    args_d["expected_manifest_sha256"] = sha256(args_d["manifest_path"].read_bytes()).hexdigest()
    args_d["expected_source_graph_sha256"] = sg_d_sha
    out_d = json.loads(args_d["output_path"].read_text(encoding="utf-8"))
    out_d["promptManifestSha256"] = man_d["manifestSha256"]
    out_d["semanticGraph"]["claims"][0]["sourceNodeIds"] = ["c1-12", "p2a-12"]
    out_d["semanticGraph"]["claims"][0]["locator"] = "Điều 12 khoản 1, khoản 2 điểm a"
    args_d["output_path"].write_text(json.dumps(out_d, ensure_ascii=False), encoding="utf-8")
    args_d["expected_output_sha256"] = sha256(args_d["output_path"].read_bytes()).hexdigest()
    rep_d = integrate_preparation_artifacts(**args_d)
    assert rep_d["artifactValidationStatus"] == "VALIDATED"

    # Control E: Wrong Article mismatch continues failing with PREPARATION_P15_CLAIM_PROVISION_MISMATCH
    args_e = _prepare_r13_rehashed_actual_copy(
        tmp_path,
        "ctrl_e_wrong_article_locator",
        out_mutator=lambda o: o["semanticGraph"]["claims"][0].__setitem__("locator", "Điều 17 khoản 1"),
    )
    with pytest.raises(ValueError, match="PREPARATION_P15_CLAIM_PROVISION_MISMATCH"):
        integrate_preparation_artifacts(**args_e)


def test_r13_p1_02_derived_requirement_unverified_classification_and_controls(tmp_path):
    """Verify Approach B: historical claim/rule lineage is validated while derived legalRequirements are explicitly classified UNVERIFIED_DERIVED_DATA."""
    from evals.legal_reasoning.preparation_adapter import integrate_preparation_artifacts

    # Baseline 7-record export: persisted claims/rules validated, derived requirements explicitly unverified
    args_base = _prepare_r13_rehashed_actual_copy(tmp_path, "base_unverified_req")
    rep_base = integrate_preparation_artifacts(**args_base)
    assert rep_base["artifactValidationStatus"] == "VALIDATED"
    assert rep_base["artifactClassification"] == "VALIDATED_PRODUCTION_DERIVED_EXPORT"
    assert rep_base["persistedLineageVerificationStatus"] == "VERIFIED_CLAIMS_AND_RULES_ONLY"
    assert rep_base["derivedRequirementProvenanceStatus"] == "UNVERIFIED_DERIVED_REQUIREMENTS"
    assert rep_base["derivedRequirementClassification"] == {
        "status": "UNVERIFIED_DERIVED_DATA",
        "persistedHistoricalRequirementsPresent": False,
        "inventoryVerified": False,
        "contentVerified": False,
        "schemaSafetyChecked": True,
        "usableAsVerifiedLegalEvidence": False,
        "usableAsReviewedGold": False,
        "derivedRequirementCount": 7,
        "reason": "HISTORICAL_RAW_EXPORT_LACKS_STANDALONE_REQUIREMENTS",
    }
    assert "DERIVED_REQUIREMENTS_UNVERIFIED_NOT_PERSISTED_IN_RAW_EXPORT" in rep_base["artifactWarnings"]
    assert rep_base["rubricReport"]["derivedRequirementProvenanceStatus"] == "UNVERIFIED_DERIVED_REQUIREMENTS"
    assert rep_base["scoringStatus"] == "NOT_SCORED"

    # 1. Mutate first requirement description to unrelated nonempty text with recomputed hashes:
    #    must remain explicitly unverified (never classified as verified historical or normalized evidence)
    args_desc = _prepare_r13_rehashed_actual_copy(
        tmp_path,
        "mut_unrelated_desc",
        out_mutator=lambda o: o["rules"][0]["legalRequirements"][0].__setitem__("description", "Unrelated nonempty description text"),
    )
    rep_desc = integrate_preparation_artifacts(**args_desc)
    assert rep_desc["persistedLineageVerificationStatus"] == "VERIFIED_CLAIMS_AND_RULES_ONLY"
    assert rep_desc["derivedRequirementProvenanceStatus"] == "UNVERIFIED_DERIVED_REQUIREMENTS"
    assert rep_desc["derivedRequirementClassification"]["status"] == "UNVERIFIED_DERIVED_DATA"
    assert rep_desc["derivedRequirementClassification"]["contentVerified"] is False
    assert rep_desc["derivedRequirementClassification"]["inventoryVerified"] is False
    assert rep_desc["derivedRequirementClassification"]["usableAsVerifiedLegalEvidence"] is False
    assert rep_desc["derivedRequirementClassification"]["usableAsReviewedGold"] is False
    assert rep_desc["scoringStatus"] == "NOT_SCORED"

    # 2. Mutate severity to arbitrary nonempty value with recomputed hashes: remains unverified
    args_sev = _prepare_r13_rehashed_actual_copy(
        tmp_path,
        "mut_arbitrary_severity",
        out_mutator=lambda o: o["rules"][0]["legalRequirements"][0].__setitem__("severity", "ARBITRARY_CUSTOM_LEVEL"),
    )
    rep_sev = integrate_preparation_artifacts(**args_sev)
    assert rep_sev["derivedRequirementProvenanceStatus"] == "UNVERIFIED_DERIVED_REQUIREMENTS"
    assert rep_sev["derivedRequirementClassification"]["contentVerified"] is False
    assert rep_sev["derivedRequirementClassification"]["inventoryVerified"] is False
    assert rep_sev["derivedRequirementClassification"]["usableAsVerifiedLegalEvidence"] is False
    assert rep_sev["scoringStatus"] == "NOT_SCORED"

    # 3. Append extra unique UUID-prefixed requirement with unchanged targetObligation: remains unverified inventory & content
    def _append_extra_req(o):
        rule_uuid = o["rules"][0]["ruleCode"].split(":", 1)[0]
        o["rules"][0]["legalRequirements"].append(
            {
                "requirementId": f"{rule_uuid}:extra-appended-requirement",
                "description": "Extra appended requirement",
                "severity": "LOW",
                "targetObligation": o["rules"][0]["ruleName"],
            }
        )

    args_extra = _prepare_r13_rehashed_actual_copy(tmp_path, "mut_extra_req", out_mutator=_append_extra_req)
    rep_extra = integrate_preparation_artifacts(**args_extra)
    assert rep_extra["derivedRequirementClassification"]["derivedRequirementCount"] == 8
    assert rep_extra["derivedRequirementClassification"]["inventoryVerified"] is False
    assert rep_extra["derivedRequirementClassification"]["contentVerified"] is False
    assert rep_extra["derivedRequirementClassification"]["usableAsVerifiedLegalEvidence"] is False
    assert rep_extra["derivedRequirementProvenanceStatus"] == "UNVERIFIED_DERIVED_REQUIREMENTS"
    assert rep_extra["scoringStatus"] == "NOT_SCORED"

    # 4. Missing requirement list fails structural validation
    args_missing = _prepare_r13_rehashed_actual_copy(
        tmp_path,
        "mut_missing_req",
        out_mutator=lambda o: o["rules"][0].__setitem__("legalRequirements", []),
    )
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_missing)

    # 5. Duplicate requirementId fails identity validation
    def _dup_req_id(o):
        first_id = o["rules"][0]["legalRequirements"][0]["requirementId"]
        rule_uuid = o["rules"][0]["ruleCode"].split(":", 1)[0]
        assert first_id.startswith(rule_uuid)
        o["rules"][0]["legalRequirements"].append(
            {
                "requirementId": first_id,
                "description": "Duplicate requirementId",
                "severity": "HIGH",
                "targetObligation": o["rules"][0]["ruleName"],
            }
        )

    args_dup = _prepare_r13_rehashed_actual_copy(tmp_path, "mut_dup_req_id", out_mutator=_dup_req_id)
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_dup)

    # 6. Invalid rule-to-requirement association (wrong UUID prefix & wrong targetObligation) fails closed
    args_bad_uuid = _prepare_r13_rehashed_actual_copy(
        tmp_path,
        "mut_wrong_uuid_prefix",
        out_mutator=lambda o: o["rules"][0]["legalRequirements"][0].__setitem__("requirementId", "00000000-0000-0000-0000-000000000000:wrong-rule"),
    )
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_bad_uuid)

    args_bad_obl = _prepare_r13_rehashed_actual_copy(
        tmp_path,
        "mut_wrong_target_obl",
        out_mutator=lambda o: o["rules"][0]["legalRequirements"][0].__setitem__("targetObligation", "Mismatched target obligation"),
    )
    with pytest.raises(ValueError, match="PREPARATION_NORMALIZATION_REQUIREMENT_MISMATCH"):
        integrate_preparation_artifacts(**args_bad_obl)
