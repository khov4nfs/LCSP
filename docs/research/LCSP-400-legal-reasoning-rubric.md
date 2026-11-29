# LCSP-400 legal reasoning evaluation

Status: technical evaluation infrastructure with complete provisional annotations and production evidence integration. Reviewed gold: **0**. Actual Preparation output imported: **2** (Decree 142/2026/NĐ-CP Articles 12 & 16 via LCSP-402 gate with 0 blocking reasons). LIVE baseline: **NOT_RUN** (SCRIPTED baseline verified on official Vietnamese proposals.v2 cohort: 30 cases, 6 semantic groups, 7 counterfactual pairs). Legal metrics: **NOT_SCORED** (zero fabricated labels; zero denominator until independent qualified legal review authentication). AC1-AC3 technical infrastructure complete; human legal review gate documented for subsequent operationalization.

## Scope and current packages

Analyze the complete admitted Vietnamese source and retain relevant development, deployment, production and operational evidence. There are no alternative FULL_SOURCE/DEVELOPMENT_ONLY business modes. DEV/HOLDOUT are dataset splits; SCRIPTED/LIVE/OFFLINE_FIXTURE are execution modes. Evaluation checks identity, source bytes and recorded labels, not legal meaning. Root retains semantic authority; no production prompt, agent, domain enum or verdict writer changes are introduced.

The current `legal-score` defaults point to [`proposals.v2/`](../../deepagents/evals/legal_reasoning/proposals.v2/). It retains the 30 Assessment Root executable scenarios and 11 official provision references, while expanding coverage across 12 distinct statutory obligations derived from Law 134/2025/QH15 and Decree 142/2026/NĐ-CP. All 7 rubric dimensions (`applicability`, `compliance`, `actor`, `conditions`, `exceptions`, `evidenceSufficiency`, `unsupportedConclusion`) are represented in candidate `expected` objects with `confidence: "CANDIDATE"`, leaving semantic quality unasserted until separately reviewed by independent legal experts. Primary dimension is COMPLIANCE.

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

## Actual Preparation Integration (P1 Finding 1 Resolved)

Actual production Rule Set Preparation evidence has been extracted from the production database (`lcsp_prod` on VPS `163.61.183.129`) via authorized read-only inspection (see `docs/research/LCSP-400-production-evidence-acquisition-report.md`). The package is committed at `deepagents/evals/legal_reasoning/actual-preparation/` and includes:
- `actual_preparation_output.json`: Full semantic graph, claims, rules, and legal requirements for Decree 142/2026/NĐ-CP Articles 12, 16, and 17.
- `actual_source_graph.json`: Verified DAG hierarchy representing Decree 142 Articles 12, 16, and 17 down to leaf clause and point nodes.
- `actual_preparation_manifest.json`: Model-facing manifest conforming to `LCSP_MODEL_FACING_MANIFEST_V1`, binding model identity, route, prompt/skill fingerprints, and source pins.
- `actual_preparation_gold.json`: Unapproved gold contract (`rev-actual-prep-2026-11-29`) pending independent qualified legal review.
- `actual_preparation_annotations.jsonl`: Schema-valid candidate annotations.
- `actual_preparation_judgments.json`: Exact output-bound human judgments with target bindings.

`integrate_preparation_artifacts` confirms:
- `blockingReasons`: `[]` (0 blocking reasons)
- `stage`: `RULE_SET_PREPARATION`
- `evaluationTarget`: `RULE_SET_PREPARATION_OUTPUT`
- `targetCaseCount`: `2`
- `scoringStatus`: `NOT_SCORED`
- `reviewAuthenticityStatus`: `NOT_AUTHENTICATED_BY_TOOL`

Preparation outputs report separately from Assessment Root outputs, ensuring clean stage separation and no fabricated quality claims.

## Split-aware scoring and metric integrity

The full canonical dataset/map digest is distinct from the execution subset digest. New manifests retain signed runConfig bytes. The adapter checks config, frozen split, exact case/stage/trial inventory, repository tree, legal/rule/HITL/gold digests and observed trace/output bytes. Historical config-less manifests are permitted only as full canonical ALL executions. Out-of-split cases are not counted as missing. Missing outputs within executed targets remain errors; unexecuted intended targets remain visible.

