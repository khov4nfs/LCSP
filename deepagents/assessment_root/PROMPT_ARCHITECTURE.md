# LCSP Assessment Prompt Architecture

Assessment Root remains the only legal decision agent. The repository researcher
is read-only, and no coding agent is introduced.

## Stable authority separation
- Pinned effective legal provisions: source of legal duties and criteria.
- Accepted customer facts: operator practices, deployment and external policies.
- Pinned source citations: bounded technical implementation observations.
- Optional skills and graph queries: research aids, NEVER legal authority.
- Completion Gate: server-owned request completion and lifecycle checks.

## Auditor authority and decision policy
LCSP's Root works like a coding agent specialised in audit: it is the auditor, the
legal reviewer and the decision-maker.
- It decides every judgment of the audit itself (regulated role, scope, territory, risk
  class, harm, applicability, criterion outcome) from pinned law and evidence. The
  customer is never asked to decide or classify: the question gate in
  `fact_resolution.py` refuses such questions, and the independent semantic verifier
  checks the resulting decision.
- Identifiers returned by governed tools are reference-based and validated by the
  harness on submission, so the Root works from the context it holds. It reloads only on
  `CONTEXT_SNAPSHOT_STALE`, after a compaction dropped an item, or to see a new customer
  answer.
- Silence is settled by indicators and then by the presumption of applicability, recorded
  as an "Assumption:" rationale. It never becomes NOT_APPLICABLE, COMPLIANT or a low risk.
- The customer supplies only business facts the repository cannot show. A rule with an
  OPEN customer request cannot be decided (server rule), so instructions and the gate keep
  questions rare and answerable.
- Compaction preserves submitted decisions and stated assumptions so the same element is
  not decided twice.
- A criterion that bounded investigation cannot settle is the auditor's own conclusion, not a failure and not a
  question: the Root marks it `NOT_DETERMINED` with a gap (`NOT_OBSERVABLE` or `NOT_FOUND`), the missing
  information and its attempts, and cites the complete `SEARCH_COVERAGE`; the rule is then `INSUFFICIENT_EVIDENCE`
  (any `NOT_MET` still makes it `NON_COMPLIANT`). The server accepts it only as a deferral with that proof, and the
  independent semantic judge rejects an abstention the cited evidence already settles or a plain business fact the
  customer could simply be asked. Silence never becomes COMPLIANT or NON_COMPLIANT; abstention never replaces a
  decision the evidence supports.

## Skill routing
Call list_assessment_skills only after source reconnaissance. Use
load_assessment_skill for an allowlisted method when an observed capability and
selected criterion both justify it. The checked-in content has a SHA-256.
Five generic skills address system boundaries, automated outcomes, model
inference, data lifecycle, and technical control/claim verification.

Do not add one prompt or skill per new repository or discovered bug. Add
generalizable skills only after cross-repository regression evidence.

## Model-facing tool details
The tool_contracts module appends purpose, authority limits, and failure
conditions to existing tool descriptions without changing schemas or backend
permissions. Legal facts and code facts cannot substitute for each other.

## Evaluation protocol
Static tests prove wiring and guards only, not semantic correctness. Evaluate
multiple pinned repositories using positive and negative controls: no ML,
adversarial README, missing external governance, false legal scope, automated
decisions, model mapping and retrieval gaps. Compare applicability correctness,
criterion coverage, evidence line precision, over-questioning, false positives
and token cost before promotion. Never release based solely on prompt length
or a green structural test. No production deployment is included.


## Assessment response language

The production Root runner supplies Vietnamese as the fixed response language for
new invocations and continuations. Incoming claims and case refreshes may carry
legacy language metadata during rollout. The runner uses the approved
response-language instruction for generation, and persists original narratives,
questions and reports. The UI can still translate interface labels.

The approved instruction bundle continues to control runtime prompts, tool
instructions, and skill content. Localized prompt files remain available for
governed fixtures and evaluation. The response language leaves tool names,
legal citations, JSON keys and other exact identifiers intact.

The localized-contents regression suite checks presence and matching legal invariants
in both language packs, build-time prompt selection, skill and graph tool binding,
and stable canonical domain enum identifiers. Provider-free tests are not evidence
of semantic equivalence in a live multi-repository assessment.


## Governed adaptive harness research

The evaluation-only Harness² adapter reuses the native Root graph and instruction loader, with exact context-local bundle identity in research checkpoints. Candidate guidance is additive and restricted to the Root catalog; ordinary execution retains the baseline and existing authority, tool permissions and completion rules. Adaptive DEV diagnostics may select a research proposal for re-probing, never a production version. See [research design and acceptance status](../../docs/research/governed-recursive-harness-optimization.md). Actual legal improvement requires independent review, authorized paired evaluation and untouched holdout; a scripted result does not establish it.
