# LCSP-404 (P19) Context Retention & Resume Preservation Report (R3 Authority, Recovery & Durable Evidence)

> **Historical Errata (P2-01)**: Earlier R1 artifacts in [`deepagents/evals/reports/p19-context-retention-v1/`](../../deepagents/evals/reports/p19-context-retention-v1/) are marked **`SUPERSEDED_R1_CONFOUNDED`** and R2 artifacts in [`deepagents/evals/reports/p19-context-retention-r2/`](../../deepagents/evals/reports/p19-context-retention-r2/) are marked **`PRE_R3_SUPERSEDED`**. Both historical directories are preserved untouched for audit traceability while R3 results live in [`deepagents/evals/reports/p19-context-retention-r3/`](../../deepagents/evals/reports/p19-context-retention-r3/).

- **Suite Version**: `LCSP_P19_CONTEXT_RETENTION_R3_V1` (with R4–R6 Authority, Canonical HITL Binding, and Bounded-State Hardening)
- **Implementation Revision**: `4d845fe851eda00febcd5328fb4b4a21a44a3eb1` (`feat/LCSP-404-preserve-legal-evidence-context`, synced with `origin/develop` `89646924e7a1989adb1238421b2476e3dde301fb`; R5 reviewed head `b2d627bb62778b6a0508b0444e61cfee8e6fbc6b`, R5 impl `293b427388ac70b9f98e01e12da2f5693a845c4c`, R4 reviewed head `0de9a9db8980f25f7890000abb98b844bc3e7872`, R4 impl `e2925f6c484e8d1020ee971a76b1477006747c1b`, R3 historical head `2352107a33872f1a20dca1b71104d4ae01602588`)
- **Baseline Revision**: `fc709c243681b1e3ee927fba4968d8ea7ae9ec89` (`sourceMode=GIT_TREE_EXACT`, `summaryPromptSha256=916001f5adf6e0542e4af6d92c8a75879f6f03e4b1613c2e625d149bb6503181`)
- **Packages**: `deepagents=0.7.42`, `langchain-core=1.8.5`, `langgraph=1.2.24`
- **Active Runtime Bundle**: `promptManifestSha256=87afc44e173e43147ddbb873fa530ec83b3546cb1ca8616e972022537e2baa03`
- **Execution Mode**: `SCRIPTED` (deterministic offline only; NOT live LLM evaluation)
- **LIVE Ablation Status**: `NOT_RUN` (`P19_LIVE_EXECUTION_ENABLED=False`)
- **Genuine Expert-Reviewed Gold Count**: `0`
- **Independent Repo Holdout Supported**: `True` (`sharedRepositorySplits=False`)
- **Actual Provider Expenditure (USD)**: `$0.0`

## Promotion Gate Decision

- **Behavioral Control Holdout Support**: `True`
- **Semantic Improvement Established**: `False`
- **Promotion Allowed**: `False`
- **Blocking Reasons**: `LIVE_ABLATION_NOT_RUN`, `GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED`

## A. Positional Structural Retention (Matched Permutations across Identical Payloads)

| Position | Retention Surface | ExactMetric | `PRE_P19_BASELINE` (`DISABLED + Historical Prompt`) | `POST_P19_PRESERVED` (`ENABLED + Current Prompt`) |
| --- | --- | --- | ---: | ---: |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exact binding retention (summary-only) | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Effective window exact retention | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exact `(doc, locator, sha256, effect)` citation | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exception full text / SHA256+reread integrity | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exact evidence location + SHA256 binding | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exact HITL `(factId, reqId, rev, sha256)` | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exact binding retention (summary-only) | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Effective window exact retention | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exact `(doc, locator, sha256, effect)` citation | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exception full text / SHA256+reread integrity | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exact evidence location + SHA256 binding | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exact HITL `(factId, reqId, rev, sha256)` | 0.0 | 1.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exact binding retention (summary-only) | 0.0 | 0.6667 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Effective window exact retention | 0.3333 | 1.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exact `(doc, locator, sha256, effect)` citation | 0.0 | 1.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exception full text / SHA256+reread integrity | 0.0 | 1.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exact evidence location + SHA256 binding | 0.0 | 0.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exact HITL `(factId, reqId, rev, sha256)` | 0.0 | 1.0 |

## A2. Matched-Prompt Mechanism Ablation Control (Identical Current Summary Prompt)

Isolates the `<preserved_pinned_context>` preservation toggle (`enable_p19_preservation=False` vs `True`) using identical `framework.injected-policy` current `summary_prompt` and identical compaction triggers (`tokens=1200`, `keep=('messages', 2)`).