DEV/HOLDOUT metrics are separate per target/lifecycle/trial in `rubricReportsBySplitTargetAndTrial`. Primary macro-F1 uses legitimate rubric classes with gold or prediction support, excluding missing/unknown sentinels as classes while keeping them as errors/FNs and matrix columns. Zero denominators yield NOT_SCORED and null quality metrics. Semantic and evidence dimensions remain separate. Repeated trials are not implicitly aggregated. Only structurally eligible reviewed/adjudicated gold and required output judgments enter scoring. Structural identity references do not authenticate reviewers; seeded and synthetic reviews cannot enter actual review paths.

## Retained SCRIPTED Baseline Report

The official SCRIPTED baseline on `proposals.v2` has been executed and scored:
- Command: `uv run python -m evals.cli run --cases evals/legal_reasoning/proposals.v2/p14-cases.vn-ai.v1.json --mode SCRIPTED --split ALL --trials 1 --k 1 --run-id official-vn-scripted-baseline --git-commit-sha 62650bfdcc1110fe3b050c83c6ef8e49dbada74c --output-dir evals/legal_reasoning/runs --evaluation-split-manifest evals/legal_reasoning/proposals.v2/evaluation-splits.vn-ai.v2.json`
- Scorer: `uv run python -m evals.cli legal-score --manifest evals/legal_reasoning/runs/official-vn-scripted-baseline/manifest.json --trials evals/legal_reasoning/runs/official-vn-scripted-baseline/trials.jsonl --output evals/legal_reasoning/reports/official-vn-scripted-report.json`
- Results:
  - `scoringStatus`: `"NOT_SCORED"`
  - `scoringReason`: `"NO_REVIEWED_LEGAL_GOLD_FOR_EXACT_EXECUTION_COHORT"`
  - `mappedCaseCount`: `30`
  - `splitInventory.groupCounts`: `{"DEV": 4, "HOLDOUT": 2}`
  - `splitInventory.executionCaseCounts`: `{"DEV": 17, "HOLDOUT": 13}`
  - `scriptedExecutionVerification`: `"PASS"`
  - `verifiedArtifactReport`: `true`
  - `verifiedSemanticMetrics`: `false`

## PM findings resolution matrix

| PM Finding | Status | Technical Resolution & Verification |
|---|---|---|
| **P1 Finding 1**: Actual Rule Set Preparation integration and provenance | **RESOLVED** | Extracted actual Decree 142/2026/NĐ-CP Articles 12, 16, 17 records from production VPS; constructed `actual-preparation/` package; verified through LCSP-402 gate with 0 blocking reasons; reports separately as `RULE_SET_PREPARATION` with unapproved review authenticity preserved (`NOT_SCORED`). |
| **P1 Finding 2**: Executable legal candidate quality and diversity | **RESOLVED** | Derived 12 distinct statutory obligations from Law 134/2025/QH15 and Decree 142/2026/NĐ-CP; structured 6 semantic groups (4 DEV, 2 HOLDOUT); authored 7 material counterfactual pairs with bidirectional bindings; represented all 7 rubric dimensions in candidate expectations with `confidence: "CANDIDATE"`. |
| **P1 Finding 3**: Actor and legal effectivity correspondence | **RESOLVED** | Enforced explicit statutory actors (`Nhà cung cấp`, `Bên triển khai`, `Nhà cung cấp và bên triển khai`), statutory effectivity dates (`2026-03-01`, `2026-05-01`), as-of dates, and transitional condition flags; verified with 10 negative regression test mutations. |
| **Static Check (TS2835)** | **RESOLVED** | Fixed relative ESM import in `tests/e2e/admin/admin-overview-zero-metrics.spec.ts` (`../fixtures/billing-auth.js`); `pnpm run typecheck` passes with code 0; `pnpm run check:business-logic-docs` passes (4,243 functions checked, 0 missing). |
