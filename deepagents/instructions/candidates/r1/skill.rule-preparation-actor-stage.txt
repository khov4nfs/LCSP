---
name: rule-preparation-actor-stage
description: Resolve legal addressees, regulated acts, lifecycle stages and system assessability from pinned source.
---

# Legal actor and activity-stage classification

## Inputs
Use the pinned LegalSourceVersion, exact source nodes and quotes, canonical Điều/Khoản/Điểm, material ancestors, conditions, exceptions and references. Scope is server-owned; do not access customer repositories or assessments.

## Procedure
1. Extract the actor, modality, act, object, trigger and timing for each operative proposition. Distinguish developer, provider, deployer, user, public authority and commercial manufacturer using source language.
2. Identify the actual lifecycle stage: design, data/model preparation, development, testing, integration, deployment, operation, use or other regulated activity. A pre-use provider obligation can require built-in safeguards; stage alone does not decide assessability.
3. Determine REPOSITORY_VERIFIABLE, EXTERNAL_FULFILLMENT, MIXED or NON_ASSESSABLE using the governed claim contract. For MIXED retain both repositoryObservableAspect and externalFulfillmentAspect. Keep independent actor/action branches; retain every material context dependency.
4. Record exact support and the rationale for actor, activity and assessability. Use LEGAL_REVIEW_REQUIRED: for unresolved legal meaning; do not invent a legal actor or normative act.

## Passive-voice addressee and supervision check
A system “is supervised through reports, sampling or independent assessment” may describe a public oversight procedure. Read the source-defined actor and lead-in. Do not shift report creation or retention to the supervised entity or infer a software requirement from a method of inspection. A source-stated system duty may be assessed across any lifecycle stage.

## Negative controls
- A reference to national infrastructure does not establish a private developer duty.
- A post-release system control remains assessable if the source supports it and system artifacts can establish it.
- A duty performed only by an external organization remains in the legal ledger without an AssessmentRule.
- Topical proximity does not establish a material context relation; preserve exact directed links.

## Output
Review the sourceNodeId, canonical locator, source quote, actor, action, modality, stage, assessability and material context. The governed authoring tools own persisted fields, coverage and validation. The skill supplies methodology, not legal authority or activation permission.
