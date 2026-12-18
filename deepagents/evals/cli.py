"""Unified CLI for LCSP evaluation benchmark: manifest, run, and score.

Usage (from deepagents/):
  uv run python -m evals.cli manifest --cases evals/fixtures/benchmark/cases.json --output evals/reports/manifest.json
  uv run python -m evals.cli run --cases evals/fixtures/benchmark/cases.json --mode OFFLINE_FIXTURE --trials 5 --k 1 3 5 --output-dir evals/reports
  uv run python -m evals.cli score --trials evals/reports/<run_id>/trials.jsonl --manifest evals/reports/<run_id>/manifest.json --output-dir evals/reports/<run_id>
  uv run python -m evals.cli reassessment-impact --fixtures evals/fixtures/reassessment
  uv run python -m evals.cli legal-score --manifest evals/reports/<run_id>/manifest.json --trials evals/reports/<run_id>/trials.jsonl --output evals/reports/<run_id>/legal-reasoning.json
"""

from __future__ import annotations

import argparse
import json
from collections.abc import Sequence
from pathlib import Path

from evals.benchmark_runner import (
    build_benchmark_manifest,
    load_benchmark_cases,
    load_manual_reviews,
    run_benchmark,
)
from evals.benchmark_schema import RunConfig, TrialOutcome
from evals.run_manifest import save_runtime_manifest
from evals.scorer import (
    build_benchmark_report,
    build_trial_metadata_map,
    export_report_csv,
    export_report_json,
    validate_run_artifacts_for_scoring,
)


