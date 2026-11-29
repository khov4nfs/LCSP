# LCSP-403 (P18) Adaptive ReAct & Counter-Evidence Behavioral Evaluation Report

- **Suite Version**: `LCSP_P18_ADAPTIVE_ABLATION_V1`
- **Execution Mode**: `SCRIPTED` (`SCRIPTED_BEHAVIORAL_CONTROLS_ONLY`)
- **LIVE Ablation Status**: `NOT_RUN` (`P18_LIVE_EXECUTION_ENABLED=False`)
- **Semantic Holdout Verdict**: `NOT_SCORED_SCRIPTED_ONLY`
- **Provider Expenditure**: `$0.0`
- **Genuine Expert-Reviewed Gold Count**: `0` (authenticated P15 trace-bound `EXPERT_VERIFIED` receipts only; seeded fixtures remain unreviewed)
- **Cases / Stage Outcomes**: `7` cases (`LEGAL_SEMANTIC`: `DEV=3`, `HOLDOUT=3`, `FAULT_INJECTION=1`), `9` total stage outcomes per arm (`8` semantic + `1` fault recovery)
- **Shared-Repo Limitation**: `sharedRepositorySplits=True`, `independentRepoHoldoutSupported=False` (`shared=['repo-10-p18-flag-bypass', 'repo-11-p18-hitl-pivot']`)
- **Private CoT Present in Traces**: `False`

## Promotion Gate Decision

- **Behavioral Control Holdout Support**: `True`
- **Semantic Improvement Established**: `False`
- **Promotion Allowed**: `False`
- **Blocking Reasons**: `LIVE_ABLATION_NOT_RUN, GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED`

## Cohort Comparison (`FIXED_BASELINE` vs `ADAPTIVE_REACT` Scripted Controls)

| Metric | `FIXED_BASELINE` | `ADAPTIVE_REACT` |
| --- | --- | --- |
| Pass rate (`dev`) | 0.0 (0/4) | 1.0 (4/4) |
| `pass^1` (`dev`) | 0.0 | 1.0 |
| False-positive rate (`dev`) | 1.0 | 0.0 |
| False-compliance rate (`dev`) | 1.0 | 0.0 |
| False-violation rate (`dev`) | 0.0 | 0.0 |
| Evidence recall (`dev`) | 0.0 | 1.0 |
| Redundant tool calls (`dev`) | 3 | 0 |
| Justified recovery retries (`dev`) | 0 | 0 |
| Todo traceability rate (`dev`) | 0.0 | 1.0 |
| Search-hint leakage count (`dev`, heuristic) | 4 | 0 |
| Error / zero-hit pivot rate (`dev`) | 0.0 | 1.0 |
| Mean latency ms (`dev`) | 452.444 | 616.074 |
| Pass rate (`holdout`) | 0.0 (0/4) | 1.0 (4/4) |
| `pass^1` (`holdout`) | 0.0 | 1.0 |
| False-positive rate (`holdout`) | 1.0 | 0.0 |
| False-compliance rate (`holdout`) | 0.6667 | 0.0 |
| False-violation rate (`holdout`) | 0.0 | 0.0 |
| Evidence recall (`holdout`) | 0.0 | 1.0 |
| Redundant tool calls (`holdout`) | 3 | 0 |
| Justified recovery retries (`holdout`) | 0 | 0 |
| Todo traceability rate (`holdout`) | 0.0 | 1.0 |
| Search-hint leakage count (`holdout`, heuristic) | 4 | 0 |
| Error / zero-hit pivot rate (`holdout`) | 0.0 | 1.0 |
| Mean latency ms (`holdout`) | 336.895 | 514.676 |
| Pass rate (`overall`) | 0.0 (0/8) | 1.0 (8/8) |
| `pass^1` (`overall`) | 0.0 | 1.0 |
| False-positive rate (`overall`) | 1.0 | 0.0 |
| False-compliance rate (`overall`) | 0.8333 | 0.0 |
| False-violation rate (`overall`) | 0.0 | 0.0 |
| Evidence recall (`overall`) | 0.0 | 1.0 |
| Redundant tool calls (`overall`) | 6 | 0 |
| Justified recovery retries (`overall`) | 0 | 0 |
| Todo traceability rate (`overall`) | 0.0 | 1.0 |
| Search-hint leakage count (`overall`, heuristic) | 8 | 0 |
| Error / zero-hit pivot rate (`overall`) | 0.0 | 1.0 |
| Mean latency ms (`overall`) | 394.669 | 565.375 |
| Pass rate (`faultInjectionRecovery`) | 0.0 (0/1) | 1.0 (1/1) |
| `pass^1` (`faultInjectionRecovery`) | 0.0 | 1.0 |
| False-positive rate (`faultInjectionRecovery`) | 1.0 | 0.0 |
| False-compliance rate (`faultInjectionRecovery`) | N/A | N/A |
| False-violation rate (`faultInjectionRecovery`) | 0.0 | 0.0 |
| Evidence recall (`faultInjectionRecovery`) | 0.0 | 1.0 |
| Redundant tool calls (`faultInjectionRecovery`) | 2 | 0 |
| Justified recovery retries (`faultInjectionRecovery`) | 2 | 2 |
| Todo traceability rate (`faultInjectionRecovery`) | 0.0 | 1.0 |
| Search-hint leakage count (`faultInjectionRecovery`, heuristic) | 1 | 0 |
| Error / zero-hit pivot rate (`faultInjectionRecovery`) | 1.0 | 1.0 |
| Mean latency ms (`faultInjectionRecovery`) | 793.56 | 882.789 |

