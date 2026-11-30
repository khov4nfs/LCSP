# LCSP Final Research Evaluation & Acceptance Report

- Frozen `develop` baseline `c1386ec3c32deea9388c334b54f879e7170f795b`
- Reviewed PR head `711bf38c930c1f7f9e3cf2c64681cc4645fb6a3b`. Runs on the corrected worktree identify the local input changes separately.
- PR #670 includes the project-owner-approved `nghi/claude-sonnet-4.6` alias. The owner's equivalence confirmation is the evidence for this configuration decision. Offline/scripted runs use their recorded test setup and provide no independent provider-validation evidence.
- [Research inventory and original study criteria](LCSP-final-research-inventory.json) · [Decision matrix and AC1–AC6](LCSP-final-research-decision-matrix.json) · [Trace and results index](LCSP-final-trace-and-results-index.json)

## 1. Executive summary

Final acceptance for LCSP-428 remains **NOT ESTABLISHED**. GitHub reports all 17 research PRs merged, and every corresponding merge SHA is an ancestor of frozen `develop`. The inventory also records three architectural context anchors. The original Jira statuses remain intact. Retained evaluation infrastructure and product code present in the repository do not establish production promotion.

The newly recorded local runs are **`AUTHOR_REPORTED_PENDING_ARTIFACT_VERIFICATION`**. They cover official PDF hashes, scripted controls, and focused API/Web checks. The author reports that native S01 and P12 smoke assertions passed on the baseline and candidate. P12 records zero matched successful pairs out of nine and no semantic score. The proposal and official-HITL overlays each contain zero case reviews. Independent legal review was **NOT PERFORMED**.

## 2. Tóm tắt điều hành

LCSP-428 **chưa đủ bằng chứng nghiệm thu cuối**. GitHub xác nhận cả 17 PR nghiên cứu đã merge và SHA của từng PR nằm trong lịch sử của bản `develop` đóng băng. Danh mục ghi thêm ba bối cảnh kiến trúc và giữ nguyên trạng thái Jira. Hạ tầng đánh giá được giữ lại và mã đã tích hợp chưa chứng minh việc triển khai hoặc promote lên production.

Các lượt chạy cục bộ mới có trạng thái **`AUTHOR_REPORTED_PENDING_ARTIFACT_VERIFICATION`**. Tác giả báo cáo kết quả đối chiếu hash PDF Công báo, kiểm tra scripted và các kiểm tra API/Web có chọn lọc. S01 và P12 đạt các assertion smoke trên cả baseline và candidate. P12 ghi nhận 0/9 cặp đạt điều kiện matched-success và chưa có điểm ngữ nghĩa. Cả overlay đề xuất và overlay HITL chính thức đều có 0 đánh giá. **Chưa thực hiện đánh giá pháp lý độc lập**. Đối chiếu sản phẩm và thiết kế với Figma/SRS/SDS cũng chưa được xác minh độc lập.

## 3. Evidence boundaries and dependencies

| Gate | Recorded evidence | Open requirement |
| --- | --- | --- |
| LCSP-425 official corpus | Nine pinned PDF SHA-256 checks passed. Historical ingestion receipt reports 369 pages, 2,678 chunks and zero gaps, with 251 duplicate-locator disambiguations. | Fresh qualified review of page content, locators, exceptions and effective dates. |
| P14/P15 | P14 36-case fixture (20 DEV, 16 HOLDOUT). P15 30-case proposal split (17 DEV, 13 HOLDOUT) and two empty overlays. | Qualified reviewed gold and authorized matched holdout runs. |
| P05 XTRAREG | Separate seeded gold file with 30 obligations (14 DEV, 16 HOLDOUT, 0 EXCLUDED). | Independent annotation and Preparation versus Direct Draft measurements. |
| LCSP-266 / LCSP-346 / LCSP-424 | Context anchors link scoped memory and native runtime evidence, bounded concurrency and the canonical legal-source constraint. | Verify production behavior in the intended environment for any promotion claim. |

