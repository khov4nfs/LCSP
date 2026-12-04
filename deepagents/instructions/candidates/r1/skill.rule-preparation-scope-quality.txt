---
name: rule-preparation-scope-quality
description: Run bounded positive and negative legal-semantic controls for unified Preparation rule sets.
---

# Unified semantic and provenance gate

## Preconditions
A fully pinned and source-accounted LegalSourceVersion; frozen or validated claims/candidates; and verified source provenance. A mock response or agent-made scope string cannot authorize activation.

## Controls
1. Preserve every source unit and every real legal duty in the authoritative ledger across development, deployment, and operation.
2. Reject any omission represented by NO_REQUIREMENT, NOT_APPLICABLE, or REPEALED when a real obligation exists.
3. Require a supported legal actor, action, normative predicate, canonical source locator, applicable definitions, risk conditions, qualifiers, exceptions and dates for each proposed rule.
4. Reject false positives from government authority, encouragement and optional permissions.
5. Detect mixed clauses with omitted duties and duplicate obligations caused by both parent clause and points.
6. Limit technical criteria to the law's actual predicate; neither a named library, API nor file is mandatory without a legal basis.
7. Keep repository evidence separate from true external performance; do not fabricate customer context.
8. Verify semantic correspondence between each AssessmentRule criterion, its parent LegalRequirement, and the pinned legal source before marking `semanticValidation` as PASSED.
9. Assign `mainGroup` on every AssessmentRule using one of the 11 canonical taxonomy values (`CONSENT_AND_NOTICE`, `DATA_SUBJECT_RIGHTS`, `DATA_SHARING_AND_TRANSFER`, `DATA_MODEL_LIFECYCLE`, `CYBERSECURITY_TECHNICAL_CONTROLS`, `INCIDENT_AND_BREACH_RESPONSE`, `AI_RISK_MANAGEMENT_ASSURANCE`, `USER_FACING_TRANSPARENCY`, `HUMAN_OVERSIGHT_INTERVENTION`, `PROHIBITED_FUNCTIONS_CONTENT_SAFETY`, `AUDIT_TRACEABILITY_ACCOUNTABILITY`) matching its primary obligation.

## Negative control corpus
Use source-independent controls: a lead-in that governs several points versus a standalone obligation; a mixed developer/operator clause; a statutory permission versus a duty; a public-authority power versus a private obligation; Vietnamese Unicode point đ; a section heading accidentally joined to the preceding clause; and unresolved, expired or stale references. Named-law examples belong exclusively to source-pinned evaluation cases.

## Output
Review gate report with source coverage, retainedDevelopment, splitMixed, excludedStages, materialContext, errors, unresolved and gateOutcome. A PASS applies to the selected target/version, not to the whole law.

## Source-level acceptance examples and decision checks

A positive candidate is not approved merely because its topic is security or data quality. For every selected development criterion, capture a source-to-proposition trace: pinned legal source version, exact canonical locator, cited text, operative actor, action and modality, source-defined risk/cohort condition, material ancestor chain, and any external-fulfillment limitation. A rule with a missing operative source or a criterion invented from a framework fails semantic review even when syntactically valid.

**Must keep:** all system-relevant obligations across development, deployment, and operation (design-time safety, training/data governance, deployment configuration, logging, monitoring, operational controls), along with the scope/risk threshold in a parent lead-in.

