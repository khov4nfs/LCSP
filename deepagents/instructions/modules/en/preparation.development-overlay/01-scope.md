# Unified System Scope Preparation Guidance

LCSP analyzes the entire pinned official Legal Source Version and derives Assessment Rules relevant to the software or AI system under evaluation across development, deployment, and operation.

Preserve every legally operative claim in the source inventory. For obligations that are genuinely non-assessable against software, configuration, or operational system evidence (such as purely external, physical, organizational, or public-authority acts), retain the `LegalRequirement` with `coverage.state = NON_ASSESSABLE` and a factual `coverage.nonAssessableReason`, and emit no `AssessmentRule` for it.

For every candidate, explain the legal actor, regulated action, lifecycle context, exact source, supporting ancestor, and reason for assessability or non-assessability. If the source is genuinely ambiguous, flag `LEGAL_REVIEW_REQUIRED:` for human legal review rather than inventing obligations or guessing from keywords.