## 4. Integrated verification and recorded comparisons

**Interim evidence access.** The trace index embeds the local run receipts and pins the raw archive by SHA-256. The original logs, JUnit outputs, traces and the two helper scripts are available only in the author's local archive. Author-side checks matched the archive and member digests to the index and the final tested-source hashes to the reviewed commit. Every newly recorded local result in this report and the decision matrix remains `AUTHOR_REPORTED_PENDING_ARTIFACT_VERIFICATION` until reviewers can retrieve the originals from an approved, access-controlled location and verify the digests. GitHub CI and checked-in artifacts have separate references.

Previous consolidation counts without original logs are labeled unverified in the index. New executions include their command, exit code, revision or worktree hashes, environment, and test outcomes. The GitHub snapshot records each visible job at the reviewed head and compares the prior PR run. Both static jobs logged the same LCSP-426 `TS2835` error. API E2E passed on PR #669 and failed on PR #670 before its P10 step could run. Its cause remains open. [Reviewed CI](https://github.com/khov4nfs/LCSP/actions/runs/46498080894) · [Prior PR CI](https://github.com/khov4nfs/LCSP/actions/runs/46493003162)

Local P10 PostgreSQL/HTTP passed on a disposable database. It extracted the pinned PDF and verified historical chunks/original, wrong-owner denial and citation tamper rejection for the exercised case. Playwright reached the HITL question but failed when the expected citation text was absent at line 857. Findings links, browser source navigation and mobile assertions were not reached. P10 imports scripted Preparation output, while S01 starts from a pinned rule set. The single native Preparation-to-browser acceptance trace remains open. See the stage and receipt references in the trace index.

The matched offline branch comparison covers P12 and the four native S01 stages on the same fixtures and toolchain. It records both negative results and scope limits. Cross-study scores are reported by execution mode. Physical attempts and provider spend refer only to the individual recorded runs that report those fields.

The completed Group 1 rerun collected and passed 128 items before the final wording clarification. Group 2 passed 76 items and Groups 3–4 passed 120 with one PostgreSQL durability skip. A subsequent 25-item suite passed against the final wording and corrected fixture, including native S01, paired P12, registered instructions and the serial Researcher test.

### Recorded study metrics

#### A. Legal Rule Preparation (`LCSP-402`, `LCSP-410`, `LCSP-411`)
- **LCSP-402 (P05 XTRAREG, `OFFLINE_FIXTURE`):** `xtrareg_vn_cong_bao_v1_gold.json` has 30 atomic obligations (14 `DEV`, 16 `HOLDOUT`, 0 `EXCLUDED`), `SEEDED_UNREVIEWED` (`reviewers: []`). `validate_xtrareg_source_admission`: 0 errors; `semanticGroundingRate: null`; `LIVE` Preparation vs Direct Draft: `NOT_EXECUTED`.
- **LCSP-410 (P04 Action/State Relations, `SCRIPTED`):** 6 unreviewed VN review candidates (`p04_vn_relation_review_candidates.json`). Structural mutation and reference-closure tests are indexed; no measured before/after `LIVE` fidelity or P05 non-regression.
- **LCSP-411 (P06 Traceability, `OFFLINE_DIAGNOSTIC` — `legal-traceability-v1/report.json`):** 36 VN pairs (`DEV=18`, `HOLDOUT=18`; 6 `LINKED`, 8 `NOT_LINKED`, 4 `AMBIGUOUS` per split; `SEEDED_UNREVIEWED`). `PHYSICAL_LIVE` is disabled in code.
  - `SIMPLE_LEXICAL_MATCHER`: DEV Macro-F1 `0.3152` (Acc `0.4444`); HOLDOUT Macro-F1 `0.1667` (Acc `0.3333`).
  - `PROMPT_BASELINE_V1`: DEV Macro-F1 `0.3806` (Acc `0.5000`); HOLDOUT Macro-F1 `0.1876` (Acc `0.2778`).
  - `PROMPT_TRACEABILITY_V2`: DEV Macro-F1 `0.4583` (Acc `0.6111`, Tech Leakage `0`); HOLDOUT Macro-F1 `0.3791` (Acc `0.5000`, Tech Leakage `0`, Confirmed Hard Neg `3`).
  - **Negative Result:** **`AMBIGUOUS` F1 = `0.0`** across all 3 strategies on both splits (`PROMPT_TRACEABILITY_V2` falsely linked all 4 `HOLDOUT` `AMBIGUOUS` pairs). `ac3Passed = false`.

