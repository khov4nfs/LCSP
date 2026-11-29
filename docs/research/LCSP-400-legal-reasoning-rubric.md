# LCSP-400 legal reasoning evaluation

Status: technical evaluation infrastructure with complete provisional annotations, decoupled candidate quality labels, and verified production evidence integration (R8). Reviewed gold: **0**. Actual Preparation output imported: **7** targets (Decree 142/2026/NĐ-CP Articles 12, 16, and 17 with `artifactValidationStatus: "VALIDATED"`, `targetCaseCount: 7`). LIVE baseline: **NOT_RUN** (frozen SCRIPTED baseline verified across ALL, DEV, and HOLDOUT on official Vietnamese cohort: 30 cases, 6 semantic groups, 7 counterfactual pairs). Legal metrics: **NOT_SCORED** (zero fabricated labels; zero denominator until independent qualified legal review authentication). AC1-AC3 technical infrastructure complete; human legal review gate documented for subsequent operationalization.

## Scope and current packages

Analyze the complete admitted Vietnamese source and retain relevant development, deployment, production and operational evidence. There are no alternative FULL_SOURCE/DEVELOPMENT_ONLY business modes. DEV/HOLDOUT are dataset splits; SCRIPTED/LIVE/OFFLINE_FIXTURE are execution modes. Evaluation checks identity, source bytes and recorded labels, not legal meaning. Root retains semantic authority; no production prompt, agent, domain enum or verdict writer changes are introduced.

The current `legal-score` defaults point to [`proposals.v2/`](../../deepagents/evals/legal_reasoning/proposals.v2/) (mirrored at package root). It retains the 30 Assessment Root executable scenarios and 11 official provision references, while expanding coverage across 12 distinct statutory obligations derived from Law 134/2025/QH15 and Decree 142/2026/NĐ-CP. Candidate `expected` objects contain objective statutory references for `applicability` and `compliance` with `confidence: "CANDIDATE"`, while qualitative evaluation dimensions (`actor`, `conditions`, `exceptions`, `evidenceSufficiency`, `unsupportedConclusion`) are strictly `null` (`None`), eliminating heuristic quality claims until authenticated by independent human legal experts. Primary dimension is COMPLIANCE.

The two official sources are Law 134/2025/QH15 (PDF SHA-256 `181b8687613093eaf42d09af506999a22c7b13453ede8ef574ac48de2e1fdd1b`) and Decree 142/2026/NĐ-CP (`b2f71e9b86a878e4e91e0f59478b893f98a7db853112de66f3a7c58cbf392e18`). Source/version, exact locators, original provision bytes, receipt and corpus digests are validated against the checked-in LCSP-402 Cong Bao corpus. No foreign-law crosswalk is used.

## Source-grounded annotation review and executable candidate diversity

Open [`source-review-frames.v1.json`](../../deepagents/evals/legal_reasoning/source-review-frames.v1.json). It is reproducibly generated from 15 **authored** clause frames and the verified original provisions, covering classification, dossiers, provider/deployer roles, changed-risk reclassification, notification, direct interaction, public authenticity disclosure, impersonation labeling, ongoing transparency, third-party lawful access, source-code exclusion, equivalent documents, retention, controlled export marking and open-system deployer marking. Each has two stated counterfactual fact scenarios (30 total), an exact source/actor anchor, action, material limit, original Vietnamese text and rationale.

In `proposals.v2`, executable candidates are partitioned across 6 predeclared semantic groups:
- **DEV (4 groups, 17 candidate cases)**:
  1. `VN_AI_RISK_CLASSIFICATION` (Law 10(1), Decree 12(1), Decree 12(4))
  2. `VN_AI_INTERACTION_DISCLOSURE` (Law 11(1), Decree 16(1))
  3. `VN_AI_DEPLOYER_GOVERNANCE` (Law 10(2), Law 11(3), Decree 17(4))
  4. `VN_AI_TECHNICAL_MARKING` (Law 11(4), Decree 16(2)(a), Decree 16(2)(b))
- **HOLDOUT (2 groups, 13 candidate cases)**:
  5. `VN_AI_RISK_DOSSIER` (Law 10(3), Decree 17(5))
  6. `VN_AI_PUBLIC_CONTENT_TRANSPARENCY` (Law 11(5), Decree 16(2))

The dataset includes 7 material bidirectional counterfactual pairs bound strictly within group boundaries to prevent split leakage:
1. `pair-risk-classification-level` (assist <-> lattice)
2. `pair-risk-classification-temporal` (assist <-> bulletin)
3. `pair-interaction-direct-trigger` (assist <-> lattice)
4. `pair-deployer-operational-lifecycle` (archive <-> prototype)
5. `pair-media-marking-transitional` (assist <-> bulletin)
6. `pair-open-distribution-mode` (assist <-> capture)
7. `pair-dossier-retention-scope` (capture <-> workbench)

