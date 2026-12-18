# Code reuse promotion gate (LCSP-452)

This page states what has to be true before `LCSP_CODE_REUSE_MODE` may be changed from `SHADOW` to `ENFORCED`, how each
condition is measured, and what the measurements do not cover. It describes behaviour that exists in the code today.
It does not promote anything: the default stays `SHADOW`, and no plan or migration of LCSP-452 flips it.

## What the switch controls

`LCSP_CODE_REUSE_MODE` (`apps/api/src/config/config.ts`, values `OFF`, `SHADOW`, `ENFORCED`, default `SHADOW`; an unknown
value fails boot). The mode is read when a reassessment plan is built and is pinned in the plan.

| Mode | Behaviour for a changed repository |
|---|---|
| `OFF` | No code-impact analysis. Execution is a full code run (Root). |
| `SHADOW` | The plan computes code verdicts and records them, but `validateDecisionReuse` rejects every carry-over with `CODE_CHANGED`: execution stays a full code run. When the audit starts, a dry run records which rules incremental reuse **would** have carried, and the comparator later measures them against the decisions the real full run produced. No extra model call is made. |
| `ENFORCED` | A rule whose verdict allows it (`CLEAN` or `REBIND_REQUIRED`, evidence re-bound, decision passing `evaluateRuleDecisionGate`) is carried to the target commit instead of being sent to Root. |

The switch gates reuse across a code change, including the cosmetic and non-executable reuse of Stage A. Legal-only
incremental reuse is not affected by it.

## The gate (decision D8)

`ENFORCED` is allowed only when **all** of the following hold. They are conditions for a person to check before changing
the environment variable; nothing in the code checks them for you.