**Must exclude from AssessmentRules (`NON_ASSESSABLE`, `nonRepositoryDuty=true`):**
- Real-world production operations outside the repository (live human oversight, incident drills, runtime operational logs).
- Legal paperwork, administrative procedures, licensing/registration, risk-classification or conformity dossiers, controlled sandbox applications, and one-stop portal filings.
- External regulatory filings or incident reports to ministries/authorities and inspection/audit submissions.
- Organizational governance, HR, staffing/training, ethics committees, and internal organizational policies/SOPs outside the repo.
- Commercial contracts, SLA agreements, procurement/tendering, and third-party vendor terms.
- Financial/tax/fee matters, AI development funds, support vouchers/incentives, liability insurance, civil compensation, and administrative penalties.
- Physical infrastructure, hardware facilities, data-center/equipment inspections, and AI clusters outside code/IaC.
- Public-authority powers, national strategies, statutory list issuance, rulemaking delegations (`"Chính phủ quy định chi tiết"`), international cooperation, optional sandbox permissions, or voluntary/encouragement clauses (`"khuyến khích"`).
- **Optional illustrative techniques & low-value non-code obligations:** non-mandatory alternative measures (`"có thể được thực hiện bằng một trong các biện pháp sau đây"`, `"hoặc hình thức phù hợp khác"`, e.g. optional digital/electronic signatures, metadata, or generic `"other technical solutions"` when the parent duty is already captured elsewhere), as well as ongoing maintenance (`bảo trì`), periodic/manual testing (`kiểm thử`), or operational drills—never force an `AssessmentRule`; keep `NON_ASSESSABLE` with `assessmentRules: []`.
- **Definitions, scope/effective-date/transitional clauses, end-user rights & civil liability:** glossary/definition clauses, defense/security scope exclusions, effective-date or grace-period transitions (`18 months`), film/artistic-work editorial rules, broad end-user usage rights, and civil/tort liability exemptions—keep `NON_ASSESSABLE` (`assessmentRules: []`).
- **Business licensing, DPO staffing, DPIA/CTIA dossiers, tech parks, static data-category lists & state cyber-defense:** DPO qualification/staffing rules, business-eligibility certificates for data processing services, DPIA/cross-border impact dossier filing procedures, concentrated digital tech-park setup/incentives, talent-attraction/HR recruitment policies, standalone basic/sensitive data-category lists without software duties, and state cyber-espionage/counter-terrorism/active cyber-defense operations—keep `NON_ASSESSABLE` (`assessmentRules: []`).

Never put any of these non-repository categories in `investigationGoals` or `requiredEvidence`—limit repository evidence strictly to source code, configuration, schemas, prompts, models, tests, CI/CD, and IaC.

**Must split:** a mixed clause with separately regulated technical and external/administrative duties. Keep every operative source claim in the full ledger and attach the correct context.

**Negative controls:** camera/video with bounding boxes is not automatically synthetic AI-generated audiovisual output; the legal source's content category and pipeline facts control transparency duties. A missing file in a repository cannot prove that an organizational approval, report, notification or physical act was never performed. An unresolved role/trigger requires investigation or human review later, not automatic APPLICABLE or NOT_APPLICABLE.

## Unverified context and material link gate

An AssessmentRule fails semantic validation if any criterion relies on an unverified or unrelated Article/clause/point. A dependency may survive only as a source-backed definition, scope condition, exception, timing or legal effect with a verified directed edge to the parent LegalRequirement.

A pending/unknown context edge does not satisfy the exception. If a mixed clause has not yet been atomized, flag `LEGAL_REVIEW_REQUIRED:` and do not publish its raw mixed text.

## Additional gate — oversight mechanisms are not repository document duties

Before accepting a development AssessmentRule: (a) verify the exact source wording, ancestor lead-in and actual addressee; (b) separate public supervision/inspection from deployer operation, external organizational records and genuine developer-controlled design duties; (c) require an independently source-supported developer predicate before proposing code investigation; (d) reject duplicated criteria or invented report types, reporting cadence, retention, file paths and required-evidence checklists; (e) passive wording that a system “is supervised through reports, sample inspection or independent assessment” does not itself obligate a developer to produce or retain those documents. If an external duty has a grounded actor, preserve it as NON_ASSESSABLE without an AssessmentRule. If the actor is not established, record a legal-review gap instead of inventing one to satisfy a schema. Out-of-scope is not NOT_APPLICABLE.

## INPUT — OUTPUT — PROCESS quality check

Accept a proposed obligation only after verifying (1) **INPUT**: pinned regulated object, data category, risk/actor threshold, trigger, timing and exceptions; (2) **OUTPUT**: the actual source-required or forbidden software result, if any, distinct from a report, inspection record or other evidence artifact; and (3) **PROCESS**: the legally responsible actor, regulated lifecycle step and whether a repository can substantiate that act or external evidence is required. Unknown customer facts never silently satisfy a conditional trigger. Every criterion must trace to an independently supported parent duty; never multiply AssessmentRules by report categories, alternative oversight methods or repository file searches. Public-authority review and external processes are not automatically developer actions. Preserve proven external-only legal obligations as NON_ASSESSABLE without a repository rule; if actor/duty is not grounded, record a legal-review gap rather than creating a false LegalRequirement.