#### B. Legal Reasoning & Evidence (`LCSP-405`, `LCSP-408`, `LCSP-414`)
- **LCSP-405 (P01 Grounded Applicability & HITL, `SCRIPTED` + `UNIT_SPEC`):** API `decision-validator.spec.ts` (`43/43` passed) enforces `ALL`/`ANY`/`materialConditionIndices` and exception refutation. The completed question-policy receipt covers scripted HITL, UNKNOWN and registered instruction checks. Holdout precision/recall/F1, HITL necessity, and unnecessary-question rates are **`NOT_ESTABLISHED`** (blocked on empty P15 review overlay & no `LIVE` run).
- **LCSP-408 (P16 LegalBench-RAG, `OFFLINE_FIXTURE` — `legal-retrieval-v1/report.json`, `@5`):** 34 `SEEDED_UNREVIEWED` queries (`DEV=16`, `HOLDOUT=18`) over 257 articles / 2,308 clauses / 2,427 raw chunks:
  - `PRODUCT_SEARCH_PINNED_LEGAL_SOURCE` (offline keyword proxy): DEV Full-Span Recall@5 `0.0`, No-Result `0.375`; HOLDOUT Full-Span Recall@5 `0.0`, No-Result `0.2778`, Material Context `0/4`.
  - `BASELINE_ARTICLE_BM25`: DEV Full-Span Recall@5 `0.8333` (13,036 chars); HOLDOUT Full-Span Recall@5 `0.6389` (23,953 chars, Material Context `4/4`).
  - `CLAUSE_LEADIN_BM25_V2`: DEV Full-Span Recall@5 `0.5833` (1,319 chars — **regression vs article BM25**); HOLDOUT Full-Span Recall@5 `0.7222` (2,020 chars — **11.8x smaller context**, Material Context `4/4`).
- **LCSP-414 (S01 Cross-Artifact Traceability, `SCRIPTED`):** All 25 collected items passed, including 19 parameterized link mutations. The native report observes four stages: consistent INITIAL, conflicting WAITING_FOR_HUMAN, conflicting RESUME_FINAL and missing-deployment WAITING_FOR_HUMAN. It records four covered observations, two linked/final findings, one resolved HITL and two expected unresolved stages. Verified returned legal bytes and semantic acceptance remain unestablished.