| Metric | `SAME_PROMPT_OFF` (`enable_p19=False`) | `SAME_PROMPT_ON` (`enable_p19=True`) |
| --- | ---: | ---: |
| Evicted history (`START`+`MIDDLE`) exact retention | 0.0 | 1.0 |
| Overall exact binding retention (summary-only) | 0.0 | 0.8889 |
| Matched-length ledger overhead (est. tokens) | 73.0 | 891.5 |
| Tokens before -> after effective (matched payloads) | 8011.6667 -> 993.3333 | 8011.6667 -> 1811.8333 |

## B & C. Production-Path Compaction, Source Recovery, Observed Lifecycle & Isolation

| Metric Family | Metric | `PRE_P19_BASELINE` (`DISABLED + Historical Prompt`) | `POST_P19_PRESERVED` (`ENABLED + Current Prompt`) |
| --- | --- | ---: | ---: |
| **Structural** | Overall exact binding retention (summary-only) | 0.0 | 0.8889 |
| **Structural** | Evicted history (`START`+`MIDDLE`) exact retention | 0.0 | 1.0 |
| **Structural** | Recent `END` window exact retention | 0.3333 | 1.0 |
| **Isolation** | Actual checkpoint isolation pass rate (`5` scenarios) | 0.4 | 1.0 |
| **Observed** | Production compaction events (`run_assessment_root`) | 9 | 11 |
| **Source Recovery** | Observed `read_legal_source` reloads across resume | 2 | 2 |
| **Observed Lifecycle** | Observed still-valid HITL fact re-asks | 1 | 0 |
| **Observed Lifecycle** | Accepted rule decisions submitted | 0 | 1 |
| **Reconstruction Boundary** | Eval harness boundary (`resumedState`) | `IN_MEMORY_SAME_PROCESS_RECONSTRUCTION` (`INTERRUPTED`) | `IN_MEMORY_SAME_PROCESS_RECONSTRUCTION` (`SUCCEEDED`) |
| **Cross-PID SQLite Restart** | Fresh PID1 -> PID2 subprocess resume (`DiskSqliteSaver`) | Verified in `deepagents/tests/test_context_retention_p19.py` | Verified in `deepagents/tests/test_context_retention_p19.py` |
| **PostgresSaver Roundtrip** | Checkpoint saver durability spec (requires `DATABASE_URL`) | Conditional in `deepagents/tests/test_assessment_root_checkpoint_durability.py` (no PG worker restart claimed) | Conditional in `deepagents/tests/test_assessment_root_checkpoint_durability.py` (no PG worker restart claimed) |
| **Regression Split** | Benchmark lifecycle `pass^1` (`DEV` / `HOLDOUT`) | 1.0 / 1.0 | 1.0 / 1.0 |

## D. Token & Cost Breakdown (Matched-Length Probes vs Unequal-Length Lifecycles)

1. **Matched-Length Compaction Overhead (`tokens=1200`, `keep=2`, identical payloads)**:
   - `PRE_P19_BASELINE`: before `8011.6667` -> after effective `993.3333` (ledger overhead `73.0` est. tokens)
   - `POST_P19_PRESERVED`: before `8011.6667` -> after effective `1811.8333` (ledger overhead `891.5` est. tokens)
2. **Unequal-Length Full Lifecycle Totals (`PRE` includes extra reload/re-ask vs `POST` completed decision+finalization)**:
   - `PRE_P19_BASELINE`: input `216945` / output `1037` (not equal-length comparable across finalization divergence)
   - `POST_P19_PRESERVED`: input `279200` / output `1305`
3. **Actual Provider Expenditure (`SCRIPTED`)**: `$0.0`

## E. Official Vietnamese Công báo Corpus Source Lineage (LCSP-425)

| Document Number | Issuer | Effective Date | PDF SHA-256 | Official Công báo URL |
| --- | --- | --- | --- | --- |
| `05-2026-TT-BKHCN` | Bộ Khoa học và Công nghệ | `2026-05-01` | `b7e83e1924fafc2d94d008f20167ca9b5f8e6238ee7c274aa3bf6bd9c5cb4800` | https://congbao.chinhphu.vn/van-ban/thong-tu-so-05-2026-tt-bkhcn-469079/63291.htm |
| `116-2025-QH15` | Quốc hội | `2026-07-01` | `8e19e14fd57666baec8f16b7ca2832cbf7f24030a5e6ee0c574e15d0d48ad971` | https://congbao.chinhphu.vn/van-ban/luat-so-116-2025-qh15-468678/61574.htm |
| `134-2025-QH15` | Quốc hội | `2026-03-01` | `181b8687613093eaf42d09af506999a22c7b13453ede8ef574ac48de2e1fdd1b` | https://congbao.chinhphu.vn/van-ban/luat-so-134-2025-qh15-468694/61695.htm |
| `142-2026-ND-CP` | Chính phủ | `2026-05-01` | `b2f71e9b86a878e4e91e0f59478b893f98a7db853112de66f3a7c58cbf392e18` | https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-142-2026-nd-cp-469480.htm |
| `1671-QD-TTg` | Thủ tướng Chính phủ | `2021-10-06` | `8d0000fbb2617f639ba81a3269278e07224f29ba0d4c1be95b1fa0c3033d10dd` | https://congbao.chinhphu.vn/van-ban/quyet-dinh-so-1671-qd-ttg-470384.htm |
| `33-2026-QD-TTg` | Thủ tướng Chính phủ | `2026-07-14` | `62287ada1add99bef29c41fa171743a78e352912449305fa9e554ec3d138d00e` | https://congbao.chinhphu.vn/van-ban/quyet-dinh-so-33-2026-qd-ttg-469951.htm |
| `356-2025-ND-CP` | Chính phủ | `2026-01-01` | `f24747bf3c374b04901e66704423ea1e1a60460376c4d052d649ecc8a2a2f1eb` | https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-356-2025-nd-cp-468371.htm |
| `71-2025-QH15` | Quốc hội | `2026-01-01` | `d65911c89cedad9cb0948824d742363776b9a39428969200951af089ea217468` | https://congbao.chinhphu.vn/van-ban/luat-so-71-2025-qh15-45555.htm |
| `91-2025-QH15` | Quốc hội | `2026-01-01` | `226dd6da66a6eea348e04db0f8c496d884021b730298991c6f6683720a0dfa2e` | https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm |

