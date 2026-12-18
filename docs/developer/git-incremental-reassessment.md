# Git incremental reassessment

A reassessment compares repository snapshots pinned to exact commits. A monitored branch is resolved by the repository provider before the monitor records a change. The plan binds its base and target commits, legal evaluation date and rule set, then checks those inputs again at confirmation.

## Code impact and decision reuse

The planner uses the provider change set, the rule's accepted evidence and search coverage, and a dependency graph when it can verify one. Missing patches, incomplete comparisons, non-linear history and unresolved graph edges require conservative execution. Configuration, infrastructure and dependency changes are treated as potentially changing behaviour. Byte-equivalent renames and proven cosmetic changes can avoid execution when the remaining evidence checks pass.

| Code verdict | Result in enforced mode |
| --- | --- |
| `CLEAN` | A prior decision is a reuse candidate. It must still pass legal, business context and evidence checks. |
| `REBIND_REQUIRED` | The evidence must be found and bound at the target commit. A missing or ambiguous match sends the rule to Root. |
| `IMPACTED` | Execute the affected rule again. |
| `UNKNOWN` | Execute again because the comparison cannot establish safe reuse. |

`LCSP_CODE_REUSE_MODE` defaults to `SHADOW`. `OFF` executes changed-code rules without code-impact reuse. `SHADOW` records what could have been reused and runs the audit normally. `ENFORCED` allows eligible decisions to carry forward with their lineage. The code switch applies to code changes. Legal-only reuse follows the legal dependency and evidence checks.

## Rollout and metrics

Use the [code reuse promotion gate](code-reuse-promotion.md) before changing the default. Confirm gold-corpus recall, zero incorrect reuse and enough comparable shadow runs under the agreed promotion threshold. The promotion decision is made by an operator.

An administrator can read `GET /admin/reassessments/shadow-metrics`. Use `shadowComparisons` as the denominator for `incorrectReuseCount`. Review each mismatch and report `conservativeFallbackRate`. Separate cases that have no comparable decision or have yet to be compared when interpreting the results.
