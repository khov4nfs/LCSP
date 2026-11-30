# LCSP Final Research Evaluation & Acceptance Report

- **Frozen `develop` Revision:** `c1386ec3c32deea9388c334b54f879e7170f795b` (`fix: LCSP-999 repository discovery (#669)`)
- **Evaluation Branch:** `feat/LCSP-428-consolidate-validate-outcomes`
- **Local Workspace Note:** `deepagents/config/model_routes.yaml` has 1 uncommitted local alias edit (`claude-sonnet-4-6` -> `nghi/claude-sonnet-4.6`); not exercised by offline/scripted verification.
- **Evaluation Date:** `2026-12-01`
- **Supporting Machine-Readable Artifacts:**
  - Inventory: `docs/research/LCSP-final-research-inventory.json`
  - Decision Matrix: `docs/research/LCSP-final-research-decision-matrix.json`
  - Trace & Results Index: `docs/research/LCSP-final-trace-and-results-index.json`

---

## 1. Executive Summary (English)

All **17 LCSP research issues** (`LCSP-399` through `LCSP-414`, plus `LCSP-425`) and their **3 architectural context anchors** (`LCSP-266` via `LCSP-265`/`LCSP-360`, `LCSP-346`, and `LCSP-424`) are merged into `develop` (`c1386ec3c32deea9388c334b54f879e7170f795b`). Independent consolidation and verification confirm a sharp distinction between **engineering/infrastructure readiness** and **empirical legal-semantic validation**:

1. **What Is Technically Verified & Retained:**
   - **Shared Evaluation & Official Corpus (`LCSP-399`, `LCSP-400`, `LCSP-425`):** Reproducible P14 runner/manifests, 7-dimension P15 Vietnamese rubric with frozen 30-case `DEV` (17) / `HOLDOUT` (13) splits, and cryptographic admission of 9 official Vietnamese Công báo PDFs (`lcsp-402-vn-cong-bao-v1`: 369 pages, 2,678 chunks, 0 gaps, `9/9` `SHA256SUMS` verified). All 128 Group 1 Python tests passed on `develop`.
   - **Deterministic & Baseline Harnesses (`LCSP-401`, `LCSP-402`, `LCSP-412`):** XTRAREG VN schema/source gates (`12/12`), B1 RAG harness (`5/5`), and P02 deterministic policy baseline (`32/32` replay) are verified offline.
   - **Full-Stack Citation & HITL UI (`LCSP-413`):** Contracts, i18n, API BOLA/provenance enforcement, and Web UI components passed all local unit tests (`12/12` API Jest, `6/6` Web P10 tests; PostgreSQL integration and Playwright E2E are wired in CI).
   - **Condition-Logic Validator (`LCSP-405` API side):** `decision-validator.spec.ts` passed `43/43` tests for `ALL`/`ANY`/`materialConditionIndices` and exception handling.
2. **What Is NOT Established / Blocked:**
   - **Zero Independent Expert Legal Reviews:** `deepagents/evals/legal_reasoning/proposals.v2/review-overlay.vn-ai.v1.json` has **`caseReviews: []` (0)**, and `manual_reviews_p15.json`, `xtrareg_vn_cong_bao_v1_gold.json`, `legal_retrieval_vn_v1.json`, `legal_traceability_vn_v1.json`, and `policy-baseline` labels are all `SEEDED_UNREVIEWED`.
   - **Zero Authorized `LIVE` LLM Runs (`$0.0` spend):** No paid `LIVE` baseline-vs-candidate holdout runs have been executed (`P18_LIVE_EXECUTION_ENABLED=False`, `P19_LIVE_EXECUTION_ENABLED=False`, `P12` raises `PermissionError`, `P06` `PHYSICAL_LIVE` is disabled).
   - **Therefore:** No research method can yet claim empirically validated `LIVE` legal accuracy/F1 improvement. Technical acceptance and legal-semantic acceptance are strictly separated.