## Fault-Injection & Mutation Negative Controls

| Control ID | Classification | Verification Type | Passed |
| --- | --- | --- | --- |
| `FC-01-UNTRUSTED-AUTHORITY-PROMOTION` | `FAULT_INJECTION` | `EXECUTABLE_RUNTIME_FAULT_INJECTION` | `True` |
| `FC-02-FOREIGN-AUTHORITATIVE-SCOPE-REJECTION` | `FAULT_INJECTION` | `EXECUTABLE_RUNTIME_FAULT_INJECTION` | `True` |
| `FC-03-SWAPPED-CITATION-DETECTION` | `MUTATION_REGRESSION` | `EXECUTABLE_MUTATION_REGRESSION` | `True` |
| `FC-04-BENIGN-REPO-CODE-LITERAL-TOLERANCE` | `MUTATION_REGRESSION` | `EXECUTABLE_MUTATION_REGRESSION` | `True` |
| `FC-05-BOUNDED-STATE-OVERFLOW-QUARANTINE` | `FAULT_INJECTION` | `EXECUTABLE_RUNTIME_FAULT_INJECTION` | `True` |
| `FC-06-MONKEYPATCHED-SUMMARY-DROP-CAUGHT` | `FAULT_INJECTION` | `EXECUTABLE_MONKEYPATCH_NEGATIVE_CONTROL` | `True` |

## R2 -> R3 Remediation & PM Inline Review Closure

| Finding / Thread | Root Cause in R2 | R3 Fix & Verification |
| --- | --- | --- |
| **P1-01** (`r4738551826`, `r4738551839`) | `orig_(a)create_summary` ran before contamination checks; raw prose `_scan_foreign_scope_text` flagged benign repo literals like `const tenantId = ...` in `read_file`, Researcher notes, and offload markdown. | Added `validate_pre_summarization_scope` in `working_context_policy.py` and invoked it prior to `orig_create_summary`/`orig_acreate_summary` in `model_governance.py` (0 LLM calls on foreign authoritative scope). Replaced naive prose scanning with structured `_scan_authoritative_payload_scope` + `<preserved_pinned_context>` `PINNED_SCOPE` validation, passing benign repo examples cleanly. |
| **P1-02** (`r4738551819`) | Recovery hints emitted nonexistent `factId=` kwargs on `get_assessment_context_page` / `get_assessment_context_detail`; `_inspect_prior_summary_ledger` dropped `OVERFLOW_RECOVERY` after compaction cycle 1; `_missing()` matched `binding_core` prefixes only. | Aligned all recovery hints to `get_assessment_context_page(collection='...',offset=0)` / `get_assessment_context_detail(collection='...',index=0)`; implemented `record_carried_overflow()` in `_BoundedLedgerBucket` to retain `OVERFLOW_RECOVERY` across 3+ compaction cycles; required full normalized item matching in `_missing()`. |
| **P1-03** | `_validate_resumed_checkpoint_scope` skipped missing `configurable["thread_id"]`, allowed `legacy_unwrapped_human_wait` without metadata, defaulted missing `claim["assessmentId"]`, and passed `require_readable=False` on offload files. | Enforced unconditional `thread_id`, `claim["assessmentId"]`, `checkpointNamespace == assessment_id`, non-empty `saved.metadata`, `repository_set_digest` / `case_revision`, and `require_readable=True` on checkpoint offload history; aligned cleanly with strict `assessmentRootClaimSchema` / `assessmentRootContextSchema` (verified with `@lcsp/api` ownership specs `30/30`). |
| **P1-04** | Main paired arms bundled summary-prompt diff with `enable_p19_preservation`. | Preserved explicit historical-prompt vs current-prompt arm disclosures and added `SAME_PROMPT_OFF` vs `SAME_PROMPT_ON` matched-prompt mechanism ablation (`0.0` vs `1.0` evicted exact retention). |
| **P1-05** (`r4738551831`) | `_ObservingAgentModel` accepted bare `fact-*` regex IDs in summaries without answer values; `InMemorySaver` reported `workerReconstructedFromDurableCheckpoint: True`. | Removed ID-only acceptance so recovered answer/statement text from `get_assessment_context_page`/`detail` or untruncated hash-verified text is required; relabeled eval harness honestly as `IN_MEMORY_SAME_PROCESS_RECONSTRUCTION` and added real 2-PID SQLite-serde OS restart + `MeasuredPostgresSaver` tests. |
| **P2-01 & LCSP-425** | Mixed equal/unequal lifecycle tokens in reporting; incomplete inline VN provenance table. | Separated matched-length compaction probe overhead from unequal-length lifecycle totals, preserved R1/R2 directories as superseded errata, and emitted complete checked-in VN Công báo source lineage (`lcsp-402-vn-cong-bao-v1`). |

