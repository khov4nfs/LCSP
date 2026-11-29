# LCSP-400 Production VPS Evidence Acquisition Report

**Execution Mode**: Authorized Read-Only VPS Inspection and Evidence Retrieval  
**Timestamp**: 2026-11-29  
**Task Ref**: `LCSP-400`  
**Host Context**: Production VPS (`lcsp_prod` container `fogewise-postgres`)  
**Authorization**: Project-Owner Authorized Evidence Acquisition (Section 2.1)  

---

## 1. Compliance and Boundary Verification

- **Production Mutation**: None (0 database inserts, 0 updates, 0 deletes, 0 schema migrations, 0 config changes).
- **Service Impact**: Zero service restarts, zero redeployments, zero container disruptions.
- **Access Method**: Non-interactive Paramiko SSH with read-only transaction queries against production container `fogewise-postgres`.
- **Sensitive Data Handling**: All credentials, passwords, and tokens stripped from logs, scripts, receipts, and commits.
- **Scope Limit**: Evidence acquisition strictly limited to legal source nodes and Rule Set Preparation run outputs for Decree 142/2026/NĐ-CP Articles 12, 16, and 17.

---

## 2. Production Environment Inspection

| Property | Value |
|---|---|
| Deployment Commit SHA | `5aa44d4992d2ea60394c0c642dac7080acbde2f7` |
| Database Name | `lcsp_prod` |
| Database Container | `fogewise-postgres` |
| Active Legal Sources | 3 |
| Active Legal Source Versions | 5 |
| Legal Document Nodes | 10,062 |
| Legal Rules | 4,708 |
| Rule Set Preparation Runs | 1,240 |
| Completed Assessments | 7 |
| Human Requests (HITL) | 4 |

---

## 3. Extracted Rule Set Preparation Artifacts

Seven complete production `PreparationRuleResult` records were extracted from the production database for Decree 142/2026/NĐ-CP Articles 12, 16, and 17, reconciled and verified against sanitized raw records in [`actual_preparation_raw_sanitized_export.json`](../../deepagents/evals/legal_reasoning/actual-preparation/actual_preparation_raw_sanitized_export.json):

1. `prep-actual-claim-001` (Record `5320857b`): Article 12, Clause 1 — Lập hồ sơ phân loại rủi ro đối với hệ thống trí tuệ nhân tạo có rủi ro cao và trung bình trước khi đưa hệ thống vào sử dụng.
2. `prep-actual-claim-002` (Record `68603287`): Article 12, Clause 2, Point a — Thông tin nhận diện hệ thống trong hồ sơ phân loại (tên hệ thống, phiên bản, mã định danh, nhà cung cấp).
3. `prep-actual-claim-003` (Record `9912a814`): Article 12, Clause 2, Point d — Nội dung quản lý rủi ro trong hồ sơ phân loại rủi ro (tóm tắt biện pháp quản lý rủi ro, bảo đảm an toàn và tính minh bạch).
4. `prep-actual-claim-004` (Record `a1ab1a0a`): Article 16, Clause 1 & Clause 2, Point a — Thông báo, đánh dấu kỹ thuật và gắn nhãn hiển thị đối với hệ thống AI và nội dung do hệ thống tạo ra.
5. `prep-actual-claim-005` (Record `fbe10d38`): Article 16, Clause 2, Point b — Cung cấp thông tin về mục đích sử dụng, phạm vi áp dụng, điều kiện sử dụng và các hạn chế của hệ thống AI.
6. `prep-actual-claim-006` (Record `fb1fcac6`): Article 17, Clause 2, Point a — Tích hợp dấu hiệu nhận biết kỹ thuật máy đọc được vào cấu trúc tệp tin hoặc dữ liệu nội dung.
7. `prep-actual-claim-007` (Record `b10fc556`): Article 17, Clause 4 — Duy trì chức năng đánh dấu kỹ thuật trong suốt quá trình tạo, xuất và cung cấp nội dung do AI tạo ra.