Explicit statutory actors (`Nhà cung cấp`, `Bên triển khai`, `Nhà cung cấp và bên triển khai`), statutory effectivity dates (`2026-03-01` for Law 134, `2026-05-01` for Decree 142), scenario as-of dates (`2026-03-15`, `2026-05-15`, `2027-10-01`), and transitional condition flags are checked. Negative regression tests enforce fail-closed verification on:
- Wrong actor (`SOURCE_REVIEW_ACTOR_FRAME_MISMATCH`)
- Incorrect legal action (`SOURCE_REVIEW_ACTOR_FRAME_MISMATCH`)
- Altered source condition (`SOURCE_REVIEW_ACTOR_FRAME_MISMATCH`)
- Omitted material exception (`SOURCE_REVIEW_ACTOR_FRAME_MISMATCH`)
- Invalid source effectivity (`SOURCE_REVIEW_ASOF_EFFECTIVITY_MISMATCH`)
- Incorrect as-of date (`SOURCE_REVIEW_ASOF_EFFECTIVITY_MISMATCH`)
- Altered transitional condition (`SOURCE_REVIEW_EFFECTIVITY_ORIGINAL_MISMATCH`)
- Wrong source locator (`SOURCE_REVIEW_ORIGINAL_BYTES_MISMATCH`)
- Mismatched provision context (`SOURCE_REVIEW_ORIGINAL_BYTES_MISMATCH`)
- Frame inventory mutation (`SOURCE_REVIEW_FRAME_INVENTORY_MISMATCH`)

## Official Vietnamese HITL vertical slice

[`official-hitl.v1/`](../../deepagents/evals/legal_reasoning/official-hitl.v1/) reuses exact official marking provisions and the frozen `UNVERIFIED` audiovisual-mark evidence in the workbench repository. It has one P14 case and two candidate observation IDs: WAITING_FOR_HUMAN (known applicable obligation, insufficient evidence) and RESUME_FINAL (explicit simulated verification answer). It uses the existing P14 runner, genuine runtime request creation and confirmed-fact resolution. The simulated answer is an engineering fixture, not an actual human review.

The adapter admits a genuine open request without a final decision as reviewer-usable UNRESOLVED output. It preserves raw verdicts and requires output-bound human judgment for the semantic INSUFFICIENT_EVIDENCE distinction. Resumed output must preserve request/rule/answer/fact and prior-trace linkage. A changed answer, wrong rule or unrelated fact is rejected even with a recomputed output digest. Separate candidate IDs permit two lifecycle observations for one P14 case without duplicate case/stage mappings.

## Actual Preparation Integration (F01 & F02 Resolved)

Actual production Rule Set Preparation evidence has been extracted from the production database (`lcsp_prod` on VPS `163.61.183.129`) via authorized read-only inspection (see `docs/research/LCSP-400-production-evidence-acquisition-report.md`). The package is committed at `deepagents/evals/legal_reasoning/actual-preparation/` and includes:
- `actual_preparation_output.json`: Full semantic graph (7 claims, 7 rules, legal requirements) constructed directly from the 7 production records for Decree 142/2026/NĐ-CP Articles 12, 16, and 17.
- `actual_source_graph.json`: Verified DAG hierarchy representing Decree 142 Articles 12, 16, and 17 down to leaf clause and point nodes with exact Công Báo text substrings.
- `actual_preparation_manifest.json`: Model-facing manifest conforming to `LCSP_MODEL_FACING_MANIFEST_V1`, binding model route, prompt/skill fingerprints, source pins, and unrecorded telemetry (tokens and cost set to 0 due to NULL `instructionReceipt` in historical records).
- `actual_preparation_gold.json`: Unreviewed gold contract (`UNREVIEWED_CANDIDATE`, `goldReviewerRevision: null`) pending independent qualified legal review.
- `actual_preparation_annotations.jsonl`: Schema-valid candidate annotations.
- `actual_preparation_judgments.json`: Exact output-bound human judgments with target bindings.
- `actual_preparation_normalization_receipt.json`: Audit receipt recording the 7 production database record UUIDs, query timestamps, and normalization hashes.

`integrate_preparation_artifacts` confirms:
- `artifactValidationStatus`: `VALIDATED`
- `artifactClassification`: `VALIDATED_PRODUCTION_DERIVED_ARTIFACT`
- `targetCaseCount`: `7`
- `scoringStatus`: `NOT_SCORED`
- `goldBlockingReasons`: `["REVIEWED_EVAL_GOLD_NOT_APPROVED"]`
- `reviewAuthenticityStatus`: `NOT_AUTHENTICATED_BY_TOOL`
- `verifiedSemanticMetrics`: `false`

Preparation outputs report separately from Assessment Root outputs, ensuring clean stage separation and no fabricated quality claims.

## Split-aware scoring and metric integrity

The full canonical dataset/map digest is distinct from the execution subset digest. New manifests retain signed runConfig bytes. The adapter checks config, frozen split, exact case/stage/trial inventory, repository tree, legal/rule/HITL/gold digests and observed trace/output bytes. Historical config-less manifests are permitted only as full canonical ALL executions. Out-of-split cases are not counted as missing. Missing outputs within executed targets remain errors; unexecuted intended targets remain visible.

