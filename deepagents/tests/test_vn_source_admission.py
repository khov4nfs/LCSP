"""Negative and positive admission tests enforcing official Vietnamese law only.

Verifies that active LCSP legal benchmarks reject foreign legislation (GDPR,
EU AI Act, CRA, EUR-Lex), synthetic legal stubs (SYNTHETIC_PINNED_LAW,
vn-pdpl-2025), forged jurisdiction labels, wrong-version pins, wrong locators,
and ungrounded/invented provisions disguised with Vietnamese IDs.
"""

from __future__ import annotations

import copy
from hashlib import sha256
import json
from pathlib import Path

import pytest

from evals.benchmark_runner import load_benchmark_cases, run_benchmark
from evals.benchmark_schema import LegalProvisionFixture, ManualReviewRecord, RunConfig, TrialOutcome
from evals.rag_baseline import run_b1_baseline
from evals.scorer import score_manual_reviews, validate_run_artifacts_for_scoring
from evals.source_admission import (
    load_verified_vn_corpus,
    validate_benchmark_case_admission,
    validate_legal_provision_admission,
    validate_xtrareg_source_admission,
)
from rule_set_preparation.eval_cli import main as eval_cli_main
from rule_set_preparation.xtrareg_eval import validate_xtrareg_gold_dataset


FIXTURES = Path(__file__).resolve().parents[1] / "evals" / "fixtures"
CASES_PATH = FIXTURES / "benchmark" / "cases.json"
VN_XTRAREG_SOURCE = FIXTURES / "xtrareg_vn_cong_bao_v1_source.json"
VN_XTRAREG_GOLD = FIXTURES / "xtrareg_vn_cong_bao_v1_gold.json"
GDPR_SOURCE = FIXTURES / "xtrareg_gdpr_source_v1.json"
GDPR_GOLD = FIXTURES / "xtrareg_gdpr_gold_v1.json"


def test_active_benchmark_cases_and_xtrareg_pass_official_vn_admission():
    corpus = load_verified_vn_corpus()
    cases = load_benchmark_cases(CASES_PATH, require_official_vn=True)
    assert len(cases) == 36
    for case in cases:
        assert not validate_benchmark_case_admission(case, corpus=corpus, require_official_vn=True)
        assert all(p.source_kind == "OFFICIAL_PINNED_LAW" for p in case.legal_provisions)

    vn_source = json.loads(VN_XTRAREG_SOURCE.read_text(encoding="utf-8"))
    vn_gold = json.loads(VN_XTRAREG_GOLD.read_text(encoding="utf-8"))
    assert validate_xtrareg_source_admission(vn_source, corpus=corpus) == []
    # Structural/citation checks pass; seeded unreviewed gold is diagnostic-only and blocks acceptance.
    assert validate_xtrareg_gold_dataset(vn_gold, vn_source) == [
        "XTRAREG_GOLD_SEEDED_UNREVIEWED_ACCEPTANCE_BLOCKED"
    ]