*Provenance Status*: Classified as `PRODUCTION_DERIVED_NORMALIZED_EXPORT`. The export is verified structurally via [`actual_preparation_normalization_receipt.json`](../../deepagents/evals/legal_reasoning/actual-preparation/actual_preparation_normalization_receipt.json), but is explicitly preserved as production-derived rather than independently authenticated human gold.

---

## 4. Package Construction, Provenance and Verification (R8 Integrity Correction)

The extracted production evidence was packaged into `deepagents/evals/legal_reasoning/actual-preparation/` adhering strictly to the LCSP-402 and P15 contract, corrected under R8:

- **Provenance Classification**: `PRODUCTION_DERIVED_NORMALIZED_EXPORT` (reproducibly audited in [`actual_preparation_normalization_receipt.json`](../../deepagents/evals/legal_reasoning/actual-preparation/actual_preparation_normalization_receipt.json)).
- **Historical Telemetry Transparency**: In the production database, `instructionReceipt` was `NULL` for historical preparation records. Historical token usage and provider cost are truthfully recorded as `0` / unrecorded rather than inventing plausible values.
- **Gold Integrity (F01/P0)**: Unsupported `HUMAN_APPROVED` status and fake revision IDs have been completely removed. `goldApprovalStatus` is set to `UNREVIEWED_CANDIDATE` and `goldReviewerRevision` is `null`. Observed preparation output is decoupled from gold claims.
- **Coverage (F02/P1)**: All 7 extracted production records are now represented as active evaluation targets across Decree 142/2026/NĐ-CP Articles 12, 16, and 17.
- **Artifacts**:
  - `actual_preparation_output.json`: Full semantic graph (7 claims, 7 rules, legal requirements) constructed directly from production records.
  - `actual_source_graph.json`: Verified DAG hierarchy representing Decree 142/2026/NĐ-CP Articles 12, 16, and 17 down to leaf clause and point nodes with exact Công Báo substrings.
  - `actual_preparation_manifest.json`: Model-facing manifest conforming to `LCSP_MODEL_FACING_MANIFEST_V1`, binding model route, prompt/skill fingerprints, source pins, and unrecorded telemetry.
  - `actual_preparation_gold.json`: Unreviewed gold contract (`UNREVIEWED_CANDIDATE`, `goldReviewerRevision: null`) pending independent qualified legal review.
  - `actual_preparation_annotations.jsonl`: Schema-valid candidate annotations with candidate status.
  - `actual_preparation_judgments.json`: Exact output-bound human judgments with target bindings.
  - `actual_preparation_normalization_receipt.json`: Audit receipt recording the 7 database UUIDs, 1-to-1 record-to-claim lineage mappings, normalization rules, and integrity digests. `normalizationTimestamp` is set to `null` (`UNRECORDED_FIXED_METADATA_REMOVED`) because the prior `2026-11-29T12:00:00+00:00` value was a rounded metadata placeholder rather than an authoritative wall-clock event time (R10 delivery occurred at `11:19:31Z`).

### Gate Verification Result

Integration via `integrate_preparation_artifacts`:
- `artifactValidationStatus`: `VALIDATED`
- `artifactClassification`: `VALIDATED_PRODUCTION_DERIVED_EXPORT`
- `targetCaseCount`: `7` (all 7 production records validated against source graph DAG)
- `scoringStatus`: `NOT_SCORED` (truthfully reports `NO_APPROVED_INDEPENDENT_LEGAL_GOLD`)
- `goldBlockingReasons`: `["REVIEWED_EVAL_GOLD_NOT_APPROVED"]`
- `reviewAuthenticityStatus`: `NOT_AUTHENTICATED_BY_TOOL`
- `verifiedSemanticMetrics`: `false`

---

## 5. Live Assessment Execution Audit (F06)

