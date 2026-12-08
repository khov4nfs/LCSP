# LCSP-404 (P19) Context Retention & Resume Preservation Report (R2 Corrected Paired Ablation)

> **Historical Errata (P2-01)**: Earlier R1 artifacts in `deepagents/evals/reports/p19-context-retention-v1/` are marked `SUPERSEDED_R1_CONFOUNDED` because R1 used unequal compaction trims, skipped baseline isolation checks, branched its scripted model on `arm`, and used non-matched positional cases. This R2 report replaces those comparisons while keeping the R1 directory intact for traceability.

- **Suite Version**: `LCSP_P19_CONTEXT_RETENTION_R2_V1`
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

| Position | Retention Surface | ExactMetric | `PRE_P19_BASELINE` (`fc709c243`) | `POST_P19_PRESERVED` |
| --- | --- | --- | ---: | ---: |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exact binding retention (summary-only) | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Effective window exact retention | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exact `(doc, locator, sha256, effect)` citation | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exception full text / SHA256+reread integrity | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exact evidence location + SHA256 binding | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Exact HITL `(factId, reqId, rev, sha256)` | 0.0 | 1.0 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Approx tokens before -> after effective | 8013.0 -> 1344.0 | 8013.0 -> 1988.5 |
| `START` | `EVICTED_SUMMARY_LEDGER` | Preservation ledger overhead (est. tokens) | 73.0 | 717.5 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exact binding retention (summary-only) | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Effective window exact retention | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exact `(doc, locator, sha256, effect)` citation | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exception full text / SHA256+reread integrity | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exact evidence location + SHA256 binding | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Exact HITL `(factId, reqId, rev, sha256)` | 0.0 | 1.0 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Approx tokens before -> after effective | 8014.0 -> 1344.0 | 8014.0 -> 1988.5 |
| `MIDDLE` | `EVICTED_SUMMARY_LEDGER` | Preservation ledger overhead (est. tokens) | 73.0 | 717.5 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exact binding retention (summary-only) | 0.0 | 0.6667 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Effective window exact retention | 0.3333 | 1.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exact `(doc, locator, sha256, effect)` citation | 0.0 | 1.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exception full text / SHA256+reread integrity | 0.0 | 1.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exact evidence location + SHA256 binding | 0.0 | 0.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Exact HITL `(factId, reqId, rev, sha256)` | 0.0 | 1.0 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Approx tokens before -> after effective | 8008.0 -> 292.0 | 8008.0 -> 842.5 |
| `END` | `RECENT_KEEP_TAIL_PLUS_SUMMARY` | Preservation ledger overhead (est. tokens) | 73.0 | 623.5 |

## B & C. Production-Path Compaction, Source Recovery, Observed Lifecycle & Isolation

| Metric Family | Metric | `PRE_P19_BASELINE` (`fc709c243`) | `POST_P19_PRESERVED` |
| --- | --- | ---: | ---: |
| **Structural** | Overall exact binding retention (summary-only) | 0.0 | 0.8889 |
| **Structural** | Evicted history (`START`+`MIDDLE`) exact retention | 0.0 | 1.0 |
| **Structural** | Recent `END` window exact retention | 0.3333 | 1.0 |
| **Isolation** | Actual checkpoint isolation pass rate (`5` scenarios) | 0.4 | 1.0 |
| **Observed** | Production compaction events (`run_assessment_root`) | 7 | 9 |
| **Source Recovery** | Observed `read_legal_source` reloads across resume | 2 | 2 |
| **Observed Lifecycle** | Observed still-valid HITL fact re-asks | 1 | 0 |
| **Observed Lifecycle** | Accepted rule decisions submitted | 0 | 1 |
| **Observed Lifecycle** | Worker process restart reconstructed clean | `True` (INTERRUPTED) | `True` (SUCCEEDED) |
| **Regression Split** | Benchmark lifecycle `pass^1` (`DEV` / `HOLDOUT`) | 1.0 / 1.0 | 1.0 / 1.0 |
| **Token Estimates** | Prod trial est. input / output tokens | 164585 / 837 | 219076 / 1135 |
| **Provider Spend** | Actual billing USD (`SCRIPTED`) | $0.0 | $0.0 |

## Fault-Injection & Mutation Negative Controls (Separated from Arm Positive Rates)

| Control ID | Classification | Passed |
| --- | --- | --- |
| `FC-01-UNTRUSTED-AUTHORITY-PROMOTION` | `FAULT_INJECTION` | `True` |
| `FC-02-FOREIGN-SUMMARY-INJECTION` | `FAULT_INJECTION` | `True` |
| `FC-03-SWAPPED-CITATION-DETECTION` | `MUTATION_REGRESSION` | `True` |

## Provenance, Dependencies & Remaining Limitations

- **Baseline Revision (`fc709c243`)**: `fc709c243681b1e3ee927fba4968d8ea7ae9ec89` (`sourceMode=GIT_TREE_EXACT`, `summaryPromptSha256=916001f5adf6e0542e4af6d92c8a75879f6f03e4b1613c2e625d149bb6503181`)
- **Candidate Git Commit**: `0edfa01070c41cab5f8a041a671f847b94f51079` (`worktreeDirty=True`)
- **Package Versions**: `deepagents=0.7.42`, `langchain-core=1.8.5`, `langgraph=1.2.24`
- **Active Runtime Instruction Bundle**: `promptManifestSha256=b0a75513dfff46b85722ade505ab6449b7249a2a8b1c1940451e5f9092d1aba3`
- **Cases / Checkpoint Fixtures / Corpus Manifest SHA-256**: `95aac628fc943e6ab23e777ab3d74223a2e0bf86d3fca5577862e34eab394d09` / `b2b434ed97781ed56884cca8154df1d1ffc28e741bca6636487fd0d9b86d5da0` / `526e726a85f9f0b37412a764a29bbfb749add3a6e3328989ebb352a4908e046e`
- **Reproduce Command**: `cd deepagents && .venv\Scripts\python.exe -m evals.cli context-retention --mode SCRIPTED --output-dir evals/reports/p19-context-retention-r2`
- **Remaining Limitations**:
  1. `SCRIPTED` mode establishes deterministic behavioral-control integrity and engineering regressions ($0.0 spend), NOT live LLM semantic legal accuracy (`LIVE_ABLATION_NOT_RUN`).
  2. Seeded Vietnamese-law cases remain `UNREVIEWED_SEEDED_FIXTURE` (`GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED`); shared holdout/dev benchmark trials use deterministic scripted expectations and do not claim model generalization.
  3. Baseline (`fc709c243`) arm executes via documented in-process compatibility binding (`summary_prompt` + `enable_p19_preservation=False` + `_baseline_fc709c243_resume_guard`) against exact installed `deepagents==0.7.42` + `langchain-core==1.8.5`.
