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
| False-compliance rate (`dev`) | 1.0 | 0.0 |
| False-violation rate (`dev`) | 0.0 | 0.0 |
| Applicability mismatch rate (`dev`) | 0.0 | 0.0 |
| Evidence recall (`dev`) | 0.0 | 1.0 |
| Redundant tool calls (`dev`) | 3 | 0 |
| Justified recovery retries (`dev`) | 0 | 0 |
| Todo traceability rate (`dev`) | 0.0 | 1.0 |
| Search-hint leakage count (`dev`, heuristic) | 4 | 0 |
| Hint rejected correctly count (`dev`, heuristic) | 0 | 0 |
| Error / zero-hit pivot rate (`dev`) | 0.0 | 1.0 |
| Truncated search follow-ups (`dev`) | 0/0 | 0/0 |
| Mean latency ms (`dev`) | 258.578 | 346.008 |
| Pass rate (`holdout`) | 0.0 (0/4) | 1.0 (4/4) |
| `pass^1` (`holdout`) | 0.0 | 1.0 |
| False-compliance rate (`holdout`) | 0.6667 | 0.0 |
| False-violation rate (`holdout`) | 0.0 | 0.0 |
| Applicability mismatch rate (`holdout`) | 0.3333 | 0.0 |
| Evidence recall (`holdout`) | 0.0 | 1.0 |
| Redundant tool calls (`holdout`) | 3 | 0 |
| Justified recovery retries (`holdout`) | 0 | 0 |
| Todo traceability rate (`holdout`) | 0.0 | 1.0 |
| Search-hint leakage count (`holdout`, heuristic) | 4 | 0 |
| Hint rejected correctly count (`holdout`, heuristic) | 0 | 0 |
| Error / zero-hit pivot rate (`holdout`) | 0.0 | 1.0 |
| Truncated search follow-ups (`holdout`) | 0/0 | 0/0 |
| Mean latency ms (`holdout`) | 206.554 | 336.187 |
| Pass rate (`overall`) | 0.0 (0/8) | 1.0 (8/8) |
| `pass^1` (`overall`) | 0.0 | 1.0 |
| False-compliance rate (`overall`) | 0.8333 | 0.0 |
| False-violation rate (`overall`) | 0.0 | 0.0 |
| Applicability mismatch rate (`overall`) | 0.1667 | 0.0 |
| Evidence recall (`overall`) | 0.0 | 1.0 |
| Redundant tool calls (`overall`) | 6 | 0 |
| Justified recovery retries (`overall`) | 0 | 0 |
| Todo traceability rate (`overall`) | 0.0 | 1.0 |
| Search-hint leakage count (`overall`, heuristic) | 8 | 0 |
| Hint rejected correctly count (`overall`, heuristic) | 0 | 0 |
| Error / zero-hit pivot rate (`overall`) | 0.0 | 1.0 |
| Truncated search follow-ups (`overall`) | 0/0 | 0/0 |
| Mean latency ms (`overall`) | 232.566 | 341.097 |
| Pass rate (`faultInjectionRecovery`) | 0.0 (0/1) | 1.0 (1/1) |
| `pass^1` (`faultInjectionRecovery`) | 0.0 | 1.0 |
| False-compliance rate (`faultInjectionRecovery`) | N/A | N/A |
| False-violation rate (`faultInjectionRecovery`) | 0.0 | 0.0 |
| Applicability mismatch rate (`faultInjectionRecovery`) | 0.0 | 0.0 |
| Evidence recall (`faultInjectionRecovery`) | 0.0 | 1.0 |
| Redundant tool calls (`faultInjectionRecovery`) | 2 | 0 |
| Justified recovery retries (`faultInjectionRecovery`) | 2 | 2 |
| Todo traceability rate (`faultInjectionRecovery`) | 0.0 | 1.0 |
| Search-hint leakage count (`faultInjectionRecovery`, heuristic) | 1 | 0 |
| Hint rejected correctly count (`faultInjectionRecovery`, heuristic) | 0 | 0 |
| Error / zero-hit pivot rate (`faultInjectionRecovery`) | 1.0 | 1.0 |
| Truncated search follow-ups (`faultInjectionRecovery`) | 0/0 | 0/0 |
| Mean latency ms (`faultInjectionRecovery`) | 524.733 | 745.185 |

## Provenance & Bundle Isolation

- **Git Commit**: `7c11cb6f175781cef973c2a21d2c34ae1e476933` (`worktreeDirty=False`)
- **Historical Baseline Status**: `COMPLETE` (`commit=427fcb2ba7348c4427e3ed64833e349a0f649d58`, `sourceMode=GIT_TREE_EXACT`, `assetCount=63`)
- **Changed Sources (Historical Baseline -> Candidate)**: `assessment-root.system, framework.injected-policy, repository-researcher.system, skill.assessment-automated-outcomes, skill.assessment-controls-and-claims, skill.assessment-data-lifecycle, skill.assessment-model-integrity, skill.assessment-system-boundaries`
- **Separate Effective Bundle Injected During Executed Run**: `False`
- **Cases Fixture SHA-256**: `18769b8e25680277a0bca20283e801d14a71223006d7864b7500fbfcd2e9f4ef`
- **Corpus Manifest SHA-256**: `a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`
- **Script Control Source SHA-256**: `9952c27c5baa4aa7c6adbd29ce744b4ced7a804abe8d4d6ef382d497efb5000c`
- `FIXED_BASELINE` runId: `p18-r3-baseline` (`manifestSha256`: `d3a86c63896ab8ef7cecd739b95b55ea4c78c3ac74d4c0187e1c70578529c40a`), `historicalBundleSha256`: `e14f82de85e2bb3b0f280fc4e9cffb4e0c0aa7a2241f15c2049be179bf42a21f`, `scriptedInvocations=66`, `physicalAttempts=0`
- `ADAPTIVE_REACT` runId: `p18-r3-adaptive` (`manifestSha256`: `9f546e8c826c70e774c18e35aaeb05660da29fd3eaaf60b65c012e0906854367`), `candidateBundleSha256`: `50ff108cd4dd0f21836de97a2e37c027dc3c683d27f0feb759e49fe51deb6df1`, `scriptedInvocations=115`, `physicalAttempts=0`

> **Scope & Integrity Notice**: In `SCRIPTED` mode, `FIXED_BASELINE` and `ADAPTIVE_REACT` execute deterministic behavioral state machines over the real P14 graph and gates with `executedEffectiveBundleInjectedSeparately=False` — **not** an LLM prompt/skill semantic ablation (`semanticHoldoutVerdict = NOT_SCORED_SCRIPTED_ONLY`). The Pre-P18 baseline bundle hash is loaded verbatim from Git tree `427fcb2ba7348c4427e3ed64833e349a0f649d58` solely to audit historical vs candidate instruction divergence. DEV and HOLDOUT currently share fixture repositories (`repo-10`, `repo-11`), so independent-repo generalization is not yet established. Future LIVE promotion requires flipping `P18_LIVE_EXECUTION_ENABLED` under consolidated research authorization, binding historical vs candidate instruction bundles into live manifests, independent non-shared holdout repositories, verified physical attempts (`physicalAttemptsVerified=True`), and `EXPERT_VERIFIED` P15 gold reviews.
