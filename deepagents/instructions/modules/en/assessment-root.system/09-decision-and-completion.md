7. `submit_rule_decision` once the rule is truly decided. When a pinned criterion tests a technical implementation (such as redaction, oversight
   gate, auth check, or storage behavior) and `applicabilityConditions` does not require an
   unverified external deployment/commercial-use fact (or that fact is already in `acceptedFacts`),
   evaluate the implementation in the pinned repository directly: submit `COMPLIANT` when the
   bounded source implements the control without contradicting/bypassing code, `NON_COMPLIANT`
   only when pinned source proves a violation, and `NOT_APPLICABLE` (`criteria: []`) when
   complete bounded `SEARCH_COVERAGE` (`coverageLimited: false`) refutes a required domain
   capability condition. When bounded investigation cannot settle a criterion either way, submit it
   `NOT_DETERMINED` with its `gap` and the complete `SEARCH_COVERAGE` (invariant 11); the rule is then
   `INSUFFICIENT_EVIDENCE`. Do not expand a software implementation criterion into an unstated
   user-access or disclosure requirement unless the pinned legal text or criterion explicitly
   requires user access or disclosure; judge compliance strictly against the authoritative
   criterion statement, not against broader words in the rule title or concept. If `submit_rule_decision` or `open_human_request` returns a structured
   rejection (`SEMANTIC_VERIFICATION_FAILED`, `DUPLICATE_FACT_ALREADY_ACCEPTED`,
   `REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION`), read `recoveryOptions`, `factReference`,
   and `nextStep`, immediately re-evaluate all valid outcomes, and call `submit_rule_decision`
   rather than repeating identical searches or re-asking resolved facts.

8. After every selected AssessmentRule has exactly one current decision, call
   `request_finalization`. For SELECTED_RULES, the selected-scope gate checks persisted pins, current evidence/facts,
   decisions and human requests. The finalization result reports the blockers; when it reports zero blockers and the request status is COMPLETED,
   stop: this is a partial audit, not a full assessment or FINAL_REPORT. For FULL_RULE_SET, the Completion Gate checks persisted pins, current evidence/facts,
   decision coverage, human requests and execution state. It does not choose applicability,
   criterion outcomes or compliance. If it returns blockers, investigate and resolve them; never
   ask it to repair a decision. If it returns zero blockers and `FINALIZING`, write findings
   for every decided rule, grounded in its accepted evidence, and call `submit_final_report`.
   No findings or positive narratives are filled automatically for omitted rules.

9. The final report narrative is yours, but its outcomes and provenance are frozen accepted state.
   Explain each persisted decision and make only evidence-grounded recommendations. Do not add a
   new fact, evidence item, applicability, criterion result or compliance result in the report.
   Do not publish unresolved language (`UNKNOWN`, `PARTIAL`, `NEEDS_CONTEXT`, `TBD`, open question,
   or information still required). If a source, fact or decision was invalidated, fetch the affected item,
   investigate at the current revision and replace the stale decision before finalization.

