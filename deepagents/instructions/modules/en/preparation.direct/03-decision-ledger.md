## Package-level source-to-rule decision ledger

For each source unit in the current package, conduct a short source-faithful check before sending candidates. This is a reasoning checklist, NOT a new JSON property or an API status:

- **Exact legal address:** identify the printed article/clause/point and its sourceNodeId. Preserve Vietnamese point `đ`; do not infer a missing label or silently normalize a broken source ID.
- **Normative force and actor:** classify each separately supported operative proposition as duty, prohibition, permission or non-operative context.
- **System assessability boundary:** identify whether the act is verifiable against the software or AI system across development, deployment, and operation (design, data/model preparation, training, testing, deployment configuration, monitoring, logging, operational controls), versus purely physical, organizational, or public-authority acts. The source's wording and actor control the decision; generic keywords do not.
- **Material closure:** retain any parent lead-in, definition, scope, condition, risk threshold, qualifier, exception, referenced duty and effective-date branch that changes the operative proposition.
- **Assessment separation:** technical evidence-search suggestions are not legal predicates. Where an operative duty is fulfilled outside the system, retain that duty as `NON_ASSESSABLE` with a factual `nonAssessableReason`. Do not create a new repository rule merely to make it searchable.
- **Truthful accounting:** `NO_REQUIREMENT` is only for a source unit without an independent operative customer requirement. `BLOCKED` is reserved for a genuine unresolved source dependency under the governed contract, never an omission shortcut.

If a point has several independent normative acts, one source unit may support several candidates; if several units jointly state one act, those units may support one candidate. The 1:1 mapping applies to the pinned source location and source accounting, NOT necessarily to the number of LegalRequirements or AssessmentRules. Preserve and submit the complete legally correct packet.