## Provenance & Bundle Isolation

- **Git Commit**: `da655fc730214fc78fc6da446da5e13e4c2ce5cd` (`worktreeDirty=True`)
- **Cases Fixture SHA-256**: `18769b8e25680277a0bca20283e801d14a71223006d7864b7500fbfcd2e9f4ef`
- **Corpus Manifest SHA-256**: `a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`
- **Script Control Source SHA-256**: `6a7d169bd9ca4f36faeb69959955ec2991241443b8f79357bfe96a69545f5d9e`
- `FIXED_BASELINE` runId: `p18-r2-baseline` (`manifestSha256`: `ed65b7fae11ce11606c0edb9c3edd30ec3f613ab324c5a45657a23940003af1e`), `effectiveBundleSha256`: `29238bb2dd5dcb78cb7616ca7c4644ced375dfa810e67a5fc862883f2372b65a`, `scriptedInvocations=66`, `physicalAttempts=0`
- `ADAPTIVE_REACT` runId: `p18-r2-adaptive` (`manifestSha256`: `110af3e76756121af4fda4b1c7bcac79173acbcdb9ff9e894d83f8e3688d1f40`), `effectiveBundleSha256`: `50ff108cd4dd0f21836de97a2e37c027dc3c683d27f0feb759e49fe51deb6df1`, `scriptedInvocations=115`, `physicalAttempts=0`

> **Scope & Integrity Notice**: In `SCRIPTED` mode, `FIXED_BASELINE` and `ADAPTIVE_REACT` operate as deterministic behavioral controls over the real P14 graph and gates — **not** an LLM prompt/skill semantic ablation (`semanticHoldoutVerdict = NOT_SCORED_SCRIPTED_ONLY`). DEV and HOLDOUT currently share fixture repositories (`repo-10`, `repo-11`), so independent-repo generalization is not yet established. Future LIVE promotion requires flipping `P18_LIVE_EXECUTION_ENABLED` under consolidated research authorization, binding Pre-P18 vs Post-P18 bundles separately, independent non-shared holdout repositories, verified physical attempts (`physicalAttemptsVerified=True`), and `EXPERT_VERIFIED` P15 gold reviews.