def main(argv: Sequence[str] | None = None) -> int:
    """Business purpose: Provide one-command CLI for manifest reproduction, benchmark runs, and pass^k scoring.

    Business rules:
    - Offline CI commands never invoke paid models; LIVE mode requires --allow-live and --model-route.
    - Persists immutable manifests, all trial outcomes (including failures), and JSON/CSV reports.

    Execution flow:
    1. Parse the benchmark, offline policy baseline, repository-retrieval, or legal-score subcommand.
    2. Load validated cases/reviews or trials.jsonl and verify integrity.
    3. Execute requested action and print bounded JSON summary.

    Failure cases:
    - Invalid arguments, missing files, or unauthorized LIVE mode return nonzero.

    Side effects:
    - Writes manifest/trials/reports to caller-specified paths.
    """
    parser = argparse.ArgumentParser(description="LCSP Evaluation Benchmark CLI")
    sub = parser.add_subparsers(dest="command", required=True)

    p_manifest = sub.add_parser(
        "manifest", help="Generate and save reproducible run manifest"
    )
    p_manifest.add_argument("--cases", type=Path, required=True)
    p_manifest.add_argument("--run-id", default="reproducible-manifest")
    p_manifest.add_argument(
        "--mode",
        choices=["OFFLINE_FIXTURE", "SCRIPTED", "LIVE"],
        default="OFFLINE_FIXTURE",
    )
    p_manifest.add_argument("--split", choices=["DEV", "HOLDOUT", "ALL"], default="ALL")
    p_manifest.add_argument("--trials", type=int, default=3)
    p_manifest.add_argument("--k", type=int, nargs="+", default=[1, 3])
    p_manifest.add_argument("--locale", choices=["en", "vi"], default="en")
    p_manifest.add_argument("--model-route", default="offline-scripted")
    p_manifest.add_argument("--git-commit-sha", default=None)
    p_manifest.add_argument("--evaluation-split-manifest", type=Path, default=None)
    p_manifest.add_argument(
        "--delegation",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Enable or disable native repository-researcher task delegation.",
    )
    p_manifest.add_argument("--output", type=Path, required=True)

    p_run = sub.add_parser(
        "run", help="Run benchmark trials and export pass^k JSON/CSV reports"
    )
    p_run.add_argument("--cases", type=Path, required=True)
    p_run.add_argument("--reviews", type=Path, default=None)
    p_run.add_argument("--run-id", default=None)
    p_run.add_argument(
        "--mode",
        choices=["OFFLINE_FIXTURE", "SCRIPTED", "LIVE"],
        default="OFFLINE_FIXTURE",
    )
    p_run.add_argument("--split", choices=["DEV", "HOLDOUT", "ALL"], default="ALL")
    p_run.add_argument("--trials", type=int, default=3)
    p_run.add_argument("--k", type=int, nargs="+", default=[1, 3])
    p_run.add_argument("--locale", choices=["en", "vi"], default="en")
    p_run.add_argument("--model-route", default="offline-scripted")
    p_run.add_argument("--git-commit-sha", default=None)
    p_run.add_argument("--evaluation-split-manifest", type=Path, default=None)
    p_run.add_argument("--allow-live", action="store_true")
    p_run.add_argument(
        "--delegation",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Enable or disable native repository-researcher task delegation.",
    )
    p_run.add_argument("--output-dir", type=Path, required=True)

    p_score = sub.add_parser(
        "score", help="Score an existing trials.jsonl file into JSON and CSV"
    )
    p_score.add_argument("--trials", type=Path, required=True)
    p_score.add_argument("--manifest", type=Path, required=True)
    p_score.add_argument("--reviews", type=Path, default=None)
    p_score.add_argument("--k", type=int, nargs="+", default=[1, 3])
    p_score.add_argument("--output-dir", type=Path, required=True)

    p_b1 = sub.add_parser(
        "rag-b1", help="Run single-pass RAG baseline (B1) integrated with P14"
    )
    p_b1.add_argument("--cases", type=Path, required=True)
    p_b1.add_argument("--run-id", default=None)
    p_b1.add_argument(
        "--mode", choices=["OFFLINE_FIXTURE", "SCRIPTED", "LIVE"], default="SCRIPTED"
    )
    p_b1.add_argument("--split", choices=["DEV", "HOLDOUT", "ALL"], default="ALL")
    p_b1.add_argument("--trials", type=int, default=3)
    p_b1.add_argument("--k", type=int, nargs="+", default=[1, 3])
    p_b1.add_argument("--locale", choices=["en", "vi"], default="en")
    p_b1.add_argument("--model-route", default="offline-scripted")
    p_b1.add_argument("--allow-live", action="store_true")
    p_b1.add_argument("--output-dir", type=Path, required=True)

    # Keep the offline Graphify retrieval diagnostic on the existing evaluation entry point.
    p_repo = sub.add_parser(
        "repository-retrieval",
        help="Evaluate the Graphify hybrid retrieval pipeline on pinned synthetic fixtures in Docker",
    )
    p_repo.add_argument("--sandbox-image", default="lcsp-agent-runtime:dev")
    p_repo.add_argument("--output-dir", type=Path, required=True)

    eval_root = Path(__file__).resolve().parent
    p_legal_score = sub.add_parser(
        "legal-score",
        help="Validate saved P14 artifacts and run the LCSP-400 legal rubric scorer",
    )
    p_legal_score.add_argument("--manifest", type=Path, required=True)
    p_legal_score.add_argument("--trials", type=Path, required=True)
    p_legal_score.add_argument(
        "--p14-cases",
        type=Path,
        default=eval_root
        / "legal_reasoning"
        / "proposals.v2"
        / "p14-cases.vn-ai.v1.json",
    )
    p_legal_score.add_argument(
        "--candidate-cases",
        type=Path,
        default=eval_root
        / "legal_reasoning"
        / "proposals.v2"
        / "candidate-cases.vn-ai.v1.jsonl",
    )
    p_legal_score.add_argument(
        "--case-map",
        type=Path,
        default=eval_root
        / "legal_reasoning"
        / "proposals.v2"
        / "p14-case-map.vn-ai.v3.json",
    )
    p_legal_score.add_argument(
        "--shared-cohort",
        type=Path,
        default=eval_root
        / "legal_reasoning"
        / "proposals.v2"
        / "p14-shared-cohort.vn-ai.v2.json",
    )
    p_legal_score.add_argument(
        "--evaluation-split-manifest",
        type=Path,
        default=eval_root
        / "legal_reasoning"
        / "proposals.v2"
        / "evaluation-splits.vn-ai.v2.json",
    )
    p_legal_score.add_argument(
        "--reviews",
        type=Path,
        default=None,
        help="Optional P14 binary review artifact; never treated as LCSP-400 dimension gold",
    )
    p_legal_score.add_argument(
        "--dimension-reviews",
        type=Path,
        default=None,
        help="Optional separately authored LCSP-400 human judgments bound to P14 output traces",
    )
    p_legal_score.add_argument(
        "--review-overlay",
        type=Path,
        default=eval_root
        / "legal_reasoning"
        / "proposals.v2"
        / "review-overlay.vn-ai.v1.json",
        help="Versioned human review state and legal-gold overrides pinned to candidate snapshot",
    )
    p_legal_score.add_argument(
        "--rubric",
        type=Path,
        default=eval_root / "legal_reasoning" / "proposals.v2" / "rubric.vn-ai.v1.json",
    )
    p_legal_score.add_argument(
        "--source-pins",
        type=Path,
        default=eval_root
        / "legal_reasoning"
        / "proposals.v2"
        / "source-pins.vn-ai.v1.json",
    )
    p_legal_score.add_argument("--output", type=Path, required=True)

    # The documentary baseline runs locally and has no provider route or live mode.
    p_policy = sub.add_parser(
        "policy-baseline",
        help="Evaluate Vietnamese documentary policies and smoke-test P14 offline",
    )
    p_policy.add_argument("--output-dir", type=Path, required=True)

    p_legal_ret = sub.add_parser("legal-retrieval", help="Evaluate P16 LegalBench-RAG Vietnamese legal retrieval")
    p_legal_ret.add_argument("--dataset", type=Path, default=None)
    p_legal_ret.add_argument("--output-dir", type=Path, required=True)
    p_legal_ret.add_argument("--overwrite", action="store_true")

    p_legal_trace = sub.add_parser("legal-traceability", help="Evaluate P06 Vietnamese legal requirements traceability")
    p_legal_trace.add_argument("--dataset", type=Path, default=None)
    p_legal_trace.add_argument("--output-dir", type=Path, required=True)
    p_legal_trace.add_argument("--overwrite", action="store_true")
    p_legal_trace.add_argument("--trusted-approved-dataset-sha256", default=None)
    p_legal_trace.add_argument("--mode", choices=["OFFLINE_DIAGNOSTIC", "LIVE"], default="OFFLINE_DIAGNOSTIC")
    p_legal_trace.add_argument("--allow-live", action="store_true")
    p_legal_trace.add_argument("--model-route", default="offline-diagnostic")

    p_p18 = sub.add_parser(
        "adaptive-investigation",
        help="Run P18 two-arm adaptive ReAct vs fixed baseline ablation",
    )
    p_p18.add_argument("--cases", type=Path, default=None)
    p_p18.add_argument("--run-id-prefix", default=None)
    p_p18.add_argument("--mode", choices=["OFFLINE_FIXTURE", "SCRIPTED", "LIVE"], default="SCRIPTED")
    p_p18.add_argument("--split", choices=["DEV", "HOLDOUT", "ALL"], default="ALL")
    p_p18.add_argument("--trials", type=int, default=1)
    p_p18.add_argument("--k", type=int, nargs="+", default=[1])
    p_p18.add_argument("--locale", choices=["en", "vi"], default="en")
    p_p18.add_argument("--model-route", default="offline-scripted")
    p_p18.add_argument("--allow-live", action="store_true")
    p_p18.add_argument("--output-dir", type=Path, required=True)

    p_p19 = sub.add_parser(
        "context-retention",
        help="Run P19 context retention and checkpoint/resume ablation",
    )
    p_p19.add_argument("--cases", type=Path, default=None)
    p_p19.add_argument("--checkpoint-fixtures", type=Path, default=None)
    p_p19.add_argument("--run-id-prefix", default="p19")
    p_p19.add_argument("--mode", choices=["OFFLINE_FIXTURE", "SCRIPTED", "LIVE"], default="SCRIPTED")
    p_p19.add_argument("--trials", type=int, default=1)
    p_p19.add_argument("--k", type=int, nargs="+", default=[1])
    p_p19.add_argument("--locale", choices=["en", "vi"], default="en")
    p_p19.add_argument("--model-route", default="offline-scripted")
    p_p19.add_argument("--allow-live", action="store_true")
    p_p19.add_argument("--output-dir", type=Path, required=True)

    p_pair = sub.add_parser(
        "compare-ablation",
        help="Compare two completed P14 runs (delegation enabled vs disabled)",
    )
    p_pair.add_argument("--enabled-dir", type=Path, required=True)
    p_pair.add_argument("--disabled-dir", type=Path, required=True)
    p_pair.add_argument("--enabled-reviews", type=Path, default=None)
    p_pair.add_argument("--disabled-reviews", type=Path, default=None)
    p_pair.add_argument("--output", type=Path, default=None)

    # P12 exposes no paid mode until the shared governance boundary is verified.
    p_compare = sub.add_parser("comparative-p12", help="Run controlled P12 scripted diagnostics")
    p_compare.add_argument("--output-dir", type=Path, required=True)
    p_compare.add_argument("--split", choices=["DEV", "HOLDOUT", "ALL"], default="ALL")
    p_compare.add_argument("--trials", type=int, default=3)
    p_compare.add_argument("--k", type=int, nargs="+", default=[1, 3, 5])
    p_compare.add_argument("--locale", choices=["en", "vi"], default="vi")

    # Offline gold evaluation of the graph impact analysis used by incremental reassessment (no model, no network).
    p_impact = sub.add_parser(
        "reassessment-impact",
        help="Evaluate graph impact analysis on gold old/new graph pairs; exits nonzero when a gold impact is missed",
    )
    p_impact.add_argument(
        "--fixtures",
        type=Path,
        default=eval_root / "fixtures" / "reassessment",
        help="Directory of case folders (case.json, old/graph.json, new/graph.json)",
    )

    args = parser.parse_args(argv)

    if args.command == "reassessment-impact":
        from evals.reassessment.git_incremental_eval import run_reassessment_impact_eval

        report = run_reassessment_impact_eval(args.fixtures)
        print(json.dumps(report, ensure_ascii=False, sort_keys=True))
        return 0 if report["gatePassed"] and report["impactDetectionRecall"] == 1.0 else 1

    if args.command == "comparative-p12":
        from evals.comparative_benchmark import run_comparative_benchmark

        report = run_comparative_benchmark(
            output_dir=args.output_dir,
            config=RunConfig(mode="SCRIPTED", split=args.split, trials_per_case=args.trials,
                             k_values=tuple(args.k), locale=args.locale, include_fault_injection=False),
        )
        print(json.dumps({"schemaVersion": report["schemaVersion"],
                          "semanticAcceptance": report["semanticAcceptance"],
                          "pairedTrials": len(report["pairedTrials"])}))
        return 0

    if args.command == "legal-traceability":
        from evals.legal_traceability import FIXTURE_PATH as TRACE_FIXTURE_PATH
        from evals.legal_traceability import run_legal_traceability_benchmark

        report = run_legal_traceability_benchmark(
            args.output_dir,
            dataset_path=args.dataset or TRACE_FIXTURE_PATH,
            overwrite=args.overwrite,
            trusted_approved_dataset_sha256=args.trusted_approved_dataset_sha256,
            mode=args.mode,
            allow_live=args.allow_live,
            model_route=args.model_route,
        )
        print(json.dumps({
            "schemaVersion": report["schemaVersion"],
            "executionMode": report["executionMode"],
            "executionKind": report["executionKind"],
            "isDiagnosticOnly": report["isDiagnosticOnly"],
            "isSimulated": report["isSimulated"],
            "manifestSha256": report["manifestSha256"],
            "goldReviewPassed": report["goldReviewPassed"],
            "simulatedAcceptanceGatePassed": report["simulatedAcceptanceGatePassed"],
            "semanticAcceptancePassed": report["semanticAcceptancePassed"],
            "promotionAllowed": report["promotionAllowed"],
            "acceptanceStatus": report["acceptanceStatus"],
            "results": report["results"],
        }, ensure_ascii=False))
        return 0

    if args.command == "legal-retrieval":
        from evals.legal_retrieval import FIXTURE_PATH, run_legal_retrieval_benchmark

        report = run_legal_retrieval_benchmark(
            args.output_dir,
            dataset_path=args.dataset or FIXTURE_PATH,
            overwrite=args.overwrite,
        )
        print(json.dumps({
            "schemaVersion": report["schemaVersion"],
            "manifestSha256": report["manifestSha256"],
            "acceptanceStatus": report["acceptanceStatus"],
            "results": report["results"],
        }, ensure_ascii=False))
        return 0

    if args.command == "policy-baseline":
        from evals.policy_baseline import run_policy_baseline

        report = run_policy_baseline(args.output_dir)
        print(
            json.dumps(
                {
                    key: report[key]
                    for key in ("comparisonMode", "rootManifestSha256", "metrics")
                }
            )
        )
        return 0

    if args.command == "repository-retrieval":
        from evals.repository_retrieval import run_repository_retrieval

        report = run_repository_retrieval(args.sandbox_image, args.output_dir)
        print(
            json.dumps(
                {key: report[key] for key in ("manifestSha256", "caseCount", "summary")}
            )
        )
        return 0

    if args.command == "legal-score":
        from evals.legal_reasoning.p14_adapter import integrate_p14_artifacts

        report = integrate_p14_artifacts(
            manifest_path=args.manifest,
            trials_path=args.trials,
            p14_cases_path=args.p14_cases,
            candidate_cases_path=args.candidate_cases,
            case_mapping_path=args.case_map,
            shared_cohort_path=args.shared_cohort,
            split_manifest_path=args.evaluation_split_manifest,
            reviews_path=args.reviews,
            dimension_reviews_path=args.dimension_reviews,
            review_overlay_path=args.review_overlay,
            rubric_path=args.rubric,
            source_pins_path=args.source_pins,
        )
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(
            json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
        print(
            json.dumps(
                {
                    "runId": report["runMetadata"]["runId"],
                    "artifactValidationStatus": report["artifactValidationStatus"],
                    "scoringStatus": report["scoringStatus"],
                    "mappedCaseCount": report["caseMapping"]["mappedCaseCount"],
                    "output": str(args.output),
                }
            )
        )
        return 0

    if args.command == "manifest":
        from evals.legal_reasoning.splits import load_split_manifest

        config = RunConfig(
            mode=args.mode,
            split=args.split,
            trials_per_case=args.trials,
            k_values=tuple(args.k),
            locale=args.locale,
            model_route=args.model_route,
            git_commit_sha=args.git_commit_sha,
            case_split_manifest_sha256=(
                load_split_manifest(args.evaluation_split_manifest)["splitDigest"]
                if args.evaluation_split_manifest
                else None
            ),
            delegation_enabled=args.delegation,
        )
        cases = load_benchmark_cases(args.cases, split=args.split)
        manifest = build_benchmark_manifest(
            run_id=args.run_id, cases=cases, config=config
        )
        save_runtime_manifest(args.output, manifest)
        print(
            json.dumps(
                {
                    "runId": args.run_id,
                    "manifestSha256": manifest["manifestSha256"],
                    "output": str(args.output),
                }
            )
        )
        return 0

    if args.command == "run":
        from evals.legal_reasoning.splits import load_split_manifest

        config = RunConfig(
            mode=args.mode,
            split=args.split,
            trials_per_case=args.trials,
            k_values=tuple(args.k),
            locale=args.locale,
            model_route=args.model_route,
            allow_live=args.allow_live,
            git_commit_sha=args.git_commit_sha,
            case_split_manifest_sha256=(
                load_split_manifest(args.evaluation_split_manifest)["splitDigest"]
                if args.evaluation_split_manifest
                else None
            ),
            delegation_enabled=args.delegation,
        )
        cases = load_benchmark_cases(args.cases, split=args.split)
        reviews = load_manual_reviews(args.reviews)
        report = run_benchmark(
            cases=cases,
            config=config,
            output_dir=args.output_dir,
            run_id=args.run_id,
            manual_reviews=reviews,
        )
        print(
            json.dumps(
                {
                    "runId": report["runId"],
                    "manifestSha256": report["manifestSha256"],
                    "semanticOverall": report["semanticReliability"]["overall"][
                        "passPowK"
                    ],
                    "faultRecovery": report["faultInjectionRecovery"]["passPowK"],
                }
            )
        )
        return 0

    if args.command == "score":
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        outcomes = [
            TrialOutcome.model_validate_json(line)
            for line in args.trials.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        validate_run_artifacts_for_scoring(
            manifest, outcomes, base_dir=args.trials.parent
        )
        reviews = load_manual_reviews(args.reviews)
        trial_metadata_by_key = build_trial_metadata_map(manifest, outcomes)
        report = build_benchmark_report(
            run_id=manifest["runId"],
            manifest_sha256=manifest["manifestSha256"],
            mode=outcomes[0].mode if outcomes else "OFFLINE_FIXTURE",
            outcomes=outcomes,
            k_values=tuple(args.k),
            manual_reviews=reviews,
            trial_metadata_by_key=trial_metadata_by_key,
        )
        export_report_json(args.output_dir / "report.json", report)
        export_report_csv(args.output_dir / "report.csv", outcomes, tuple(args.k))
        print(
            json.dumps(
                {
                    "runId": report["runId"],
                    "semanticOverall": report["semanticReliability"]["overall"][
                        "passPowK"
                    ],
                }
            )
        )
        return 0

    if args.command == "rag-b1":
        from evals.rag_baseline import run_b1_baseline

        config = RunConfig(
            mode=args.mode,
            split=args.split,
            trials_per_case=args.trials,
            k_values=tuple(args.k),
            locale=args.locale,
            model_route=args.model_route,
            allow_live=args.allow_live,
        )
        cases = load_benchmark_cases(
            args.cases, split=args.split, include_fault_injection=False
        )
        report = run_b1_baseline(
            cases=cases,
            config=config,
            output_dir=args.output_dir,
            run_id=args.run_id,
        )
        print(
            json.dumps(
                {
                    "runId": report["runId"],
                    "manifestSha256": report["manifestSha256"],
                    "semanticOverall": report["semanticReliability"]["overall"][
                        "passPowK"
                    ],
                }
            )
        )
        return 0

    if args.command == "adaptive-investigation":
        from evals.adaptive_investigation import (
            P18_DEFAULT_CASES_PATH,
            enforce_p18_live_policy,
            run_p18_adaptive_ablation,
        )

        config = RunConfig(
            mode=args.mode,
            split=args.split,
            trials_per_case=args.trials,
            k_values=tuple(args.k),
            locale=args.locale,
            model_route=args.model_route,
            allow_live=args.allow_live,
        )
        enforce_p18_live_policy(config)
        cases = load_benchmark_cases(
            args.cases or P18_DEFAULT_CASES_PATH,
            split=args.split,
            include_fault_injection=True,
            require_official_vn=True,
        )
        summary = run_p18_adaptive_ablation(
            cases=cases,
            config=config,
            output_dir=args.output_dir,
            run_id_prefix=args.run_id_prefix,
            require_official_vn=True,
            cases_path=args.cases or P18_DEFAULT_CASES_PATH,
        )
        print(
            json.dumps(
                {
                    "suiteVersion": summary["suiteVersion"],
                    "mode": summary["mode"],
                    "liveAblationStatus": summary["liveAblationStatus"],
                    "genuineReviewedGoldCount": summary["genuineReviewedGoldCount"],
                    "promotionGate": summary["promotionGate"],
                },
                ensure_ascii=False,
            )
        )
        return 0

    if args.command == "context-retention":
        from evals.context_retention import (
            P19_CHECKPOINT_FIXTURES_PATH,
            P19_DEFAULT_CASES_PATH,
            enforce_p19_live_policy,
            run_p19_context_retention_ablation,
        )

        config = RunConfig(
            mode=args.mode,
            trials_per_case=args.trials,
            k_values=tuple(args.k),
            locale=args.locale,
            model_route=args.model_route,
            allow_live=args.allow_live,
        )
        enforce_p19_live_policy(config)
        summary = run_p19_context_retention_ablation(
            cases_path=args.cases or P19_DEFAULT_CASES_PATH,
            checkpoint_fixtures_path=args.checkpoint_fixtures or P19_CHECKPOINT_FIXTURES_PATH,
            config=config,
            output_dir=args.output_dir,
            run_id_prefix=args.run_id_prefix,
        )
        print(
            json.dumps(
                {
                    "suiteVersion": summary["suiteVersion"],
                    "mode": summary["mode"],
                    "genuineExpertReviewedGoldCount": summary["genuineExpertReviewedGoldCount"],
                    "promotionGate": summary["promotionGate"],
                },
                ensure_ascii=False,
            )
        )
        return 0

    if args.command == "compare-ablation":
        from evals.benchmark_runner import compare_ablation_runs

        comparison = compare_ablation_runs(
            enabled_dir=args.enabled_dir,
            disabled_dir=args.disabled_dir,
            output_path=args.output,
            enabled_reviews=load_manual_reviews(args.enabled_reviews),
            disabled_reviews=load_manual_reviews(args.disabled_reviews),
        )
        print(
            json.dumps(
                {
                    "schemaVersion": comparison["schemaVersion"],
                    "manifestDigestsDistinct": comparison["pairedParity"]["manifestDigestsDistinct"],
                    "toolCallCountDelta": comparison["deltas"]["toolCallCountDelta"],
                    "taskCallCountDelta": comparison["deltas"]["taskCallCountDelta"],
                }
            )
        )
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
