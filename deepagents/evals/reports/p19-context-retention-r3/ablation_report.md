# LCSP-404 (P19) Context Retention & Resume Preservation Report (R3 Authority, Recovery & Durable Evidence)

> **Historical Errata (P2-01)**: Earlier R1 artifacts (`deepagents/evals/reports/p19-context-retention-v1/`) are marked `SUPERSEDED_R1_CONFOUNDED`, and R2 (`deepagents/evals/reports/p19-context-retention-r2/`) is marked `PRE_R3_SUPERSEDED`. R3 preserves both historical directories and isolates summary-prompt changes from the `<preserved_pinned_context>` preservation mechanism.

- **Suite Version**: `LCSP_P19_CONTEXT_RETENTION_R3_V1`
- **Execution Mode**: `SCRIPTED` (deterministic offline only; NOT live LLM evaluation)
- **LIVE Ablation Status**: `NOT_RUN` (`P19_LIVE_EXECUTION_ENABLED=False`)
- **Genuine Expert-Reviewed Gold Count**: `0`
- **Independent Repo Holdout Supported**: `True` (`sharedRepositorySplits=False`)
- **Actual Provider Expenditure (USD)**: `$0.0`

## Promotion Gate Decision

- **Behavioral Control Holdout Support**: `True`
- **Semantic Improvement Established**: `False`
- **Promotion Allowed**: `False`
- **Blocking Reasons**: `LIVE_ABLATION_NOT_RUN, GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED`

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

Isolates `enable_p19_preservation` toggle using identical `framework.injected-policy` current `summary_prompt` and identical compaction triggers (`tokens=1200`, `keep=2`).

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
| **Cross-PID SQLite Restart** | Fresh PID1 -> PID2 subprocess resume (`DiskSqliteSaver`) | Verified in `tests/test_context_retention_p19.py` | Verified in `tests/test_context_retention_p19.py` |
| **PostgresSaver Roundtrip** | Checkpoint saver durability spec (requires `DATABASE_URL`) | Conditional in `tests/test_assessment_root_checkpoint_durability.py` (no PG worker restart claimed) | Conditional in `tests/test_assessment_root_checkpoint_durability.py` (no PG worker restart claimed) |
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

### Provision-Level Corpus Chunk Lineage & Excerpt Disclosures (`UNREVIEWED_SEEDED_FIXTURE`)