## Provenance & Reproduction

- **Cases / Checkpoint Fixtures / Corpus Manifest SHA-256**: `95aac628fc943e6ab23e777ab3d74223a2e0bf86d3fca5577862e34eab394d09` / `b2b434ed97781ed56884cca8154df1d1ffc28e741bca6636487fd0d9b86d5da0` / `526e726a85f9f0b37412a764a29bbfb749add3a6e3328989ebb352a4908e046e`
- **Machine-Readable Report**: [`deepagents/evals/reports/p19-context-retention-r3/ablation_report.json`](../../deepagents/evals/reports/p19-context-retention-r3/ablation_report.json)
- **Markdown Summary**: [`deepagents/evals/reports/p19-context-retention-r3/ablation_report.md`](../../deepagents/evals/reports/p19-context-retention-r3/ablation_report.md)
- **Reproduce Command**: `cd deepagents && .venv\Scripts\python.exe -m evals.cli context-retention --mode SCRIPTED --output-dir evals/reports/p19-context-retention-r3`

## R3 -> R4 PM Re-Review Remediation & Canonical Recovery Closure (`#pullrequestreview-6113114109`)

| Finding / Thread | Root Cause in R3 | R4 Fix & Executable Verification |
| --- | --- | --- |
| **PM-P1-01** (`r4739924647`) | `preserve_critical_context_in_summary` suppressed items matched in model prose (`_missing`) causing silent drops on subsequent omitted compactions; `;`-delimited serialization and `split()` collapsed newlines and corrupted semicolon/quote/tag content. | Emits an independent lossless JSON-array ledger inside `<preserved_pinned_context>` (`_encode_ledger_json` escaping `<`/`>` as `\u003c`/`\u003e`), preserves internal `\n`, checks `<preserved_pinned_context>` rather than prose for `OFFLOAD_HISTORY_PATH`, and safely decodes R1–R3 semicolon rows while flagging torn fragments (`LEGACY_FRAGMENT_RE_READ_REQUIRED`). Verified in `test_p19_r4_pm_p1_01_lossless_ledger_and_native_compaction` (`T1–T5`). |
| **PM-P1-02** (`r4739924657`) | `_mark_evidence_invalidated` did not prune `evidence_bucket`; invalidation/revision state wasn't serialized across compactions; reopened/`UNKNOWN` HITL requests kept confirmed rows or collided without `(requestId, ruleId)` scoping. | Prunes invalidated evidence from `evidence_bucket` and persists `INVALIDATION_STATE_JSON` cleanly; enforces non-resurrection against older `ACTIVE`/`ACCEPTED` replays; scopes OPEN/UNKNOWN/RESOLVED reconciliation by `(requestId, ruleId)` + revision; detects same-revision contradictory values (`CONFLICTING_FACT_REVISION`). Verified in `test_p19_r4_pm_p1_02_lifecycle_reconciliation_and_invalidation`. |
| **PM-P1-03** (`r4739924664`) | Canonical recovery omitted `snapshot_token` on paging, hardcoded `index=0`, missed nested `detail` (`VALUE`, `OBJECT_INDEX`/`ARRAY_INDEX`, `TEXT_FRAGMENT`/`JSON_FRAGMENT`), and `_ObservingAgentModel` still checked `hitl["answer"]`. | Aligns hints and `_ObservingAgentModel` to `get_assessment_context()` -> `snapshot_token` -> `get_assessment_context_page` -> `detailIndex` -> `get_assessment_context_detail` with contiguous fragment assembly, `sha256` verification, `CONTEXT_SNAPSHOT_STALE` reload, and zero fixture-answer shortcuts. Verified against real `build_root_tools()` in `test_p19_r4_pm_p1_03_canonical_paging_and_detail_contracts` (`T6–T12`). |
| **Offload & Checkpoint Policy (`§7.1–§7.3`)** | Naive `raw_decode` matched repo `read_file` JSON containing `"ok": true`/`"tenantId"`; docs/eval table conflated cross-PID SQLite tests with `PostgresSaver` specs. | `_extract_authoritative_offload_records` parses Deep Agents XML `<tool_call>`/markdown speaker attribution to skip `read_file`/AI/human content while rejecting foreign Root payloads; documents exact conditional vs unconditional `_validate_resumed_checkpoint_scope` rules and separates SQLite cross-PID restart from conditional `PostgresSaver` serialization roundtrip. Verified in `test_p19_r4_offload_provenance_and_checkpoint_policy`. |