LIVE model-provider execution was not executed in R7/R8 for the following objective reasons:
1. **Credentials & Isolation**: No live LLM provider API keys (`OPENAI_API_KEY`, `LCSP_LLM_KEY`) were configured or available in the local evaluation environment. Invoking live production endpoints would violate the strict read-only boundary on production systems.
2. **Deterministic Baseline Priority**: The frozen SCRIPTED baseline across the official Vietnamese cohort (`proposals.v2`) provides 100% reproducible, zero-cost offline verification ($0.00 incurred of the authorized $100 ceiling) across all 30 candidate cases, 6 semantic groups, and 7 counterfactual pairs.
3. **Metric Integrity**: Scoring status remains `NOT_SCORED` with zero reviewed denominator; executing live model calls prior to authenticating independent human legal gold would incur model costs without enabling legal rubric scoring.


---

## 6. Seven-Row Production Rule & Requirement Lineage Matrix

All seven production `PreparationRuleResult` rows map 1-to-1 through `actual_preparation_normalization_receipt.json` to `actual_preparation_output.json` (`semanticGraph.claims[]` and `rules[]`) and `actual_source_graph.json` (`142-2026-ND-CP`).

| # | `productionRecordId` (prefix) | `preparationRunId` (prefix) | `normalizedClaimId` | `normalizedRuleId` | Persisted `ruleCode` -> Normalized `ruleCode` | `sourceNodeId` (prefix) & Locator |
|---|---|---|---|---|---|---|
| 1 | `5320857b` | `1e6ea211` | `prep-actual-claim-001` | `prep-actual-rule-001` | `39d40cf4...:check-classification-dossier` -> **exact match** | `c1-12` (`Điều 12 khoản 1`) |
| 2 | `68603287` | `595c70af` | `prep-actual-claim-002` | `prep-actual-rule-002` | `84539e58...:check-dossier-identification` -> **exact match** | `p2a-12` (`Điều 12 khoản 2 điểm a`) |
| 3 | `9912a814` | `77a3c651` | `prep-actual-claim-003` | `prep-actual-rule-003` | `ed497d38...:check-dossier-risk-management` -> **exact match** | `p2d-12` (`Điều 12 khoản 2 điểm d`) |
| 4 | `a1ab1a0a` | `7b8e4f90` | `prep-actual-claim-004` | `prep-actual-rule-004` | `18f9ef94...:check-ai-transparency-marking` -> `8b723a35...:check-notice-marking-labeling` | `p2a-16` (`Điều 16 khoản 1, khoản 2 điểm a`) |
| 5 | `fbe10d38` | `eed35f59` | `prep-actual-claim-005` | `prep-actual-rule-005` | `8e4d3a21...:check-usage-instructions-limits` -> `babca887...:check-usage-information` | `p2b-16` (`Điều 16 khoản 2 điểm b`) |
| 6 | `fb1fcac6` | `a34323b0` | `prep-actual-claim-006` | `prep-actual-rule-006` | `5170d192...:check-machine-readable-metadata-structure` -> `b61f8877...:check-mark-in-file-structure` | `p2a-17` (`Điều 17 khoản 2 điểm a`) |
| 7 | `b10fc556` | `48d62c38` | `prep-actual-claim-007` | `prep-actual-rule-007` | `a0f2b381...:check-marking-capability-lifecycle` -> `ec066633...:check-marking-persistence` | `c4-17` (`Điều 17 khoản 4`) |

- **Deterministic Normalization Contract**: Targets 001–003 preserve their persisted `ruleCode` verbatim; targets 004–007 apply the explicit `PRODUCTION_RULE_CODE_NORMALIZATION_MAP` documented in `preparation_adapter.py`. Any unexplained `ruleCode` drift fails closed with `PREPARATION_NORMALIZED_CONTENT_MISMATCH`.
- **Persisted Requirement Limitation Disclosure**: The production `PreparationRuleResult` export (`actual_preparation_raw_sanitized_export.json`) does not persist standalone `legalRequirements` rows. Accordingly, `rules[].legalRequirements[]` in `actual_preparation_output.json` are normalized derivations bound to each rule's UUID prefix and `targetObligation`, not byte-identical historical database rows.