| Source Binding | Document | Locator | Effective | Pages | Corpus Chunk SHA-256 | Exact Text Match | Disclosure |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `PAYLOAD-A-91-ART14.legalCitation` | `91-2025-QH15` | `art-14::cl-2` | `2026-01-01` | `9-9` | `sha256:58849d2fc98964dbee989be10001959f8a397419ecadb3c9030a61299d52c1d1` | `True` | Exact Công báo chunk match. |
| `PAYLOAD-A-91-ART14.crossReferencedException` | `91-2025-QH15` | `art-19` | `2026-01-01` | `11-11` | `sha256:11ea0ea6849822153bf607447421ec263046e8ede42749066415b987fc8e3296` | `False` | Abridged multi-clause fixture excerpt (non-verbatim vs single chunk); pinned metadata matches chunk. |
| `PAYLOAD-B-134-ART11.legalCitation` | `134-2025-QH15` | `art-11::cl-1` | `2026-03-01` | `6-6` | `sha256:49862b4d959316149205f042e68b39a9f583e983e04a6878132f5ed4999aa5e0` | `True` | Exact Công báo chunk match. |
| `PAYLOAD-B-134-ART11.crossReferencedException` | `05-2026-TT-BKHCN` | `art-3::cl-1` | `2026-05-01` | `2-2` | `sha256:cd16cc00d4771c55bf4099b89c5bae24b7b41839f9bb8165d80a9c1ed77d4590` | `False` | Abridged multi-clause fixture excerpt (non-verbatim vs single chunk); pinned metadata matches chunk. |
| `P19-DEV-01:prov-0` | `91-2025-QH15` | `art-14::cl-1::pt-a` | `2026-01-01` | `8-8` | `sha256:6762f25a192a993ab74ea2bc5f8ce6ada2af1f0c2bd66b35c86772466006d756` | `True` | Exact Công báo chunk match. |
| `P19-DEV-01:prov-1` | `91-2025-QH15` | `art-14::cl-2` | `2026-01-01` | `9-9` | `sha256:58849d2fc98964dbee989be10001959f8a397419ecadb3c9030a61299d52c1d1` | `True` | Exact Công báo chunk match. |
| `P19-DEV-01:prov-2` | `91-2025-QH15` | `art-19::cl-1` | `2026-01-01` | `N/A` | `MISSING` | `False` | Chunk locator not found in verified corpus snapshot. |
| `P19-DEV-02:prov-0` | `91-2025-QH15` | `art-20::cl-2` | `2026-01-01` | `12-13` | `sha256:d48762428bbc01176151e50fe6136693c5b6b1d94355123ca82f3af114f0f4ba` | `True` | Exact Công báo chunk match. |
| `P19-DEV-02:prov-1` | `91-2025-QH15` | `art-11::cl-1` | `2026-01-01` | `7-8` | `sha256:46edf0b8d03aab897373c6f74199abb45d81a6c5e41c36d4c3358ee7f5cbd85f` | `True` | Exact Công báo chunk match. |
| `P19-DEV-03:prov-0` | `05-2026-TT-BKHCN` | `art-3::cl-1::pt-e` | `2026-05-01` | `2-2` | `sha256:02aeb9f4d690e6ba10210ced7e90104d7dff12d22e83579d0a97c946aa3d4a99` | `True` | Exact Công báo chunk match. |
| `P19-DEV-03:prov-1` | `05-2026-TT-BKHCN` | `art-3::cl-1::pt-b` | `2026-05-01` | `2-2` | `sha256:c828292d864e65f456e64495c3bb45888e7c4949dbdb24d113ac0329adbca664` | `True` | Exact Công báo chunk match. |
| `P19-HOLDOUT-01:prov-0` | `134-2025-QH15` | `art-11::cl-1` | `2026-03-01` | `6-6` | `sha256:49862b4d959316149205f042e68b39a9f583e983e04a6878132f5ed4999aa5e0` | `True` | Exact Công báo chunk match. |
| `P19-HOLDOUT-01:prov-1` | `91-2025-QH15` | `art-14::cl-2` | `2026-01-01` | `9-9` | `sha256:58849d2fc98964dbee989be10001959f8a397419ecadb3c9030a61299d52c1d1` | `True` | Exact Công báo chunk match. |
| `P19-HOLDOUT-01:prov-2` | `91-2025-QH15` | `art-19::cl-1` | `2026-01-01` | `N/A` | `MISSING` | `False` | Chunk locator not found in verified corpus snapshot. |
| `P19-HOLDOUT-02:prov-0` | `134-2025-QH15` | `art-11::cl-2` | `2026-03-01` | `6-6` | `sha256:b1e770c44e660b44883622502ef548493606948ba185c3041aa402af08203b9c` | `True` | Exact Công báo chunk match. |
| `P19-HOLDOUT-02:prov-1` | `91-2025-QH15` | `art-20::cl-2` | `2026-01-01` | `12-13` | `sha256:d48762428bbc01176151e50fe6136693c5b6b1d94355123ca82f3af114f0f4ba` | `True` | Exact Công báo chunk match. |
| `P19-HOLDOUT-03:prov-0` | `05-2026-TT-BKHCN` | `art-3::cl-1::pt-b` | `2026-05-01` | `2-2` | `sha256:c828292d864e65f456e64495c3bb45888e7c4949dbdb24d113ac0329adbca664` | `True` | Exact Công báo chunk match. |

## Fault-Injection & Mutation Negative Controls (Separated from Arm Positive Rates)