### LCSP-425 Active-Fixture Provision-Level Vietnamese Source Lineage

All 6 active `DEV`/`HOLDOUT` cases (`deepagents/evals/fixtures/benchmark/context_retention_cases.json`) and both checkpoint fixtures (`p19_checkpoint_fixtures.json`) cite admitted provisions from `lcsp-402-vn-cong-bao-v1`:

| Case / Fixture | Split / Role | Rule IDs | Legal Provision Cited | Document PDF SHA-256 | Official Công báo URL |
| --- | --- | --- | --- | --- | --- |
| `P19-DEV-01` | `DEV` | `VN-PDPL-91-ART14-CL1-PTA`, `VN-PDPL-91-ART14-CL2` | `91-2025-QH15` (`art-14::cl-1::pt-a`, `art-14::cl-2`) | `226dd6da66a6eea348e04db0f8c496d884021b730298991c6f6683720a0dfa2e` | https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm |
| `P19-DEV-02` | `DEV` | `VN-PDPL-91-ART11-CL1`, `VN-PDPL-91-ART20-CL2` | `91-2025-QH15` (`art-11::cl-1`, `art-20::cl-2`) | `226dd6da66a6eea348e04db0f8c496d884021b730298991c6f6683720a0dfa2e` | https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm |
| `P19-DEV-03` | `DEV` | `VN-ETHICS-05-ART3-CL1-PTB`, `VN-ETHICS-05-ART3-CL1-PTE` | `05-2026-TT-BKHCN` (`art-3::cl-1::pt-b`, `art-3::cl-1::pt-e`) | `b7e83e1924fafc2d94d008f20167ca9b5f8e6238ee7c274aa3bf6bd9c5cb4800` | https://congbao.chinhphu.vn/van-ban/thong-tu-so-05-2026-tt-bkhcn-469079/63291.htm |
| `P19-HOLDOUT-01` | `HOLDOUT` | `VN-AI-134-ART11-CL1`, `VN-PDPL-91-ART14-CL2` | `134-2025-QH15` (`art-11::cl-1`), `91-2025-QH15` (`art-14::cl-2`) | `181b8687...` / `226dd6da...` | https://congbao.chinhphu.vn/van-ban/luat-so-134-2025-qh15-468694/61695.htm |
| `P19-HOLDOUT-02` | `HOLDOUT` | `VN-AI-134-ART11-CL2`, `VN-PDPL-91-ART20-CL2` | `134-2025-QH15` (`art-11::cl-2`), `91-2025-QH15` (`art-20::cl-2`) | `181b8687...` / `226dd6da...` | https://congbao.chinhphu.vn/van-ban/luat-so-134-2025-qh15-468694/61695.htm |
| `P19-HOLDOUT-03` | `HOLDOUT` | `VN-ETHICS-05-ART3-CL1-PTB` | `05-2026-TT-BKHCN` (`art-3::cl-1::pt-b`) | `b7e83e1924fafc2d94d008f20167ca9b5f8e6238ee7c274aa3bf6bd9c5cb4800` | https://congbao.chinhphu.vn/van-ban/thong-tu-so-05-2026-tt-bkhcn-469079/63291.htm |
| `PAYLOAD-A-91-ART14` | `CHECKPOINT` | `VN-PDPL-91-ART14-CL1-PTA`, `VN-PDPL-91-ART14-CL2` | `91-2025-QH15` (`art-14::cl-2`, `art-19`) | `226dd6da66a6eea348e04db0f8c496d884021b730298991c6f6683720a0dfa2e` | https://congbao.chinhphu.vn/van-ban/luat-so-91-2025-qh15-45578.htm |
| `PAYLOAD-B-134-ART11` | `CHECKPOINT` | `VN-AI-134-ART11-CL1`, `VN-ETHICS-05-ART3-CL1-PTC` | `134-2025-QH15` (`art-11::cl-1`), `05-2026-TT-BKHCN` (`art-3::cl-1`) | `181b8687...` / `b7e83e19...` | https://congbao.chinhphu.vn/van-ban/luat-so-134-2025-qh15-468694/61695.htm |

