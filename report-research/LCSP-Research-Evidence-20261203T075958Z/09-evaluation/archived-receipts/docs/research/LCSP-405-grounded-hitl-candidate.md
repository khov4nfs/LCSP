# LCSP-405 — condition-grounded decision candidate

## Scope and evidence

Baseline: develop at 55b3e4b0f3bba69a80b3c0765004bd1a9dbf8893. The existing API validator already distinguishes ALL and ANY; the active root prompt and tool schema guidance previously suggested a single refuted condition sufficed. This candidate aligns registered English runtime, Vietnamese authoring source and fallback descriptions without adding a legal decision engine, changing contracts or relaxing lifecycle validation.

Legal authority remains the pinned official Vietnamese corpus, `deepagents/evals/corpora/vn-cong-bao-v1`. No foreign provisions or new gold labels are introduced. Reuse the shared P15 dataset and official HITL fixture; both review overlays currently have zero case reviews. The official HITL fixture has scripted waiting/resume expectations, not independently reviewed legal judgments.

## Question review rubric

For each investigated rule and stage, reviewer records the pinned provision/locator and source version, decisive condition_ref or criterion, accepted fact references, repo search bounds, contradictory facts, and whether resolving the gap could change the conclusion. Independently review the expected action (research, ask, conclude, unresolved), the material fact(s), and the observed action/question and post-resume conclusion. An acceptable question is necessary, answerable, external to the investigated repository, anchored, customer-safe and not already answered. Count redundant, immaterial or repo-resolvable requests as unnecessary. Never treat scripted answers as gold.

Required strata: sufficient facts; repo-resolvable missing fact; external missing fact; contradictory evidence; immaterial missing fact; unobtainable fact; ALL/ANY; negation; exception; existing negative controls. Only use source-backed, independently reviewed cases for legal quality metrics. Abstract logical checks are non-legal infrastructure tests.

## Before/after acceptance

Use the same repository snapshots, legal pins, reviewed case IDs and holdout split, model route/settings, prompt/skill versions, budgets and observation rubric; retain sanitized traces, costs, errors and manifests. Use the P15 scorer for applicability/compliance confusion matrices and macro-F1. For HITL action macro-F1 count missing predictions as misses; critical missing-fact recall = correctly addressed critical gaps / all reviewed critical gaps; unnecessary-question rate = reviewed unnecessary questions / all observed questions (report denominator and N/A for zero). Report paired results for every stratum and negative control. Do not promote on scripted scores or unknown reviewed labels.

| Evidence                                                          | Status                                     |
| ----------------------------------------------------------------- | ------------------------------------------ |
| Prompt/schema consistency                                         | Static candidate checks; regression added  |
| Scoped pytest and native checkpoint regression                    | Not executed in connector-only environment |
| Before/after independent holdout                                  | Blocked: empty review overlays             |
| Confusion matrices, HITL macro-F1, critical recall, over-ask rate | Not measured; no claim of improvement      |

No acceptance or deployment claim is made by this candidate.