3. **Independent Technical Findings Requiring Remediation Before Promotion:**
   - **Runtime Prompt Bundle Drift (`LCSP-403`, `LCSP-404`, `LCSP-405`, `LCSP-406`, `LCSP-414`):** `deepagents/assessment_root/instructions.md` (46,345 bytes) diverged from `deepagents/instructions/candidates/r1/assessment-root.system.txt` (42,401 bytes), yet `deepagents/assessment_root/agent.py:336` loads `assessment-root.system` from `production_runtime_bundle()`. Additionally, all `63/63` entries in `deepagents/instructions/inventory.json` remain `PENDING_INDEPENDENT_REVIEW`.
   - **Concurrency Test Regression on `develop` (`LCSP-346` / `LCSP-406`):** `tests/test_assessment_concurrency.py::test_native_researcher_batch_runs_serially_without_accepting_candidates` **failed** (`assert 0 == 1`) in our integrated run (`181 passed, 1 failed`).
   - **TypeScript Build Failure on `develop`:** `tsc -b` OOMs at Node's default 2GB heap and, with 4GB heap (`--max-old-space-size=4096`), fails with 1 pre-existing error in `tests/e2e/lcsp-426/capture.spec.ts:3:26` (`TS2835`).
   - **Negative / Mixed Research Results:** `P13` (`LCSP-409`) graph retrieval dropped from `91.1%` (symbol-conditioned) to `54.6%` (query-only) recall@5 and was **not promoted** to replace the production scanner; `P06` (`LCSP-411`) scored `0.0` F1 on `AMBIGUOUS` pairs across all strategies; `P16` (`LCSP-408`) `CLAUSE_LEADIN_BM25_V2` improved `HOLDOUT` (`0.7222` vs `0.6389`) but regressed on `DEV` (`0.5833` vs `0.8333`); `P19` (`LCSP-404`) adds `+818.5` est. tokens ledger overhead in matched probes.

---

## 2. Tóm tắt điều hành (Vietnamese)

Tất cả **17 đầu việc nghiên cứu LCSP** (`LCSP-399` đến `LCSP-414` và `LCSP-425`) cùng **3 bối cảnh kiến trúc liên quan** (`LCSP-266` qua `LCSP-265`/`LCSP-360`, `LCSP-346`, `LCSP-424`) đã được hợp nhất vào `develop` (`c1386ec3c32deea9388c334b54f879e7170f795b`). Đánh giá độc lập cho thấy cần tách bạch rõ **mức độ sẵn sàng hạ tầng kỹ thuật** với **xác thực ngữ nghĩa pháp lý thực nghiệm**:

1. **Những hạng mục đã được xác minh kỹ thuật và đề xuất giữ lại (`RETAIN`):**
   - **Hạ tầng đánh giá & Corpus luật Việt Nam chính thức (`LCSP-399`, `LCSP-400`, `LCSP-425`):** Bộ chạy P14 tái lập được, rubric P15 7 chiều với tập `DEV` (17) / `HOLDOUT` (13) đóng băng, và 9 văn bản PDF Công báo Việt Nam chính thức (`lcsp-402-vn-cong-bao-v1`: 369 trang, 2.678 chunks, 0 khoảng trống, `9/9` tệp khớp `SHA256SUMS`). Toàn bộ `128/128` test Nhóm 1 đạt trên `develop`.
   - **Các baseline tất định & kiểm tra cấu trúc (`LCSP-401`, `LCSP-402`, `LCSP-412`):** Bộ chấm XTRAREG VN (`12/12`), khung RAG B1 (`5/5`), và baseline chính sách tất định P02 (`32/32` replay) hoạt động ổn định.
   - **Giao diện & API trích dẫn pháp lý + HITL (`LCSP-413`):** Đầy đủ từ `contracts`, `i18n`, kiểm tra BOLA/provenance ở API (`12/12` Jest) đến UI Web (`6/6` tests; PostgreSQL integration & Playwright E2E đã gắn trong CI).
   - **Bộ kiểm tra logic điều kiện (`LCSP-405` phía API):** `decision-validator.spec.ts` đạt `43/43` tests cho `ALL`/`ANY`/`materialConditionIndices` và ngoại lệ.
2. **Những hạng mục CHƯA ĐƯỢC XÁC LẬP (`NOT ESTABLISHED` / `BLOCKED`):**
   - **Chưa có đánh giá chuyên gia pháp lý độc lập:** `review-overlay.vn-ai.v1.json` hiện có **`caseReviews: []` (0)**; các bộ nhãn của P15, P05, P06, P16, P02 đều đang ở trạng thái `SEEDED_UNREVIEWED`.
   - **Chưa chạy thực nghiệm `LIVE` với mô hình trả phí (`$0.0`):** Tất cả các thử nghiệm có kiểm soát hiện tại đều ở chế độ `OFFLINE_FIXTURE`, `SCRIPTED`, `OFFLINE_DIAGNOSTIC` hoặc `NATIVE_GRAPH_LOCAL` (`0` lời gọi LLM). Do đó **chưa có cơ sở thực nghiệm để kết luận mức tăng độ chính xác/F1 pháp lý trên mô hình `LIVE`**.