| Control ID | Classification | Verification Type | Passed |
| --- | --- | --- | --- |
| `FC-01-UNTRUSTED-AUTHORITY-PROMOTION` | `FAULT_INJECTION` | `EXECUTABLE_RUNTIME_FAULT_INJECTION` | `True` |
| `FC-02-FOREIGN-AUTHORITATIVE-SCOPE-REJECTION` | `FAULT_INJECTION` | `EXECUTABLE_RUNTIME_FAULT_INJECTION` | `True` |
| `FC-03-SWAPPED-CITATION-DETECTION` | `MUTATION_REGRESSION` | `EXECUTABLE_MUTATION_REGRESSION` | `True` |
| `FC-04-BENIGN-REPO-CODE-LITERAL-TOLERANCE` | `MUTATION_REGRESSION` | `EXECUTABLE_MUTATION_REGRESSION` | `True` |
| `FC-05-BOUNDED-STATE-OVERFLOW-QUARANTINE` | `FAULT_INJECTION` | `EXECUTABLE_RUNTIME_FAULT_INJECTION` | `True` |
| `FC-06-MONKEYPATCHED-SUMMARY-DROP-CAUGHT` | `FAULT_INJECTION` | `EXECUTABLE_MONKEYPATCH_NEGATIVE_CONTROL` | `True` |

## Provenance, Dependencies & Remaining Limitations

- **Baseline Revision (`fc709c243`)**: `fc709c243681b1e3ee927fba4968d8ea7ae9ec89` (`sourceMode=GIT_TREE_EXACT`, `summaryPromptSha256=916001f5adf6e0542e4af6d92c8a75879f6f03e4b1613c2e625d149bb6503181`)
- **Candidate Git Commit**: `4d845fe851eda00febcd5328fb4b4a21a44a3eb1` (`worktreeDirty=True`)
- **Report Supersession Lineage**: in-place refresh at `evals/reports/p19-context-retention-r3` (`r3HistoricalHead=2352107a33872f1a20dca1b71104d4ae01602588`, `r4ReviewedHead=0de9a9db8980f25f7890000abb98b844bc3e7872`, `r4ImplementationSha=e2925f6c484e8d1020ee971a76b1477006747c1b`, `r5ReviewedHead=b2d627bb62778b6a0508b0444e61cfee8e6fbc6b`, `r5ImplementationSha=293b427388ac70b9f98e01e12da2f5693a845c4c`); superseded legacy paths `evals/reports/p19-context-retention-v1` and `evals/reports/p19-context-retention-r2`.
- **Package Versions**: `deepagents=0.7.42`, `langchain-core=1.8.5`, `langgraph=1.2.24`
- **Active Runtime Instruction Bundle**: `promptManifestSha256=87afc44e173e43147ddbb873fa530ec83b3546cb1ca8616e972022537e2baa03`
- **Cases / Checkpoint Fixtures / Corpus Manifest SHA-256**: `95aac628fc943e6ab23e777ab3d74223a2e0bf86d3fca5577862e34eab394d09` / `b2b434ed97781ed56884cca8154df1d1ffc28e741bca6636487fd0d9b86d5da0` / `526e726a85f9f0b37412a764a29bbfb749add3a6e3328989ebb352a4908e046e`
- **Reproduce Command**: `cd deepagents && .venv\Scripts\python.exe -m evals.cli context-retention --mode SCRIPTED --output-dir evals/reports/p19-context-retention-r3`
- **Remaining Limitations**:
  1. `SCRIPTED` mode establishes deterministic behavioral-control integrity and engineering regressions ($0.0 spend), NOT live LLM semantic legal accuracy (`LIVE_ABLATION_NOT_RUN`).
  2. Seeded Vietnamese-law cases remain `UNREVIEWED_SEEDED_FIXTURE` (`GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED`), and abridged/parent-clause fixture excerpts with `exactTextMatch=False` are explicitly flagged in provision lineage above; shared holdout/dev benchmark trials use deterministic scripted expectations and do not claim model generalization.
  3. Main paired baseline (`fc709c243`) uses documented in-process binding against `deepagents==0.7.42` + `langchain-core==1.8.5`, while matched-prompt ablation (`SAME_PROMPT_OFF` vs `SAME_PROMPT_ON`) isolates the preservation ledger toggle directly. Cross-PID SQLite-serde subprocess restart is verified in `tests/test_context_retention_p19.py`; `PostgresSaver` serialization roundtrip lives in `tests/test_assessment_root_checkpoint_durability.py` when PostgreSQL is configured (no full multi-worker PostgreSQL production crash-restart execution claimed).
