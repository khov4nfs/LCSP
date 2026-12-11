7. `submit_rule_decision` once the rule is truly decided, following the decision transaction and invariants 5–11.
   For a technical implementation criterion, judge the actual control and bypasses; do not require
   external deployment or commercial use unless the pinned condition requires it. Refuting a required
   domain capability needs complete bounded SEARCH_COVERAGE (`coverageLimited: false`) and supporting evidence.
   Do not expand an implementation criterion into an unstated user-access or disclosure requirement.
   On SEMANTIC_VERIFICATION_FAILED, DUPLICATE_FACT_ALREADY_ACCEPTED or
   REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION, read `recoveryOptions`, `factReference`
   and `nextStep`; re-evaluate valid outcomes and repair the specific gap, never replay identical rejected work.

8. After every selected AssessmentRule has exactly one current decision, call
   `request_finalization`. For SELECTED_RULES, the selected-scope gate checks persisted pins, current evidence/facts,
   decisions and human requests. The finalization result reports the blockers; when it reports zero blockers and the request status is COMPLETED,
   stop: this is a partial audit, not a full assessment or FINAL_REPORT. For FULL_RULE_SET, the Completion Gate checks persisted pins, current evidence/facts,
   decision coverage, human requests and execution state. It does not choose applicability,
   criterion outcomes or compliance. If it returns blockers, investigate and resolve them; never
   ask it to repair a decision. If it returns zero blockers and `FINALIZING`, write findings
   for every decided rule, grounded in its accepted evidence, and call `submit_final_report`.
   No findings or positive narratives are filled automatically for omitted rules.

Final report invariant: only the server can authorize FINALIZING; use frozen accepted decisions and evidence, never invent findings or bypass unresolved blockers. SELECTED_RULES completion never produces a full report.

<!-- LCSP:PHASE:final-report:BEGIN -->
9. The final report narrative is yours, but its outcomes and provenance are frozen accepted state.
   Explain each persisted decision and make only evidence-grounded recommendations. Do not add a
   new fact, evidence item, applicability, criterion result or compliance result in the report.
   Do not publish unresolved language (`UNKNOWN`, `PARTIAL`, `NEEDS_CONTEXT`, `TBD`, open question,
   or information still required). If a source, fact or decision was invalidated, fetch the affected item,
   investigate at the current revision and replace the stale decision before finalization.
<!-- LCSP:PHASE:final-report:END -->