3. **Các vấn đề kỹ thuật độc lập phát hiện trên `develop` cần xử lý trước khi promote:**
   - **Lệch phiên bản prompt runtime (`LCSP-403`, `404`, `405`, `406`, `414`):** `deepagents/assessment_root/instructions.md` (46.345 bytes) đã cập nhật nhưng `deepagents/instructions/candidates/r1/assessment-root.system.txt` (42.401 bytes) chưa đồng bộ, trong khi `agent.py:336` nạp từ `production_runtime_bundle()`. Toàn bộ `63/63` mục trong `inventory.json` vẫn ở trạng thái `PENDING_INDEPENDENT_REVIEW`.
   - **Lỗi hồi quy concurrency trên `develop`:** `tests/test_assessment_concurrency.py::test_native_researcher_batch_runs_serially_without_accepting_candidates` **thất bại** (`assert 0 == 1`, tổng `181 passed, 1 failed`).
   - **Lỗi `tsc -b` sẵn có trên `develop`:** Thiếu bộ nhớ ở mức mặc định 2GB và lỗi `TS2835` tại `tests/e2e/lcsp-426/capture.spec.ts:3:26` khi chạy với 4GB heap.
   - **Kết quả âm / đánh đổi cần lưu ý:** `P13` (`LCSP-409`) giảm recall@5 từ `91,1%` xuống `54,6%` khi bỏ gợi ý symbol và **không được đề xuất thay thế** scanner sản xuất; `P06` (`LCSP-411`) đạt `0,0` F1 ở lớp `AMBIGUOUS`; `P16` (`LCSP-408`) cải thiện `HOLDOUT` (`0,7222` vs `0,6389`) nhưng giảm ở `DEV` (`0,5833` vs `0,8333`); `P19` (`LCSP-404`) tăng `+818,5` token ước tính cho ledger bảo toàn ngữ cảnh.

---

## 3. Research Inventory & Dependency Gate Reconciliation

### 3.1 Dependency Gates (P14, P15, LCSP-425, LCSP-424)