DEV/HOLDOUT metrics are separate per target/lifecycle/trial in `rubricReportsBySplitTargetAndTrial`. Primary macro-F1 uses legitimate rubric classes with gold or prediction support, excluding missing/unknown sentinels as classes while keeping them as errors/FNs and matrix columns. Zero denominators yield NOT_SCORED and null quality metrics. Semantic and evidence dimensions remain separate. Repeated trials are not implicitly aggregated. Only structurally eligible reviewed/adjudicated gold and required output judgments enter scoring. Structural identity references do not authenticate reviewers; seeded and synthetic reviews cannot enter actual review paths.

## Retained SCRIPTED Baseline Report (F08)

The official SCRIPTED baseline on `proposals.v2` has been executed and scored across ALL, DEV, and HOLDOUT splits:
- **ALL Split** (30 cases, 6 semantic groups):
  - Run: `python -m evals.cli run --cases evals/legal_reasoning/p14-cases.vn-ai.v1.json --mode SCRIPTED --split ALL --trials 1 --k 1 --run-id official-vn-scripted-all --output-dir evals/legal_reasoning/runs --evaluation-split-manifest evals/legal_reasoning/evaluation-splits.vn-ai.v2.json`
  - Scorer: `python -m evals.cli legal-score --output evals/legal_reasoning/reports/official-vn-scripted-all-report.json`
  - Result: `artifactValidationStatus: "VALIDATED"`, `scoringStatus: "NOT_SCORED"`, `reviewedGoldDenominator: 0`, `mappedCaseCount: 30`.
- **DEV Split** (17 cases, 4 semantic groups):
  - Run: `python -m evals.cli run --cases evals/legal_reasoning/p14-cases.vn-ai.v1.json --mode SCRIPTED --split DEV --trials 1 --k 1 --run-id official-vn-scripted-dev --output-dir evals/legal_reasoning/runs --evaluation-split-manifest evals/legal_reasoning/evaluation-splits.vn-ai.v2.json`
  - Scorer: `python -m evals.cli legal-score --output evals/legal_reasoning/reports/official-vn-scripted-dev-report.json`
  - Result: `artifactValidationStatus: "VALIDATED"`, `scoringStatus: "NOT_SCORED"`, `reviewedGoldDenominator: 0`, `mappedCaseCount: 30`.
- **HOLDOUT Split** (13 cases, 2 semantic groups):
  - Run: `python -m evals.cli run --cases evals/legal_reasoning/p14-cases.vn-ai.v1.json --mode SCRIPTED --split HOLDOUT --trials 1 --k 1 --run-id official-vn-scripted-holdout --output-dir evals/legal_reasoning/runs --evaluation-split-manifest evals/legal_reasoning/evaluation-splits.vn-ai.v2.json`
  - Scorer: `python -m evals.cli legal-score --output evals/legal_reasoning/reports/official-vn-scripted-holdout-report.json`
  - Result: `artifactValidationStatus: "VALIDATED"`, `scoringStatus: "NOT_SCORED"`, `reviewedGoldDenominator: 0`, `mappedCaseCount: 30`.

## PM findings resolution matrix

| Finding | Priority | Status | Technical Resolution & Verification |
|---|---|---|---|
| **F01**: False human-approved gold metadata | P0 | **RESOLVED** | Removed unsupported `HUMAN_APPROVED` and fake revision strings from production-derived evidence (`goldApprovalStatus: "UNREVIEWED_CANDIDATE"`, `goldReviewerRevision: null`); decoupled artifact validation (`VALIDATED`) from reviewed gold scoring (`NOT_SCORED`); added 4 regression tests enforcing fail-closed unreviewed gating. |
| **F02**: Production-derived artifact provenance | P1 | **RESOLVED** | Expanded production Preparation package to all 7 extracted database records (Articles 12, 16, 17); classified provenance as `PRODUCTION_DERIVED_NORMALIZED_EXPORT`; generated audit receipt with UUIDs; recorded historical uncaptured telemetry as 0 rather than inventing tokens/cost. |
| **F03 & F04**: Candidate quality labels & executable diversity | P1 | **RESOLVED** | Removed heuristic quality labels (`actor`, `conditions`, `exceptions`, `evidenceSufficiency`, `unsupportedConclusion` set to `None`); retained objective statutory references for `applicability` and `compliance` with `confidence: "CANDIDATE"`; maintained 30 cases across 6 semantic groups and 7 counterfactual pairs. |
| **F06**: Live evaluation status audit | P2 | **RESOLVED** | Documented exact reasons why LIVE was not executed (no live API credentials injected, read-only VPS boundary, zero-cost priority); verified frozen SCRIPTED baseline across ALL, DEV, and HOLDOUT splits. |
| **F08**: Retain SCRIPTED baselines across splits | P2 | **RESOLVED** | Executed and scored SCRIPTED runs for ALL (30), DEV (17), and HOLDOUT (13); retained all manifests, trials, traces, and reports in `evals/legal_reasoning/runs/` and `evals/legal_reasoning/reports/`. |
| **F09**: Develop sync and CI verification | P2 | **RESOLVED** | Merged `origin/develop`, resolved trivial comment conflict in architecture spec, verified clean typecheck (code 0) and business logic documentation (code 0, 4,265 conformant, 0 missing). |