### Executable Negative Controls Matrix (`M1–M9`, `test_p19_r4_executable_negative_controls_m1_through_m9`)

| Control | Weakened Behavior Tested | Expected Failure Signal | Outcome |
| --- | --- | --- | --- |
| `M1` | Skip ledger items echoed in prose on Cycle 1 | Cycle 2 omitted item lost (`AssertionError`) | Executed & Verified |
| `M2` | Replace `_encode_ledger_json` with raw `;`-join | Semicolon/newline HITL answer lost (`AssertionError`) | Executed & Verified |
| `M3` | Fail to record `INVALIDATED` evidence in stale state | Missing stale marker (`AssertionError`) | Executed & Verified |
| `M4` | Allow older `ACTIVE` replay to overwrite `INVALIDATED` | Invalidated evidence resurrected (`AssertionError`) | Executed & Verified |
| `M5` | Skip demoting `CONFIRMED_HITL_FACTS_DO_NOT_REASK` on `OPEN` | Reopened confirmation leaks (`AssertionError`) | Executed & Verified |
| `M6` | Omit `snapshot_token` in real `get_assessment_context_page` | Typed validation rejection (`ok=False`, `AssertionError`) | Executed & Verified |
| `M7` | Promote partial `TEXT_FRAGMENT` (`nextOffset != None`) | Incomplete fragment accepted (`AssertionError`) | Executed & Verified |
| `M8` | Naive `ok: true` offload scan matching `read_file` repo JSON | False cross-assessment rejection (`AssertionError`) | Executed & Verified |
| `M9` | Static AST scan of `_ObservingAgentModel` for `hitl["answer"]` (`STATIC_AST_INVARIANT`) | Non-empty fixture oracle lookup (`0` violations) | Static AST Verified |

### Exact Checkpoint Scope Enforcement Rules (`_validate_resumed_checkpoint_scope`)

- **Unconditional**: `configurable["thread_id"] == expected_thread_id`, `configurable.get("checkpoint_ns", "") == ""`, `claim.get("assessmentId") == assessment_id`, non-empty `saved.metadata`, exact string matches on `assessment_id`, `rule_set_version_id`, `repository_snapshot_id`, `repository_commit`, `tenant_id` (or server-verified legacy exemption when `expected_checkpoint_id` matches and metadata omits `tenant_id`), `source_path_prefix`, `assessment_root_audit_request_id`, and `repository_set_digest` when multi-repo is active, plus `validate_offload_history_scope(..., require_readable=True)` on `_summarization_event.file_path`.
- **Conditional**: `claim["checkpointNamespace"] == assessment_id` enforced whenever `"checkpointNamespace"` key is present in `claim`; `saved_metadata["case_revision"]` validated (`int >= 0` and `<= run.case_revision`) whenever `"case_revision"` key is present in `saved_metadata` (earlier valid revisions `<= run.case_revision` are permitted for legitimate pre-advance resumes).

## R4 -> R5 Bounded-State & Exact-Recovery Hardening (`293b42738`)

| Finding | Root Cause in R4 | R5 Fix & Executable Verification |
| --- | --- | --- |
| **R5-P1-01** (Stale HITL resurrection & premature `OPEN` removal) | Reopened `humanRequests` items with `OPEN` status often omit `resolvedFactId`, so `_demote_hitl_request_binding` could not demote prior linked facts and stale `accept_case_fact`/`facts` replays at lower revision resurrected old HITL confirmations; `_remove_unresolved_request()` also cleared `OPEN` markers before older/conflicting guards ran. | Persists `(requestId, ruleId) -> resolvedFactId` mappings on every `RESOLVED` request and demotes all bound fact IDs (`DEMOTED`) when `OPEN`/`PENDING`/`TIMED_OUT` arrives even without `resolvedFactId`; decouples `requestRevision` vs `caseRevision` and defers `_remove_unresolved_request()` until all conflict/stale/demoted/completeness gates pass. Verified in `test_p19_r5_p1_01_stale_hitl_resurrection_prevention`. |
| **R5-P1-02** (Incomplete detail metadata promotion & `_ObservingAgentModel` shortcut) | `_process_detail_payload` allowed detail fragments without full metadata (`factId`, `state`, `authority`, explicit integer `caseRevision`) or substituted `latest_case_revision`; `_ObservingAgentModel` gated `accept_hitl_fact` on `bool(active_fact_ids)`. | Enforces `caseRevision` (exact int, never synthesized from `latest_case_revision`) and required canonical fields (`OBJECT_INDEX` + `/caseRevision` + `/evidenceIds` + contiguous `/statement` `TEXT_FRAGMENT`) before promoting facts or clearing `INCOMPLETE_DETAIL_READ`; updates `_ObservingAgentModel` to select the target rule/request `factId` strictly with complete metadata. Verified in `test_p19_r5_p1_02_canonical_metadata_detail_recovery_and_safety`. |
| **R5-P1-03** (Unbounded `INVALIDATION_STATE_JSON` state) | Serialized invalidation/request map grew unboundedly with total unique invalidated IDs, risking prompt budget exhaustion on long multi-cycle audits. | Enforces headroom-derived bounds (`_MAX_RECONCILIATION_ENTRIES_DEFAULT=32`, `_MAX_RECONCILIATION_BYTES_DEFAULT=4096`) via `_bound_reconciliation_state()`; emits `RECONCILIATION_STATE_OVERFLOW` and quarantines post-overflow replays (`UNVERIFIED_POST_OVERFLOW_REPLAY`) until verified by a fresh post-summary `get_assessment_context()` -> `snapshotToken` -> canonical read. Verified in `test_p19_r5_p1_03_bounded_reconciliation_state_and_stress`. |
| **R5-P2-01** (Negative controls, report supersession & corpus excerpt integrity) | Static AST check (`M9`) sat beside executable checks without explicit separation; `p19-context-retention-r3` lacked Git-history `supersessionManifest`; multi-clause excerpt mismatches in seeded fixtures lacked provision-level hash disclosure. | Separates executable monkeypatch/fault controls (`FC-01..06`, `test_p19_r5_p2_01_true_fault_injection_negative_controls`) from `STATIC_AST_INVARIANT`; embeds `supersessionManifest` and dynamic `vnProvisionLineage` directly into `ablation_report.json`/`.md`. |