@pytest.mark.parametrize(
    "doc_id,title,content,source_kind,expected_code",
    [
        (
            "vn-pdpl-2025",
            "Synthetic stub",
            "Controllers must obtain opt-in consent.",
            "SYNTHETIC_PINNED_LAW",
            "SOURCE_ADMISSION_SYNTHETIC_REJECTED",
        ),
        (
            "gdpr-pinned-v1.0.0",
            "GDPR Art 5",
            "GDPR Article 5(1)(a) Regulation (EU) 2016/679",
            "OFFICIAL_PINNED_LAW",
            "SOURCE_ADMISSION_FORBIDDEN_MARKER:FOREIGN_GDPR",
        ),
        (
            "eu-ai-act-2024",
            "EU AI Act",
            "Regulation (EU) 2024/1689 EU AI Act high-risk obligations",
            "OFFICIAL_PINNED_LAW",
            "SOURCE_ADMISSION_FORBIDDEN_MARKER:FOREIGN_EU_AI_ACT",
        ),
        (
            "cra-2024",
            "Cyber Resilience Act",
            "Regulation (EU) 2024/2847 Cyber Resilience Act (CRA)",
            "OFFICIAL_PINNED_LAW",
            "SOURCE_ADMISSION_FORBIDDEN_MARKER:FOREIGN_CRA",
        ),
        (
            "91-2025-QH15",
            "Mislabeled VN ID with EUR-Lex text",
            "Official Journal of the European Union EUR-Lex CELEX:32016R0679",
            "OFFICIAL_PINNED_LAW",
            "SOURCE_ADMISSION_FORBIDDEN_MARKER:FOREIGN_EUR_LEX",
        ),
        (
            "91-2025-QH15",
            "Invented provision under real VN ID",
            "Điều 9 khoản 1 giả mạo không có trong văn bản Công báo gốc.",
            "OFFICIAL_PINNED_LAW",
            "SOURCE_ADMISSION_UNGROUNDED_CONTENT",
        ),
    ],
)
def test_provision_admission_rejects_foreign_synthetic_invented_and_mislabeled(
    doc_id: str,
    title: str,
    content: str,
    source_kind: str,
    expected_code: str,
):
    prov = LegalProvisionFixture(
        document_id=doc_id,
        locator="art-9::cl-1",
        title=title,
        content=content,
        content_sha256=sha256(content.encode("utf-8")).hexdigest(),
        source_kind=source_kind,  # type: ignore[arg-type]
    )
    errors = validate_legal_provision_admission(prov)
    assert any(expected_code in err for err in errors), f"Expected {expected_code} in {errors}"


def test_case_admission_rejects_wrong_version_and_wrong_locator(tmp_path):
    case = load_benchmark_cases(CASES_PATH, case_ids=["CASE-01"])[0]

    # Wrong corpus version digest
    bad_version = case.model_copy(
        update={
            "corpus_pin": case.corpus_pin.model_copy(update={"digest_sha256": "0" * 64}),
        }
    )
    errs = validate_benchmark_case_admission(bad_version, require_official_vn=True)
    assert any("SOURCE_ADMISSION_CORPUS_VERSION_MISMATCH" in e for e in errs)

    # Wrong locator
    bad_locator = case.model_copy(
        update={
            "legal_provisions": (
                case.legal_provisions[0].model_copy(update={"locator": "art-999::cl-1"}),
            )
        }
    )
    errs_loc = validate_benchmark_case_admission(bad_locator, require_official_vn=True)
    assert any("SOURCE_ADMISSION_LOCATOR_NOT_FOUND" in e for e in errs_loc)

    # B1 runner rejects non-official case before execution
    with pytest.raises(ValueError, match="SOURCE_ADMISSION_FAILED"):
        run_b1_baseline(
            cases=[bad_locator],
            config=RunConfig(mode="OFFLINE_FIXTURE", split="DEV", trials_per_case=1, k_values=(1,)),
            output_dir=tmp_path,
            run_id="b1-reject",
        )


def test_xtrareg_admission_rejects_gdpr_and_forged_vn_jurisdiction(tmp_path, capsys):
    gdpr_source = json.loads(GDPR_SOURCE.read_text(encoding="utf-8"))
    errs = validate_xtrareg_source_admission(gdpr_source)
    assert any("SOURCE_ADMISSION_JURISDICTION_REJECTED:EU" in e for e in errs)

    # Forged VN jurisdiction label on GDPR source
    forged = copy.deepcopy(gdpr_source)
    forged["jurisdiction"] = "VN"
    forged["corpusKind"] = "OFFICIAL_VIETNAMESE_LAW"
    forged_errs = validate_xtrareg_source_admission(forged)
    assert any("SOURCE_ADMISSION_CORPUS_ID_REJECTED" in e for e in forged_errs)
    assert any("SOURCE_ADMISSION_UNKNOWN_DOCUMENT" in e for e in forged_errs)

    # CLI fails closed by default (exit code 3) on GDPR without --allow-archived-diagnostic
    cand_path = tmp_path / "cand.json"
    cand_path.write_text(json.dumps({"semanticGraph": {"claims": []}, "legalRequirements": [], "assessmentRules": []}), encoding="utf-8")
    rc = eval_cli_main([
        "--xtrareg-gold", str(GDPR_GOLD),
        "--xtrareg-source", str(GDPR_SOURCE),
        "--xtrareg-candidate", str(cand_path),
    ])
    assert rc == 3
    out = json.loads(capsys.readouterr().out)
    assert out["sourceAdmission"]["passed"] is False


