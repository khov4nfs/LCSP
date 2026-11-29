# LCSP-403 (P18) Adaptive ReAct & Counter-Evidence Ablation Report

- **Suite Version**: `LCSP_P18_ADAPTIVE_ABLATION_V1`
- **Execution Mode**: `SCRIPTED` (`SCRIPTED_BEHAVIORAL_VERIFICATION_ONLY`)
- **LIVE Ablation Status**: `NOT_RUN`
- **Provider Expenditure**: `$0.0`
- **Genuine Expert-Reviewed Gold Count**: `0` (synthetic fixtures labeled `UNREVIEWED_SEEDED_FIXTURE`)
- **Cases**: `6` total (`DEV`: `3`, `HOLDOUT`: `3`)
- **Private CoT Present in Traces**: `False`

## Promotion Gate Decision

- **Holdout Supports Improvement (Behavioral)**: `True`
- **Promotion Allowed**: `False`
- **Blocking Reasons**: `LIVE_ABLATION_NOT_RUN, GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED`

## DEV vs HOLDOUT Arm Comparison (`FIXED_BASELINE` vs `ADAPTIVE_REACT`)

| Metric | `FIXED_BASELINE` | `ADAPTIVE_REACT` |
| --- | --- | --- |
| Pass rate (`dev`) | 0.0 (0/4) | 1.0 (4/4) |
| `pass^1` (`dev`) | 0.0 | 1.0 |
| False-positive rate (`dev`) | 1.0 | 0.0 |
| Evidence recall (`dev`) | 0.0 | 1.0 |
| Redundant tool calls (`dev`) | 3 | 0 |
| Todo traceability rate (`dev`) | 0.0 | 1.0 |
| Search-hint leakage count (`dev`) | 4 | 0 |
| Error / zero-hit pivot rate (`dev`) | 0.0 | 1.0 |
| Mean latency ms (`dev`) | 229.888 | 295.596 |
| Pass rate (`holdout`) | 0.0 (0/4) | 1.0 (4/4) |
| `pass^1` (`holdout`) | 0.0 | 1.0 |
| False-positive rate (`holdout`) | 1.0 | 0.0 |
| Evidence recall (`holdout`) | 0.0 | 1.0 |
| Redundant tool calls (`holdout`) | 3 | 0 |
| Todo traceability rate (`holdout`) | 0.0 | 1.0 |
| Search-hint leakage count (`holdout`) | 4 | 0 |
| Error / zero-hit pivot rate (`holdout`) | 0.0 | 1.0 |
| Mean latency ms (`holdout`) | 176.173 | 317.34 |
| Pass rate (`overall`) | 0.0 (0/8) | 1.0 (8/8) |
| `pass^1` (`overall`) | 0.0 | 1.0 |
| False-positive rate (`overall`) | 1.0 | 0.0 |
| Evidence recall (`overall`) | 0.0 | 1.0 |
| Redundant tool calls (`overall`) | 6 | 0 |
| Todo traceability rate (`overall`) | 0.0 | 1.0 |
| Search-hint leakage count (`overall`) | 8 | 0 |
| Error / zero-hit pivot rate (`overall`) | 0.0 | 1.0 |
| Mean latency ms (`overall`) | 203.031 | 306.468 |

## Usage & Manifest Provenance

- `FIXED_BASELINE` runId: `p18-v1-baseline` (`manifestSha256`: `28dc1873518b347f2d370129e60f0e4a137d29a6751016741b3f4b18f0313011`), scriptedInvocations=`66`, physicalAttempts=`0`
- `ADAPTIVE_REACT` runId: `p18-v1-adaptive` (`manifestSha256`: `db9ef44cf941271bfff7a24658b750d92d0cc6c894e73ebbb9a4c3136b0ac8c9`), scriptedInvocations=`129`, physicalAttempts=`0`

> Notice: In `SCRIPTED` mode, this report establishes behavioral mechanics (todo adaptation, counter-evidence falsification, error/zero-hit pivoting, and search-hint non-authority) inside the real P14 graph and gates. Semantic promotion requires `EXPERT_VERIFIED` gold and an authorized `LIVE` ablation run.
