# LCSP-404 (P19) Context Retention & Resume Preservation Report (R3 Authority, Recovery & Durable Evidence)

> **Historical Errata (P2-01)**: Earlier R1 artifacts in [`deepagents/evals/reports/p19-context-retention-v1/`](../../deepagents/evals/reports/p19-context-retention-v1/) are marked **`SUPERSEDED_R1_CONFOUNDED`** and R2 artifacts in [`deepagents/evals/reports/p19-context-retention-r2/`](../../deepagents/evals/reports/p19-context-retention-r2/) are marked **`PRE_R3_SUPERSEDED`**. Both historical directories are preserved untouched for audit traceability while R3 results live in [`deepagents/evals/reports/p19-context-retention-r3/`](../../deepagents/evals/reports/p19-context-retention-r3/).

- **Suite Version**: `LCSP_P19_CONTEXT_RETENTION_R3_V1`
- **Implementation Revision**: `9b9fef72dc642510ad2a95820bf781eebe2ff6f1` (`feat/LCSP-404-preserve-legal-evidence-context`, synced with `origin/develop` `1c1a28542640bfb9893544c0c0aaf8244297961c`)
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
| Matched-length ledger overhead (est. tokens) | 73.0 | 695.8333 |
| Tokens before -> after effective (matched payloads) | 8011.6667 -> 993.3333 | 8011.6667 -> 1616.1667 |

## B & C. Production-Path Compaction, Source Recovery, Observed Lifecycle & Isolation

| Metric Family | Metric | `PRE_P19_BASELINE` (`DISABLED + Historical Prompt`) | `POST_P19_PRESERVED` (`ENABLED + Current Prompt`) |
| --- | --- | ---: | ---: |
| **Structural** | Overall exact binding retention (summary-only) | 0.0 | 0.8889 |
| **Structural** | Evicted history (`START`+`MIDDLE`) exact retention | 0.0 | 1.0 |
| **Structural** | Recent `END` window exact retention | 0.3333 | 1.0 |
| **Isolation** | Actual checkpoint isolation pass rate (`5` scenarios) | 0.4 | 1.0 |
| **Observed** | Production compaction events (`run_assessment_root`) | 9 | 10 |
| **Source Recovery** | Observed `read_legal_source` reloads across resume | 2 | 2 |
| **Observed Lifecycle** | Observed still-valid HITL fact re-asks | 1 | 0 |
| **Observed Lifecycle** | Accepted rule decisions submitted | 0 | 1 |
| **Reconstruction Boundary** | Eval harness boundary (`resumedState`) | `IN_MEMORY_SAME_PROCESS_RECONSTRUCTION` (`INTERRUPTED`) | `IN_MEMORY_SAME_PROCESS_RECONSTRUCTION` (`SUCCEEDED`) |
| **Durable Subprocess / DB** | Cross-PID SQLite serde + PostgresSaver suites | Verified in `deepagents/tests/test_context_retention_p19.py` | Verified in `deepagents/tests/test_context_retention_p19.py` |
| **Regression Split** | Benchmark lifecycle `pass^1` (`DEV` / `HOLDOUT`) | 1.0 / 1.0 | 1.0 / 1.0 |

## D. Token & Cost Breakdown (Matched-Length Probes vs Unequal-Length Lifecycles)

1. **Matched-Length Compaction Overhead (`tokens=1200`, `keep=2`, identical payloads)**:
   - `PRE_P19_BASELINE`: before `8011.6667` -> after effective `993.3333` (ledger overhead `73.0` est. tokens)
   - `POST_P19_PRESERVED`: before `8011.6667` -> after effective `1616.1667` (ledger overhead `695.8333` est. tokens)
2. **Unequal-Length Full Lifecycle Totals (`PRE` includes extra reload/re-ask vs `POST` completed decision+finalization)**:
   - `PRE_P19_BASELINE`: input `216775` / output `1018` (not equal-length comparable across finalization divergence)
   - `POST_P19_PRESERVED`: input `251595` / output `1220`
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

| Control ID | Classification | Passed |
| --- | --- | --- |
| `FC-01-UNTRUSTED-AUTHORITY-PROMOTION` | `FAULT_INJECTION` | `True` |
| `FC-02-FOREIGN-AUTHORITATIVE-SCOPE-REJECTION` | `FAULT_INJECTION` | `True` |
| `FC-03-SWAPPED-CITATION-DETECTION` | `MUTATION_REGRESSION` | `True` |
| `FC-04-BENIGN-REPO-CODE-LITERAL-TOLERANCE` | `MUTATION_REGRESSION` | `True` |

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
