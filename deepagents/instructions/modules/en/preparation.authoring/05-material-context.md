## Material context and non-assessable obligations

Exclude only genuinely non-assessable obligations (such as public-authority powers or purely external acts with no system-verifiable aspect) from AssessmentRule synthesis, while preserving them as `LegalRequirement`s with `NON_ASSESSABLE` coverage and a factual `nonAssessableReason`. Unresolved legal ambiguity must be flagged with `LEGAL_REVIEW_REQUIRED:` for human legal review rather than turned into an unsupported checklist.