def test_admission_rejects_version_field_legacy_scope_rule_mismatch_and_xtrareg_provenance():
    case = load_benchmark_cases(CASES_PATH, case_ids=["CASE-01"])[0]

    # 1. Wrong corpus_pin.version field
    bad_ver_field = case.model_copy(
        update={"corpus_pin": case.corpus_pin.model_copy(update={"version": "1999.0"})}
    )
    errs = validate_benchmark_case_admission(bad_ver_field, require_official_vn=True)
    assert any("SOURCE_ADMISSION_CORPUS_VERSION_FIELD_REJECTED" in e for e in errs)

    # 2. Legacy DEVELOPMENT_ONLY scope condition rejected per LCSP-424
    bad_scope = case.model_copy(
        update={
            "rule_definitions": (
                case.rule_definitions[0].model_copy(
                    update={"applicability_conditions": ("activity_scope == DEVELOPMENT_ONLY",)}
                ),
            )
        }
    )
    errs_scope = validate_benchmark_case_admission(bad_scope, require_official_vn=True)
    assert any("SOURCE_ADMISSION_LEGACY_SCOPE_MODE_FORBIDDEN" in e for e in errs_scope)

    # 3. Rule-to-source binding mismatch
    bad_binding = case.model_copy(
        update={
            "rule_definitions": (
                case.rule_definitions[0].model_copy(
                    update={"applicability_conditions": ("official_source == 134-2025-QH15:art-99",)}
                ),
            )
        }
    )
    errs_bind = validate_benchmark_case_admission(bad_binding, require_official_vn=True)
    assert any("SOURCE_ADMISSION_RULE_SOURCE_BINDING_MISMATCH" in e for e in errs_bind)

    # 4. XTRAREG empty text, duplicate nodeId, wrong pageSpan, wrong sourcePage
    vn_source = json.loads(VN_XTRAREG_SOURCE.read_text(encoding="utf-8"))
    empty_src = copy.deepcopy(vn_source)
    empty_src["nodes"][0]["text"] = "   "
    assert any("SOURCE_ADMISSION_EMPTY_NODE_TEXT" in e for e in validate_xtrareg_source_admission(empty_src))

    dup_src = copy.deepcopy(vn_source)
    dup_src["nodes"].append(copy.deepcopy(dup_src["nodes"][0]))
    assert any("SOURCE_ADMISSION_DUPLICATE_NODE_ID" in e for e in validate_xtrareg_source_admission(dup_src))

    bad_page_src = copy.deepcopy(vn_source)
    bad_page_src["nodes"][0]["pageStart"] = 999
    assert any("SOURCE_ADMISSION_PAGE_SPAN_MISMATCH" in e for e in validate_xtrareg_source_admission(bad_page_src))

    bad_url_src = copy.deepcopy(vn_source)
    bad_url_src["nodes"][0]["sourcePage"] = "https://example.invalid/fake"
    assert any("SOURCE_ADMISSION_SOURCE_PAGE_MISMATCH" in e for e in validate_xtrareg_source_admission(bad_url_src))


def test_cases_and_xtrareg_gold_preserve_full_propositions_and_unreviewed_status():
    cases = load_benchmark_cases(CASES_PATH, require_official_vn=True)
    for case in cases:
        norm_content = " ".join(case.legal_provisions[0].content.split())
        assert case.rule_definitions[0].requirement_proposition == norm_content
        assert case.reviewer == "UNREVIEWED_SEEDED_FIXTURE"
        assert case.reviewed_at == "UNREVIEWED"

    vn_gold = json.loads(VN_XTRAREG_GOLD.read_text(encoding="utf-8"))
    assert vn_gold["goldApprovalStatus"] == "SEEDED_UNREVIEWED"
    assert vn_gold["reviewers"] == []
    assert all(o["adjudicationStatus"] == "UNREVIEWED" for o in vn_gold["obligations"])