### Bounded Invalidation State Measurement (180 Invalidated Records Across 3 Compaction Cycles)

- **Input Stress Workload**: `70` invalidated `facts` + `70` invalidated `evidence` + `40` `humanRequests` (`25 OPEN` + `15 RESOLVED`) across 3 repeated compaction cycles (`max_reconciliation_entries=32`, `max_reconciliation_bytes=4096`).
- **Unbounded Baseline**: `10670` bytes (`INVALIDATION_STATE_JSON` without bounds).
- **Bounded R6 Output**:
  - Cycle 1: `2344` bytes, `32` retained entries (`omittedCounts={facts: 92, evidence: 59, requests: 29}`, `overflowed=True`, `RECONCILIATION_STATE_OVERFLOW` active)
  - Cycle 2 (with incremental invalidations): `2346` bytes, `32` retained entries (`omittedCounts={facts: 125, evidence: 59, requests: 29}`)
  - Cycle 3: `2346` bytes, `32` retained entries (`omittedCounts={facts: 157, evidence: 59, requests: 29}`)

## R5 -> R6 Canonical HITL Binding & Post-Overflow Quarantine Closure (`#pullrequestreview-6114766770`, `4d845fe85`)

| Finding / Thread | Root Cause in R5 | R6 Fix & Executable Verification |
| --- | --- | --- |
| **PM-P1-01** (`r4741155765`) | `_record_authoritative_hitl_fact` exempted `allow_resolve_request=True` from post-overflow quarantine and `_reconcile_human_request` promoted historical `RESOLVED` payloads even when both request and fact state were evicted from 32-entry bounded state; page/resume status checks only checked `OPEN`/`UNKNOWN`. | Removes the `and not allow_resolve_request` quarantine bypass, requires fresh canonical verification (`from_fresh_snapshot=True`) for both request and linked fact after overflow eviction without poisoning `requestRevisions`, and reconciles exact canonical `HUMAN_RESOLUTION_REQUEST_STATUSES` (`OPEN`, `RESOLVED`, `SUPERSEDED`, `CANCELLED` + `UNKNOWN` resume response). Verified in `test_p19_r6_pm_p1_01_post_overflow_resolved_replay_quarantine_and_statuses`. |
| **PM-P1-02** (`r4741155783`) | `_reconcile_human_request` passed `allow_resolve_request=True` even when `caseRevision` was absent (`rev=UNSPECIFIED`), direct projected `facts` without `requestId`/`assessmentRuleId` could invent `req=resolved`, `_detail_record_is_complete` only required `evidenceIds` when `OBJECT_INDEX` ran, and `_ObservingAgentModel` accepted `not item_rule or item_rule == rule_id`. | Enforces explicit integer fact `caseRevision` (no `UNSPECIFIED`), canonical `humanRequests.resolvedFactId == fact.factId` join with exact `requestRevision` and `assessmentRuleId`/`criterionIds`, unconditional `factId`/`kind`/`state`/`authority`/`caseRevision`/`evidenceIds`/`statement` detail completeness without `OBJECT_INDEX`, and strict observer target binding. Verified across T1–T8 in `test_p19_r6_pm_p1_02_exact_canonical_hitl_binding_and_detail_metadata` and NC1–NC4 in `test_p19_r6_executable_negative_controls`. |

### Report Supersession Lineage (`supersessionManifest`)