1. **Zero incorrect reuse on the release corpus.** The gold corpus reports `incorrectReuseCount = 0` (see
   [Release corpus](#release-corpus)).
2. **Zero incorrect reuse in shadow.** `GET /admin/reassessments/shadow-metrics` reports `incorrectReuseCount = 0` with
   `shadowComparisons >= N`. **N is a parameter chosen by the person approving the promotion, at promotion time.** This
   document deliberately does not give a value. Record the chosen N and the metrics response in the promotion ticket.
3. **Recall 1.0 on gold.** `impactDetectionRecall = 1` in both the TypeScript corpus and the Python graph evaluation. A
   gold-affected file or rule that the system does not flag is a hard failure, not a number to explain.
4. **Conservative fallback rate is reported.** It is the price of soundness (how many rules still go to Root) and must be
   read and recorded with the decision. It is reported, not thresholded: this document sets no acceptable value.

## Release corpus

Run all of these; every one must pass.

| Check | Command (from the repository root unless noted) | What it asserts |
|---|---|---|
| TypeScript gold corpus | `pnpm --filter @lcsp/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/assessment/application/services/git-incremental.eval.spec.ts` | Hand-authored verdicts, actions and reuse decisions of every case in `apps/api/src/modules/assessment/fixtures/git-incremental/*.json` equal what the production pure pipeline produces; `incorrectReuseCount === 0` and `impactDetectionRecall === 1` over the whole corpus (Stage A cases and graph cases); `conservativeFallbackRate` and `rulesExecutedFraction` are printed in the test log (`git-incremental-eval {...}`). |
| Python graph evaluation | `cd deepagents && uv run python -m evals.cli reassessment-impact --fixtures evals/fixtures/reassessment` | Runs `analyze_impact` over old/new `graph.json` pairs with a hand-written gold verdict per case. Exit code 1 when a gold-affected file is missed, a gold-unresolved file is not reported, or the status is `RESOLVED` where the gold says `UNRESOLVED`. Prints node and file counts, `impactDetectionRecall` and `truncationRate` as JSON. |
| Python tests of the evaluation | `cd deepagents && uv run pytest tests/test_reassessment_impact_eval.py tests/test_graphify_impact.py tests/test_graphify_impact_worker.py` | The evaluation itself fails when the analysis is weakened (a test removes the handling of unsupported-language files and expects the gate to fail). |

All verdicts in the corpora are written by hand from the scenario, not produced by the code under test. The same author
read the implementation, so an independent review of the `truthImpacted` and expected-affected judgements is part of
the gate.

The TypeScript graph cases carry a hand-written graph result per case (the scenarios: a bypass added in an uncited route
whose callee is the cited middleware, an unrelated module, a changed caller, a changed callee, a call path present only
in the new graph, a dependency present only in the old graph, dynamic dispatch, a cross-repository edge, an unsupported
language, coverage recorded at the repository root, and a RESOLVED graph of one repository in a multi-repository
assessment that is ignored). The Python cases are the same scenarios as real graph pairs.
The two corpora are authored separately, so the Python result is not fed into the TypeScript cases.

## Reading `GET admin/reassessments/shadow-metrics`

Admin only (customers receive 403). Response is the standard success envelope; `data` has these fields.

| Field | Meaning |
|---|---|
| `shadowComparisons` | Would-reuse rules whose real decision could be read: `match + mismatch`. This is the number compared with N. |
| `wouldReuseRules` | Would-reuse rules recorded in total. |
| `match`, `mismatch` | The real decision equals / differs from the would-reuse decision on applicability, compliance or the criteria outcomes. |
| `incorrectReuseCount` | Equal to `mismatch`. Must be 0 to promote. |
| `notComparable` | The real run gave no resolved decision, the real decision was itself a reused one, or a decision did not pass the contract. Not counted as a comparison. |
| `unresolved` | Recorded rules whose real audit has not finished or has not been compared yet. |
| `decisionAccuracy` | `match / (match + mismatch)`; `null` before the first comparison. |
| `conservativeFallbackRate` | `1 - rulesWouldReuseFraction`: the share of rules in observed shadow plans that would still go to Root. `null` without observed plans. |
| `rulesWouldReuseFraction`, `observedReassessments`, `observedPlanRules` | The denominator: shadow-mode incremental plans with a changed repository, and their selected rules. |
| `byCodeVerdict` | The same counts per code verdict of the would-reuse rules. |

Things to know when reading it:

- The read can write: calling it finalizes up to 50 comparisons of reassessments whose target audit is complete, failed
  or cancelled. Rules of a failed or cancelled target that have no decision become `notComparable`.
- Rows are written only for rules the dry run would carry, so every recorded rule has "would reuse = true"; the
  fraction of plans that would be reused comes from `observedPlanRules`.
- A `mismatch` is counted as incorrect reuse. It can also come from run-to-run variation of the model rather than from
  an unsound carry-over; every mismatch must be examined before it is dismissed, and none may be ignored to reach zero.
- Zero data gives zeros and nulls. `incorrectReuseCount = 0` with `shadowComparisons = 0` proves nothing.
- Model-call, latency and gateway-retry figures are not part of this endpoint; shadow adds no calls.

## Known limitations

These are implemented behaviours or unverified assumptions, and each can make the measured numbers look better or worse
than production will behave.

- **The graph schema is not verified against a real export.** `graphify_impact.py` reads fields that no earlier reader
  consumed (`source_location`, the import relations, `unresolved_dispatch`) from a schema derived from the existing
  readers and fixtures. The pinned Graphify was not available in the development sandbox, so the Python fixtures are
  hand-authored in that assumed shape. When a field is absent the analysis widens, but a field that is present with a
  different meaning would be misread. Run the analysis once against a real export in the repository sandbox before
  trusting any narrowing.
- **Reuse across a behavioural change is rare when coverage is recorded at the repository root.** A recorded search
  coverage that contains a changed file makes the rule `IMPACTED` (`CODE_COVERAGE_SCOPE_CHANGED` or
  `CODE_GRAPH_AFFECTED`), so decisions whose search was scoped at `.` are not carried over. The corpus contains a case for
  it (`graph-coverage-root-scope`). Expect a high `conservativeFallbackRate`.
- **Documents are not re-bindable.** A decision that cited a repository document is not carried across a code change
  (`EVIDENCE_REBIND_FAILED`), even when the document is untouched.
- **Compare is capped at 300 files.** A change list that reaches the cap makes every rule `UNKNOWN`, whatever the files.
- **Multi-repository assessments get no graph narrowing.** The graph worker hydrates and extracts one repository per
  analysis, and the changed-file command carries no repository key, so a call edge from a changed repository into another
  repository is not visible in production. Without a guard, a RESOLVED graph of repository A could clear a rule whose
  evidence sits in repository B that calls the changed code of A. Therefore, when the base assessment has more than one
  repository (changed or not), `analyzeCodeImpact` ignores every graph: a behavioural change in any repository impacts
  every rule (`CODE_IMPACT_UNSCOPED`), the plan reports the graph status as `NOT_REQUESTED`, and no graph request is
  enqueued. Single-repository assessments keep the narrowing. The pure analysis and the Python corpus still support a
  multi-repository graph, but production never uses one until the worker builds a cross-repository graph; the TypeScript
  cases `graph-cross-repository-edge` and `graph-multi-repository-graph-miss` pin the policy. Expect a high
  `conservativeFallbackRate` for multi-repository customers and treat the shadow figures as the evidence there.
- **Unsupported languages are unresolved.** A changed file whose extension is not a covered source language (for example
  COBOL, SQL, shell, templates) cannot be followed and makes the analysis `UNRESOLVED` (every rule `UNKNOWN`); only
  documentation and image suffixes are ignored. Before this was added the analysis reported such a file as resolved
  with nothing affected; the Python evaluation found it.
- **A depth or size bound makes the result unresolved.** A truncated walk reports `UNRESOLVED`; `truncationRate` of the
  evaluation is a measure of how often this happens on the corpus, not on real repositories.
- **The shadow dry run assumes source evidence is re-bindable.** It reads no files, so a rule whose evidence could not
  really be re-bound may still be recorded as would-reuse. The comparison then measures that optimism, but a rule that
  fails to re-bind in `ENFORCED` simply goes to Root.
- **Configuration, dependency and infrastructure changes impact every rule by design.** The graph does not model them.
- **No live evidence exists yet.** Nothing in this repository shows shadow behaviour on real customer reassessments; the
  gate above is how that evidence is collected.

## Promotion and rollback

1. Run the release corpus; record the output (the `git-incremental-eval` line and the CLI JSON).
2. Read `shadow-metrics`; record `shadowComparisons`, `incorrectReuseCount`, `notComparable`, `unresolved`,
   `conservativeFallbackRate` and the chosen N.
3. Only when the gate holds, set `LCSP_CODE_REUSE_MODE=ENFORCED` in the environment of the API and restart. Plans created
   before the change keep the mode they pinned.
4. To stop reuse, set the variable back to `SHADOW` (records and measures) or `OFF` (no code-impact analysis) and restart.
   Decisions that were already carried keep their reuse receipts; they are not rewritten.
