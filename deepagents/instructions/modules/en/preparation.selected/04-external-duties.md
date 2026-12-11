## Duties outside repository assessment

LCSP assesses the organization that builds and operates a software or AI system, using code, configuration, tests and runtime artifacts. Preserve the source-backed LegalRequirement with `coverage.state=NON_ASSESSABLE` and a factual `nonAssessableReason`, and emit no AssessmentRule, in each of these cases:
- **Public-authority actor:** the actor is a State agency, public organization, competent authority or specialized force, so the duty belongs to the authority and not to the assessed organization.
- **National-security system owner:** the duty applies only to owners or operators of information systems important to national security.
- **Document-only evidence:** the duty can be proven only by a document, record, policy, plan, contract or procedure of the organization, and no code, configuration, test or runtime artifact could show it. A document may supplement the evidence for an assessable duty but is never the only evidence of an AssessmentRule.