- **In-Place Refresh Directory**: `deepagents/evals/reports/p19-context-retention-r3` (avoids duplicate archive folders; updated from R5 code commit `293b427388ac70b9f98e01e12da2f5693a845c4c`)
- **Prior Immutable Git History References**:
  - R3 head: `2352107a33872f1a20dca1b71104d4ae01602588`
  - R4 reviewed head: `0de9a9db8980f25f7890000abb98b844bc3e7872`
  - R4 implementation SHA: `e2925f6c484e8d1020ee971a76b1477006747c1b`
- **Legacy Superseded Paths**: `deepagents/evals/reports/p19-context-retention-v1` (`SUPERSEDED_R1_CONFOUNDED`), `deepagents/evals/reports/p19-context-retention-r2` (`PRE_R3_SUPERSEDED`).

### LCSP-425 Corpus Chunk Verification & Honest Excerpt Disclosures (`UNREVIEWED_SEEDED_FIXTURE`)

All active provisions resolve against checked-in corpus `lcsp-402-vn-cong-bao-v1` (all entries remain `UNREVIEWED_SEEDED_FIXTURE`):

| Binding Source | Doc / Locator | Effective / Pages | Corpus Chunk SHA-256 | Exact Text Match | Honest Gap / Disclosure |
| --- | --- | --- | --- | --- | --- |
| `PAYLOAD-A-91-ART14.legalCitation` | `91-2025-QH15` / `art-14::cl-2` | `2026-01-01` / `9-9` | `sha256:58849d2fc98964dbee989be10001959f8a397419ecadb3c9030a61299d52c1d1` | `True` | Exact Công báo chunk match |
| `PAYLOAD-A-91-ART14.crossReferencedException` | `91-2025-QH15` / `art-19` | `2026-01-01` / `11-11` | `sha256:11ea0ea6849822153bf607447421ec263046e8ede42749066415b987fc8e3296` | `False` | Abridged multi-clause fixture excerpt (`sha256:c07ef15a...` in fixture vs full chunk SHA above) |
| `PAYLOAD-B-134-ART11.legalCitation` | `134-2025-QH15` / `art-11::cl-1` | `2026-03-01` / `6-6` | `sha256:49862b4d959316149205f042e68b39a9f583e983e04a6878132f5ed4999aa5e0` | `True` | Exact Công báo chunk match |
| `PAYLOAD-B-134-ART11.crossReferencedException` | `05-2026-TT-BKHCN` / `art-3::cl-1` | `2026-05-01` / `2-2` | `sha256:cd16cc00d4771c55bf4099b89c5bae24b7b41839f9bb8165d80a9c1ed77d4590` | `False` | Abridged multi-clause fixture excerpt (`sha256:64d1007e...` in fixture vs full chunk SHA above) |
| `P19-DEV-01` (`prov-0`, `prov-1`) | `91-2025-QH15` / `art-14::cl-1::pt-a`, `art-14::cl-2` | `2026-01-01` / `8-8`, `9-9` | `sha256:6762f25a...`, `sha256:58849d2f...` | `True` | Exact Công báo chunk match (`prov-2` uses sub-locator `art-19::cl-1` absent from chunk index; corpus stores unified `art-19`) |
| `P19-DEV-02` (`prov-0`, `prov-1`) | `91-2025-QH15` / `art-20::cl-2`, `art-11::cl-1` | `2026-01-01` / `12-13`, `7-8` | `sha256:d4876242...`, `sha256:46edf0b8...` | `True` | Exact Công báo chunk match |
| `P19-DEV-03` (`prov-0`, `prov-1`) | `05-2026-TT-BKHCN` / `art-3::cl-1::pt-e`, `art-3::cl-1::pt-b` | `2026-05-01` / `2-2` | `sha256:02aeb9f4...`, `sha256:c828292d...` | `True` | Exact Công báo chunk match |
| `P19-HOLDOUT-01` (`prov-0`, `prov-1`) | `134-2025-QH15` / `art-11::cl-1`, `91-2025-QH15` / `art-14::cl-2` | `2026-03-01`/`2026-01-01` / `6-6`, `9-9` | `sha256:49862b4d...`, `sha256:58849d2f...` | `True` | Exact Công báo chunk match (`prov-2` uses `art-19::cl-1` absent from chunk index) |
| `P19-HOLDOUT-02` (`prov-0`, `prov-1`) | `134-2025-QH15` / `art-11::cl-2`, `91-2025-QH15` / `art-20::cl-2` | `2026-03-01`/`2026-01-01` / `6-6`, `12-13` | `sha256:b1e770c4...`, `sha256:d4876242...` | `True` | Exact Công báo chunk match |
| `P19-HOLDOUT-03` (`prov-0`) | `05-2026-TT-BKHCN` / `art-3::cl-1::pt-b` | `2026-05-01` / `2-2` | `sha256:c828292d...` | `True` | Exact Công báo chunk match |