#### C. Repository Investigation & Baselines (`LCSP-401`, `LCSP-406`, `LCSP-407`, `LCSP-409`, `LCSP-412`)
- **LCSP-401 (P17 RAG B1, `SCRIPTED` — `pilot-b1-vn-v1/report.json`):** Semantic Reliability Overall `6/39` (`pass^1 = pass^3 = 0.153846`, 0 authority violations; DEV `3/18`, HOLDOUT `3/21`); Technical Controls `9/57`; mean latency `2.371 ms` (HOLDOUT); `0` physical attempts, `0` expert reviews.
- **LCSP-406 (P03 Delegated Reconciliation, `SCRIPTED` + `UNIT_SPEC`):** Enforces runtime-traced `record_search_coverage` and Root independent re-read/citation. The focused standalone receipt covers five scripted cases. A paired delegation/no-delegation report and physical recall, false-positive and cost metrics remain unestablished.
- **LCSP-407 (P12 Agentless B2 vs B1 vs B4, `SCRIPTED`):** `comparative_benchmark.py` and `rag_baseline.py` hard-block `LIVE` (`PermissionError`: `P12_LIVE_COMPARABILITY_NOT_ESTABLISHED`, `B2_LIVE_GOVERNANCE_NOT_IMPLEMENTED`) and enforce `>= 3` trials. The native `run_benchmark` executes B4 against the shared outcome contract. The recorded three-case scripted smoke produced nine paired rows and three same-thread B5 HITL pairs. Zero pairs satisfied the matched-success criterion. Semantic comparison and resource parity remain unverified.
- **LCSP-409 (P13 Cross-File Retrieval, `NATIVE_GRAPH_LOCAL` — `repository-retrieval-v2/report.json`, `0` LLM calls):**
  - `symbolConditioned` (20 cases, `k=5`): Arm A (Scanner) P `16.0%` / Span R `38.8%` / F1 `0.212` / Complete `4/20`; Arm B (Graph 0.11.0) P `35.0%` / Span R `91.1%` / F1 `0.476` / Complete `16/20`; Arm C (Hybrid) P `35.0%` / Span R `93.3%` / F1 `0.478` / Complete `16/20` (`19/20` at `k=10`).
  - `queryOnly` (12 cases, `k=5`): Arm A P `23.3%` / Span R `48.1%` / F1 `0.298`; Arm B P `28.3%` / Span R `54.6%` / F1 `0.354` (Counterevidence `3/11`); Arm C P `30.0%` / Span R `58.8%` / F1 `0.378` (Counterevidence `3/11`).
  - **Resource Cost & Negative Result:** Daemon start `7.31 s` + index `3.20 s` (`51.2 MiB` median RSS) + warm query `4.34 s` vs `2.4 ms` scanner prep; The 91.1% versus 54.6% results come from different cohorts. Graph and hybrid outperform the scanner on the same 12 query-only cases. The missed `app.py:3` import at `k=10`, counterevidence coverage, resource costs and unmeasured downstream outcomes support keeping the production scanner.
- **LCSP-412 (P02 Deterministic Policy Baseline, `OFFLINE_FIXTURE` + `SCRIPTED`):** Deterministic baseline matches `32/32` fixture labels (`16` DEV, `16` HOLDOUT — skewed with `12/16` `NOT_APPLICABLE`, `SEEDED_UNREVIEWED`). Root `SCRIPTED` smoke: `32/32` executed, `0` errors, `32/32` citation anchors match, `6/32` verdict match, `NOT_SCORED`.

#### D. Runtime & User-Facing Reliability (`LCSP-403`, `LCSP-404`, `LCSP-413`)
- **LCSP-403 (P18 Adaptive Investigation, `SCRIPTED` — `p18-adaptive-ablation-v1/ablation_report.json`):** 7 cases (`DEV=3`, `HOLDOUT=3`, `FAULT=1`; 9 stage outcomes/arm; `sharedRepositorySplits=True`; `$0.0` spend; `LIVE_ABLATION_NOT_RUN`):
  - `FIXED_BASELINE` vs `ADAPTIVE_REACT`: `pass^1` overall `0.0` (`0/8`) -> `1.0` (`8/8`); fault recovery `0.0` -> `1.0`; false-compliance overall `0.8333` -> `0.0`; evidence recall `0.0` -> `1.0`; redundant tool calls `6` -> `0`; search-hint leakage `8` -> `0`; error/zero-hit pivot rate `0.0` -> `1.0`.
  - **Trade-offs / Negative Results:** `todoTraceability` is `0.75` (not `1.0`, due to `WAITING_FOR_HUMAN` unverified bindings); scripted invocations increased (`115` vs `66`) and mean latency increased (`299.52 ms` vs `219.35 ms`).