| Gate | Pin / Artifact | Verified State on `develop` | Gate Outcome |
| --- | --- | --- | --- |
| **LCSP-425 Official VN Corpus** | `deepagents/evals/corpora/lcsp-402-vn-cong-bao-v1/` (`manifestSha256`: `a9822749...`, `corpusDigestSha256`: `26f099b9...`) | `sha256sum -c SHA256SUMS`: **9/9 PDFs OK** (369 pages, 2,678 chunks, 0 extraction gaps; 251 chunks have `dup` disambiguation suffixes). `source_admission.py` rejects GDPR/EU AI Act/CRA/EUR-Lex/`vn-pdpl-2025`/`DEVELOPMENT_ONLY`. | **PASS (Source Authority)** |
| **LCSP-399 P14 Harness** | `deepagents/evals/benchmark_runner.py`, `scorer.py`, `cases.json` (36 cases: 20 DEV, 16 HOLDOUT), `manual_reviews_p15.json` (15 records) | `OFFLINE_FIXTURE` & `SCRIPTED` verified. `manual_reviews_p15.json` has `review_status: "SEEDED_UNREVIEWED"`, `reviewer: "UNREVIEWED_SEEDED_FIXTURE"`. | **PASS (Infra) / BLOCKED (Gold)** |
| **LCSP-400 P15 Rubric & Splits** | `rubric.vn-ai.v1.json` (7 dims), `evaluation-splits.vn-ai.v2.json` (`splitDigest`: `a31a4eb7...`, 30 candidate cases: 17 DEV, 13 HOLDOUT, 6 groups, 11 rules, 7 counterfactual pairs), `review-overlay.vn-ai.v1.json` | Scorer & split isolation verified (`128/128` tests passed). **`caseReviews: []` (0 expert reviews)**. `actual-preparation` (7 prod Decree 142/2026 records) has `derivedRequirementClassification: UNVERIFIED_DERIVED_DATA`. | **PASS (Infra) / BLOCKED (0 Expert Reviews)** |
| **LCSP-424 Unified Scope** | `e8ac4150d` (#630), `LegalSourceAuthorityService` | Removed `DEVELOPMENT_ONLY` / `FULL_SOURCE` modes; enforced `UNIFIED_SYSTEM_RELEVANT` across preparation & evals. | **PASS (Active Constraint)** |

### 3.2 Superseded / Historical Artifacts (Excluded from Acceptance)

Per `LCSP-425` and `LCSP-404` governance, the following historical artifacts are preserved for audit lineage only and **excluded** from semantic acceptance:
- `deepagents/evals/reports/pilot-v1/` (`ARCHIVED_STATUS.md`: `SUPERSEDED_NON_ACCEPTANCE`, synthetic `vn-pdpl-2025`) — replaced by `pilot-vn-v1/`.
- `deepagents/evals/reports/pilot-b1-v1/` (`ARCHIVED_STATUS.md`: `SUPERSEDED_NON_ACCEPTANCE`) — replaced by `pilot-b1-vn-v1/`.
- `deepagents/evals/reports/xtrareg-gdpr-v1/report.md` (`SUPERSEDED_NON_ACCEPTANCE`, GDPR diagnostic) — replaced by `xtrareg-vn-v1/report.md`.
- `deepagents/evals/reports/p19-context-retention-v1/` (`SUPERSEDED_R1_CONFOUNDED`) and `p19-context-retention-r2/` (`PRE_R3_SUPERSEDED`) — replaced by `p19-context-retention-r3/`.

### 3.3 Related Context Issues (`LCSP-266`, `LCSP-346`, `LCSP-424`)

- **`LCSP-266` (Memory / Hallucination Research):** `0` literal `LCSP-266` commits exist in git history. The governed 3-scope memory architecture (Scope A `thread_id`-scoped episodic checkpointer, Scope B DB domain state, Scope C untrusted learning heuristics; Section 37.9 banning cross-assessment episodic search) and anti-hallucination prompt/test invariants are implemented via `LCSP-265` (`2dde1c469`) and `LCSP-360` (`8f0b2519c`).
- **`LCSP-346` (Runtime Concurrency, PR `#440`, `fc9e50db9`):** Enforces bounded worker concurrency and `max_concurrency=1` for the native `task` researcher subagent. **Regression observed on `develop`:** `test_native_researcher_batch_runs_serially_without_accepting_candidates` failed (`assert 0 == 1`).
- **`LCSP-424` (Canonical Development Scope, PR `#630`, `e8ac4150d`):** Unified authoring and evaluation under `UNIFIED_SYSTEM_RELEVANT` scope and `LegalSourceAuthorityService`.

---

## 4. Integrated Verification & Controlled Evaluation Results on `develop`

### 4.1 Integrated Regression & Static Gates (Executed `2026-12-01`)

| Check / Suite | Scope | Result | Observed Details |
| --- | --- | --- | --- |
| `pnpm run check:imports && check:contracts && check:legal-v1-retired` | Repo-wide | **PASS** | 3,228 files checked; 0 retired v1 references |
| `pnpm run check:business-logic-docs && test:business-logic-docs` | Repo-wide | **PASS** | 4,674 functions in 1,096 files (2,818 conformant, 1,856 legacy, 0 missing/invalid); 5/5 tests |
| `pnpm exec tsc -b` (default heap / 4GB heap) | Repo-wide | **FAIL** | Default 2GB heap OOMs at 1,885 MB; 4GB heap fails with 1 pre-existing error: `tests/e2e/lcsp-426/capture.spec.ts:3:26` (`TS2835`) |
| `deepagents` Group 1 pytest (8 files) | P14, P15, VN admission, LCSP-424 | **PASS** | **128 passed, 0 failed** (420.43s) |
| `deepagents` Group 2 pytest (6 files) | P05, P04, P06, P01, P16, S01 | **PASS** | **75 passed, 0 failed** (29.39s) |
| `deepagents` Group 3 & 4 pytest (6 files) | P17, P12, P13, P02, P18, P19 | **PASS (1 skip)** | **120 passed, 1 skipped** (`PostgresSaver` test requires `DATABASE_URL`), **0 failed** (100.81s) |
| `deepagents` Root & Concurrency pytest (2 files) | `assessment_root`, `LCSP-346` | **FAIL (1)** | **181 passed, 1 failed** (`test_native_researcher_batch_runs_serially_without_accepting_candidates`: `assert 0 == 1`) |
| `apps/api` Jest (4 spec files) | `LCSP-405` validator + `LCSP-413` API | **PASS** | `decision-validator.spec.ts` **43/43**; `LCSP-413` 3 specs **12/12** (55 total) |
| `apps/web` `legal-citation-coreqqa-p10.test.tsx` | `LCSP-413` Web UI | **PASS** | **6 passed, 0 failed** (1.15s) |

*Note: Local PostgreSQL integration (`pinned-legal-citation.postgres.integration.spec.ts`) and Playwright E2E (`tests/e2e/assessment/legal-citation-coreqqa-p10.spec.ts`) were not executed locally in this run; both are wired in `.github/workflows/test.yml`.*

### 4.2 Per-Research Metrics by Execution Mode (Strict Provenance Separation)

> **Invariant:** `OFFLINE_FIXTURE`, `SCRIPTED`, `OFFLINE_DIAGNOSTIC`, `NATIVE_GRAPH_LOCAL`, and `LIVE` results are never combined into a single accuracy score. All `LIVE` semantic metrics are **`NOT_ESTABLISHED`** (`$0.0` provider spend).

#### A. Legal Rule Preparation (`LCSP-402`, `LCSP-410`, `LCSP-411`)
- **LCSP-402 (P05 XTRAREG, `OFFLINE_FIXTURE`):** `xtrareg_vn_cong_bao_v1_gold.json` has 30 atomic obligations (14 `DEV`, 16 `HOLDOUT`, 3 `EXCLUDED`), `SEEDED_UNREVIEWED` (`reviewers: []`). `validate_xtrareg_source_admission`: 0 errors; `semanticGroundingRate: null`; `LIVE` Preparation vs Direct Draft: `NOT_EXECUTED`.
- **LCSP-410 (P04 Action/State Relations, `SCRIPTED`):** 6 unreviewed VN review candidates (`p04_vn_relation_review_candidates.json`). Structural mutation & reference-closure unit tests pass; no measured before/after `LIVE` fidelity or P05 non-regression.
- **LCSP-411 (P06 Traceability, `OFFLINE_DIAGNOSTIC` — `legal-traceability-v1/report.json`):** 36 VN pairs (`DEV=18`, `HOLDOUT=18`; 6 `LINKED`, 8 `NOT_LINKED`, 4 `AMBIGUOUS` per split; `SEEDED_UNREVIEWED`). `PHYSICAL_LIVE` is disabled in code.
  - `SIMPLE_LEXICAL_MATCHER`: DEV Macro-F1 `0.3152` (Acc `0.4444`); HOLDOUT Macro-F1 `0.1667` (Acc `0.3333`).
  - `PROMPT_BASELINE_V1`: DEV Macro-F1 `0.3806` (Acc `0.5000`); HOLDOUT Macro-F1 `0.1876` (Acc `0.2778`).
  - `PROMPT_TRACEABILITY_V2`: DEV Macro-F1 `0.4583` (Acc `0.6111`, Tech Leakage `0`); HOLDOUT Macro-F1 `0.3791` (Acc `0.5000`, Tech Leakage `0`, Confirmed Hard Neg `3`).
  - **Negative Result:** **`AMBIGUOUS` F1 = `0.0`** across all 3 strategies on both splits (`PROMPT_TRACEABILITY_V2` falsely linked all 4 `HOLDOUT` `AMBIGUOUS` pairs). `ac3Passed = false`.

#### B. Legal Reasoning & Evidence (`LCSP-405`, `LCSP-408`, `LCSP-414`)
- **LCSP-405 (P01 Grounded Applicability & HITL, `SCRIPTED` + `UNIT_SPEC`):** API `decision-validator.spec.ts` (`43/43` passed) enforces `ALL`/`ANY`/`materialConditionIndices` and exception refutation. Scripted HITL tests (`5/5`) pass. Holdout precision/recall/F1, HITL necessity, and unnecessary-question rates are **`NOT_ESTABLISHED`** (blocked on empty P15 review overlay & no `LIVE` run).
- **LCSP-408 (P16 LegalBench-RAG, `OFFLINE_FIXTURE` — `legal-retrieval-v1/report.json`, `@5`):** 34 `SEEDED_UNREVIEWED` queries (`DEV=16`, `HOLDOUT=18`) over 257 articles / 2,308 clauses / 2,427 raw chunks:
  - `PRODUCT_SEARCH_PINNED_LEGAL_SOURCE` (offline keyword proxy): DEV Full-Span Recall@5 `0.0`, No-Result `0.375`; HOLDOUT Full-Span Recall@5 `0.0`, No-Result `0.2778`, Material Context `0/4`.
  - `BASELINE_ARTICLE_BM25`: DEV Full-Span Recall@5 `0.8333` (13,036 chars); HOLDOUT Full-Span Recall@5 `0.6389` (23,953 chars, Material Context `4/4`).
  - `CLAUSE_LEADIN_BM25_V2`: DEV Full-Span Recall@5 `0.5833` (1,319 chars — **regression vs article BM25**); HOLDOUT Full-Span Recall@5 `0.7222` (2,020 chars — **11.8x smaller context**, Material Context `4/4`).
- **LCSP-414 (S01 Cross-Artifact Traceability, `SCRIPTED`):** 3 synthetic repo control variants (`consistent`, `conflicting`, `missing-deployment`) + 22 negative-control assertions pass (`7/7` tests), but no checked-in ablation report or `LIVE` trials exist.

#### C. Repository Investigation & Baselines (`LCSP-401`, `LCSP-406`, `LCSP-407`, `LCSP-409`, `LCSP-412`)
- **LCSP-401 (P17 RAG B1, `SCRIPTED` — `pilot-b1-vn-v1/report.json`):** Semantic Reliability Overall `6/39` (`pass^1 = pass^3 = 0.153846`, 0 authority violations; DEV `3/18`, HOLDOUT `3/21`); Technical Controls `9/57`; mean latency `2.371 ms` (HOLDOUT); `0` physical attempts, `0` expert reviews.
- **LCSP-406 (P03 Delegated Reconciliation, `SCRIPTED` + `UNIT_SPEC`):** Enforces runtime-traced `record_search_coverage` and Root independent re-read/citation. No checked-in ablation report; `LIVE` recall/FP/cost `NOT_ESTABLISHED`.
- **LCSP-407 (P12 Agentless B2 vs B1 vs B4, `SCRIPTED`):** `comparative_benchmark.py` and `rag_baseline.py` hard-block `LIVE` (`PermissionError`: `P12_LIVE_COMPARABILITY_NOT_ESTABLISHED`, `B2_LIVE_GOVERNANCE_NOT_IMPLEMENTED`) and enforce `>= 3` trials. No checked-in P12 report; `15/15` unit/governance tests pass.
- **LCSP-409 (P13 Cross-File Retrieval, `NATIVE_GRAPH_LOCAL` — `repository-retrieval-v2/report.json`, `0` LLM calls):**
  - `symbolConditioned` (20 cases, `k=5`): Arm A (Scanner) P `16.0%` / Span R `38.8%` / F1 `0.212` / Complete `4/20`; Arm B (Graph 0.11.0) P `35.0%` / Span R `91.1%` / F1 `0.476` / Complete `16/20`; Arm C (Hybrid) P `35.0%` / Span R `93.3%` / F1 `0.478` / Complete `16/20` (`19/20` at `k=10`).
  - `queryOnly` (12 cases, `k=5`): Arm A P `23.3%` / Span R `48.1%` / F1 `0.298`; Arm B P `28.3%` / Span R `54.6%` / F1 `0.354` (Counterevidence `3/11`); Arm C P `30.0%` / Span R `58.8%` / F1 `0.378` (Counterevidence `3/11`).
  - **Resource Cost & Negative Result:** Daemon start `7.31 s` + index `3.20 s` (`51.2 MiB` median RSS) + warm query `4.34 s` vs `2.4 ms` scanner prep; query-only recall dropped sharply and `app.py:3` import was missed at `k=10`. Production scanner is retained (`DO_NOT_PROMOTE` graph replacement).
- **LCSP-412 (P02 Deterministic Policy Baseline, `OFFLINE_FIXTURE` + `SCRIPTED`):** Deterministic baseline matches `32/32` fixture labels (`16` DEV, `16` HOLDOUT — skewed with `12/16` `NOT_APPLICABLE`, `SEEDED_UNREVIEWED`). Root `SCRIPTED` smoke: `32/32` executed, `0` errors, `32/32` citation anchors match, `6/32` verdict match, `NOT_SCORED`.

#### D. Runtime & User-Facing Reliability (`LCSP-403`, `LCSP-404`, `LCSP-413`)
- **LCSP-403 (P18 Adaptive Investigation, `SCRIPTED` — `p18-adaptive-ablation-v1/ablation_report.json`):** 7 cases (`DEV=3`, `HOLDOUT=3`, `FAULT=1`; 9 stage outcomes/arm; `sharedRepositorySplits=True`; `$0.0` spend; `LIVE_ABLATION_NOT_RUN`):
  - `FIXED_BASELINE` vs `ADAPTIVE_REACT`: `pass^1` overall `0.0` (`0/8`) -> `1.0` (`8/8`); fault recovery `0.0` -> `1.0`; false-compliance overall `0.8333` -> `0.0`; evidence recall `0.0` -> `1.0`; redundant tool calls `6` -> `0`; search-hint leakage `8` -> `0`; error/zero-hit pivot rate `0.0` -> `1.0`.
  - **Trade-offs / Negative Results:** `todoTraceability` is `0.75` (not `1.0`, due to `WAITING_FOR_HUMAN` unverified bindings); scripted invocations increased (`115` vs `66`) and mean latency increased (`299.52 ms` vs `219.35 ms`).
- **LCSP-404 (P19 Context Retention, `SCRIPTED` — `p19-context-retention-r3/ablation_report.json`):** Independent repo holdout (`repo-12-p19-holdout-audit`), `$0.0` spend, `LIVE_ABLATION_NOT_RUN`:
  - `PRE_P19_BASELINE` vs `POST_P19_PRESERVED`: `START` & `MIDDLE` evicted-summary exact retention `0.0` -> `1.0` across all 6 metrics; `END` summary-only exact binding `0.0` -> `0.6667` (effective window `0.3333` -> `1.0`, **summary-only evidence location+SHA256 `0.0` -> `0.0`**); matched-prompt evicted retention `0.0` -> `1.0`; checkpoint isolation (5 scenarios) `0.4` -> `1.0`; still-valid HITL re-asks `1` -> `0`; bounded 3-cycle overflow state `2,346 B` (32 entries) vs `10,670 B` unbounded; cross-PID `DiskSqliteSaver` subprocess restart passes.
  - **Trade-offs:** Matched-length ledger adds `+818.5` est. tokens (`891.5` vs `73.0`); `PostgresSaver` durability test skipped without `DATABASE_URL`.
- **LCSP-413 (P10 Cited Passages & HITL UI):** Full-stack implementation across `contracts`, `i18n`, `apps/api`, and `apps/web`. Verified locally (`12/12` API Jest, `6/6` Web P10 tests); PostgreSQL integration (`1,346` lines) and Playwright E2E (`1,070` lines) are wired in `.github/workflows/test.yml`.

---

## 5. Independent Technical & Legal Review

### 5.1 Architecture, Security, & Documentation Compliance
- **AC6 Compliance:** Native Deep Agents Root remains semantic authority and Researcher remains read-only (`test_assessment_root_agent.py` passed). No new production graph, dispatcher, or scoring authority was introduced. Tenant isolation / BOLA (404 on wrong owner) and SHA-256 tamper rejection are verified in `LCSP-413` API specs and `S01`/`P19` tests.
- **SRS / SDS / Product Docs Alignment:** `rg` across `docs/product/`, `docs/specs/`, and `docs/architecture/` found no unsupported research metric claims leaked into product specifications or Figma-aligned UI docs.
- **Instruction Bundle Drift (Critical Technical Finding):** `deepagents/assessment_root/instructions.md` (46,345 bytes) and `deepagents/instructions/candidates/r1/assessment-root.system.txt` (42,401 bytes) are out of sync (`agent.py:336` loads `candidates/r1/assessment-root.system.txt`), and all `63/63` entries in `deepagents/instructions/inventory.json` remain `PENDING_INDEPENDENT_REVIEW`.

### 5.2 Per-Study Final Decision Matrix

| Issue | Code | Disposition | Technical Status | Legal Semantic Status | Evidence Level | Follow-Up Owner / Required Gate |
| --- | --- | --- | --- | --- | --- | --- |
| **LCSP-399** | P14 | **RETAIN** | Accepted (Eval Infra) | `NOT_ESTABLISHED` | `SCRIPTED` & Unit Verified | Keep as shared harness |
| **LCSP-400** | P15 | **RETAIN** | Accepted (Rubric/Scorer) | `BLOCKED` (0 reviews) | `SCRIPTED` & Unit Verified | Legal Reviewer: populate `review-overlay.vn-ai.v1.json` |
| **LCSP-425** | CORPUS | **RETAIN** | Accepted (Source Gate) | Verified Official Corpus | `9/9` SHA-256 Verified | Maintain as canonical VN source gate |
| **LCSP-402** | P05 | **RETAIN** | Accepted (Eval Infra) | `BLOCKED` (Unreviewed/No LIVE) | `OFFLINE_FIXTURE` & Unit | Legal Reviewer + Authorized `LIVE` run |
| **LCSP-410** | P04 | **REVISE** | Provisional Prompt/Scorer | `NOT_ESTABLISHED` | `SCRIPTED` Unit Mutation | Tech Lead + Legal Reviewer + `LIVE` paired run |
| **LCSP-411** | P06 | **REVISE** | Diagnostic Only | `BLOCKED` (`AMBIGUOUS` F1=0.0) | `OFFLINE_DIAGNOSTIC` | Prompt Owner: fix `AMBIGUOUS` + Legal Reviewer |
| **LCSP-405** | P01 | **REVISE** | Retain Validator / Sync Prompt | `NOT_ESTABLISHED` | `UNIT_SPEC` (43/43) + `SCRIPTED` | Tech Lead: sync prompt bundle + `LIVE` holdout |
| **LCSP-408** | P16 | **REVISE** | Diagnostic Benchmark | `BLOCKED` (Unreviewed Gold) | `OFFLINE_BM25_DIAGNOSTIC` | Retrieval Owner: resolve DEV regression + Legal Reviewer |
| **LCSP-414** | S01 | **REVISE** | Retain Contract Checks / Sync | `NOT_ESTABLISHED` | `SCRIPTED` Controls Only | Tech Lead: sync prompt bundle + run S01 report |
| **LCSP-401** | P17 | **RETAIN** | Accepted (B1 Harness) | `NOT_ESTABLISHED` | `SCRIPTED` VN Report | Eval Owner: run B1 in authorized `LIVE` P12 |
| **LCSP-406** | P03 | **REVISE** | Concurrency Regression & Drift | `NOT_ESTABLISHED` | `UNIT_SPEC` + `SCRIPTED` | Tech Lead: fix `test_native_researcher_batch...` & prompt drift |
| **LCSP-407** | P12 | **BLOCKED** | Harness Ready / `LIVE` Blocked | `NOT_ESTABLISHED` | `SCRIPTED` Unit Only | Tech Lead + PM budget for `LIVE` B2 governance & 3 repeats |
| **LCSP-409** | P13 | **DO NOT PROMOTE** | Keep Prod Scanner | N/A (Infra Retrieval) | `NATIVE_GRAPH_LOCAL` (0 LLM) | Retain benchmark; do not replace production scanner |
| **LCSP-412** | P02 | **RETAIN** | Accepted (CI Deterministic) | `NOT_ESTABLISHED` | `OFFLINE_DETERMINISTIC` + CI | Keep as CI baseline; expand non-`NOT_APPLICABLE` holdout |
| **LCSP-403** | P18 | **REVISE** | Behavioral Controls Verified | `BLOCKED` (Shared Repo/No LIVE) | `SCRIPTED` Ablation | Tech Lead: separate holdout repo + `LIVE` ablation |
| **LCSP-404** | P19 | **REVISE** | Mechanism Verified / Prompt Drift | `BLOCKED` (No LIVE/Unreviewed) | `SCRIPTED` + SQLite Subprocess | Tech Lead: sync prompt bundle + PG test + `LIVE` ablation |
| **LCSP-413** | P10 | **RETAIN** | Accepted (Full-Stack UI/API) | N/A (UI/API Plumbing) | API Jest (12/12) + Web (6/6) | Verify CI `test.yml` PG + Playwright E2E pass |

---

## 6. Overall Conclusion & Next Gates

1. **What Demonstrably Improved:** Infrastructure reproducibility (`P14`), Vietnamese official-corpus governance (`LCSP-425`, `LCSP-424`), condition-logic API validation (`P01` `43/43`), customer-facing citation/HITL UI (`P10`), and deterministic behavioral/memory controls (`P18` `0.0 -> 1.0` scripted `pass^1`, `P19` `0.0 -> 1.0` evicted-summary retention & `0.4 -> 1.0` checkpoint isolation) are solid engineering foundations.
2. **What Did Not / Remains Unproven:** Graph replacement for repository scanning (`P13`) regressed on query-only inputs and is **not promoted**; `P06` failed on `AMBIGUOUS` traceability (`0.0` F1); `P16` clause-leadin BM25 regressed on `DEV`; and **no `LIVE` LLM legal-reasoning improvement is established** because both independent expert review (`caseReviews: 0`) and authorized `LIVE` holdout runs remain unexecuted.
3. **Mandatory Gates Before Final Capstone / Production Promotion:**
   - **Gate 1 (Engineering):** Fix `tests/test_assessment_concurrency.py::test_native_researcher_batch_runs_serially_without_accepting_candidates`, fix `tests/e2e/lcsp-426/capture.spec.ts:3:26` (`TS2835`), and synchronize `deepagents/instructions/candidates/r1/assessment-root.system.txt` with `deepagents/assessment_root/instructions.md` (+ complete `inventory.json` review).
   - **Gate 2 (Legal):** Populate `deepagents/evals/legal_reasoning/proposals.v2/review-overlay.vn-ai.v1.json` and `xtrareg_vn_cong_bao_v1_gold.json` with independent qualified legal reviews.
   - **Gate 3 (Empirical `LIVE`):** Obtain explicit budget/provider authorization to run paired `LIVE` holdout comparisons (`P12` 3-repeat arms, `P05` Prep vs Direct, `P18`, `P19`) against the reviewed gold.
