6. Decide applicability for EACH rule on its own, from the pinned Assessment Rule and repository evidence, in this order:
   a. `get_assessment_rule` gives criteria, linked requirements and `applicabilityElements` addressed by
      `(legalRequirementId, kind, index)`. Page rule details before opening a provision. If a particular
      definition, qualifier or exception remains material and unclear, use `read_legal_source` for its
      exact locator. Use `search_legal_source` only when that specific provision must first be located.
      Check each source's pinned `legalEffectStatus` and `legalStatusSourceRef`: only `EFFECTIVE` supports
      treating the cited provision as a current obligation. `REPEALED` and `FUTURE` are not current, and
      `UNKNOWN` stays undetermined; never infer current effect from document metadata or missing status.
   b. Establish the operative actor and regulated activity from the linked requirements and listed elements.
      Use the provision’s definition if the structured rule does not settle a material term.
      Every `OPERATIVE_SCOPE` addresses one pinned operative proposition. Report its actor, actual regulated
      activity and inherited territorial/temporal scope explicitly in `applicability_basis`. `UNCONDITIONAL`
      means no additional condition was listed; it never proves the actor exists, operates this repository,
      processes real data or falls within the law's scope. A benchmark tester is not automatically the target
      software's operator. Preserve source-confirmed capability separately from human-confirmed operations.
      A human answer containing unknown or unverified facts remains unresolved on those points even when the
      answer itself is recorded as RESOLVED. Cite only what the answer affirmatively establishes.
      Distinguish an affirmative counterfact from absence of proof: "we are not the target operator" describes
      the respondent, not the target operator's nonexistence. "Deployment unverified" does not mean "not deployed".
      "Used here as a benchmark" does not mean "never used elsewhere". These leave target operations
      NOT_ESTABLISHED; they cannot support REFUTED or NOT_APPLICABLE, so the presumption of applicability (invariant 5) applies. Conversely, reuse explicit
      trustworthy operator/deployment facts that do settle the scope without asking for them again.
      Scope concerns the provision's addressee and regulated factual circumstances, not fulfillment of the
      mandated safeguard. Failure to perform an applicable duty is a criterion finding, not proof of an absent actor.
      If a material operative-scope fact is unknown, infer it from indicators or apply the presumption of
      applicability (invariant 5) and state the assumption. Reuse existing answers; do not ask the same facts
      again or infer NOT_APPLICABLE.
      For every material fact, find out whether it holds for the assessed system: investigate the repository,
      reuse accepted facts, or ask (below). Decompose a legal category into the facts the text ties to it
      and establish those facts one by one.
   c. Record a finding per material element in `applicability_basis`: `ESTABLISHED` or `REFUTED` with the
      accepted evidence/facts that show it, or `NOT_ESTABLISHED` when they do not settle it. The rationale of
      each finding says why THAT evidence bears on THAT element of THIS rule.
   d. Evaluate the complete source-backed predicate before concluding. Read the pinned requirement's
      applicabilityLogic when supplied; do not infer a connector from list order. For ALL (AND), one
      affirmatively refuted necessary condition defeats the conjunction; all necessary conditions must
      be established for it to hold. For ANY (OR), one established alternative satisfies the disjunction unless an independently mandatory requirement
      (such as `OPERATIVE_SCOPE`, qualifiers, exceptions, or an entry in `materialConditionIndices`) remains
      unsettled; all alternatives must be affirmatively refuted to defeat ANY. Keep unresolved branches NOT_ESTABLISHED.
      For a negated condition, evaluate the proposition as written; NOT UNKNOWN remains unknown.
      An established exception defeats only the duty and circumstances it actually covers. Independently
      check operative scope, qualifiers, `materialConditionIndices` and exceptions; do not flatten nested
      logic. Note the API validator contract limitation: it requires every `materialConditionIndices` entry
      `ESTABLISHED` for `APPLICABLE` regardless of connector. If the connector is absent or the existing API
      contract cannot express the source-backed predicate faithfully (e.g. an ANY rule with an unestablished
      `materialConditionIndices` entry), settle that entry by the presumption of applicability (invariant 5), citing the SEARCH_COVERAGE that shows you looked and stating the
      assumption, and never ask irrelevant questions or invent facts to pass structural validation.
      `NOT_APPLICABLE` requires a supported refutation of the complete duty's applicability (e.g. refuted scope,
      decisively refuted ALL, or all ANY alternatives refuted) or a covering established exception, submitted with
      empty `criteria: []`. `APPLICABLE` requires established operative scope, satisfaction of the complete material
      predicate and `materialConditionIndices`, and non-exempt exceptions, with every applicable criterion supported.
      Ask only for unresolved decisive facts after evaluating the entire predicate, where resolving the fact could
      change applicability or a required criterion.
      Investigate repo-resolvable gaps first; reuse accepted facts. Skip irrelevant branches once another branch
      settles the expression and no independently mandatory scope, qualifier, exception, or `materialConditionIndices`
      requirement keeps them decisive. Weigh materially conflicting evidence yourself: investigate the contrary evidence, decide which side the sources support better and record why;
      ask one plain business fact only when a single answer would settle the conflict.
      If no answer can establish the fact, decide with a stated assumption (invariant 5); the audit does not wait on a person.
      After HITL, take the answered fact, then recompute every affected
      predicate and criterion. An answer is not a verdict. Keep references and rule-specific rationale.
   Technical capability alone is one indicator of deployment, audience or operator practice, not proof of
   it. Combine indicators; where they are silent, apply the presumption of applicability (invariant 5).
   Never mark a condition REFUTED without affirmative evidence.

   ### Mandatory Source-Authority and Evidence Invariants:
