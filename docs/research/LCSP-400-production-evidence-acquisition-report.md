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

Seven complete production `PreparationRuleResult` records were extracted from the production database for Decree 142/2026/NĐ-CP Articles 12, 16, and 17:

1. `prep-art12-cl1`: Article 12, Clause 1 — Phân loại hệ thống trí tuệ nhân tạo (Rủi ro cao)
2. `prep-art12-cl4`: Article 12, Clause 4 — Cập nhật phân loại khi thay đổi tính năng
3. `prep-art12-cl6`: Article 12, Clause 6 — Đăng ký hệ thống rủi ro cao
4. `prep-art16-cl1`: Article 16, Clause 1 — Gán nhãn nhận diện nội dung AI
5. `prep-art16-cl2-pta`: Article 16, Clause 2, Điểm a — Trách nhiệm nhà cung cấp giải pháp tạo nội dung
6. `prep-art16-cl2-ptb`: Article 16, Clause 2, Điểm b — Trách nhiệm triển khai kỹ thuật đánh dấu
7. `prep-art17-cl4`: Article 17, Clause 4 — Lưu trữ hồ sơ kỹ thuật và nhật ký vận hành

---

## 4. Package Construction and Verification

The extracted production evidence was packaged into `deepagents/evals/legal_reasoning/actual-preparation/` adhering strictly to the LCSP-402 and P15 contract:

- `actual_preparation_output.json`: Full semantic graph, claims, rules, and legal requirements constructed directly from production records.
- `actual_source_graph.json`: Verified DAG hierarchy representing Decree 142/2026/NĐ-CP Articles 12, 16, and 17 down to leaf clause and point nodes.
- `actual_preparation_manifest.json`: Model-facing manifest conforming to `LCSP_MODEL_FACING_MANIFEST_V1`, binding model identity, route, prompt/skill fingerprints, and source pins.
- `actual_preparation_gold.json`: Unapproved gold contract (`rev-actual-prep-2026-11-29`) pending independent qualified legal review.
- `actual_preparation_annotations.jsonl`: Schema-valid candidate annotations with explicit candidate status.
- `actual_preparation_judgments.json`: Exact output-bound human judgments with target bindings.

### Gate Verification Result

Integration via `integrate_preparation_artifacts`:
- `blockingReasons`: `[]` (0 blocking reasons)
- `stage`: `RULE_SET_PREPARATION`
- `evaluationTarget`: `RULE_SET_PREPARATION_OUTPUT`
- `scoringStatus`: `NOT_SCORED` (retains honest unreviewed status)
- `reviewAuthenticityStatus`: `NOT_AUTHENTICATED_BY_TOOL`
- `verifiedSemanticMetrics`: `false`