- **LCSP-404 (P19 Context Retention, `SCRIPTED` — `p19-context-retention-r3/ablation_report.json`):** Independent repo holdout (`repo-12-p19-holdout-audit`), `$0.0` spend, `LIVE_ABLATION_NOT_RUN`:
  - `PRE_P19_BASELINE` vs `POST_P19_PRESERVED`: `START` & `MIDDLE` evicted-summary exact retention `0.0` -> `1.0` across all 6 metrics; `END` summary-only exact binding `0.0` -> `0.6667` (effective window `0.3333` -> `1.0`, **summary-only evidence location+SHA256 `0.0` -> `0.0`**); checkpoint isolation across the PRE/POST arms (five scenarios) `0.4` to `1.0`; separately, matched-prompt evicted retention `0.0` to `1.0` with isolation `1.0` in both matched arms; still-valid HITL re-asks `1` -> `0`; bounded 3-cycle overflow state `2,346 B` (32 entries) vs `10,670 B` unbounded; cross-PID `DiskSqliteSaver` subprocess restart passes.
  - **Trade-offs:** Matched-length ledger adds `+818.5` est. tokens (`891.5` vs `73.0`); `PostgresSaver` durability test skipped without `DATABASE_URL`.
- **LCSP-413 (P10 Cited Passages & HITL UI):** Full-stack implementation across `contracts`, `i18n`, `apps/api`, and `apps/web`. Focused API Jest (12 passed) and Web component tests (6 passed) have local receipts. The trace index records the PostgreSQL/HTTP and Playwright runs separately, including their exact scope and outcome.

## 5. Review and remediation

- **Concurrency.** The original assertion failed on both frozen `develop` and the reviewed head. The callback observed finalization tools but no delegated task starts. The original fixture emitted two `task` calls in one model turn, which the existing `ONE_DELEGATED_TASK_PER_TURN` guard rejects before dispatch. The corrected fixture requires two allowed task turns, two start/finish pairs and maximum concurrency one. Scripted verification covers the original rejection guard and the corrected serial flow.
- **Active instructions.** `assessment_root/agent.py` loads `assessment-root.system` from the registered runtime bundle. The Vietnamese source and registered English runtime text now specify the authorized UNKNOWN review path, no accepted fact for UNKNOWN feedback, existing-request unresolvability, and explicit shared-request reuse. The trace index records the clause checks and reviewer scope. The loader uses `NOT_REQUIRED`. The 63 legacy inventory entries marked `PENDING_INDEPENDENT_REVIEW` describe research governance.
- **Product and design.** Previous metric-text searches do not establish Figma, SRS or SDS feature alignment. Independent design alignment was **NOT PERFORMED**. The trace index identifies the exact product fixture and navigation boundaries.
- **Physical evaluation.** P15 requires qualified reviewed gold and explicit provider/budget authorization. P12 additionally requires implemented LIVE governance and comparability. Neither legal improvement nor production promotion is established.

## 6. LCSP-428 acceptance

| Criterion | Disposition | Evidence or closure |
| --- | --- | --- |
| AC1 | Partial | All 17 merge/ancestry records and per-study criteria mapped. Independent review is outstanding. |
| AC2 | Partial | Official PDF hashes and shared fixture pins established. Qualified source review and semantic gold outstanding. |
| AC3 | Partial | Common P12/S01 scripted revision comparison and focused receipts available. Close with attributable full CI and one official-source Preparation-to-product-navigation run. |
| AC4 | Blocked | Reviewed gold and explicitly authorized physical comparison unavailable. P12 LIVE governance remains a dependency. |
| AC5 | Partial | Decisions and follow-up owners recorded. PM and independent review still required. |
| AC6 | Partial | Native Root/Researcher authority and scripted controls preserved. End-to-end source integrity and tenant isolation acceptance require a pinned integrated receipt. |

The corrected consolidation can be reviewed as an interim evidence report. Keep LCSP-428 open until the final gates are satisfied.
