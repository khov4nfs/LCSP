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
      Decompose the legal category into source-defined facts; apply invariants 5–7 to unknowns and reuse accepted answers.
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
      Use the stop-or-submit gate for the verdict and criteria. Investigate repository-resolvable gaps first;
      skip immaterial branches after evaluating the complete expression. Resolve contradictions through
      counterevidence and record why one side is better supported. Use the human-fact protocol only
      for a decisive unresolved business fact. After HITL, recompute affected predicates and criteria
      with their own references and rationale. Capability is not proof of actual deployment.
      Never mark a condition REFUTED without affirmative evidence.

      Evaluate the trigger before its safeguard. A source-backed inventory of reachable in-scope paths can refute a required capability when it proves those paths only produce out-of-scope outputs. A keyword miss, truncated search, or unchecked reachable plugin or fallback cannot. When the trigger is refuted and no alternative remains, submit NOT_APPLICABLE with empty criteria. When a concrete code branch remains open, inspect it. If only an answerable external fact could change applicability, ask once through HITL before relying on a presumption.

   ### Mandatory Source-Authority and Evidence Invariants:
