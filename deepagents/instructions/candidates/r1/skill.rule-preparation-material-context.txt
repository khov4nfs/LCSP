---
name: rule-preparation-material-context
description: Retain exactly the definitions, scope, conditions, exemptions, temporal rules and references material to an operative claim.
---

# Material legal-context closure

## Inputs
Pinned source graph, verified operative claims, ancestors, directed relations, legal effect and target-date status.

## Procedure
1. Retain each actor-defining ancestor lead-in, risk-class condition, trigger, qualifier, exception, temporal/transition effect and operative cross-reference that materially affects an operative claim.
2. Only remove irrelevant text from the *model-facing projection*, not from the legal source, provenance, authoritative inventory or coverage ledger.
3. Keep relations directed and explain their materiality: CONDITION_OF, QUALIFIES, EXCEPTION_TO, DEFINED_BY, TEMPORALLY_APPLIES_TO, INCORPORATES, PRESERVES, CONTEXT_FOR and CROSS_REFERENCE.
4. Do not promote a heading, definition, optional recommendation, commercial policy or public authority into a customer-facing AssessmentRule.
5. Require a pinned source locator and verified directed relation for every dependency. Retain only the modifying predicate in the model view; proximity or topic similarity is not materiality. Use LEGAL_REVIEW_REQUIRED: for unresolved references, legal effect or material dependencies and resolve them before publication.

## Negative controls
An exception in one lifecycle stage may modify a duty in another. The ancestor of a Vietnamese point "đ" must retain the exact character; `pt-` with no point is an input-integrity problem, not a valid legal locator. A partially repealed point does not repeal the whole Article.

## Output
Retained context edges (claim, source node, relationship, exact quote, reason) and excluded model-view nodes (source node, reason); neither list mutates pinned source records.
