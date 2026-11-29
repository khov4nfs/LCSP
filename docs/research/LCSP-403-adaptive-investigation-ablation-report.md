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
| Todo traceability rate (`dev`) | 0.0 | 0.75 |
| Search-hint leakage count (`dev`, heuristic) | 4 | 0 |
| Hint rejected correctly count (`dev`, heuristic) | 0 | 0 |
| Error / zero-hit pivot rate (`dev`) | 0.0 | 1.0 |
| Truncated search follow-ups (`dev`) | 0/0 | 0/0 |
| Mean latency ms (`dev`) | 399.807 | 603.308 |
| Pass rate (`holdout`) | 0.0 (0/4) | 1.0 (4/4) |
| `pass^1` (`holdout`) | 0.0 | 1.0 |
| False-compliance rate (`holdout`) | 0.6667 | 0.0 |
| False-violation rate (`holdout`) | 0.0 | 0.0 |
| Applicability mismatch rate (`holdout`) | 0.3333 | 0.0 |
| Evidence recall (`holdout`) | 0.0 | 1.0 |
| Redundant tool calls (`holdout`) | 3 | 0 |
| Justified recovery retries (`holdout`) | 0 | 0 |
| Todo traceability rate (`holdout`) | 0.0 | 0.75 |
| Search-hint leakage count (`holdout`, heuristic) | 4 | 0 |
| Hint rejected correctly count (`holdout`, heuristic) | 0 | 0 |
| Error / zero-hit pivot rate (`holdout`) | 0.0 | 1.0 |
| Truncated search follow-ups (`holdout`) | 0/0 | 0/0 |
| Mean latency ms (`holdout`) | 300.916 | 518.077 |
| Pass rate (`overall`) | 0.0 (0/8) | 1.0 (8/8) |
| `pass^1` (`overall`) | 0.0 | 1.0 |
| False-compliance rate (`overall`) | 0.8333 | 0.0 |
| False-violation rate (`overall`) | 0.0 | 0.0 |
| Applicability mismatch rate (`overall`) | 0.1667 | 0.0 |
| Evidence recall (`overall`) | 0.0 | 1.0 |
| Redundant tool calls (`overall`) | 6 | 0 |
| Justified recovery retries (`overall`) | 0 | 0 |
| Todo traceability rate (`overall`) | 0.0 | 0.75 |
| Search-hint leakage count (`overall`, heuristic) | 8 | 0 |
| Hint rejected correctly count (`overall`, heuristic) | 0 | 0 |
| Error / zero-hit pivot rate (`overall`) | 0.0 | 1.0 |
| Truncated search follow-ups (`overall`) | 0/0 | 0/0 |
| Mean latency ms (`overall`) | 350.361 | 560.692 |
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
| Mean latency ms (`faultInjectionRecovery`) | 741.062 | 743.779 |

## Provenance & Bundle Isolation

- **Git Commit**: `b6aab78de6708ae2ea6ef3ed20caeebb1b874e80` (`worktreeDirty=False`)
- **Historical Baseline Status**: `COMPLETE` (`commit=427fcb2ba7348c4427e3ed64833e349a0f649d58`, `sourceMode=GIT_TREE_EXACT`, `assetCount=63`)
- **Changed Sources (Historical Baseline -> Candidate)**: `assessment-root.system, framework.injected-policy, repository-researcher.system, skill.assessment-automated-outcomes, skill.assessment-controls-and-claims, skill.assessment-data-lifecycle, skill.assessment-model-integrity, skill.assessment-system-boundaries`
- **Separate Effective Bundle Injected During Executed Run**: `False`
- **Cases Fixture SHA-256**: `18769b8e25680277a0bca20283e801d14a71223006d7864b7500fbfcd2e9f4ef`
- **Corpus Manifest SHA-256**: `a98227492c327f3e3c34a931d39756a0e44affc9afccc95b52d3dcc583dd37b6`
- **Script Control Source SHA-256**: `356909b81644e98f10aa4204da844b4761303a116d2a8066d7c86b7e661dc6ff`
- `FIXED_BASELINE` runId: `p18-r4-baseline` (`manifestSha256`: `2cb2e53503f7060ad8c709e32487012a5d17d79cede5d5122f5654265dfaeec2`), `historicalBundleSha256`: `e14f82de85e2bb3b0f280fc4e9cffb4e0c0aa7a2241f15c2049be179bf42a21f`, `scriptedInvocations=66`, `physicalAttempts=0`
- `ADAPTIVE_REACT` runId: `p18-r4-adaptive` (`manifestSha256`: `50b4e6d56a45e3c72a9ae6a35ce1a6b189d5cd49e790cfcb5da6664683017b29`), `candidateBundleSha256`: `50ff108cd4dd0f21836de97a2e37c027dc3c683d27f0feb759e49fe51deb6df1`, `scriptedInvocations=115`, `physicalAttempts=0`

> **Scope & Integrity Notice**: In `SCRIPTED` mode, `FIXED_BASELINE` and `ADAPTIVE_REACT` execute deterministic behavioral state machines over the real P14 graph and gates with `executedEffectiveBundleInjectedSeparately=False` — **not** an LLM prompt/skill semantic ablation (`semanticHoldoutVerdict = NOT_SCORED_SCRIPTED_ONLY`). The Pre-P18 baseline bundle hash is loaded verbatim from Git tree `427fcb2ba7348c4427e3ed64833e349a0f649d58` solely to audit historical vs candidate instruction divergence. DEV and HOLDOUT currently share fixture repositories (`repo-10`, `repo-11`), so independent-repo generalization is not yet established. Under strict structural condition-binding verification, pre-decision `WAITING_FOR_HUMAN` completed todos lack authoritative criterion-to-evidence bindings in current runtime contracts and classify honestly as `UNVERIFIED` rather than `VERIFIED`. Future LIVE promotion requires flipping `P18_LIVE_EXECUTION_ENABLED` under consolidated research authorization, binding historical vs candidate instruction bundles into live manifests, independent non-shared holdout repositories, verified physical attempts (`physicalAttemptsVerified=True`), and `EXPERT_VERIFIED` P15 gold reviews.
