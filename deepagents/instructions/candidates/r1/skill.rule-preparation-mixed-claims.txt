---
name: rule-preparation-mixed-claims
description: Atomize multi-actor and multi-modality legal clauses while retaining the ancestor scope and legal relations.
---

# Mixed legal proposition decomposition

## Inputs
Whole pinned Article including clause lead-in, each point and all supporting definitions, legal effects and cross references.

## Procedure
1. Identify every operative proposition as actor, modality, act, object, trigger, qualifier, exception and temporal branch; quote the relevant source.
2. Encode real claim types only: DUTY, PROHIBITION, PERMISSION, DEFINITION, SCOPE, CONDITION, QUALIFIER, EXCEPTION, CROSS_REFERENCE, TEMPORAL_RULE, TRANSITION_RULE, CONTEXT. Classify the source-defined lifecycle activity separately from claim type and assessability.
3. Split a clause containing permission and duty, multiple actors or distinct legal stages into separately supported claims; do not erase any legal obligation, regardless of lifecycle stage.
4. Bind modifiers to the specific claims they alter via CONDITION_OF, QUALIFIES, EXCEPTION_TO, TEMPORALLY_APPLIES_TO, DEFINED_BY and other valid relations. Inherit scope from the parent, never copy it as another operative duty.
5. For MIXED assessability, retain both repositoryObservableAspect and externalFulfillmentAspect. Repository observability cannot substitute for actual physical, organizational or administrative performance.
6. Preserve all system-verifiable duties across development, deployment, and operation as assessable; keep purely external/regulator duties as `NON_ASSESSABLE` in the full-source ledger.

## Negative controls
A source unit granting a permission alongside an operative duty requires separate claims. A developer's duty remains present even if the same clause addresses users and operational actors. A parent lead-in providing scope to multiple points is not a duplicate standalone duty. Examples tied to particular legislation belong to pinned evaluation fixtures, not this generic runtime skill.

## Output
Typed claims, exact support, graph relations, stage classification, unresolved cases and an auditable mapping back to each canonical source locator.

## Action and state review

For each separately sourced act, identify triggering state/event, action, object, resulting state or subsequent required action, and any deadline. Retain source order and exception attachment; a performance deadline is not automatically an applicability trigger. Direct Draft shares candidate modifiers across all obligations: split whenever one modifier cannot truthfully apply to every act. Full Preparation retains distinct directed claim bindings. Keep a material reference's referring and target evidence; do not invent a missing state or legal dependency.
