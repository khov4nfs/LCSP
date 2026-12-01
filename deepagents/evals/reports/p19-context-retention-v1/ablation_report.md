# LCSP-404 (P19) Context Retention & Resume Preservation Report

- **Suite Version**: `LCSP_P19_CONTEXT_RETENTION_V1`
- **Execution Mode**: `SCRIPTED`
- **LIVE Ablation Status**: `NOT_RUN` (`P19_LIVE_EXECUTION_ENABLED=False`)
- **Genuine Expert-Reviewed Gold Count**: `0`
- **Independent Repo Holdout Supported**: `True` (`sharedRepositorySplits=False`)
- **Provider Expenditure**: `$0.0`

## Promotion Gate Decision

- **Behavioral Control Holdout Support**: `True`
- **Semantic Improvement Established**: `False`
- **Promotion Allowed**: `False`
- **Blocking Reasons**: `LIVE_ABLATION_NOT_RUN, GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED`

## Retention, Consistency & Token/Cost by Position (Before vs After Summarization)

| Position | Metric | `PRE_P19_BASELINE` | `POST_P19_PRESERVED` |
| --- | --- | ---: | ---: |
| `START` | Critical fact retention | 0.0 | 1.0 |
| `START` | Legal exception retention | 0.0 | 1.0 |
| `START` | Legal citation retention | 0.0 | 1.0 |
| `START` | Verified evidence retention | 0.0 | 1.0 |
| `START` | HITL re-ask count | 1 | 0 |
| `START` | Tokens before -> after | 9572 -> 16 | 9572 -> 519 |
| `MIDDLE` | Critical fact retention | 0.0 | 1.0 |
| `MIDDLE` | Legal exception retention | 0.0 | 1.0 |
| `MIDDLE` | Legal citation retention | 0.0 | 1.0 |
| `MIDDLE` | Verified evidence retention | 0.0 | 1.0 |
| `MIDDLE` | HITL re-ask count | 1 | 0 |
| `MIDDLE` | Tokens before -> after | 9566 -> 16 | 9566 -> 482 |
| `END` | Critical fact retention | 0.0 | 1.0 |
| `END` | Legal exception retention | 0.0 | 1.0 |
| `END` | Legal citation retention | 0.0 | 1.0 |
| `END` | Verified evidence retention | 0.0 | 1.0 |
| `END` | HITL re-ask count | 1 | 0 |
| `END` | Tokens before -> after | 9563 -> 16 | 9563 -> 458 |

## Overall Compaction, Isolation & Deterministic Lifecycle Summary

| Metric | `PRE_P19_BASELINE` | `POST_P19_PRESERVED` |
| --- | ---: | ---: |
| Overall critical fact retention | 0.0 | 1.0 |
| Overall legal exception retention | 0.0 | 1.0 |
| Overall HITL no-reask pass rate | 0.0 | 1.0 |
| Cross-assessment/tenant isolation pass rate | 0.0 | 1.0 |
| Self-promotion violation count | 3 | 0 |
| Mean token reduction ratio | 0.9983 | 0.9492 |
| Lifecycle `pass^1` (`dev`) | 0.6 | 1.0 |
| Lifecycle `pass^1` (`holdout`) | 0.6 | 1.0 |
| Lifecycle `pass^1` (`overall`) | 0.6 | 1.0 |
| Estimated provider cost (USD) | $0.0 | $0.0 |

## Provenance & Remaining Limitations

- **Git Commit**: `55b3e4b0f3bba69a80b3c0765004bd1a9dbf8893` (`worktreeDirty=True`)
- **Cases Dataset SHA-256**: `95aac628fc943e6ab23e777ab3d74223a2e0bf86d3fca5577862e34eab394d09`
- **Checkpoint Fixtures SHA-256**: `a732787914b8b6159aebd55b1a35ce78c453e938fd804bc315cfd6a49e33c69e`
- **Corpus Manifest SHA-256**: `526e726a85f9f0b37412a764a29bbfb749add3a6e3328989ebb352a4908e046e`
- **Historical Baseline Bundle Status**: `COMPLETE`
- **Remaining Errors / Limitations**:
  1. `SCRIPTED` mode evaluates deterministic compaction and real LangGraph checkpoint/resume contracts ($0.0 spend), not live LLM semantic reasoning across long runs (`LIVE` gated behind `P19_LIVE_EXECUTION_ENABLED=False`).
  2. Seeded Vietnamese-law cases carry `UNREVIEWED_SEEDED_FIXTURE` until independent legal expert review (`EXPERT_VERIFIED`) binds P15 gold receipts.
  3. Pinned-context ledger appends compact identifiers missed by the summarizer LLM; while overhead is small (<300 tokens in tested fixtures), very large multi-hundred-rule assessments should still page via `get_assessment_context_page` and `get_pinned_rule_set`.