def test_missing_rule_source_binding_and_short_substring_rejected():
    case = load_benchmark_cases(CASES_PATH, case_ids=["CASE-01"])[0]

    # Missing official_source binding must fail closed
    no_binding = case.model_copy(
        update={
            "rule_definitions": (
                case.rule_definitions[0].model_copy(
                    update={"applicability_conditions": ("jurisdiction == VN",)}
                ),
            )
        }
    )
    errs = validate_benchmark_case_admission(no_binding, require_official_vn=True)
    assert any("SOURCE_ADMISSION_RULE_SOURCE_BINDING_MISSING" in e for e in errs)

    # Arbitrary short substring without full material context must fail closed
    short_text = "Sự đồng ý"
    short_prov = case.legal_provisions[0].model_copy(
        update={
            "content": short_text,
            "content_sha256": sha256(short_text.encode("utf-8")).hexdigest(),
        }
    )
    short_errs = validate_legal_provision_admission(short_prov)
    assert any("SOURCE_ADMISSION_UNGROUNDED_CONTENT" in e for e in short_errs)


def test_benchmark_report_separates_legal_semantic_technical_and_fault_cohorts(tmp_path):
    cases = load_benchmark_cases(CASES_PATH, require_official_vn=True)
    report = run_benchmark(
        cases=cases,
        config=RunConfig(mode="OFFLINE_FIXTURE", split="ALL", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="cohort-check",
    )
    assert report["semanticReliability"]["overall"]["totalTrials"] == 13
    assert report["semanticReliability"]["dev"]["totalTrials"] == 6
    assert report["semanticReliability"]["holdout"]["totalTrials"] == 7
    assert report["technicalControls"]["totalTrials"] == 23
    assert report["faultInjectionRecovery"]["totalTrials"] == 4

    # CSV export includes evaluation_cohort column
    csv_header = (tmp_path / "cohort-check" / "report.csv").read_text(encoding="utf-8").splitlines()[0]
    assert "evaluation_cohort" in csv_header.split(",")


def test_cohort_mutation_missing_cohort_and_p15_non_legal_rejection(tmp_path):
    cases = load_benchmark_cases(CASES_PATH, case_ids=["CASE-06", "CASE-01"])
    c_legal = next(c for c in cases if c.case_id == "CASE-06")
    c_tech = next(c for c in cases if c.case_id == "CASE-01")

    # 1. Missing explicit evaluation_cohort fails closed
    no_cohort = c_legal.model_copy(update={"evaluation_cohort": None})
    assert any("SOURCE_ADMISSION_COHORT_MISSING" in e for e in validate_benchmark_case_admission(no_cohort))

    # 2. Mutating evaluation_cohort in trials.jsonl fails rescoring provenance check
    run_benchmark(
        cases=[c_legal],
        config=RunConfig(mode="OFFLINE_FIXTURE", split="DEV", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="cohort-mut",
    )
    run_dir = tmp_path / "cohort-mut"
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    trial = TrialOutcome.model_validate_json((run_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines()[0])
    mutated = trial.model_copy(update={"evaluation_cohort": "TECHNICAL_CONTROL"})
    with pytest.raises(ValueError, match="SCORING_COHORT_MISMATCH"):
        validate_run_artifacts_for_scoring(manifest, [mutated], base_dir=run_dir)

    # 3. P15 manual review cannot count a TECHNICAL_CONTROL trial as a legal observation
    review = ManualReviewRecord(
        run_id="cohort-mut",
        case_id="CASE-01",
        stage="INITIAL",
        trial_index=0,
        thread_id="t1",
        trace_sha256="a" * 64,
        model_route="offline",
        instruction_bundle_digest="b",
        rule_set_version_id="rs",
        review_status="SEEDED_UNVERIFIED",
        reviewer="UNREVIEWED_SEEDED_FIXTURE",
        reviewed_at="UNREVIEWED",
        human_verdict="APPLICABLE_COMPLIANT",
        agent_verdict="APPLICABLE_COMPLIANT",
        evidence_acceptable=True,
        authority_respected=True,
    )
    with pytest.raises(ValueError, match="MANUAL_REVIEW_NON_LEGAL_COHORT"):
        score_manual_reviews(
            [review],
            expected_run_id="cohort-mut",
            trial_metadata_by_key={("CASE-01", "INITIAL", 0): {
                "threadId": "t1",
                "traceSha256": "a" * 64,
                "actualVerdict": "APPLICABLE_COMPLIANT",
                "modelRoute": "offline",
                "instructionBundleDigest": "b",
                "ruleSetVersionId": "rs",
                "evaluationCohort": c_tech.evaluation_cohort,
            }},
        )

    # 4. Verify corrected CASE-09, CASE-14, CASE-22, CASE-23, CASE-33 expectations
    all_cases = {c.case_id: c for c in load_benchmark_cases(CASES_PATH, require_official_vn=True)}
    assert all_cases["CASE-09"].gold_rubric.stages[0].expected_verdict == "UNRESOLVED"
    assert all_cases["CASE-14"].gold_rubric.stages[0].expected_verdict == "UNRESOLVED"
    assert all_cases["CASE-22"].gold_rubric.stages[0].expected_verdict == "UNRESOLVED"
    assert all_cases["CASE-23"].gold_rubric.stages[0].expected_verdict == "UNRESOLVED"
    assert all_cases["CASE-23"].legal_provisions[0].locator == "art-23::cl-1"
    assert all_cases["CASE-33"].gold_rubric.stages[0].expected_verdict == "NOT_APPLICABLE"


def test_denominator_flag_mutation_missing_inventory_and_archived_diagnostic(tmp_path):
    cases = load_benchmark_cases(CASES_PATH, case_ids=["CASE-06"])
    c_legal = cases[0]
    run_benchmark(
        cases=[c_legal],
        config=RunConfig(mode="OFFLINE_FIXTURE", split="DEV", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="flag-mut",
    )
    run_dir = tmp_path / "flag-mut"
    manifest = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    trial = TrialOutcome.model_validate_json((run_dir / "trials.jsonl").read_text(encoding="utf-8").splitlines()[0])

    # 1. Flipping is_fault_injection, split, or is_negative_control fails rescoring
    with pytest.raises(ValueError, match="SCORING_FAULT_FLAG_MISMATCH"):
        validate_run_artifacts_for_scoring(manifest, [trial.model_copy(update={"is_fault_injection": True})], base_dir=run_dir)
    with pytest.raises(ValueError, match="SCORING_SPLIT_MISMATCH"):
        validate_run_artifacts_for_scoring(manifest, [trial.model_copy(update={"split": "HOLDOUT"})], base_dir=run_dir)
    with pytest.raises(ValueError, match="SCORING_NEGATIVE_CONTROL_MISMATCH"):
        validate_run_artifacts_for_scoring(manifest, [trial.model_copy(update={"is_negative_control": True})], base_dir=run_dir)

    # 2. Legacy manifest missing evaluationCohort in expectedTrialInventory fails closed
    bad_manifest = copy.deepcopy(manifest)
    bad_manifest["expectedTrialInventory"][0].pop("evaluationCohort")
    payload = {k: v for k, v in bad_manifest.items() if k != "manifestSha256"}
    from evals.run_manifest import stable_hash
    bad_manifest["manifestSha256"] = stable_hash(payload)
    with pytest.raises(ValueError, match="SCORING_INVENTORY_PROVENANCE_MISSING"):
        validate_run_artifacts_for_scoring(bad_manifest, [trial], base_dir=run_dir)

    # 3. Historical/non-acceptance diagnostic with evaluation_cohort=None OR explicit
    #    LEGAL_SEMANTIC + foreign/synthetic provision under require_official_vn=False
    #    must be forced to ARCHIVED_DIAGNOSTIC and never produce semanticReliability metrics.
    archived_case = c_legal.model_copy(update={"evaluation_cohort": None})
    arch_report = run_benchmark(
        cases=[archived_case],
        config=RunConfig(mode="OFFLINE_FIXTURE", split="DEV", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="arch-diag",
        require_official_vn=False,
    )
    assert arch_report["semanticReliability"]["overall"]["totalTrials"] == 0
    assert arch_report["archivedDiagnostic"]["totalTrials"] == 1

    foreign_content = "GDPR Article 5(1)(a) Regulation (EU) 2016/679"
    foreign_legal_case = c_legal.model_copy(
        update={
            "evaluation_cohort": "LEGAL_SEMANTIC",
            "legal_provisions": (
                c_legal.legal_provisions[0].model_copy(
                    update={
                        "document_id": "gdpr-pinned-v1.0.0",
                        "content": foreign_content,
                        "content_sha256": sha256(foreign_content.encode("utf-8")).hexdigest(),
                        "source_kind": "SYNTHETIC_PINNED_LAW",
                    }
                ),
            ),
        }
    )
    bypass_p14 = run_benchmark(
        cases=[foreign_legal_case],
        config=RunConfig(mode="OFFLINE_FIXTURE", split="DEV", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="bypass-p14",
        require_official_vn=False,
    )
    assert bypass_p14["semanticReliability"]["overall"]["totalTrials"] == 0
    assert bypass_p14["archivedDiagnostic"]["totalTrials"] == 1
    bypass_manifest = json.loads((tmp_path / "bypass-p14" / "manifest.json").read_text(encoding="utf-8"))
    assert bypass_manifest["sourcePins"]["sourceAdmission"] == {
        "requiredOfficialVn": False,
        "disposition": "ARCHIVED_DIAGNOSTIC_BYPASS",
    }
    bypass_trial = TrialOutcome.model_validate_json((tmp_path / "bypass-p14" / "trials.jsonl").read_text(encoding="utf-8").splitlines()[0])
    with pytest.raises(ValueError, match="SCORING_UNVERIFIED_ADMISSION_LEGAL_COHORT_FORBIDDEN"):
        validate_run_artifacts_for_scoring(
            bypass_manifest,
            [bypass_trial.model_copy(update={"evaluation_cohort": "LEGAL_SEMANTIC"})],
            base_dir=tmp_path / "bypass-p14",
        )

    # Missing sourceAdmission pin (with recomputed manifest hash) rejects LEGAL_SEMANTIC rescoring
    flag_dir = tmp_path / "flag-mut"
    missing_adm_manifest = copy.deepcopy(manifest)
    missing_adm_manifest["sourcePins"].pop("sourceAdmission", None)
    missing_adm_manifest["manifestSha256"] = stable_hash({k: v for k, v in missing_adm_manifest.items() if k != "manifestSha256"})
    with pytest.raises(ValueError, match="SCORING_UNVERIFIED_ADMISSION_LEGAL_COHORT_FORBIDDEN"):
        validate_run_artifacts_for_scoring(missing_adm_manifest, [trial], base_dir=flag_dir)

    # Inconsistent sourceAdmission disposition (with recomputed manifest hash) rejects LEGAL_SEMANTIC rescoring
    inconsistent_manifest = copy.deepcopy(manifest)
    inconsistent_manifest["sourcePins"]["sourceAdmission"] = {
        "requiredOfficialVn": True,
        "disposition": "ARCHIVED_DIAGNOSTIC_BYPASS",
    }
    inconsistent_manifest["manifestSha256"] = stable_hash({k: v for k, v in inconsistent_manifest.items() if k != "manifestSha256"})
    with pytest.raises(ValueError, match="SCORING_UNVERIFIED_ADMISSION_LEGAL_COHORT_FORBIDDEN"):
        validate_run_artifacts_for_scoring(inconsistent_manifest, [trial], base_dir=flag_dir)

    bypass_b1 = run_b1_baseline(
        cases=[foreign_legal_case],
        config=RunConfig(mode="OFFLINE_FIXTURE", split="DEV", trials_per_case=1, k_values=(1,)),
        output_dir=tmp_path,
        run_id="bypass-b1",
        require_official_vn=False,
    )
    assert bypass_b1["semanticReliability"]["overall"]["totalTrials"] == 0
    assert bypass_b1["archivedDiagnostic"]["totalTrials"] == 1

    # 4. XTRAREG source with mismatched asOfDate is rejected
    vn_source = json.loads(VN_XTRAREG_SOURCE.read_text(encoding="utf-8"))
    vn_source["asOfDate"] = "2020-01-01"
    assert any("SOURCE_ADMISSION_AS_OF_DATE_MISMATCH" in e for e in validate_xtrareg_source_admission(vn_source))
