# Lessons Learned — Working Index

### [2026-12-20] [ASSESSMENT/ROOT-DECISION-LOOPS] Deduplicate the source question
- **Context / Symptom**: A DIFY-01 local run repeatedly gathered licensing evidence without persisting a verdict. The model reviewer demanded a repository-wide inventory after a deferral proposal.
- **Root Cause**: Metered Root always wired a second model for unresolved criteria. Native researcher replay compared all brief wording, so a revised impact sentence could reopen the same source check.
- **Resolution & Invariant**: Use deterministic evidence and decision validation on ordinary Root runs, keep optional model review in explicit evaluation, and deduplicate by selected rules, criterion and source branch. Preserve the scoped identity through compaction and allow newly identified branches. Keep existing operator and billing controls. Local tests establish wiring and guard behavior only.

### [2026-12-20] [ASSESSMENT/LEASE-FAILURE-DIAGNOSTICS] Inspect native checkpoint errors
- **Context / Symptom**: The first local T40 three-rule audit settled as INTERNAL_ERROR with no verdicts.
- **Root Cause**: Its native checkpoint retained ASSESSMENT_EXECUTION_LEASE_INVALID (403), which had no dedicated runtime classification. The reason for the missed renewal could not be recovered.
- **Resolution & Invariant**: Classify lease loss separately and log bounded heartbeat failures without relaxing lease authorization. The same-pin local retest under a sleep inhibitor renewed its lease past the initial TTL and reached a durable customer wait. This does not prove verdict quality or a latency improvement.

### [2026-12-20] [ASSESSMENT/RESEARCH-BRIEF-DELIMITERS] Preserve valid scoped briefs
- **Context / Symptom**: The three-rule T40 local server pilot spent model turns repairing researcher briefs before dispatch.
- **Root Cause**: The Root gate treated every semicolon as a separator and required literal spacing, even inside a concrete source-branch description.
- **Resolution & Invariant**: Parse the named criterion, branch and impact boundaries while preserving selected-rule scope and duplicate prevention. Test punctuation locally. The pilot used the prior parser and produced no accepted verdict, so post-fix live speed is unmeasured.

### [2026-12-19] [ASSESSMENT/ROOT-TRIAGE] Delegate scoped evidence gaps
- **Context / Symptom**: The old Root policy hid graph search and caller-trace tools and waited for a researcher on every repository audit.
- **Root Cause**: Routing treated each audit as requiring delegation even when a bounded shared trace could identify the implementation or a specific unresolved branch.
- **Resolution & Invariant**: Use bounded Root triage to route independent material gaps to read-only researchers. Retain audit-scoped trace receipts and completed question digests through compaction. Root verifies exact source and owns accepted decisions. Compare routing arms only against the same repository and Rule Set pins.

### [2026-12-19] [ASSESSMENT/PARTIAL-DECISION-RECOVERY] Save ready rules independently of gateway recovery
- **Context / Symptom**: T40-03 Dify recorded 942 model attempts and one accepted decision. Its two terminal gateway errors were HTTP 520 and 502, with both paid-attempt outcomes unknown.
- **Root Cause**: The Root instructions contained an all-rule submission barrier despite independent decision writes. The explicit gateway interruption classifier omitted 502 and 520. The billing ledger separately vetoed automatic retries for the two unknown outcomes.
- **Resolution & Invariant**: Reuse accepted exact spans within the leased Root, submit ready rules independently, and resume only pending work from the authorized checkpoint. Automatic recovery requires confirmed no usage and a released slot. The administrator override retains explicit duplicate-charge acknowledgement for unknown outcomes. Local regression tests verify recovery after a saved rule without another decision write.

### [2026-12-13] [ASSESSMENT/RESEARCH-RECONCILIATION] Bound rediscovery across compaction
- **Context / Symptom**: Six completed direct researchers did not move the selected two-rule audit to an accepted verdict.
- **Root Cause**: Concurrency quota releases after each child, exact-repeat detection misses rephrased briefs, and researcher report pointers had no deterministic retention.
- **Resolution & Invariant**: Require verification or a decision attempt before spending another research slot. Limit follow-up dispatch in a selected audit and retain bounded same-audit scratch pointers across repeated compactions without assigning authority.


### [2026-12-13] [ASSESSMENT/PARALLEL-RESEARCH] Enforce the first batch and reuse candidate reports
- **Context / Symptom**: Production delegated two selected rules through sequential researcher tasks. Later tasks did not start with prior reports.
- **Root Cause**: The Root gate allowed a single initial research brief and completed reports were only available through optional scratch reads.
- **Resolution & Invariant**: Require distinct initial task briefs for multi-rule audits with capacity, preserve scoped child quota, and pass bounded same-audit excerpts to subsequent tasks as untrusted leads.


### [2026-12-13] [ASSESSMENT/DELEGATED-RESEARCH] Require the native report before reconciliation
- **Context / Symptom**: The production Root executed 65 model calls without assigning repository research to a delegate.
- **Root Cause**: Prompt guidance alone allowed direct Root repository discovery throughout the audit.
- **Resolution & Invariant**: Delegate broad repository work through native task. Require a completed native task receipt for the current audit before exact-source reconciliation or decision submission. Keep researcher results as leads and Root evidence and decision writes governed.


### [2026-12-13] [ASSESSMENT/COMPACTION-AUTHORITY] Bind trusted privacy redaction to the compaction receipt
- **Context / Symptom**: A production two-rule run failed when compaction saw an inline rule response with a stale digest.
- **Root Cause**: Native privacy middleware can replace inline tool-result bytes after stamping while preserving its artifact.
- **Resolution & Invariant**: Rebind only when the old receipt verifies exact inline bytes and the trusted native privacy hook produced the replacement. Preserve fail-closed verification for native eviction, mutable artifacts and tampered input.

### [2026-12-18] [ASSESSMENT/JSON-CITATION-REDACTION] Detect emails across complete JSON escapes
- **Context / Symptom**: The Dify assessment stopped in compaction with `AUTHORITY_OFFLOAD_IDENTITY_MISMATCH` for `cite_repository_source`.
- **Root Cause**: The native email detector interpreted the newline escape before a Python decorator as part of an email. Replacement left an invalid escape, so the trusted hook could not rebind the authority receipt to the resulting JSON.
- **Resolution & Invariant**: Detect emails on JSON characters and map the match back to complete serialized spans. Keep receipt verification and forged-payload rejection in place.
- **Verification**: The synchronous and asynchronous regression reproduced the mismatch before the fix and verified recovery, real email redaction, and rejection of a changed payload after it.


### [2026-12-13] [ASSESSMENT/SOURCE-ONLY-HITL] Keep operational history out of customer questions
- **Context / Symptom**: Repository-only runs asked about present operation and then recorded insufficient evidence.
- **Root Cause**: The HITL scope gate rejected bulk document requests but allowed actual-operation questions. A search covering an example path was used as support for broader abstention.
- **Resolution & Invariant**: Reject observed deployment, incident and issued-record phrasings while preserving intended-use controls. Inventory relevant source surfaces before abstaining and keep external history separate from source-observable criteria.


### [2026-12-11] [ASSESSMENT/DISCOVERY-COLD-START] Admit the complete artifact and batch static traces
- **Context / Symptom**: An LCSP repository assessment with two selected rules failed before its first model call. The sandbox produced a 7,691,837-byte Discovery artifact and spent time opening the same large graph once per symbol.
- **Root Cause**: The leased Root Discovery callback was missing the route-specific body budget already granted to standalone Discovery completion. The scanner ran guarded static traces individually and built a clustered index for readers that need only code and call relationships.
- **Resolution & Invariant**: Give the two full-artifact callbacks the same bounded parser budget and preserve the existing guards and schema validation. Version the unclustered graph cache and verify its checksum once per bounded trace batch. Retain independent status and coverage for each coordinate and require original-source evidence.

### [2026-12-11] [ASSESSMENT/GROUPED-RULE-READS] Combine work inside one governed read
- **Context / Symptom**: Reading several rules repeated the whole case and Rule Set retrieval. Rule submission immediately requested the same case context again.
- **Root Cause**: The tool was single-rule only and reused a helper that always reloaded context. Compaction consumed only single-rule packets.
- **Resolution & Invariant**: Read selected rules as a bounded group using fresh authority for that tool call. Preserve each successful rule's citation and detail pointer through compaction. Never reuse the legal projection across tool calls, since a rule's source metadata can change without changing its public version.

### [2026-12-11] [ASSESSMENT/HITL-PARAPHRASES] Distinguish actual events from intended product use
- **Context / Symptom**: A source-repository ground-check found six indirect phrasings that opened out-of-scope questions and two intended-use phrasings that were wrongly rejected.
- **Root Cause**: The guard relied on explicit deployment and incident terms, while bare authority and notice terms also appeared in questions about product audiences and outputs.
- **Resolution & Invariant**: Test paraphrases that describe actual release, experienced harm and issued correspondence, including Vietnamese wording. Preserve intended audience and generated-output questions as positive controls. Treat these tests as scoped regressions rather than evidence of complete language coverage.

### [2026-12-11] [ASSESSMENT/REPOSITORY-QUESTION-SCOPE] Use the selected rule and clarify product intent
- **Context / Symptom**: Root guidance postponed questions about actual deployment and outside records, then allowed asking them later. It also directed a fresh reading of the law before every verdict.
- **Root Cause**: The runtime instructions and question gate treated missing external operations as eligible assessment inputs and gave normalized Assessment Rule context a secondary role.
- **Resolution & Invariant**: Start from the pinned Assessment Rule and the customer's pinned repository. Open the exact legal provision only for a decision-relevant gap. Ask for missing intended users, workflow or output use only when decisive. Do not persist questions about deployment, reported incidents, issued external records or delegated judgments. Record evidence gaps and proceed.

### [2026-12-11] [ASSESSMENT/MULTI-RULE-TURNS] Separate provenance validation from model review
- **Context / Symptom**: Normal metered runs invoked an extra model review for each rule. Strict evidence checks depended on whether that reviewer was installed.
- **Root Cause**: Graph construction enabled model review through the metering flag, and decision tools used the optional judge as the authority signal.
- **Resolution & Invariant**: Run read-only investigations concurrently within the researcher quota. Allow distinct rule submissions in one decision-only turn and serialize their writes under current revision checks. Require authoritative evidence separately from optional evaluation-only model review.

### [2026-12-06] [BILLING/INTENTIONAL-FREE-BUCKETS] Blank secondary prices mean no charge
- **Context / Symptom**: The owner explicitly defines an unset cache/reasoning price as intentionally free, rather than incomplete pricing requiring reconciliation.
- **Root Cause**: Shared calculators, validation and settlement treated missing secondary rates or legacy UNSUPPORTED buckets as errors; the TTL form also required every override price.
- **Resolution & Invariant**: Price omitted secondary rates at zero, retain exact token evidence and bill configured buckets; legacy UNSUPPORTED means not charged. Preserve required base rates/model coverage, invalid-usage checks, immutable receipt replay and explicit derived-output policies. Verify canonical/service/form tests, PostgreSQL settlement with no new case and browser confirmation of blank TTL pricing.

### 2026-12-06 — Payment review layout and native radio hit targets
- Incident: A long single-column review buried confirmation controls; visually hidden radio inputs caused pointer interception by their labels in browser interaction checks.
- Root cause: Receipt and decision content shared one unbounded reading sequence, and a one-pixel clipped native control did not cover its visible action choice.
- Invariant: Separate read-only facts from writes, preserve bounded scrolling/footer and explicit UTC/credit units. Give native action radios the full visible choice hit area and retain keyboard focus. Mobile supporting disclosures must not hide the received amount or customer identity.
- Verification: RED/GREEN Chromium layout/flow checks at 1440/390/320px, ArrowLeft/ArrowRight selection, exact money/credit component tests and local read-only API validation.

### 2026-12-06 — Payment refund evidence must close future credit authority
- Incident: Existing payment resolution accepted rejected receipts; Admin could not preview a human-readable order match or see external refund evidence.
- Root cause: Resolution rejected only MATCHED/DUPLICATE states and the UI was read-only; rejection did not distinguish bank refund evidence from a generic closure.
- Invariant: Preview exact server-owned customer and entitlement, then revalidate owner/amount/state/version transactionally. Closed/refunded receipts cannot credit again; external refund recording does not move bank money or wallet credit. Distinct duplicate transfers may record a refund but never credit a paid order. Preserve the original classification reason.
- Verification: RED/GREEN PostgreSQL tests for preview/refund, stale concurrent refund-vs-credit, mismatch/owner/outgoing/pending guards, browser draft invalidation and refund acknowledgement on desktop/mobile.

### 2026-12-06 — Billing KPI interaction and long-period plots
- Incident: A nested ghost-button KPI appeared disabled on hover, and 90 daily columns became too narrow to compare.
- Root cause: The button hover foreground competed with a nested card background; daily API granularity was used directly as display granularity.
- Invariant: Give actionable financial KPIs explicit readable hover/focus states. Aggregate only presentation buckets with exact bigint sums, preserve partial final groups and show inclusive UTC ranges. RED/GREEN browser coverage verifies 90 days become 13 groups and attention drilldown keeps its scope.

This is the concise pre-task lookup. The [incident archive](./lessons-learned.archive.md) preserves original symptoms, causes, test conditions, and dates. Read the relevant archived entry before changing a critical boundary. Add new incidents using the three-field schema below; periodically merge recurring rules into this index without discarding the archive.

### [2026-12-07] [AUTH/GOOGLE-GMAIL] Reuse a verified Gmail customer on first Google sign-in
- **Context / Symptom**: Google sign-in returned ACCOUNT_NOT_FOUND for a password account with the same verified Gmail address.
- **Root Cause**: An unknown Google subject always entered new-customer provisioning, where the registered email was already taken. Restricting linking to customers also rejected active, verified admin accounts.
- **Resolution & Invariant**: Auto-link only verified Gmail to an active verified account by exact registered email, retaining its role. Keep Google subject ownership unique, preserve existing links, and apply the existing MFA policy to the original account.

## New incident schema

```markdown
### [YYYY-MM-DD] [STACK/INVARIANT] Short title
- **Context / Symptom**: Observable failure.
- **Root Cause**: Incorrect assumption or code path.
- **Resolution & Invariant**: Durable rule and regression evidence.
```

### [2026-12-06] [WEB-CONTRACTS/ASSESSMENT] Keep repository digest validation browser-compatible
- **Context / Symptom**: Admin Tracking returned HTTP 500 in Webpack after the billing browser imports were fixed.
- **Root Cause**: The assessment-domain entry imported three repository modules using Node crypto. Repository set and report refinement also validate pinned digests synchronously.
- **Resolution & Invariant**: Hash the same canonical UTF-8 JSON with a browser-compatible synchronous SHA-256 implementation. Preserve digest prefixes and published vectors. Verify the full Webpack build and the Admin Tracking route.

### [2026-12-06] [WEB-CONTRACTS/BILLING] Keep Node crypto outside shared billing imports
- **Context / Symptom**: Authenticated Usage and Model Reconciliation pages returned HTTP 500 in Webpack with an unhandled `node:crypto` scheme.
- **Root Cause**: The shared billing entry re-exported modules that combined browser schemas with Node-only hashes and HMAC signing. Webpack visited those dependencies while resolving the client import graph.
- **Resolution & Invariant**: Keep schemas and values on the shared billing entry. Use the Node-only billing subpath for admission and settlement cryptography. Verify both Admin pages under Webpack and exercise the server contracts.

### [2026-12-06] [WEB/WINDOWS-DEV] Avoid the Turbopack PostCSS subprocess on Windows
- **Context / Symptom**: The running Windows dev server returned HTTP 500 for localized pages and sign-in because the PostCSS subprocess stopped responding while evaluating `globals.css`.
- **Root Cause**: The default Next.js dev bundler used Turbopack's PostCSS subprocess. The live process failed while a fresh process compiled the same styles, so the underlying reason for the subprocess exit was unconfirmed.
- **Resolution & Invariant**: The shared dev command defaults to Webpack on Windows and honors explicit bundler flags. Verify the HTML and stylesheet responses in Chromium through the normal launcher, and verify that the launcher invokes Next on early Node 22 releases that lack `import.meta.main`.

### [2026-12-05] [API-WEB/LEGAL-RELATION-ARTICLE] Expand article targets with their descendants
- **Context / Symptom**: An article-level relation preview ended at the heading even when the article had multiple clauses and points.
- **Root Cause**: Graph nodes store their own text. The relation projection expanded clauses only, and the card rendered the article heading without its descendants.
- **Resolution & Invariant**: Assemble only the target article's subtree in source order. When a clause is also a target, include its text once, preserve the source-side display, and carry the article excerpt through the relation schema.

### [2026-12-05] [API/LEGAL-RELATION-TARGET] Preserve names of unresolved legal instruments
- **Context / Symptom**: A relation showed an unresolved provision locator with no law name, although the parent clause named the target instrument.
- **Root Cause**: The relation projection guessed the instrument from the leaf point and display evidence, losing the ancestor context already used by the graph.
- **Resolution & Invariant**: Use the exact reference span and version-scoped ancestry to resolve a display label. A named unresolved target must keep its null target IDs and existing effect state.

### [2026-12-05] [WEB/LEGAL-RELATION-LABEL-CASING] Capitalize standalone provision labels
- **Context / Symptom**: The unresolved target for the Archives Law showed `khoản 3 Điều 60` on its own line.
- **Root Cause**: The card used the same glyph-spacing formatter for both the standalone target label and the evidence sentence.
- **Resolution & Invariant**: Capitalize provision keywords through the label formatter only. Verify the label and its original evidence in the same browser flow.

### [2026-12-05] [DOCKER/BUILD-CONTEXT] Use literal Docker context exceptions
- **Context / Symptom**: Windows Docker Desktop failed in `load build context` while opening a pytest scratch directory inside the ignored `deepagents/.venv`.
- **Root Cause**: The recursive `!**/.env.example` exception prevented the context sender from pruning excluded directory trees.
- **Resolution & Invariant**: Preserve tracked templates with literal exception paths. Verify `pnpm run dev:agent:docker:build` with the scratch directories still present and keep the scoped context rules regression green.

### [2026-12-05] [DEEPAGENTS/LEGAL-PDF] Repair inferred spaces before chunking
- **Context / Symptom**: Native Gazette extraction split syllables such as `chuy ển` and `Việ t`, which reached retained pages and chunks.
- **Root Cause**: `pypdf` plain mode inferred word boundaries from text positioning adjustments. Display formatting could not correct the stored evidence.
- **Resolution & Invariant**: Corroborate eligible inline joins against uniquely matched native/layout lines and preserve legal labels, units and line boundaries. Verify with official PDFs, page/chunk hashes, and the OCR and blank-page regressions.

### [2026-12-05] [WEB/LEGAL-RELATION-PDF] Reflow relation excerpts across PDF page breaks
- **Context / Symptom**: Relation excerpts showed a large gap inside a sentence spanning pages 29 and 30 of Law 71/2025/QH15.
- **Root Cause**: The relation UI retained the physical line breaks with `whitespace-pre-line` after repairing glyph spacing.
- **Resolution & Invariant**: Reflow both hierarchy and fallback excerpts at render time. Keep quoted numbered items and lettered points on separate lines, and preserve the original evidence and offsets. Verify the same cross-page excerpt before and after in Chromium.

### [2026-12-04] [WEB/CATALOG-SELECTION] Bind selection to the toolbar scope
- **Context / Symptom**: Selecting a rule in one legal document enabled preparation in another document tab.
- **Root Cause**: The page filter used the active document, but row selections and submission manifests shared one catalog-wide state.
- **Resolution & Invariant**: Pin document actions to document-scoped selections. Catalog-wide actions deduplicate selections across documents or fetch an explicit whole-catalog batch before confirmation.

### [2026-12-05] [LEGAL-SOURCE/COMMENCEMENT] Separate statutory start from current effect
- **Context / Symptom**: Initial upload and rechunk left a missing date unset even when extracted pages contained a document-wide commencement clause.
- **Root Cause**: The shared ingestion result handler used retained pages for document titles and reused existing legal-effect metadata, but never read the commencement clause.
- **Resolution & Invariant**: Extract dates from validated pages and commit the date with its citation. Keep verified dates and explicit reviews authoritative. Project a future start using the Vietnamese calendar without inferring effective chunk status after that date.

### [2026-12-05] [LEGAL-SOURCE/CODE-SELF-REFERENCE] Recognize commencement wording in codes
- **Context / Symptom**: Rechunk left the date blank for an otherwise eligible commencement sentence beginning with “Bộ luật này”.
- **Root Cause**: The parser's explicit list of self-references recognized “Luật này” but omitted “Bộ luật này”.
- **Resolution & Invariant**: Include the self-reference used by a code while retaining the demonstrative guard against dates that apply to a separately named instrument. Verify both parsing and the ingestion result write.

### [2026-12-05] [LEGAL-SOURCE/DECISION-SIGNING-DATE] Resolve commencement tied to signing
- **Context / Symptom**: The uploaded decision 1671/QĐ-TTg reached READY with a blank date despite a signing clause and a dated masthead.
- **Root Cause**: The parser required a calendar date in the commencement sentence and never consulted the decision masthead.
- **Resolution & Invariant**: Resolve a self-referential signing clause only with one first-page decision number and one dated masthead line before the title. Retain both citations and keep current-effect confirmation separate.

### [2026-12-05] [LEGAL-SOURCE/DATE-BASED-STATUS] Honor the configured date default in the modal
- **Context / Symptom**: An elapsed start date left the modal at UNKNOWN after the user authorized using the date for the default status.
- **Root Cause**: The document projection retained UNKNOWN after commencement and the modal initialized exclusively from saved reviews.
- **Resolution & Invariant**: Use the Vietnamese calendar for the FUTURE-to-EFFECTIVE read boundary, preserve saved reviews, and prefill the modal from the same projected status and source citation. Chunk changes still go through the existing legal-effect save.

### [2026-12-05] [LEGAL-SOURCE/RECHUNK-EFFECT-REFRESH] Scope overwrite permission to a worker attempt
- **Context / Symptom**: An explicit rechunk still kept the reviewed document date and status after the user chose to refresh both from the file.
- **Root Cause**: Upload, retry, and rechunk shared a results handler with no durable indication of which attempt could replace the reviewed defaults.
- **Resolution & Invariant**: Fence the refresh to a rechunk attempt and its retries. Apply date and status with validated evidence in the same transaction as the new chunks. Preserve locator-level reviews and reapply confirmed legal relations.

### [2026-12-05] [WEB/LEGAL-SOURCE-RECHUNK-FEEDBACK] Distinguish submission from ingestion
- **Context / Symptom**: Rechunk kept the confirmation modal open through both request acceptance and a version refetch.
- **Root Cause**: The dialog waited for a mutation whose success handler also awaited cache invalidation.
- **Resolution & Invariant**: Dismiss on confirmation and use one processing badge from submission through queueing of the accepted attempt. Keep the server ingestion state authoritative for data and actions. Cover slow requests, rejection, and completion in a real browser.

### [2026-12-04] [LEGAL-SOURCE/TITLE-EXTRACTION] Recognize Vietnamese instrument headings
- **Context / Symptom**: Thông tư 05 kept its file label, while Luật 91 displayed the national masthead as part of its title.
- **Root Cause**: The heading regex used an ASCII word boundary after Ư and accepted the law-number line as the heading.
- **Resolution & Invariant**: Match explicit heading separators and skip law-number metadata. Resolve titles from retained pages on read so existing versions keep their chunk locators and hashes.

### [2026-11-29] [ASSESSMENT/DISCOVERY-BATCH-TESTS] Test fixtures must return the batch contract
- **Context / Symptom**: Discovery interaction tests stalled after the latest and start endpoints changed to one run per pinned repository.
- **Root Cause**: The browser mocks still returned a single run, so client schema parsing rejected both responses and the test waited for UI that could never render.
- **Resolution & Invariant**: Keep latest responses with `run` and `runs`, and start responses with `batchId`, `run`, and `runs`; verify a failed-run retry and a repository picker in scoped web tests.

### [2026-11-29] [MIGRATION/ADDITIVE-PROOF] Compare historical canonical fields across additive migrations
- **Context / Symptom**: The Assessment Root vertical migration proof reported changed canonical data after the repository-set migration.
- **Root Cause**: Its JSON snapshot compared every AssessmentCase column, including newly backfilled repository-set proof fields that did not exist in the pre-deploy schema.
- **Resolution & Invariant**: Exclude only the named additive fields from both sides of the historical-data comparison; retain migration-specific guards for the new repository set and continue comparing all older case fields.

## Process, architecture, and tooling

- Before creating a command/query, compare a neighboring module such as Auth: use a use-case folder, typed command, handler, registration index, and CQRS dispatch. Put shared validation outside service-to-handler callbacks. Keep a tested facade only if callers need it. [API/COMMAND-ARCHITECTURE-PARITY]
- Preserve existing AGENTS.md rules, five-section business documentation, explanatory comments, and local verification. Never commit, push, or open a PR without explicit instruction; PRs require assignee and labels. [PROCESS]
- Nest HTTP lifecycle code belongs in `platform/http`; move consumers instead of leaving re-export facades. Use `.js` NodeNext specifiers, typed injected config, safe parsing, and explicit enum mappings. [BACKEND/NESTJS]
- Verify Knip candidates have no consumers before removal. Use test globs, exclude `.venv` from Bandit, allow deliberately skipped CI jobs, and scope path filters to relevant changes. [DEVOPS/CI]
- Next server helpers require `server-only`; contract source imports must resolve for Next. Verify changed browser flows in Chromium. [FRONTEND, CONTRACTS]

## Authorization, persistence, and audit

- Scope resource lookups and row locks to the authenticated owner/resource before locking. Admin paths need explicit authority. A UUID is not authorization. [BACKEND/BOLA]
- CAS revisions must increase even with frozen clocks. Advance in-memory aggregate state only after commit. External cleanup needs a durable owner-bound lease outside long DB transactions. [BACKEND/CONCURRENCY]
- Replay only the exact Prisma unique constraint, including adapter metadata; reload the owner-scoped winner after rollback. Wrong constraints rethrow. [BACKEND/IDEMPOTENCY]
- Ordinary-read ALLOW requires primary audit or durable local fallback; both failing rejects ALLOW. DENY stays DENY. Persist sensitive download audit before bytes; keep event, audit and outbox records separate but atomic. [BACKEND/AUDIT]
- Separate customer assessment SSE from Admin operations SSE by RBAC route, projection, and client hook. [SECURITY/STREAMING]

## Legal sources, Rule Sets, and artifacts

### [2026-12-20] [BACKEND/ARTIFACTS] Publish fresh report chunks on Windows

- **Context / Symptom**: Creating a final assessment report returned HTTP 500 with `EPERM` on Windows.
- **Root Cause**: Immutable storage attempted to fsync the chunks directory after publishing a hard link, which Windows does not support through Node.
- **Resolution & Invariant**: Skip directory fsync on Windows only. Flush the file before linking, verify the stored bytes, and preserve idempotent retries and directory sync on other platforms.
- **Verification**: The regression test writes a fresh chunk with directory access denied, reads it back, and retries the same write. The scoped storage and report suites passed on Windows.

- Immutable artifact publication: commit complete BUILDING authority, write/verify storage outside the DB transaction, then lock/revalidate all pins and hashes before ACTIVE. Resume same-digest retries; do not delete shared chunks. Normalize semantic pins and rebind foreign provenance to owner/parent on replay. [BACKEND/ARTIFACTS]
- Cancellation commits/audits `CANCEL_REQUESTED` before native stop; poll outside the transaction and close only on recognized terminal status. Submit/import/catalog paths share unresolved states and authenticated Admin actor. Catalog deletion takes the same lock as submission. Test races on PostgreSQL. [COMPLIANCE-RULE-SET]
- Rejection evidence needs unique immutable event identity and exact physical invocation plus receipt membership before `DOMAIN_REJECTED`. Preserve authorized owner-lifecycle deletion. Worker event/tool-call IDs alone are insufficient. [ASSESSMENT/RULE-REJECTION-JOURNAL]
- Diagnostics check Prisma's effective adapter target without revealing credentials. Canonicalize search before deduplication and bounding. [DIAGNOSTIC-DB, SEARCH]

## Billing and worker execution

- Admission exposure must cover every priced input/cache/reasoning/output bucket under provider bounds. Server route and configured ceilings outrank worker hints; enforce admitted output cap at dispatch. Missing customer tariff returns canonical 422. Keep pricing units and markup version aligned. [BILLING/PRICING, WORKER/ADMISSION]
- Settlement is atomic and idempotent across admission, receipt, wallet/ledger and review. Preserve signed balances, cache-write buckets and explicit zeros. Incomplete pinned rates go to durable review without debit/slot release. Recheck version/state and time after locks; expiry replay cannot overwrite in-flight consume. [BILLING/SETTLEMENT]
- Bind lease, deadline and physical invocation from Root through worker, local journal, consume and receipt. Provider usage is not output acceptance: begin at `NOT_EVALUATED`; require authenticated causation for verdict. Guard reconciliation mutations and distinguish platform funding. [BILLING/LEASE, OUTPUT-EVALUATION]
- Store encrypted response recovery before terminal settlement; use checkpoint-stable task IDs and dispatch only `ADMITTED` replays. Keep local ceilings and server slot release in sync. Delete recovery only after matching invocation and successful graph pending writes, including `deque`. [WORKER/RECOVERY]
- Payment pauses retain native checkpoints and wallet reason. Continue and admission each recheck solvency; cleanup failures must not replay paid calls. [ASSESSMENT/PAYMENT-REQUIRED]
- Reuse one inbound correlation ID through Root and retries. Offline physical-call tests need server-issued admission; production remains fail-closed. [PYTHON/TRACEABILITY]

## Other focused lessons

- Audit export bearer links require a configured high-entropy signing key at startup; count and measure payload bytes in PostgreSQL before transferring JSON, then read bounded keyset pages. Allocate versions under a database lock, commit export plus audit together, and verify canonical JSON digests before bytes. Signed downloads must durably audit before release. [AUDIT/EXPORT-INTEGRITY]

- Parse untrusted DOCX XML with `defusedxml` and test entity rejection. [SECURITY/PYTHON]
- Rootless archive fixtures use repository-relative paths; strip only a verified wrapper. [PYTHON/ARCHIVES]
- Discovery questions describe intended AI use; reuse accepted answers and pinned code after rule selection. [STACK: deepagents]
- Nested mobile dialogs preserve intrinsic card height and return focus to a mounted target; verify keyboard flows. [STACK: apps/web]

### [2026-11-28] [LEGAL-SOURCE/DELETION-CANCEL-PENDING] Native Cancellation Remains Unresolved
- **Context / Symptom**: Legal Source deletion impact reported an eligible source while an owned Rule Set Preparation run had `CANCEL_REQUESTED`; deleting then could remove source data before native worker termination was confirmed.
- **Root Cause**: The deletion service maintained its own four-state nonterminal list and omitted `CANCEL_REQUESTED`, while other preparation guards used the canonical unresolved-state contract.
- **Resolution & Invariant**: Derive deletion impact and transaction-time delete blocking from `RULE_SET_PREPARATION_UNRESOLVED_STATES`. A cancellation request is not terminal; keep source-owned data until a confirmed terminal native outcome. Preserve a PostgreSQL integration reproducer for this state.

### [2026-11-28] [LEGAL-SOURCE/ACTIVATION-INGEST-STALE-READ] Version Locks Require a Post-Lock Authority Read
- **Context / Symptom**: A Legal Source draft could activate after its validated document disappeared, and an ingestion worker could claim an older attempt after a retry incremented the persisted attempt while it waited for a lock.
- **Root Cause**: Both decisions used document/index rows loaded before acquiring the version lock. The lifecycle CAS checked only the version status, not the current corpus or attempt.
- **Resolution & Invariant**: Reload corpus, retrieval index, and ingestion attempt after the version lock and before mutation. An activation transaction at `Serializable` can still read a stale snapshot because its advisory-lock query comes before the row lock; use `ReadCommitted` under the existing lifecycle advisory lock plus version row lock so the post-lock query sees a newly committed document change. Preserve the initial invalid-input API response separately from a stale locked-state conflict. PostgreSQL interleaving tests must assert both the 409 race path and normal activation success.

### [2026-11-28] [LEGAL-SOURCE/SNAPSHOT-AUDIT-UNIQUE-RACE] Snapshot Registration Shares Audit Commit and Exact Race Recovery
- **Context / Symptom**: A failed audit left an immutable official-source snapshot committed; simultaneous identical registrations could surface Prisma P2002 instead of returning the existing snapshot.
- **Root Cause**: Snapshot creation and audit used separate writes, and replay only checked before insertion. Prisma 7's PostgreSQL adapter puts the violated index in `meta.driverAdapterError.cause.constraint.index`, not always `meta.target`.
- **Resolution & Invariant**: Create snapshot and audit in one transaction. After rollback on the exact `LegalSourceSnapshot_snapshotRef_key` unique race, reload the committed winner and compare every immutable field; mismatched payload returns 409, unrelated constraints propagate. Keep both rollback and concurrent PostgreSQL tests.

### [2026-11-28] [LEGAL-SOURCE/CATALOG-AUDIT-ATOMICITY] Catalog Mutations And Audit Must Share A Transaction
- **Context / Symptom**: A creation audit failure left a LegalSource committed, while metadata updates had no audit; a broad P2002 handler could misclassify an AuditEvent conflict as a slug collision.
- **Root Cause**: Creation wrote the source and audit through separate Prisma clients, update omitted audit, and the retry classifier checked only the P2002 code.
- **Resolution & Invariant**: Create or update a source and write the actor/correlation-attributed AuditEvent in one transaction. Retry only an exact LegalSource.slug unique violation, including the Prisma adapter's index metadata; all other failures roll back and propagate. Preserve both scoped RED/GREEN tests and a dedicated PostgreSQL transaction test.

### [2026-11-28] [LEGAL-SOURCE/REPLAY-AND-WORKER-INPUT] Type Annotations Do Not Protect Runtime Replay Or Provenance
- **Context / Symptom**: A reused activation or index key accepted changed evidence; official-source worker payloads accepted malformed URLs or missing boolean identity; malformed URL escapes emitted raw URIError.
- **Root Cause**: Replay compared only a subset of immutable fields, worker request TypeScript types vanished at runtime, and filename decoding lacked a typed rejection path.
- **Resolution & Invariant**: Compare every persisted business-authority field on replay; validate required provenance URL and boolean at the service boundary before persistence; translate malformed URL decoding into the established import rejection. Preserve exact replay success plus mismatched replay and malformed input regression tests.

### [2026-11-28] [AUDIT/EXPORT-INTEGRITY] Export Proof Must Be Bounded And Atomic
- **Context / Symptom**: A valid Admin export could read an unbounded year of events, commit READY before its audit event, and issue signed download links with a public fallback key; the download path did not check the persisted digest or record its own audit.
- **Root Cause**: Export construction, version allocation, audit persistence, and signed download were implemented as separate happy-path operations without a shared durability or integrity boundary.
- **Resolution & Invariant**: Reject missing signing keys at startup; count and measure bytes in PostgreSQL before fetching JSON, read keyset pages under a frozen time boundary, and cap output bytes; allocate version under a PostgreSQL advisory lock and commit export plus audit together; verify a canonical digest and record download audit before bytes. Preserve RED/GREEN tests and run the gated PostgreSQL race/rollback test in CI.

### [2026-11-28] [ADMIN/OVERVIEW-ACTIVITY-AUTHORITY] Dashboard Metrics Need Bounded Durable Facts
- **Context / Symptom**: Admin overview loaded every Assessment in a 90-day period, counted a later `updatedAt` as a new completion, and the web chart replaced real zero counts with fixture numbers.
- **Root Cause**: The handler projected records into Node.js and derived completion from mutable Assessment state; the consumer used truthy fallbacks for valid zeros.
- **Resolution & Invariant**: Aggregate fixed activity buckets in PostgreSQL from Assessment creation and durable COMPLETE lifecycle events; return zero as zero without sample bars. Session creation is labelled as last sign in, not last activity. Preserve RED/GREEN unit and PostgreSQL regressions.

### [2026-11-28] [GITHUB-INTEGRATION/POST-PROVIDER-AUTHORITY] External I/O Does Not Preserve Commit Authority
- **Context / Symptom**: A repository connection or immutable snapshot could be published after the assessment changed state, the credential was rotated, or audit persistence failed; two cache instances could also delete each other's files.
- **Root Cause**: Provider calls separated the first authorization read from the write transaction, audit ran after commit, and cache cleanup owned a shared root instead of the failed attempt's files.
- **Resolution & Invariant**: Revalidate and lock owner, lifecycle, credential and connection rows inside the write transaction after provider I/O; commit required audit with the domain write and outbox. Give each cache instance its own directory and delete only its temporary capture on failure. PostgreSQL tests must prove rollback and lock ordering, including a writer that commits while the contender waits; worker/API crash rehearsals remain separate from unit tests.

### [2026-11-28] [GITHUB-INTEGRATION/HYDRATION-DELIVERY-ACK] HTTP Bytes Do Not Prove Ticket Finalization
- **Context / Symptom**: An archive response could finish while the server's subsequent ticket update failed, leaving a worker with usable bytes and a `RUNNING` hydration ticket.
- **Root Cause**: HTTP response completion and PostgreSQL finalization cannot share one atomic commit; retrying only inside the server cannot cover a later process failure.
- **Resolution & Invariant**: Include the exact trusted ticket ID in the archive response and require the worker to validate the archive then perform an idempotent, worker-authenticated completion ACK before returning bytes to hydration. A failed ACK never becomes a successful worker download. On a later archive GET, only verified terminal-Root reconciliation may change an abandoned `RUNNING` ticket to retryable `FAILED`; an active Root keeps it blocked. Test API command dispatch, worker fail-closed behavior, and the PostgreSQL runtime-row race.

### [2026-12-01] [BILLING/GOVERNED-FIXTURE-BOOT] Use Explicit Recovery Configuration After Fixture Imports
- **Context / Symptom**: The real-HTTP Preparation billing test reached worker admission but failed before provider dispatch with `CAPABILITY_RECOVERY_STORE_UNAVAILABLE`.
- **Root Cause**: Importing shared pytest helpers in the subprocess removed environment names present in the developer's dotenv, including the fixture encryption key. A path override alone could not restore startup.
- **Resolution & Invariant**: Provide the fixture key and a disposable encrypted recovery path after importing helpers. Keep the exact model route at both sides of HTTP and assert the real admission, consume, provider sequence. The local PostgreSQL billing admission suite passed with these bindings.

### [2026-12-01] [ASSESSMENT/STREAM-TARGET-REDACTION] Validate technical targets before publication
- **Context / Symptom**: A repository step could record a partial target or a redaction marker as a customer-facing search string.
- **Root Cause**: Canonical projection decided whether to keep the target after worker truncation or generic stream redaction had already transformed it.
- **Resolution & Invariant**: Check recognized credentials against the full value before worker truncation, and validate the target before API publication. Regression tests assert the target is absent from both stream data and canonical detail while duration and result count survive.

### [2026-12-01] [DOCKER/WORKER-RUNTIME-DIRECTORIES] Audit the Final Image After Build Steps
- **Context / Symptom**: Docker sandbox E2E stopped at the development worker's merged-filesystem audit after the API and Web images passed.
- **Root Cause**: `Dockerfile.dev` recreated `/app/deepagents/tmp` after the build context excluded it. The release audit rejects the directory even when it is empty.
- **Resolution & Invariant**: Keep the application directory writable by the non-root worker and let Docker create the bind-mount target at startup. Verify the stopped, unmounted candidate and retain a self-check that rejects an empty copy of the runtime directory.


### [2026-12-01] [WEB/CI-TYPECHECK-AND-LINT] Verify Production Build and Callback Signatures Before Pushing
- **Context / Symptom**: CI `Web lint and production build` failed with `TS2322: Type '() => void' is not assignable to type '() => Promise<void>'` on `onRestore` in `AdminUserDetailPage`, alongside earlier ESLint errors (`react-hooks/set-state-in-effect` and `@typescript-eslint/no-explicit-any`).
- **Root Cause**: Scoped unit tests (`tsx --test`) do not run full Next.js TypeScript checking (`next build`) or ESLint rules, so mismatched async callback return types and strict React/TS lint rules were only caught on CI.
- **Resolution & Invariant**: Always run `pnpm --filter @lcsp/web lint` and `pnpm --filter @lcsp/web build` locally after modifying `apps/web` components or pages before pushing a PR. Match `() => Promise<void>` callback contracts (or type them as `() => void | Promise<void>`) and avoid synchronous `setState` in `useEffect` or `any` casts in tests.

### [2026-12-03] [PREPARATION/PAIR-SOURCE-CLOSURE] Coverage approval does not establish pair-level citation closure
- **Context / Symptom**: A grounded Rule–Requirement pair could pass while citing only one of multiple pinned requirement sources, or repeating a reference.
- **Root Cause**: The selected semantic verifier checked subset membership and collapsed duplicates into a set; the separate requirement coverage check did not guarantee complete pair-level citations.
- **Resolution & Invariant**: Every grounded pair must independently cite the full distinct source set of its requirement, including material conditions and exceptions. Reject duplicates and foreign references; retain the existing non-assessable path. A provider-free reproduction of the fetched function failed both negative controls and passed all three cases after the change. Full repository CI and legal semantic review are separate gates.

### [2026-12-03] [ASSESSMENT/LOCAL-DOCKER-WORKER-IDENTITY] Keep Docker Socket Access and Root Host Identity Stable
- **Context / Symptom**: The first local assessment smoke stopped before model dispatch: `langgraph dev` did not report Root capacity; Docker worker then failed socket access and registration with `SERVER_HOST_MISMATCH`.
- **Root Cause**: Docker Desktop presented the mounted socket as gid 0 while macOS reported the host symlink as gid 20. The Docker launcher also derived a new machine ID from the current hostname instead of using the configured worker ID already pinned in the local capacity registry.
- **Resolution & Invariant**: On macOS join both socket groups and prefer the configured `LCSP_MACHINE_ID` before deriving a new development ID. Keep the API host fence intact. Verify the non-root worker can reach Docker, registers fresh capacity, and uses the existing pending Root command without creating a second assessment request.

### [2026-12-03] [ASSESSMENT/ROOT-CONTEXT-COST] Provider Window Is Not a Spending Target
- **Context / Symptom**: A local Assessment Root run grew from roughly 30k to 131k input tokens per settled call; repeated history dominated token spend before the provider quota failed.
- **Root Cause**: Root compaction used 80% of a configured one-million-token context window, so ordinary runs never reached the summarization trigger.
- **Resolution & Invariant**: Use a Root-only working-context trigger at the smaller of 100k tokens or 80% of a declared smaller input window, with the existing governed summary and pin-preservation path. The first 40k attempt was too aggressive without cost measurements; keep the trigger tunable and compare per-call input and summarization usage before claiming actual savings. Do not confuse provider context capacity with an acceptable billing cost.

### [2026-12-03] [BILLING/LOCAL-DEBIT-TARGET] Validate Debit Target at Boot and Issuance
- **Context / Symptom**: Setting ON in the local dotenv did not activate debit; boot validation rejected it and rollout authority defaulted to OFF.
- **Root Cause**: Configuration and admission authority still enforced earlier OFF/SHADOW delivery phases.
- **Resolution & Invariant**: Permit configured ON only with explicit development and the exact PostgreSQL target 127.0.0.1:5432/lcsp_local; validate at both boot and admission authority resolution. Never infer an active debit posture from dotenv or health alone, and never upgrade previously issued SHADOW admissions.

### [2026-12-03] [BILLING/LEGACY-TABLE-RETIREMENT] Preserve Linked History Without Duplicate Tables
- **Context / Symptom**: Shared-wallet billing retained old pricing and reservation-claim tables without production callers, but integration fixtures and cleanup still depended on their schema.
- **Root Cause**: Compatibility storage and fixtures survived after admission/tariff settlement replaced the original flow.
- **Resolution & Invariant**: Archive linked old price/claim history on existing parent records before dropping child tables. Serialize bigint/decimal values as JSON strings, retain unrelated metadata and update test cleanup. Verify both data-preserving PostgreSQL migration and the complete migration chain before deployment; generated clients must match the deployed schema.

### [2026-12-03] [BILLING/SHARED-WALLET-PROJECTION] Never Restore Spent Microcredits During a Top-Up
- **Context / Symptom**: A version-2 wallet with 100 credits and a 1.5-credit usage debit projected 110 available credits after a 10-credit top-up, although its microcredit ledger represented 108.5 credits.
- **Root Cause**: Rebuilding whole-credit availability still summed legacy deltaCredits, which does not represent microcredit-only usage debits.
- **Resolution & Invariant**: Version-2 projections derive available whole credits from the signed microcredit ledger; retain signed debt in balanceMicrocredits and clamp availability at zero. Retiring assessment holds must return existing availability without inserting another credit. Keep RED/GREEN regressions for no reservation dependency and top-ups after fractional debit.

### [2026-12-03] [BILLING/INLINE-RUNTIME-POLICY] Preserve Routing Identity When Retiring a Snapshot Table
- **Context / Symptom**: Routing policy required a separate table and usage foreign key even though reports need only per-invocation metadata.
- **Root Cause**: Policy normalization persisted as an extra aggregate after server admission became the authority for billable execution.
- **Resolution & Invariant**: Store effective routing identity with usage, preserve UTC timestamps during migration and serialize role/version checks across independent runs. Do not fabricate paid admissions or settled receipts for legacy telemetry when reducing tables; missing metadata stays unknown and telemetry never changes wallet balance.

### [2026-12-03] [BILLING/USAGE-CONSOLIDATION] Observations Are Not Financial Receipts
- **Context / Symptom**: Simplifying billing tables requires retaining legacy usage without admission and mutable STARTED/FAILED attempts alongside append-only financial settlement.
- **Root Cause**: Both records describe the same invocation but have different authority and mutation rules; a direct copy would collide on invocation identity or inflate charged totals.
- **Resolution & Invariant**: Use TELEMETRY/SETTLEMENT kinds in ModelUsageReceipt, namespace telemetry storage identity while preserving public event/invocation IDs, and retain observed legacy amounts separately from zero real debit fields. Scope analytics, runtime budgets and assessment detachment to TELEMETRY. Preserve settlement immutability and test coexistence against real PostgreSQL: one observed call, one debit, unchanged wallet after telemetry insertion. Convert legacy timestamp-without-time-zone explicitly from UTC; unknown operation/token metadata remains null.

### [2026-12-03] [BILLING/INLINE-RUNTIME-STATE] Retire Tables Without Resetting Run Allowance
- **Context / Symptom**: Billing simplification removes mandatory NOT_EVALUATED rows and the separate run safety budget/attempt tables.
- **Root Cause**: Runtime observations and safety state were represented as separate aggregates although they belong to an existing admission or preparation run.
- **Resolution & Invariant**: Archive existing evaluations on their matching admission and keep null for new unevaluated output. Store the complete preparation safety journal on its run, retain the same transaction lock, fingerprint and unresolved bigint exposure, and reject migration with unbound history. Verify competing last-slot admission, replacement-worker snapshot, breach retention and lost-response replay through live HTTP/PostgreSQL; reducing table count must never reset consumed allowance or authorize provider redispatch.

### [2026-12-03] [BILLING/DIRECT-PRICING-CONTRACT] Direct Price Creation Must Preserve Atomicity and Strict Projection
- **Context / Symptom**: Replacing draft/publish with direct snapshot creation initially spread repository results into the response, adding dbUtcNow outside the strict wire contract.
- **Root Cause**: A persistence result includes transaction context that the shared API schema does not expose.
- **Resolution & Invariant**: Use explicit snapshot/assignment/audit/replay projection and parse real HTTP output with the shared strict schema. Serialize idempotency keys before writes, keep scope/version locking and database interval exclusion, and verify overlap rolls back snapshot creation without changing wallets. Retire the old draft table only after all existing consumers move.

### [2026-12-03] [BILLING/DRAFT-RETIREMENT-CALLERS] Move Operator Scripts and Preserve Price Replacement Before Dropping Drafts
- **Context / Symptom**: A snapshot-only UI and create-snapshot endpoint do not alone replace the old draft/publish lifecycle; dev seed imports legacy commands through operations.ts, and an active open-ended assignment prevents inserting a new overlapping price.
- **Root Cause**: Caller discovery limited to HTTP/UI misses operator entry points; create-with-assignment is insufficient for changing an active price.
- **Resolution & Invariant**: Move the seed to direct creation, add explicit atomic replacement of the prior assignment, reject retroactive changes and verify immutable old snapshots/idempotent replay. Archive unpublished candidates without making them billable authority. Keep unready retirement SQL outside Prisma migration discovery until all legacy callers/tests are migrated and retirement is approved/verified.

### [2026-12-03] [BILLING/RETIRED-PRICING-TESTS] Preserve Financial Assertions While Replacing Obsolete Transport
- **Context / Symptom**: Retiring draft APIs invalidates test setup and mutable-draft expectations, while overlap, historical integrity, race and pricing-parity checks remain valid.
- **Root Cause**: Acceptance tests combined the old transport workflow with independent financial invariants; replacing the entire test tail would obscure lost coverage.
- **Resolution & Invariant**: Move each named scenario to direct snapshot fixtures, remove only superseded draft-CAS expectations, and retain canonical calculator/kernel parity, immutable UPDATE/DELETE guards, no-coverage fail-closed, retroactive rejection and concurrent 201/409 outcomes. Archive candidates exactly before drop; never invent published authority for an unpublished draft. Schema/client/runtime must deploy together.


### [2026-12-03] [BILLING/WEBHOOK-CONSOLIDATION] Pending Receipt Is Not a Completed Financial Decision
- **Context / Symptom**: SePay ingress and reconciliation are consolidated into PaymentTransaction to remove a redundant table.
- **Root Cause**: The old kernel treats an existing payment as an idempotent completed result; a new durable callback row would therefore skip crediting unless pending is represented explicitly. Admin UNMATCHED queries would also expose unprocessed callbacks.
- **Resolution & Invariant**: Persist pending ingress with processingComplete=false, promote the same row within the atomic wallet/order/ledger transaction, and expose only completed decisions through Admin/financial ports. Share the payment identity lock across ingress/worker. Preserve the old unique webhook alias for queued work, archive all old receipts, and reject accepted orphans without valid amounts. Regression tests must cover parallel signed delivery, single credit on replay, and pending retention after wallet rollback.


### [2026-12-03] [BILLING/INLINE-SPONSORSHIP] Pricing Reference Does Not Authorize Customer Debit
- **Context / Symptom**: Simplifying system sponsorship removes its separate policy price table and reuses the published model catalog.
- **Root Cause**: Eligibility, pricing reference and actual funding were coupled to the old sponsorship snapshot, adding a second pricing lifecycle and making historical settlement dependent on a retired table.
- **Resolution & Invariant**: Resolve sponsorship only from server-owned run context; pin the shared published tariff for new calls while keeping PLATFORM_SPONSORED user/wallet null and prohibiting customer debit. Preserve old policy/rate JSON on its admission as exact decimal strings with matching id/provider/model, and retain archive/immutable pin guards. Align Python fixture route identities with the live server allowlist rather than bypass either identity guard. A reference tariff is not a claim of actual provider invoice cost.


### [2026-12-03] [BILLING/MANUAL-RECONCILIATION] Human Closure Is Not Worker-Verified Provider Evidence
- **Context / Symptom**: The basic billing scope permits an authorized Admin to close unresolved test usage manually, but the old API/UI demanded cryptographically signed provider artifacts.
- **Root Cause**: Operator authority was coupled to a provider log-verification workflow, preventing a simple manual decision even with valid RBAC and rationale.
- **Resolution & Invariant**: Permit the protected Admin decision without signatures, require rationale, retain IN_FLIGHT/SETTLED guards, lock ordering and idempotent replay, and never treat an optional client artifact ID as verified evidence. A manual no-usage closure does not debit/refund a wallet or prove the provider did not bill. Worker self-certification remains prohibited; compensation retains its original-debit ceiling. Verify the production form and retry identity in a real browser, and distinguish partial API/UI completion from physical table retirement.


### [2026-12-03] [BILLING/INLINE-RECONCILIATION-FK] Combine Integrity Transition With Invocation-Owned Case Metadata
- **Context / Symptom**: After moving case metadata onto admission, D9's intentionally broken wallet link returned500 instead of committing integrity review and returning422.
- **Root Cause**: Updating the same tuple twice within one transaction made PostgreSQL revalidate the pre-existing corrupt wallet FK on the second update; the old separate case table did not touch that tuple again.
- **Resolution & Invariant**: Commit the fail-closed admission transition and its case metadata in one UPDATE. Never disable FK enforcement or weaken the permanent D9 reproducer. Keep wallet/ledger untouched and return422 only after durable integrity state commits.

### [2026-12-03] [BILLING/REPLAY-AUDIT-STORAGE] AuditEvent Is Not Automatically Immutable for Every Event Type
- **Context / Symptom**: Replacing the decision-receipt table with existing AuditEvent storage initially allowed direct UPDATE/DELETE of a lost-response replay record.
- **Root Cause**: Existing audit immutability covered compensation only, not reconciliation decisions.
- **Resolution & Invariant**: Give each decision one deterministic audit primary key, serialize the global idempotency key before wallet/admission locks, validate fingerprint/case/response before replay, and protect that event type with a database immutability trigger. Archive old receipts without re-executing decisions. Verify same/different case races, late receipts, manual Admin authority, and DB tampering independently of provider signatures.


### [2026-12-03] [BILLING/INLINE-TOOL-ORIGINS] Durable Identifier Provenance Must Not Expire With Ciphertext
- **Context / Symptom**: Removing the last dedicated tool-causation table must preserve physical origin lookup across worker replacement, retry and response cleanup.
- **Root Cause**: Ciphertext artifacts have a shorter lifetime than provenance; a naive array append also loses the old table's uniqueness guarantee or overwrites concurrent batches.
- **Resolution & Invariant**: Keep identifier-only emittedToolCallIds on the bound admission, merge union/distinct atomically under the exact admission/invocation/run predicate, and keep financial state/version unchanged. Lookup must remain run-scoped and return null for reused IDs across physical invocations. Preserve the independently immutable receipt tool-call evidence. Archive old row identities before drop; verify concurrent append/replay, empty batches, scope rejection, ciphertext TTL cleanup and cross-process HTTP recovery without local SQLite or provider redispatch.

## 2026-12-03 — Admin AI configuration and default-role form binding

- **Context / Symptom**: The new Admin AI form failed validation in Chrome when optional agent-role selectors were left blank; Admin price reads also rejected an already configured ON environment.
- **Root Cause**: Empty select values were treated as model ids, and Phase B2 read-only posture restrictions survived into the management UI.
- **Resolution & Invariant**: Normalize only blank optional role mappings to inheritance, then run the same shared validation requiring a valid default model. Read/preview schemas may report ON without granting debit authority. Provider keys remain encrypted, excluded from public views and raw HTTP traces; managed routes cannot fall back to environment credential pools.
- **Verification**: Permanent shared-form regression test, Chrome desktop/mobile save/key-clear checks, dedicated-Postgres Admin/worker authorization and ciphertext assertions, plus ON read reproducer. Start the API before SERVER-mode workers so initial model loading can read configuration. Validate transport keywords against the installed SDK: current Gemini uses base_url, not deprecated client_options; keep its endpoint-binding reproducer and reuse NO_SDK_RETRY_MAX_RETRIES (Gemini attempts=1; OpenAI/Anthropic retries=0). Native-client identity tests must cover all offered protocols.

### [2026-12-04] [WEB/PRICING-LAYOUT] Keep Pricing Tasks Separate From the Overview
- **Context / Symptom**: The Admin pricing page stacked a full creation form, filters and four large tables; mixed select/input heights produced uneven field baselines.
- **Root Cause**: Secondary workflows were always expanded and labels used inconsistent block/grid sizing.
- **Resolution & Invariant**: Open creation only through an accessible dialog; expose one active pricing table through keyboard-accessible shared tabs. Keep the immutable history, exact conversion and failed-submit input retention unchanged. Use matching control heights and grid labels; allow table-local horizontal scroll without page overflow.
- **Verification**: Preserve the production-page RED/GREEN reproducer; browser-check desktop/mobile panel visibility, keyboard tabs, uniform field geometry and failed-submit retention with isolated HTTP fixtures.

### [2026-12-04] [WEB/PRICING-WORKBENCH] Verify Contrast and Preserve Navigation Across Data Reloads
- **Context / Symptom**: The Pricing redesign's browser audit measured small green scope/active labels at 3.43:1; applying filters also closed the optional filter panel.
- **Root Cause**: Semantic green did not ensure text contrast, and uncontrolled tab/filter state lived inside a subtree replaced by a new query key.
- **Resolution & Invariant**: Use theme ink for small success labels while retaining text/icon meaning. Own active-tab/open-filter state at page level so reloads do not reset the workbench. Keep price math, immutable history and error-retained input unchanged.
- **Verification**: Real Chrome regression covers filter/reset across reloads and measured contrast for all pricing tabs/forms in both themes at 1440/768/390/320px; minimum settled text ratio is 5.60:1. Measure after theme transitions finish; transition-none is verified through transition-property, not the unused duration value.

### [2026-12-04] [WEB/AI-IDENTIFIER] Keep Internal-ID Editing Out of the Toggle Row
- **Context / Symptom**: Opening the technical identifier shifted the Bật/Streaming row. A browser test also found that temporarily renaming/restoring a model ID left the default-model select visibly blank.
- **Root Cause**: The inline disclosure shared an items-center flex row; the native uncontrolled select lost its selection while its referenced option temporarily disappeared.
- **Resolution & Invariant**: Edit internal IDs in a shared labelled dialog while retaining RHF context, not an expanding toggle row. Use controlled selects tied to RHF so option-list reconciliation does not override stored references. Do not auto-rename related IDs; canonical reference validation and blank-role normalization remain authoritative.
- **Verification**: Browser RED/GREEN verifies unchanged connection/model fieldset height at 1440/768/390/320px, retained ID edits across close/reopen, restored default selection, normal save/key clearing and light/dark dialog contrast.

### [2026-12-04] [WEB/ADMIN-ACTION-FEEDBACK] Reflect Confirmed Effects and Preserve Narrow-Screen Evidence
- **Context / Symptom**: Pricing copy silently failed when clipboard access was denied, save was below long forms, and usage metric context widened the mobile grid.
- **Root Cause**: UI feedback did not await the clipboard result; actions had inconsistent placement/state; intrinsic grid sizing and fixed inline metric context hid telemetry on narrow screens.
- **Resolution & Invariant**: Show success only after the effect resolves, surface failures, place save before task panels and stop showing saved after new edits. Keep exact token values and unknown counts visible in zero-minimum tracks; use mobile invocation records. Saved-key connection checks must never be described as successful model inference.
- **Verification**: Permanent clipboard denial/success browser test, save placement and action pending/completion tests, usage disclosure tests and real Chrome checks at 1440/768/390/320 in both themes with AA text contrast and no page overflow.

### [2026-12-04] [ADMIN/AI-MODEL-PROBE] Test the Operation the Admin Needs
- **Context / Symptom**: A successful models-list check did not answer whether the configured model could generate output.
- **Root Cause**: Provider credential discovery was presented as the primary operational check, although inference access and model identity are separate capabilities.
- **Resolution & Invariant**: Provide an explicit per-model generation probe using persisted identity and key, small output, timeout, no retry and masked results. Success requires generated text. Clearly disclose provider charges and prevent probing unsaved edits; never confuse connection discovery with model-call success.
- **Verification**: Native protocol request tests, empty-200/error-body rejection, response-size/deadline tests, saved-key authority test, BFF/session contract tests and Chrome pending/success/failure/dirty-state checks. Automated verification uses fixtures and does not spend provider tokens.

### [2026-12-04] [BILLING/CUSTOMER-USAGE] Display Settled Debits Rather Than Reference Prices
- **Context / Symptom**: Customer usage showed USD Price unavailable for custom models even though ON-mode calls had settled and debited the wallet.
- **Root Cause**: History displayed the informational referenceCostSnapshot rather than the immutable settlement attached to the physical invocation.
- **Resolution & Invariant**: Read settlement amounts by invocation and authenticated admission owner in the same report transaction. Never use observedChargeMicrocredits as debit authority. Missing settlement stays null; a confirmed zero remains zero. Format the current one-credit-per-VND equivalent exactly with bigint, including sub-VND amounts; do not convert provider USD estimates using a guessed FX rate.
- **Verification**: Focused reader tests cover charged, zero and missing settlement with owner-scoped query assertions; VND precision tests and responsive browser flows pass. A read-only local API check returned 44 settled rows totalling 317691966438 microcredits, matching the prior wallet reconciliation.

### [2026-12-04] [BILLING/PRODUCTION-ON] Keep Startup and Runtime Target Authority Aligned
- **Context / Symptom**: The team deployment could not explicitly select ON because both boot validation and runtime rollout authority only accepted development/lcsp_local.
- **Root Cause**: The local-only target policy was enforced at both entry points; changing only the environment variable could not issue debit authority.
- **Resolution & Invariant**: Permit the requested production/lcsp_prod pair only on PostgreSQL at 127.0.0.1:5432, alongside the existing development/lcsp_local pair. Reuse the same target validator for schema, direct config and rollout authority. Preserve OFF by default, invalid-mode rejection, pinned admission authority and the production test-override ban. This code change does not enable a deployment, migrate wallets or alter the CLI target policy.
- **Verification**: RED tests reproduced both blocks before the change; scoped configuration/Billing regressions pass for the approved production pair and reject wrong hosts, ports, databases and environment pairs without opening production connections.
### [2026-12-03] [LEGAL-SOURCE/DRAFT-CONFLICT] Recover Only Known Draft Constraints
- **Context / Symptom**: Draft creation could return an open draft after a Prisma uniqueness error from the audit write.
- **Root Cause**: The recovery path treated every `P2002` in the transaction as a competing draft insert. With the PostgreSQL Prisma 7 adapter, a version-label collision identifies its index in `meta.driverAdapterError.cause.constraint.index`.
- **Resolution & Invariant**: Re-read the committed draft only after a conflict on the version label or the single-draft index. Keep audit and draft creation atomic, propagate unrelated uniqueness errors, and verify both legitimate recovery and audit rollback.

### [2026-12-03] [DATABASE/MIGRATION-TARGET] Verify the Target Before Applying a Migration
- **Context / Symptom**: A disposable verification command applied the single legal library migration to the development database, dropping its source parent and deletion receipt tables.
- **Root Cause**: `prisma migrate deploy` followed a fixture edit without an explicit test `DATABASE_URL`, so Prisma loaded the development datasource from local configuration.
- **Resolution & Invariant**: Put the disposable URL, port, and database name in the same command as `assert-disposable-database.mjs`; chain Prisma only after the guard succeeds. Check the target Prisma reports and retain it with the migration evidence.

### [2026-12-04] [PREPARATION/IMPORT-ACTIVATION] Count imported rules by their persisted origin
- **Context / Symptom**: The Vietnamese corpus API lifecycle imported a validated Assessment Rule successfully, then activation returned 422.
- **Root Cause**: The catalog projection applied the worker investigation-goal requirement to model-free imports, whose contract omits those goals.
- **Resolution & Invariant**: A current successful import identified by its server-generated run key counts its validated rules. Worker output still requires explicit investigation goals. Verify import through activation in `apps/api/test/vietnamese-corpus-lifecycle.e2e-spec.ts`.

### [2026-12-04] [BILLING/PROVIDER-QUOTA-REFUSAL] Close explicit quota rejection without stranding a wallet slot
- **Context / Symptom**: A production test provider returned structured HTTP 402 `quota_exceeded`; the last financial admission stayed IN_FLIGHT and blocked the wallet after 17 valid settlements.
- **Root Cause**: Worker failure telemetry did not settle the financial admission; the generic FAILED callback deliberately retained all exposure, including an explicit provider refusal before inference.
- **Resolution & Invariant**: Operator-approved narrow adapter exception: only SDK status-error HTTP 402 with structured `error.type=quota_exceeded` and no usage evidence normalizes to FAILED/402/QUOTA_EXCEEDED. Authenticated capability-bound settlement closes a fresh IN_FLIGHT admission without receipt/debit; fingerprinted replay is stable under the admission lock. Durable refusal evidence recovers lost callbacks without inference. Timeouts, generic 402, mixed token evidence, worker pre-socket claims and previously unknown/reviewed cases remain held. Verify sync/async, ON/SHADOW, concurrent replay, unchanged wallet and next admission. Deploy API before worker; historical ambiguous records still need reconciliation.

### [2026-12-04] [ADMIN/AI-DRAFT-CHECK] Check the entered connection before saving
- **Context / Symptom**: New connection rows lacked a check action, while the only save action was distant from the edited fields.
- **Root Cause**: The UI exposed only the saved-ID check endpoint and rendered save only in the form header.
- **Resolution & Invariant**: Offer inline full-configuration save and explicit draft authentication checks. Never reuse a stored key for a changed destination/protocol; never persist draft checks or retain secrets in mutation cache. Invalidate status on edits and ignore stale responses. Verify unsaved credentials through the real browser before save, plus API checks without repository writes.

### [2026-12-04] [ADMIN/USAGE-SETTLED-CHARGES] Preserve settled debit in Admin usage contracts
- **Context / Symptom**: Admin usage displayed Unpriced and incomplete USD subtotals despite settlement records existing.
- **Root Cause**: The screen used the separate official-price reference catalog; the Admin invocation schema omitted debitedMicrocredits already emitted by the reader, so parsing stripped actual settlement amounts.
- **Resolution & Invariant**: Preserve nullable debitedMicrocredits in the response schema and display exact settled VND using prepaid credit parity. Missing settlement stays missing; zero is a recorded zero debit. Never apply current tariffs retroactively or treat partial reference estimates as billed costs. Verify response parsing and displayed nonzero, missing, and zero charges.

### [2026-12-04] [ADMIN/USAGE-UNFILTERED-SETTLEMENT] Do not require a customer filter for authorized Admin settlement reads
- **Context / Symptom**: Every Admin usage row displayed Not settled when no user filter was selected.
- **Root Cause**: Settlement lookup required f.userId, although the authorized Admin report legitimately spans multiple users.
- **Resolution & Invariant**: Read settlements for the current page's invocation IDs even without a user filter. Preserve admission.userId filtering whenever the Customer report supplies its authenticated owner. Verify nonzero, zero, and absent settlements for both scopes; never substitute zero for absent receipts.

### [2026-12-04] [ADMIN/USAGE-CHART-WINDOW] Aggregate charts before pagination and preserve gaps
- **Context / Symptom**: Admin needs user/model rankings and token trends without a long invocation table or incomplete page-based totals.
- **Root Cause**: The invocation page is only twenty observations; using it as a chart source would hide other activity and mis-rank users.
- **Resolution & Invariant**: Aggregate user/model/UTC hour/day and actual settled credits in PostgreSQL over the whole filtered window. Keep Customer owner filters, separate system activity from user rankings, and preserve missing-token gaps instead of interpolating usage. Sort integer totals with BigInt and round only chart geometry. Verify SQL aggregate parity and page independence read-only; verify all tabs, tooltips and drilldown in Chrome.

### [2026-12-04] [ADMIN/USAGE-WARNINGS] Keep daily warning policy independent from reporting and runtime enforcement
- **Context / Symptom**: Usage reporting needs latency/feature drilldown and shared daily budget/error warnings without reintroducing hard runtime limits.
- **Root Cause**: Page-scoped or browser-only warning totals would change with filters and differ between Admins; unknown historical metadata must not be inferred.
- **Resolution & Invariant**: Use DB UTC clock for daily totals, an isolated versioned JSON settings record, disabled defaults, and explicit Admin writes. A warning never blocks calls, switches models or sends external notifications. Read latency/operation from stored receipt metadata, use the same joined predicates for page rows and aggregates, and preserve missing measurements. Verify exact microcredit thresholds, minimum error sample size, stale-write 409 with the original correlation ID, filter parity and transaction rollback.

### [2026-12-04] [ADMIN/USAGE-IDENTITY-LABELS] Separate readable identities from internal filtering IDs
- **Context / Symptom**: Admin usage showed an account display name under a User ID heading and required opaque user/run IDs in the filter form.
- **Root Cause**: Presentation reused persistence field labels and preferred display names without exposing the corresponding email identity.
- **Resolution & Invariant**: Use normalized, case-insensitive email search and show emails consistently in user rankings, history and request details. Choose assessments by stored names, retain IDs only as option values/technical references, and never invent labels for deleted resources. Email remains an AND predicate alongside authenticated owner scope in both aggregate and page SQL. Verify real PostgreSQL email parity/isolation and browser filter/drilldown behavior.

### [2026-12-04] [USAGE/HISTORICAL-EVIDENCE] Check durable runtime events before assuming historical latency is unavailable
- **Context / Symptom**: Usage receipts had no durationMs and most operations were generic or missing, although worker completion events already held measured duration_ms.
- **Root Cause**: Reporting read receipt fields only; durable AssessmentRuntimeEvent agentStreamEvent metadata was not linked into analytics.
- **Resolution & Invariant**: Recover only terminal MODEL_CALL_COMPLETED measurements matching settlement_invocation_id plus runId and assessmentId. Conflicting valid duplicate durations remain unknown. Prefer recorded specific operations, then specific runtime evidence, then coarse assessment/preparation context with explicit CONTEXT_INFERRED provenance. Use the same expressions for filters, aggregates and detail rows; never rewrite financial receipts or estimate timing from tokens. Verify recovery coverage, metadata provenance, unchanged debit authority and browser badges.

### [2026-12-04] [TOOLING/SVG-LITERAL-CONTEXT] Scope presentation keyword exemptions by AST context
- **Context / Symptom**: The contract-literal gate rejected valid SVG fill and preserveAspectRatio values equal to the domain string none.
- **Root Cause**: The scanner compared every string value without distinguishing standard SVG attributes from business values.
- **Resolution & Invariant**: Exempt only exact none attribute initializers on the supported SVG tag/attribute pairs. Business properties, unrelated SVG attributes, HTML nodes and custom components remain checked. Preserve the canonical value set and verify the four context regression cases.

### [2026-12-04] [WEB/CI-CATALOG-FIXTURES] Include pinned document dependencies
- **Context / Symptom**: The M19 browser test timed out on a disabled import menu after syncing develop.
- **Root Cause**: Document-scoped catalog queries wait for the pinned legal source, but the old test mocked only the catalog and rules. The i18n scanner also interpreted a namespace as a leaf.
- **Resolution & Invariant**: Mock the source document explicitly using the shared fixture and preserve disabled-until-loaded behavior. Namespace constants include their trailing separator; existing translation and browser tests remain regression gates.

### [2026-12-04] [CAPACITY/DURABLE-POLICY] Ignore malformed later seeds on durable reads
- **Context / Symptom**: Capacity integration failed when a later API process had malformed seed JSON despite an existing policy.
- **Root Cause**: Legacy-memory normalization parsed bootstrap environment settings unconditionally after locking the durable row.
- **Resolution & Invariant**: Keep initial seeding strict, but skip optional normalization if later override settings cannot be read. Never mutate the durable policy in that case; retain unit and PostgreSQL regression coverage.

### [2026-12-04] [WEB/CONFIGURATION-COLLECTIONS] Keep editors separate from inventories
- **Context / Symptom**: Each configured model and connection rendered a complete form, making Admin settings grow by hundreds of pixels per entry.
- **Root Cause**: Inventory browsing and field editing shared one permanently expanded surface.
- **Resolution & Invariant**: Paginate summaries and open one RHF-backed modal editor; closing preserves drafts, successful version reset clears secrets, and validation reveals the first invalid off-page record. Modal save controls explicitly target the parent form across the portal.

### [2026-12-04] [USAGE/ANALYTICS-DIMENSIONS] Keep execution agent separate from task
- **Context / Symptom**: Admin could configure several agent roles but usage exposed only model/provider/feature grouping.
- **Root Cause**: The API already returned AGENT_ROLE aggregates, but the UI omitted this dimension and drilldown defaulted to a model filter.
- **Resolution & Invariant**: Expose recorded agent aggregates with the assignment screen's labels, drill only through agentRole, and keep feature grouping independent. Missing or unrecognized roles never inherit current model configuration.

### [2026-12-04] [USAGE/OPERATOR-OVERVIEW] Separate monitoring from token inspection
- **Context / Symptom**: Admin could see many token fields but could not tell who consumed credits or which stage needed investigation.
- **Root Cause**: Overview, rankings and history exposed token composition and runtime metadata at the same level as operational outcomes.
- **Resolution & Invariant**: Prioritize debited credits, calls, failure rate and response time; keep user/agent drilldowns and move token buckets into invocation inspection. Empty rates and absent timings remain unavailable, and unreceived settlements remain explicit beside credits.

### [2026-12-04] [USAGE/DECLARED-GROUP-INVENTORY] Show unused declared groups
- **Context / Symptom**: Admin saw one agent and a few features and could not tell whether other configured categories existed.
- **Root Cause**: Ranking tables contained only groups with observed API aggregates.
- **Resolution & Invariant**: Union declared agent/feature categories with observed groups in the table, adding zero-call rows only for absent groups in the complete filtered report. Preserve custom observed identities and missing financial evidence; declared zero-use groups remain visible in the comparison legend and table.

### [2026-12-04] [USAGE/CHART-PREFERENCE-I18N] Separate user comparison from category share
- **Context / Symptom**: Admin preferred donut shares for category analysis, and the USER selector displayed an untranslated key.
- **Root Cause**: Agent/model/provider/features reused the user comparison chart, while USER had been added as a dimension without locale labels.
- **Resolution & Invariant**: Use full-scope donut shares for non-user dimensions, preserve user comparisons, keep zero categories in the legend, and verify every dimension label in EN/VI plus the User table header in real Chrome.

### [2026-12-04] [ADMIN/PAGINATION-DENSITY] Hide navigation without another page
- **Context / Symptom**: One-page usage/configuration tables displayed disabled Previous/Next controls and unnecessary footer space.
- **Root Cause**: Shared Admin pagination and local AI collection footers rendered regardless of page count.
- **Resolution & Invariant**: Hide navigation for zero/one page, retain multi-page actions and bounds, and keep user comparisons vertical while compact category donuts use a side-by-side legend where space permits.

### [2026-12-04] [USAGE/NAVIGATION-SPACE] Preserve the task and use page space
- **Context / Symptom**: Reload reset the selected usage tab; compact side-by-side tables and capped legends forced internal scroll despite available page width.
- **Root Cause**: Navigation existed only in component state and chart/table layout constrained their content independently.
- **Resolution & Invariant**: Restore validated tab/group/metric from URL before writing URL state, preserving native router history state. Keep large donuts, unrestricted legends and full-width responsive tables; mobile records wrap instead of creating internal scrollbars.

## 2026-12-05 — Managed AI configuration startup availability
- **Context / Symptom**: A newly deployed SERVER-mode agent exited before Admin could save its first AI configuration.
- **Root Cause**: Agent import resolves managed routes synchronously during runtime startup; a missing configuration returns HTTP 503 and aborts the process.
- **Resolution & Invariant**: Await authenticated configuration availability before agent import and capacity registration. Retry only transport availability failures and HTTP 503 every fifteen seconds; authentication, invalid bundles and runtime/persistence failures remain fatal. Waiting must never dispatch a model or change wallet state.
- **Verification**: Startup retry, fatal status classification, lifecycle ordering, cancellation and FILE-mode bypass tests; managed-route and cancel/resume regression suites. HTTP runtime readiness remains unavailable until initialization completes.

## 2026-12-05 — Usage warnings need scoped investigation actions
- **Context / Symptom**: A global daily error warning was visible separately from its KPI, with no direct route to the failed calls behind it.
- **Root Cause**: Warning policy used a daily server summary while KPI totals followed report filters; investigation had no explicit scope transition.
- **Resolution & Invariant**: Highlight the Error rate KPI using daily policy, label daily rate and threshold separately from filtered totals, and investigate through the exact server-owned UTC interval. Clear unrelated user/model/latency filters only for global daily warnings; preserve report filters for ordinary failed-call investigation.
- **Verification**: Query projection and explicit button-click tests, seeded 12-of-100 warning preview, and browser validation of the failed invocation list/detail flow. Preview assets remain development-only and never write billing records.

### [2026-12-05] [USAGE/DONUT-CORNERS] Keep separated slices visually consistent
- **Context / Symptom**: Large donut slices had semicircular ends while small slices had square ends.
- **Root Cause**: A size threshold switched SVG stroke caps between round and butt; round caps used half the full ring thickness as their radius.
- **Resolution & Invariant**: Separated slices use filled annular paths with four corners capped at 2px. Tiny slices clamp geometry to fit instead of switching cap styles. Continuous rings keep their original geometry.
- **Verification**: A 95/5 split fails before the fix and passes afterward, checking four quadratic corners on both slices; usage focus/drilldown regression tests also pass.

### [2026-12-05] [USAGE/EXECUTION-ATTRIBUTION] Measure roles and features at the call boundary
- **Context / Symptom**: Analysis listed unused configured categories while real researcher calls inherited Root attribution and failed attempts lost feature/timing metadata.
- **Root Cause**: The child copied parent role middleware, operations defaulted to generic agent calls, and telemetry contracts/mapping omitted operationType and durationMs. The UI filled missing groups with zero-use inventory rows.
- **Resolution & Invariant**: Bind child identity separately; set execution-owned feature defaults with explicit internal-operation overrides; persist optional feature and monotonic timing through Python callback, schema, mapper and telemetry kernel. Only observed groups appear in Analysis. Historical inferred metadata keeps its provenance.
- **Verification**: RED reproducers for role inheritance, metadata loss, timing and invented groups; Python regression plus live Python HTTP/Postgres test verifies lifecycle idempotency and matching role/feature totals, known tokens, failure count and measured duration average on a disposable test DB.
- **User clarification**: Keep all supported roles/features visible at zero when unused; hiding them implies the system has fewer capabilities. Catalog completion is presentation only and must never replace observed missing evidence or add fake invocation/charge records. Tracking verification remains independent of the zero-call inventory.
- **Summary ownership regression**: The claim-author factory passed the coordinator role to its summarization helper. Summary helpers must use the child execution role while retaining SUMMARIZATION as their operation. A factory-to-context RED/GREEN test verifies the role/feature pair and restoration of the outer context.

### [2026-12-05] [USAGE/FILTER-NUMERIC-BOUNDS] Constrain latency at the input and schema boundaries
- **Context / Symptom**: Administrators could step latency into negative values, and unrelated filter fields crowded the modal.
- **Root Cause**: Number inputs omitted min/step constraints; a flat field loop provided no task hierarchy or persistent action area.
- **Resolution & Invariant**: Latency inputs use min=0 and step=1; schema validation independently rejects negative/fractional values and locates inverted-range errors at the upper bound. Separate scope groups and keep optional latency collapsed with non-scrolling submit actions.
- **Verification**: Regression tests cover stepDown at zero, native range/step validity, schema rejection, valid zero bounds and error-field attribution. Browser verification remains required separately from DOM tests.

### [2026-12-05] [TRACKING/SQL-CTE-ALIAS] Keep assessment filters within each CTE's alias scope
- **Context / Symptom**: PR #715 API database tests failed with PostgreSQL 42P01 for four customer-obligation aggregate reads.
- **Root Cause**: The portfolio_evaluation CTE selected Assessment as a but referenced decision alias e in its optional assessment filter; e exists only in the following normalized CTE.
- **Resolution & Invariant**: Filter assessment coverage with a.id and retain the owner predicate. Never reuse a predicate across CTEs without checking the relation aliases available in each scope.
- **Verification**: Existing PostgreSQL parity suite reproduced 4 failures before the fix and passed all 31 afterward. Additional assertions verify a selected assessment and a missing assessment return consistent coverage summaries; 30 loader unit tests also pass.

### [2026-12-05] [PRICING/FIELD-ACCESSIBLE-NAMES] Keep validation text outside field labels
- **Context / Symptom**: A real Chromium pricing test could find Input price before validation but lost that exact label after an invalid amount was submitted.
- **Root Cause**: The inline error was nested inside the wrapping label, becoming part of the input's accessible name.
- **Resolution & Invariant**: Use an explicit label/input ID pair and render validation separately through aria-describedby and aria-invalid. Align scheduling field containers at the start so helper text does not stretch adjacent controls.
- **Verification**: Playwright reproduces the missing exact label after validation before the fix; afterward it finds the same field, reads aria-invalid, enables scheduling, verifies aligned controls and checks mobile overflow without price mutations.

### [2026-12-05] [PRICING/SAVE-IDENTITY] Bind retry identity to one canonical request
- **Context / Symptom**: Price saving reused the same request key after a failed draft was edited, and success stayed visible on an edited form.
- **Root Cause**: The form rotated identity only after success and rendered mutation success independently of draft lifecycle.
- **Resolution & Invariant**: Retain a key only for an identical canonical request, allocate another for a changed payload, lock in-flight submits, and close an acknowledged draft with server-derived applied/scheduled feedback. Never treat a transport failure as proof the save did not happen.
- **Verification**: Chromium intercepts all writes and asserts identical retry keys, distinct edited keys, pending duplicate suppression, retained error input, refreshed table rates and fresh dialog state after success.

### [2026-12-05] [PRICING/NAVIGATION-STATE] Restore validated URL state before persisting UI selection
- **Context / Symptom**: Pricing always returned to Current prices after a reload; opening filters shifted the reporting table down.
- **Root Cause**: The selected tab lived only in component state and filters expanded inside page flow.
- **Resolution & Invariant**: Hydrate supported tab IDs from the URL before writing changes, preserve router history metadata, and use a focus-managed filter dialog. Pagination applies to the filtered active tab, resets on explicit tab/filter changes, clamps shrinking results and hides for one-page datasets.
- **Verification**: Chromium checks reload persistence, unchanged table position during filter opening, mobile modal overflow, scoped filter apply/reset and a 21-record history split into 20+1 rows; all nine pricing E2E cases pass.

### [2026-12-05] [PRICING/DETAIL-UTC] Match displayed timestamps to the promised time zone
- **Context / Symptom**: Pricing detail fields labeled UTC displayed 07:00 for an instant at 00:00 UTC on a Vietnam-configured machine.
- **Root Cause**: The general locale formatter inherited the host time zone even though the field labels promised UTC.
- **Resolution & Invariant**: Format pricing detail dates explicitly with timeZone UTC; locale only controls language/number order. Never borrow live identity or rates when the inspected assignment's pinned snapshot is missing.
- **Verification**: A scoped test under TZ=Asia/Ho_Chi_Minh fails with the seven-hour drift before the fix and passes afterward; pinned-snapshot missing-state and Chromium Details/copy/mobile tests also pass.

### [2026-12-05] [PRICING/LATE-SAVE-DIALOG] Keep asynchronous feedback attached to its originating form
- **Context / Symptom**: An administrator closed a pending pricing form and opened another; the earlier response then closed the new draft and displayed its own save notice.
- **Root Cause**: The async submit callback invoked parent dialog success after its originating form had unmounted.
- **Resolution & Invariant**: Shared query-cache refresh still completes, but a dismissed form does not reset local input, display errors or invoke its parent success callback after acknowledgement.
- **Verification**: Chromium holds the save response, closes/reopens the dialog, releases the response, waits for save/refetch to settle and verifies the newer dialog remains open without the previous save notice. RED before lifecycle guard; all 11 pricing E2E pass afterward.

### [2026-12-05] [PRICING/EXPLICIT-REVIEW] Show price comparison only at the confirmation boundary
- **Context / Symptom**: The price editor displayed a permanent comparison at the bottom, but the user wanted a review step after Save with a separate confirmation action.
- **Root Cause**: Preview and persistence were part of one submit action rather than separate edit/review/confirm interactions.
- **Resolution & Invariant**: First submit validates and captures the draft plus canonical request without any write. The same dialog shows the review, Back preserves input, and only explicit Confirm invokes persistence. Review starts at its heading, not at the editor's old scroll position.
- **Verification**: Chromium checks no comparison in the editor, zero POSTs after opening review or going back, retained edits and exactly one correctly priced request after confirmation. Updated retry, scheduling, pending and late-response regression flows pass.

### [2026-12-05] [PRICING/ARCHIVE-WIDTH] Separate operational tables from technical evidence
- **Context / Symptom**: Effective periods and Price history overflowed horizontally and audit prose made a single row excessively tall.
- **Root Cause**: Auto-layout tables exposed eight columns including unbounded scope keys, UUIDs, actor IDs and long reasons.
- **Resolution & Invariant**: Keep bounded operational columns, truncate long model names, and retain complete technical evidence in Details. Use cards below the desktop breakpoint; resolve assignment identity only from its pinned snapshot and format UTC explicitly.
- **Verification**: Chromium reproduction failed on the old eight-column layout; compact 4/6-column tables, inspection, desktop fit and mobile reflow pass after the fix.


### [2026-12-05] [PRICING/FORWARD-ONLY-HISTORY] Join price periods and reject backdated new authority
- **Context / Symptom**: Separate period/version tabs duplicated the same creation flow, while a new unassigned price could start in the past even though replacements could not.
- **Root Cause**: Past-date validation existed only inside the replacement branch; the UI split pinned rates from their effective intervals.
- **Resolution & Invariant**: Validate all new starts against transaction database time after successful replay lookup and before any write. Immediate mode pins database time. Present each interval with its exact pinned version; preserve missing snapshots and unassigned versions explicitly and never infer periods from publication dates.
- **Verification**: RED tests reproduced accepted past creation and the three-tab layout. GREEN includes form rejection, future/immediate creation, replay after effective time, status-filter joins, missing metadata, legacy URL restoration, 14 Chromium and 10 isolated PostgreSQL HTTP cases. Publication-audit assertions exclude authentication audit events.


### [2026-12-05] [PRICING/CANCEL-FUTURE] Cancel the interval and restore adjacent coverage atomically
- **Context / Symptom**: Admin could not withdraw an upcoming price; simply setting cancelledAt would leave a predecessor shortened at the withdrawn price start.
- **Root Cause**: Scheduling had already truncated the preceding interval, while there was no explicit cancellation command or UI confirmation.
- **Resolution & Invariant**: Cancel only future periods after scope serialization and a fresh database clock read. Restore only the same-scope non-cancelled predecessor ending at the target start, up to the target's former end, preserving later schedules. Cancel before extending to respect the overlap constraint; keep immutable snapshots and show CANCELLED separately. Repeated cancellation has no additional writes; legacy supersede must reload after waiting for the same lock.
- **Verification**: RED endpoint404/button absence, then PostgreSQL cancellation/replay/duplicate concurrency, stale/start/RBAC/extra-field rejection, first-price cancellation, middle-of-chain restoration and transaction-failure rollback. Browser confirms dismissal causes no POST, retry preserves expected version, cancelled history remains inspectable and mobile has no overflow. Final 16 Chromium and 14 isolated PostgreSQL cases pass.


### [2026-12-05] [PRICING/LIVE-INTERVAL-AND-TTL] Price the effective buckets and evaluate interval boundaries after locks
- **Context / Symptom**: New cache-write prices lacked TTL rates, edits silently retained old TTL overrides, scheduled successors made active history appear SUPERSEDED, and transaction-start time accepted dates that passed during lock waits.
- **Root Cause**: Form serialization omitted/inherited TTL fields outside the editable schedule; lifecycle checked successor flags before actual dates; creation validated time before scope serialization.
- **Resolution & Invariant**: Flat write pricing materializes aggregate/5m/1h rates; distinct TTL prices are explicit editable overrides and review renders the canonical request. Hidden disabled drafts do not block validation. Derive lifecycle solely from cancellation and half-open time bounds. Read PostgreSQL clock_timestamp after scope locks. Bounded current-price edits preserve successor To/linkage, with the boundary captured in review/request; snapshots and original invocation pins remain immutable.
- **Verification**: RED→GREEN permanent web/backend tests for all four audit findings plus hidden-field validation, actual split-usage billing, editing before a scheduled successor, preserved cancellation chain and browser-confirmed TTL values. Final 18 Chromium, 16 isolated PostgreSQL HTTP, 20 API unit and 29 web tests pass.
### [2026-12-05] [ASSESSMENT/ORIGINAL-CONTENT] Keep interface language independent from audit admission
- **Context / Symptom**: Retiring Assessment translations exposed a dependency between the app locale and whether rules, questions, and reports could be read.
- **Root Cause**: The BFF forwarded the interface locale to translated projections, and the rule picker used translation readiness to gate audit submission.
- **Resolution & Invariant**: Read persisted content by assessment and pinned artifact identity. The picker submits canonical rule IDs, and the worker uses Vietnamese for new invocations.
- **Verification**: Check EN/VI switching without new content reads, audit submission without translation data, original report digests, and zero translation jobs after rule-set publication.

### [2026-12-05] [CI/PRICING-ROUTE-AND-RETIRED-LOCALE] Validate cross-module test contracts after merging
- **Context / Symptom**: PR #721 failed route-surface, web BFF locale and API static checks after merging develop.
- **Root Cause**: The new cancel endpoint was absent from the explicit route allowlist; inherited tests still required retired assessment locale forwarding, omitted parsed direction defaults and declared a zero-argument query mock. An AI configuration E2E fixture also backdated an initial price despite forward-only creation.
- **Resolution & Invariant**: Add only the reviewed cancel route; keep original-content BFF assertions across locale switches; supply canonical parsed filter values and type mocks with their actual call signature. Create immediate-price fixtures through applyImmediately, preserving DB-clock and replay assertions. Never restore retired production behavior to satisfy stale tests.
- **Verification**: Reproduce each failure locally, then run the route-surface and Legal Relation suites, locale BFF tests, API typecheck and changed-test lint.

### [2026-12-06] [BILLING/PHYSICAL-SLOT-VS-PRICING] Separate completed usage from unresolved provider execution
- **Context / Symptom**: A completed model call with token evidence could block the customer wallet indefinitely when its pinned tariff could not price a bucket.
- **Root Cause**: Pricing failure reused OUTCOME_UNKNOWN and wallet concurrency counted it as active provider work; encrypted response replay also required monetary settlement.
- **Resolution & Invariant**: Record PRICING_PENDING with the immutable callback fingerprint and secret-free usage evidence, retaining price pins/exposure without a zero-price receipt or debit. Release only physical concurrency, refuse same-operation redispatch, preserve exact replay and permit recovery of the already-produced answer. Unknown evidence and exposure-integrity failures remain held; completed usage cannot be relabeled no-usage.
- **Verification**: RED PostgreSQL slot test and Python response recovery test, followed by ON/OFF HTTP replay/new-operation/single-slot/no-debit checks and settlement/recovery regression suites.

### [2026-12-06] [RECONCILIATION/OPERATIONAL-QUEUE] Show customer impact independently from financial review
- **Context / Symptom**: Reconciliation exposed opaque identifiers, raw microcredit exposure and a no-usage action for completed unpriced usage; the default dialog header also placed business labels side by side.
- **Root Cause**: The queue projected technical identifiers rather than owner/assessment/receipt context, and the form did not gate the action by admission state. Shared dialog headers use a horizontal flex layout.
- **Resolution & Invariant**: Batch persisted business labels and explicit usage, filter attention/resolved on the server before pagination, derive physical impact only from recognized admission states, keep unknown costs unavailable, hide invalid no-usage choices, and stack dialog identity with bounded scrollable content.
- **Verification**: RED-to-GREEN form/table and header tests; desktop/390px/320px Chromium flows plus live local seeded-page checks in Vietnamese. Demo identities are namespaced, read-only with respect to real wallets, and seed refuses non-local targets.

### [2026-12-06] [RECONCILIATION/ACCOUNT-VS-WALLET-WAIT] Explain slot contention without implying account suspension
- **Context / Symptom**: The reconciliation modal's blocked-call label was read as a user account ban or a system-wide block.
- **Root Cause**: Physical invocation status, financial review and the scope of the wallet slot were not explained separately.
- **Resolution & Invariant**: Use business execution statuses, state explicitly that further AI calls sharing the wallet wait while the account remains active, and distinguish unpriced completed usage with no debit. Show the real consumed timestamp only when present; keep technical review states collapsed.
- **Verification**: RED-to-GREEN status/hint presentation tests plus desktop and narrow-screen Chromium assertions for same-wallet waiting, pricing pending, no-usage eligibility and stacked dialog identity.

### [2026-12-06] [BILLING/COMPLETION-VS-USAGE] Missing usage does not imply an executing model call
- **Context / Symptom**: A fully returned response without usage held the wallet slot as though the provider outcome were unknown.
- **Root Cause**: Missing financial evidence was collapsed into OUTCOME_UNKNOWN; wallet admission also had a one-call pilot cap.
- **Resolution & Invariant**: Persist USAGE_PENDING with the callback fingerprint, release only physical concurrency, retain EVIDENCE_PENDING without debit/receipt, and forbid same-operation redispatch. Recovery replays explicit completion only with its authenticated saved answer. Timeout/crash without completion and stronger integrity holds remain held. Wallet admission serializes at most three active invocations under the wallet lock.
- **Verification**: RED worker missing-usage and contract cap tests plus PostgreSQL RED completion test; GREEN completion replay/no-debit/conflicting-callback tests, four-request race, held-slot sweeper coverage and Chromium desktop/mobile reconciliation inspection.

### [2026-12-06] [BILLING/ESTIMATE-VS-INTEGRITY] Configuration thresholds are not reconciliation decisions
- **Context / Symptom**: A correctly priced completed call above its original estimate held a wallet slot and created an integrity case; an explicit MAX_TOKENS response also remained unresolved.
- **Root Cause**: Forecast variance and a provider output stop were treated as ambiguous execution or corrupt billing, while stop metadata was not preserved across settlement recovery.
- **Resolution & Invariant**: Settle actual valid usage under the pinned tariff and issuance debit authority; classify cost/output limits as informational warnings from existing immutable admission/receipt evidence. Keep provider caps, identity checks, unknown outcomes, invalid usage and missing pricing separate. Persist finish reason before callback and replay it unchanged. Never compare cost against exposure after settlement clears it.
- **Verification**: RED-to-GREEN PostgreSQL cases across ON/SHADOW/OFF plus MAX_TOKENS completion; exact bigint warning tests, analytics projection checks, saved-reason recovery and desktop/mobile Chromium History/Details flows.

### 2026-12-06 — Recovered usage settlement and closed-case visibility
- Incident: A resolved case without refundable balance disabled its Actions tab, hiding the completed settlement summary after refetch.
- Root cause: Tab eligibility considered only legacy decisions and compensation, omitting the composed settlement surface.
- Invariant: Keep a supplied settlement result accessible after case closure, including zero-debit OFF/SHADOW receipts. Financial authority remains server-side and requires an unchanged reviewed quote.
- Verification: Chromium regression covers preview, editing evidence, confirmation and persisted success at desktop and mobile widths; PostgreSQL tests cover pinned prices, authorization, rollback and concurrent replay.

### 2026-12-06 — CI contracts after Admin settlement integration
- Incident: CI rejected new settlement routes, localized legal-version labels and a node-only package export.
- Root cause: Route allowlist omitted the reviewed endpoints, a display test assumed an English version prefix, and the retirement checker treated every export as a string.
- Invariant: Register intentional routes explicitly; derive localized expectations from message keys; validate every conditional-export leaf without removing server-only packaging conditions.
- Verification: Focused route/overview tests and the retirement gate reproduce failures before changes; conditional-export tests preserve invalid-target rejection across nested branches.

### [2026-12-06] [BILLING/TOP-UP-PRESENTATION] Keep transfer amounts and quoted credits distinct
- **Context / Symptom**: The top-up history omitted the VND unit, the estimate omitted received credits, and pending orders prioritized a new-order form over payment details.
- **Root Cause**: History formatted the server's VND amount as credits, while the estimate and payment views only rendered some of the available response fields.
- **Resolution & Invariant**: Format order amounts as VND and use the server quote for received credits. Reuse the same order data in the table and narrow list. Only pending transfers present the configured recipient and copy action. Resuming an existing order must not create a new one.
- **Verification**: Focused tests reproduced missing units, quote fields, and recipient details, then passed after the changes. The Chromium lifecycle covers resuming an order and disclosing a mobile history reference.

### [2026-12-06] [BILLING/USAGE-PRESENTATION] Separate applied usage filters from hidden drafts
- **Context / Symptom**: The selected period was invisible and every advanced field preceded the report on narrow screens. Each history record repeated all token details.
- **Root Cause**: Preset buttons had no applied state and submitted the shared form draft. The history used the same expanded layout at every pane width.
- **Resolution & Invariant**: Match presets against the applied UTC range. Change only the dates and page when choosing a preset, preserving applied model, provider, and status while leaving other drafts for explicit submission. In both history layouts, display only receipt-backed VND charges and distinguish zero from an absent receipt.
- **Verification**: The responsive Playwright reproducer fails without the pressed period state. Regression coverage also exercises advanced drafts, keyboard disclosure, exact charges, and layout at 320 through 1440 pixels.

### 2026-12-06 — Billing credit units and absent entitlements
- Incident: Payment table and details formatted order credits as VND; missing entitlement values also require explicit null handling.
- Root cause: Reusing the payment currency formatter obscured the distinction between order credit units and posted wallet credits.
- Invariant: Format credit units as exact integers without currency; null remains unknown, and order status alone indicates fulfillment. Display reconciliation state independently.
- Verification: RED/GREEN UI tests cover currency leakage, null values and large integers; browser checks cover named/fallback accounts, UTC times, mismatch and unmatched payments at three widths.

### 2026-12-06 — Read-only payment investigation on small screens
- Incident: The expanded payment dialog clipped its header and default autofocus jumped to a technical summary, scrolling past the customer section on phones.
- Root cause: An unbounded flex body competed with the header for height, and the first tabbable element was near the end of the content.
- Invariant: Bound the body with min-height zero and inner overflow, preserve the header, and focus the dialog title so the initial view starts with customer evidence. Original order amount must be projected separately from received money.
- Verification: RED/GREEN viewport assertions retain title and Customer heading on mobile; browser checks cover missing evidence, mismatches and duplicates without financial writes.

### 2026-12-06 — Billing report windows and exact attention drilldown
- Incident: A fixed seven-day chart disagreed with the selected reporting period; zero days appeared as payments and the largest bar exceeded plot bounds.
- Root cause: Chart SQL and export/dashboard cutoff logic were independent; chart scaling imposed a nonzero minimum and a 135-percent maximum.
- Invariant: Share UTC calendar-window logic across report sections and export. Preserve zero at baseline, bound plot percentages, and map an attention KPI to all three canonical unresolved statuses with the same gateway scope.
- Verification: RED/GREEN period and chart tests, disposable PostgreSQL timezone/group/export tests, Chromium 90-day/tooltip/drilldown/export/empty-state checks and live local BFF validation.

### 2026-12-06 — Billing workbench query scope and safe CSV
- Incident: Report state was lost on reload, search could not reach off-page payments, and quoting CSV did not neutralize formula prefixes, including Unicode whitespace.
- Root cause: Filters lived only in component state; report/export/search/cache scopes were not unified, and CSV quoting was mistaken for spreadsheet text escaping.
- Invariant: Validate and persist the complete presentation state; query search on the server and include it in export/cache identity. Prefix formula-like external cells after accounting for Unicode/control whitespace. Match SelectTrigger size variants instead of overriding them with lower-specificity utilities.
- Verification: RED/GREEN CSV/control-height regressions, 744 Web tests, 205 API tests, isolated PostgreSQL off-page/code/email/export tests and 11 Chromium flows including history, invalid bookmarks, EN/VI, mobile and negative API states. Measure control CSS rather than transformed popup bounds during animation.


## 2026-12-06 — Separate interrupted invocation capacity from financial evidence
- **Context / Symptom**: Assessment Resume was blocked by uncertain prior calls even when wallet concurrency was available.
- **Root Cause**: Financial uncertainty doubled as physical occupancy and graph-task request IDs were reused across replacement execution leases.
- **Resolution & Invariant**: Release timeout/failure slots while preserving old evidence; only validated replacement assessment leases can obtain a new physical ordinal. Keep live/completed and genuine integrity guards. Hash lease-bound request identity and use server ordinals for recovery/callbacks. Slot release is never proof of zero cost or replayable output.
- **Verification**: Permanent RED→GREEN worker identity/timeout callback tests, admission policy tests, PostgreSQL replacement admission and late-usage replay, and browser reconciliation status verification.
### [2026-12-06] [DEPLOY/SANDBOX] Preserve sandbox identity across image releases
- **Context / Symptom**: Deploying a sandbox image by assigning its digest directly to the runtime would change the identity of otherwise reusable repository containers.
- **Root Cause**: Sandbox reuse checks compare the configured image reference with the stored container label, so a reference change can recreate the container and its workspace on resume.
- **Resolution & Invariant**: Pull and verify the digest before drain and switch the stable runtime alias at cutover. Advance last-good and previous tags only after service and admission checks pass.
- **Verification**: Bootstrap fixtures cover pull failure, revision mismatch, and low disk after pull. Deploy fixtures cover stable alias activation and preserving last-good when the runtime admission check fails.


## 2026-12-06 — Validate shared locale types through the package build
- **Context / Symptom**: PR #729 failed across API, web and worker jobs before tests because interruptedHint was absent from the shared locale shape.
- **Root Cause**: Locale objects were extended without updating packages/i18n/src/types.ts; app-only type checks did not establish a successful shared-package build.
- **Resolution & Invariant**: Add new locale keys to the shared shape and both locale dictionaries. Require an exit-zero build:runtime-packages result before considering downstream application checks sufficient; do not continue past a failed build as if it passed.
- **Verification**: The original i18n build reproduces TS2353 before the type correction; the same forced package build and workspace typecheck must pass afterward.


## 2026-12-06 — Keep Phase D financial acceptance fixtures aligned with approved policies
- **Context / Symptom**: Three full-CI debit acceptance tests still expected held timeout slots or unsupported-bucket pricing failures after those policies changed.
- **Root Cause**: Focused admission/settlement tests were updated while the separate production-debit suite retained old fixture assumptions.
- **Resolution & Invariant**: Use genuinely missing tariff snapshots for unresolved-pricing protections; verify omitted secondary rates are free with counts retained, expired unknown calls release capacity, and a fourth live call still rejects. Preserve recorded-usage immutability, atomic debit rollback and sponsorship isolation.
- **Verification**: The original three tests fail locally on an isolated PostgreSQL database; all 35 Phase D tests pass with the updated fixtures, with scoped ESLint passing.


## 2026-12-06 — Provider management identity is independent of inference protocol
- **Context / Symptom**: Extensible provider management requires choosing a vendor API without changing existing Anthropic/OpenAI/Google inference connections.
- **Root Cause**: A protocol identifies a wire format, not the vendor that owns account/quota APIs; reusing old credentials after a provider-type change could cross credential boundaries.
- **Resolution & Invariant**: Keep providerType optional for legacy configurations, select management adapters explicitly, require key re-entry on provider changes, and bind each adapter to reviewed destinations. Unsupported adapters expose capabilities=false; absent quota stays null. Worker SDK routing remains protocol-based.
- **Verification**: RED→GREEN encrypted-key switch test, adapter/registry/bounded transport tests and a Python managed-route regression confirm no credential leakage or inference-protocol change.

## 2026-12-06 — Preserve management provider identity in public-view form mapping
- Incident: Browser verification showed a saved TEAMSOCLO connection as CUSTOM because the explicit public-view-to-form projection omitted the new optional providerType field.
- Root cause: Contract/view support was added without updating the narrow editable-field projection.
- Invariant: Every nonsecret writable identity field must survive view-to-form mapping; secret-presence flags and plaintext keys must remain excluded.
- Verification: admin-ai-provider-form.test.ts reproduces undefined vs TEAMSOCLO before the fix; browser checks the selected management provider and discovery capability after the fix.

## 2026-12-06 — Provider monitoring leases and request evidence boundaries
- Incident: New management monitoring must coordinate multiple API instances without mixing provider-key history with physical invocation authority.
- Root cause: JavaScript Date truncates PostgreSQL sub-millisecond timestamps; response/message IDs and management request IDs also have different meanings.
- Invariant: Normalize timestamp CAS lease tokens to milliseconds at creation. Accept account snapshots only under the captured config version and current lease; verify request attribution only with explicit request ID, saved connection and credential generation. Unknown provenance remains manual.
- Verification: Real PostgreSQL lease/outbox tests cover concurrency, expiry, rotation, SMTP retry/DLQ and no financial writes. Exact/message/missing/rotated-ID tests and browser prefill flow preserve the separate settlement preview/confirm path.

## 2026-12-06 — Verify the live API schema after shared-contract changes
- Incident: The customer form accepted providerType but local NestJS still returned HTTP 400 for that field; mock browser tests had not exercised the old running API process.
- Root cause: The long-running API process retained the earlier loaded contract/controller modules. Rebuilding emitted files did not itself reload the process.
- Invariant: After shared contracts or API modules change, verify a live read-only/stale-version validation request against the actual running API, not only fixture browser tests. Coordinate an authorized API restart when live process/schema versions diverge.
- Verification: Legacy stale-version saves returned 409; the same payload with providerType returned 400 directly from NestJS and through BFF, with unchanged DB configuration version. After the user-authorized API restart, both direct API and BFF accept providerType (stale probes now return 409). Browser save succeeds, persisted configuration advances from version 6 to 7 with TEAMSOCLO, and the real connection editor displays Provider monitoring. API health remains 200.

## 2026-12-06 — Stable defaults for controlled AI configuration fields
- Incident: AI configuration displayed unsaved changes on initial load and after reverting a real edit.
- Root cause: Mounting optional role Controllers added keys absent from the default baseline; opening a password field likewise registered an undefined apiKey key absent from defaults. React Hook Form compares object key sets as well as values.
- Invariant: Seed all controlled optional roles with explicit blank inheritance values and register the empty secret slot as undefined in the baseline. Normalize blank roles out of validated writes and never populate any stored key value.
- Verification: Permanent Playwright reproducer failed on initial load before the fix, then on revert until the empty secret baseline was fixed. GREEN covers initial load, tab navigation, editor mount, real edits, successful save/remount and revert; unit tests preserve providerType and exclude key material from JSON.

### 2026-12-06 — Email templates added during watch
- Root cause: Nest compiled service changes but did not copy newly added HTML assets into dist; source-only tests missed ENOENT.
- Invariant: enable asset watching and verify template availability in the running build before declaring email delivery ready.
- Verification: scripts/mail-assets-watch.test.mjs and compiled renderer smoke check.

### 2026-12-06 — Provider CI credential fingerprints and form secrets
- Root cause: fast SHA-256 fingerprinting triggered CodeQL; a legacy test confused an undefined RHF field with a leaked credential.
- Invariant: credential fingerprints use slow deterministic derivation; secret isolation is checked on serialized requests as well as form values.
- Verification: provider-generation.spec.ts and admin-ai-configuration.test.ts reproduce failures before correction.

### 2026-12-06 — Root capacity at runtime startup
- Incident: Fogewise returned HTTP 429 to an existing audit immediately after runtime restart.
- Root cause: Incarnation registration initialized effective capacity at zero and the asynchronous first report arrived after the broker redelivery.
- Invariant: Report measured capacity after registration and before serving submissions. Keep periodic reporting and fail-closed admission when measurements are unavailable.
- Verification: The targeted startup regression failed before the change and passed afterward. Fogewise independently admitted the existing audit on automatic retry after its first report.

### 2026-12-06 — Anthropic Assessment Root tool-result overflow
- Incident: Fogewise audit reached model execution, then failed when the Anthropic gateway estimated 1,026,128 input tokens against its 1,000,000-token limit.
- Root cause: The framework's approximate context count let oversized recent tool output reach the provider. Local metering's diagnostic estimate was also below the gateway's estimate.
- Invariant: Count Anthropic Root context conservatively before applying the native offload budget. Keep recovery pointers and do not use the estimate as billable usage.
- Verification: A 2,458,063-character tool result reached the dispatch fixture unmodified before the fix. After the fix, the native compactor dispatched a bounded excerpt with the original path and tool-call identity.

### 2026-12-06 — Broker confirmation does not claim Discovery
- Incident: Fogewise retained a QUEUED Discovery with a PUBLISHED outbox command and empty broker queues.
- Root cause: Subsequent outbox polls excluded published rows even while their Discovery run had never been claimed. The first delivery's disappearance was not established.
- Invariant: Recover the exact unclaimed run once under its original command identity after the claim grace period. Keep the existing worker lease as the execution authority.
- Verification: Replaying the existing production command led to worker claim and Discovery completion. The PostgreSQL regression verified bounded recovery and exclusion of fresh, mismatched and claimed commands.

### 2026-12-06 — Root admission can outlive broker delivery
- Incident: A one-rule audit remained queued with free Root capacity and an already published command that was absent from the broker queues.
- Root cause: Published-command recovery matched Discovery leases only. The Root command had no admission or physical slot receipt.
- Invariant: Recover an active assessment's original Root command once after five seconds when all admission receipts are absent. Keep broker publication distinct from the worker's authoritative slot claim.
- Verification: Replaying the original production command acquired a slot and started the audit. A later assessment cancellation fenced execution. The PostgreSQL regression verifies recovery and excludes admitted or cancelled work.

### 2026-12-06 — Assessment erasure retains billable admission history
- Incident: Fogewise revoked a Root lease and erased runtime state, but the final assessment delete failed on the billable admission foreign key.
- Root cause: The assessment billing retention adapter detached usage telemetry while leaving admission records linked.
- Invariant: Close unconsumed authority before detaching admissions, then retain outcome and settlement history without changing wallet balances or the lease fence.
- Verification: The migrated PostgreSQL test reproduced the exact production FK failure before the fix and passed afterward, including preservation of settled charges.

### 2026-12-06 — Development debit against authorized production test database
- Root cause: environment/database and loopback-only checks blocked the explicitly selected remote lcsp_prod target before startup.
- Invariant: permit development ON for the specifically authorized 163.61.183.129:5432/lcsp_prod target; retain rejection of other remote datasources and avoid credential output.
- Verification: config.spec.ts tests both configuration entry points; live API health returned 200 after reload.

### 2026-12-06 — Provider quota counter discrepancy
- Root cause: live TeamSocLo used plus remaining differed from total by one token, causing valid account reads to reject.
- Invariant: tolerate at most one token in provider metadata, preserve original counters, reject larger contradictions; wallet settlement remains unchanged.
- Verification: adapter tests cover both signs at one and two tokens.

### 2026-12-06 — AI configuration tab persistence
- Root cause: selected task lived only in React state, resetting on document reload.
- Invariant: validated URL tab state owns task selection; switching tasks preserves unsaved form state.
- Verification: browser regression reloads all four tabs and checks invalid-value fallback.

### 2026-12-06 — Historical presentation interviews preserve database invariants
- Root cause: direct bulk insertion of historical facts/questions conflicts with current-case revision and append-only answer guards. Repository references also cannot stand in for authenticated provider credentials.
- Invariant: advance case revisions before accepting each fact; insert requests empty and append answers under revision CAS. Preserve repository references separately unless real owner authorization exists; never disable triggers to seed data.
- Verification: all persisted interview/event projections validate against shared contracts; 142 coverage scopes and unchanged billing parity rechecked.

### 2026-12-06 — Complete presentation reports require scope and publication lineage
- Root cause: an assessment state alone does not make a downloadable report; selected scopes require audit requests/items and valid state transitions.
- Invariant: preserve DB guards; link case pins, audit items, decisions, coverage, artifact schema, immutable storage and lifecycle. Synthetic source metadata must never grant real credentials or claim an actual scan.
- Verification: 110 scenario reports passed the production report loader; sample exported by production PDF renderer; wallet/ledger parity unchanged.

### 2026-12-06 — Seed verification must use the running API and customer flow
- Root cause: a provenance label was used as checkpointNamespace, and relative artifact paths resolved differently in the seed process and API. Direct storage reads alone missed both customer-facing failures.
- Invariant: checkpointNamespace equals assessmentId; seed artifact paths resolve against the API working directory. Validate durable completion events for overview counts and actual customer report navigation.
- Verification: runtime builder regression, all 142 canonical projections, 110 report-loader reads, production PDF export and browser Open report with zero failed API responses.

### 2026-12-06 — Overview activity must cover its selected interval
- Root cause: UI sliced fourteen server buckets to the final four, forced a scale of at least 100 and fabricated a 15% bar for zero values.
- Invariant: preserve every bucket, scale to the observed maximum, leave zeros empty and label each tooltip with its real interval. Sparse axis labels must never discard data.
- Verification: RED/GREEN rendered chart tests, interval/zero-series regression, live 90-day Chromium desktop/mobile verification and web typecheck.

### 2026-12-06 — Seeded settlements require attributed usage observations
- Root cause: financial settlement rows alone are intentionally excluded from UsageAnalyticsReader, which aggregates TELEMETRY and joins settlement by observedInvocationId. Cohort analytics were missing despite correct ledger parity.
- Invariant: seed one attributed telemetry row per physical scenario invocation, with the original user/assessment/run identity and zero financial authority; never rewrite old receipts or debit again.
- Verification: read-only verifier failed before backfill and passed after 1,029 linked observations; all ten wallet balances and versions unchanged; annual browser dashboard verified.

### 2026-12-06 — Customer wallet units must remain credits
- Root cause: customer usage converted microcredits into VND display and Billing formatted availableCredits/reservedCredits as currency, conflating service balance with bank payments.
- Invariant: wallet balances and model debits display credits; only top-up orders, quotes and bank transfers display VND. Preserve exact microcredit fractions without currency conversion.
- Verification: RED/GREEN unit-label regression, exact credit formatter tests, EN/VI wallet component tests, typecheck/lint and actual customer Billing/Usage browser views.

### 2026-12-07 — Seed previews must not depend on operator environment files
- Root cause: the preview subprocess loaded `.env` before checking `--apply`; local verification passed only because the workstation had that file, while clean CI failed with ENOENT.
- Invariant: pure previews return before loading database configuration; the regression must run from an isolated directory without `.env` and preserve any existing manifest.
- Verification: the isolated preview failed before moving environment loading and passed afterward; the locale regression also now asserts the approved seven-day overview default in both languages.

## 2026-12-07 — Verify Root receipt after customer resolution
- **Context / Symptom**: An accepted answer resolved the final human request while the audit still displayed the customer-wait state.
- **Root Cause**: The Root resume command was broker-confirmed, but the assessment had no delivery receipt, slot or new execution lease. The point of loss before admission was unconfirmed.
- **Resolution & Invariant**: Check the durable fact, lifecycle, command, admission and execution lease in order. A targeted replay must preserve the existing command identity and use canonical admission after confirming that the checkpoint is interrupted, no human blockers remain and no slot or lease is held.
- **Verification**: One confirmed replay on Fogewise produced a delivery receipt, admitted run, RUNNING transition and subsequent assessment activity without editing domain rows.
- **Local regression fix**: The outbox had exhausted its one automatic replay without a delivery receipt. Recover only the latest unreceived command while its Assessment is active, with a one-minute gap between repeat publications. The PostgreSQL regression starts from a previously recovered command and verifies throttling, supersession and stopping at admission.

## 2026-12-07 — Review qualified human answers without promoting them to facts
- **Context / Symptom**: A customer provided verifiable publication details with an explicit qualification about unconfirmed deployment. The answer was stored as pending and the Root had no review path for the text.
- **Root Cause**: Checkpoint review eligibility required the explicit unknown action and rejected all saved text proposals.
- **Resolution & Invariant**: Route only uncertainty-held text and explicit unknowns through the same exact request revision and checkpoint-bound review. Preserve the original answer, the open fact need and all contradiction guards. Remove the separate unknown action from the answer composer without changing historical answer rendering.
- **Verification**: The authorization regression fails before the change. API and PostgreSQL cases verify review command and admission, native graph tests verify rewait without a new fact or duplicated question, and Chromium verifies the four answer modes omit the unknown action.

## 2026-12-07 — Test Root concurrency across both runtime entry points
- **Context / Symptom**: PR CI exposed failures in async tool execution and the cross-process SQLite resume fixture after enabling parallel researchers.
- **Root Cause**: Root serialization only implemented the sync middleware hook, and the SQLite fixture shared one connection without serializing concurrent writes.
- **Resolution & Invariant**: Cover both sync and async tool execution, serialize Root-owned tools in each mode, and protect each test SQLite transaction. Root outbox recovery fixtures must age superseded commands and use real confirmation timestamps for backoff.
- **Verification**: Reproduced the CI failures locally. The async and sync compaction cases, cross-process resume and disposable PostgreSQL outbox suite passed after the fixes.

### [2026-12-07] [WEB/ASSESSMENT-FINDINGS] Group findings by legal provision
- **Context / Symptom**: The findings navigator repeated a provision for every rule result, and the detail called a settled non-applicable decision undetermined.
- **Root Cause**: Row identity came from the rule ID, while the detail inferred its verdict from the compliance outcome alone.
- **Resolution & Invariant**: Group by the pinned primary document, version, and exact locator, preserve per-rule verdicts in the detail, and give recorded applicability precedence when a rule is excluded. The regression suite exercises same-point grouping, distinct points, and non-applicable detail copy.

### [2026-12-07] [API/PINNED-CITATIONS] Validate the hydrated human request response
- **Context / Symptom**: An assessment owner received HTTP 500 when the human request referenced a verified legal chunk with an article heading.
- **Root Cause**: The pinned citation helper emitted articleHeading for both projections, while only the rule catalog contract accepted the field.
- **Resolution & Invariant**: Declare the optional verified metadata in the human request contract and exercise the actual hydrated citation through view parsing. Keep unrelated keys rejected and preserve citations without a heading.

### [2026-12-07] [ADMIN/OBSERVABILITY] Separate observed transitions from snapshot state
- **Context / Symptom**: A status snapshot could not explain whether model, tool or child-agent work had actually crossed an execution boundary.
- **Root Cause**: Per-node trails had no invocation cursor shared across callback types or reconnects.
- **Resolution & Invariant**: Correlate safe callback metadata by invocation UUID, scope sequence to runtime identity and baseline a fresh stream. Missing callback ancestry, retention gaps and unavailable host counters stay explicit.

### [2026-12-07] [API/HUMAN-ANSWERS] Read historical answers without inventing audit metadata
- **Context / Symptom**: Listing an assessment's human requests returned HTTP 500 when stored answers had the historical three-field shape.
- **Root Cause**: The shared view required the five replay authority fields even though the presentation enrichment writer only stored the original answer, unknown flag, and timestamp.
- **Resolution & Invariant**: Accept the strict historical shape in the shared read contract. Preserve answer text and order, reject partially populated audit metadata, and keep write and replay authority on the full audit schema.
- **Verification**: A focused test reproduced all five missing-field errors before the change and passed afterward.

### [2026-12-07] [ASSESSMENT/DISCOVERY] Check the scanner signature on both reuse paths
- **Context / Symptom**: Assessment Root skipped Discovery after an output-marking scanner update when an earlier pre-scope artifact was available.
- **Root Cause**: Runtime cache validation compared scanner signatures, but Root could return early based on API metadata after comparing only repository and graph pins.
- **Resolution & Invariant**: Bind both reuse decisions and newly emitted artifacts to the exact trusted scanner bytes. A missing or different signature on an otherwise exact API artifact follows the normal scan and submission path.
- **Verification**: Root's stale and missing signature cases failed before the fix and passed afterward. A valid old runtime artifact was independently rejected and replaced with current marking observations.

### [2026-12-07] [API/DISCOVERY] Count matcher work in CI
- **Context / Symptom**: The 100-rule, 4,000-range matcher test returned the expected candidates but failed CI's 1,500 ms assertion.
- **Root Cause**: Elapsed time includes time spent waiting for CPU while Jest workers compete for resources.
- **Resolution & Invariant**: Verify once-per-range normalization using observable reads of input metadata, accounting for the output copy. Measure elapsed time in a controlled benchmark.
- **Verification**: The previous time assertion failed with competing processes pinned to one CPU. All matcher tests passed with the work-count assertion under the same load.

### [2026-12-07] [DEEPAGENTS/DISCOVERY] Verify the operator script inventory
- **Context / Symptom**: The Python worker shard failed when the Discovery dump and benchmark scripts appeared under `deepagents/scripts`.
- **Root Cause**: The project layout test compares the directory with an explicit inventory that still listed only the existing operator entry points.
- **Resolution & Invariant**: Update the inventory alongside script additions or removals. Keep every listed script subject to the native runner isolation checks.
- **Verification**: A clean checkout reproduced the two missing inventory entries. The layout, fixture, scanner and Discovery boundary tests all passed after the update.

### [2026-12-08] [ASSESSMENT/RISK-DEPENDENT-HITL] Ask for operating facts
- **Root cause**: An anchored classification question could pass the HITL necessity checks because legal decision ownership was only prompt guidance and operative-scope instructions could send unknown predicates directly to HITL.
- **Invariant**: Evaluate risk-dependent applicability during the rule investigation. Reject explicit requests for a customer verdict before opening HITL, preserve genuine factual requests, and leave unsupported predicates unresolved.
- **Verification**: The reported question reproduced the failure before the change. The necessity check and Root tool tests verify rejection before persistence, and bundle tests verify that the registered instructions load the updated guidance.

### [2026-12-08] [ASSESSMENT/DECISION-AUTHORITY] Follow the enforced write path
- **Root cause**: Natural-language actor questions about software behavior could bypass technical HITL classification, and a prompt example encouraged asking the customer before tracing the effect.
- **Invariant**: Resolve decision authority by tracing the triggering actor, enforced approval, configured branch and final writer. Distinguish the approver from the executing component. Ask only about a decisive live override or off-repository fact left by the trace.
- **Verification**: The implemented-decision eval reproduced unnecessary HITL. The Root single and batch tools now return investigation feedback before persisting those requests.

### [2026-12-08] [ASSESSMENT/STRUCTURED-HITL] Preserve customer selection authority
- **Root cause**: The user interface already rendered boolean and multi-select controls, but the request gate rejected these modes and the answer gate validated only single-select values.
- **Invariant**: Use canonical control types end to end. Validate every submitted ID against the stored choices before writing facts. Display a supported recommendation as advice and keep the control unselected until the customer acts.
- **Verification**: API tests reproduce the prior create and answer failures and verify both new controls. Native Root interrupt tests preserve the question metadata on replay. Browser preview verifies boolean, single-choice and multiple-choice submissions independently of the recommendation.

### [2026-12-10] [WEB-API/LEGAL-READER] Render reader hierarchy directly and search across all pages
- **Context / Symptom**: Deep-linking `/laws/[lawId]` from an assessment workspace showed `"Không thể tải nguồn"` above already-rendered `Điều`/`Khoản` headings, and `ProvisionSearch` only matched items on the current page.
- **Root Cause**: `LegalDocumentReader` kept a legacy `PinnedProvisionContext` without `contentSha256` above `LegalProvisionHeading` (so leaf-only ingestions lacking standalone parent chunks failed parent lookups), while `ProvisionSearch` only filtered `chunksData.items` client-side instead of querying the full document.
- **Resolution & Invariant**: Let `LegalProvisionHeading` own the reader's `Điều / Khoản / Điểm` rendering (eliminating duplicate parent queries), and back `ProvisionSearch` with full-document backend `search` across both active library and assessment-pinned chunk endpoints, skipping locator page-jumping and keeping the search input mounted while searching.
- **Verification**: Web JSDOM and NestJS Jest unit tests reproduced both failures (RED) and pass (GREEN), and the Chromium Playwright smoke test verified both assessment-pinned and direct `/laws` flows.

### [2026-12-10] [ASSESSMENT/VERIFIER] Use rule pins and verified document coordinates
- **Root cause**: The verifier overlaid a fixed activity label on the pinned rule and dropped document provenance when projecting the reviewed excerpt.
- **Invariant**: Determine legal scope from authorized rule context. Send only accepted, referenced document excerpts with their reverified original locator, original digest, excerpt digest, extractor and snapshot. Reject divergent coordinates before review.
- **Verification**: The native submission regression reproduced the hardcoded scope and accepted mismatched original coordinate. It now checks the complete projected evidence and blocks altered coordinate, hash, extractor and snapshot values before the judge is called.

### [2026-12-10] [API-OUTBOX/HITL-EMAIL] Lease outbox delivery outside DB transactions and suppress duplicate waiting-round emails
- **Context / Symptom**: Customers continued receiving duplicate HITL notification emails for the same Assessment even after `LCSP-440` added outbox coalescing and `PENDING`/`FAILED` queue suppression.
- **Root Cause**: First, `OutboxPublisherService` invoked external SMTP I/O inside `withPendingBatchByEventType` (Prisma's default 5s interactive `$transaction`); any slow SMTP call triggered a transaction timeout rollback after email delivery had already succeeded, reverting `OutboxMessage` to `PENDING` for immediate re-send. Second, once an email transitioned to `PUBLISHED`, `hasPendingEventForAggregate` no longer detected it, so subsequent `open_human_request` batches or races with a new `batchKey` while the owner still had unanswered `OPEN` notifications (and no `HUMAN_ANSWER_RECORDED` audit event) queued and sent another email.
- **Resolution & Invariant**: Lease eligible `humanInputEmail` rows in a short transaction via `OutboxRepository.claimPendingBatchByEventType`, invoke SMTP outside any DB transaction, and finalize `PUBLISHED` (clearing temporary lease fields) in a separate short transaction. Enforce a shared waiting-round guard (`findBlockingPublishedHumanInputEmail`) at both enqueue and delivery time so at most one HITL notification email is sent per Assessment waiting round until the customer records `HUMAN_ANSWER_RECORDED`.
- **Verification**: RED/GREEN Jest unit tests in `outbox.repository.spec.ts`, `outbox-publisher.service.spec.ts`, `prisma-notifications.repository.spec.ts`, and `human-request-email-delivery.service.spec.ts`, plus `tsc -b`, ESLint, `check:business-logic-docs`, `check:contracts`, and `check:imports`.

### [2026-12-11] [EVAL/P18] Preserve historical scores when question policy changes
- **Root cause**: The legacy P18 scripts expected a new interrupt for deployment facts, including after an irrelevant or no-fact answer. The current question gate declines those requests.
- **Invariant**: Keep historical fixtures and their gold scoring immutable. Check the current guard's rejection code and absence of a new persisted request, decision or report. Resume traces start at the checkpoint, so the original source search can precede the resumed trace.
- **Verification**: Four P18 tests reproduced the mismatch before the change. All 15 P18 tests and 59 Assessment question regressions passed, with the holdout fixture matching the Git blob at HEAD.

### [2026-12-12] [AGENTS/PII] Verify native model boundaries and serialized source values
- **Context / Symptom**: Repository reads appeared raw in the backend. Native model-prompt tests showed email and known credentials were already redacted by PIIMiddleware, while phone values and escaped credential assignments needed additional coverage.
- **Root Cause**: Reviewing only the backend missed before-model middleware. Source excerpts serialized into JSON also contain escaped quotes and line boundaries that plain-source assignment patterns can miss.
- **Resolution & Invariant**: Trace Root and Researcher governance to the next model call. Reuse native PII middleware, detect supported phone values and serialized credential values, and redact only values while preserving source files and line coordinates.
- **Verification**: Native read_file, content grep and reread tests cover Root and Researcher. Sync/async tool and review-input tests cover plain and JSON excerpts. Regression checks preserve ordinary numbers, dates, field names and original source.

### [2026-12-12] [API/ASSESSMENT-PRIVACY] Hash public redacted exports separately from immutable originals
- **Context / Symptom**: Model-bound PII guards did not protect all historical evidence, question, activity, report or download views. A stored report and a directly rendered PDF exposed synthetic contact values in focused tests.
- **Root Cause**: Public projections and downloads used different sanitizer paths, while final-report loading returned verified original bytes. The old credential text regex could also consume JSON quote delimiters.
- **Resolution & Invariant**: Verify owner and immutable original integrity first, project supported sensitive values out of public data, and hash actual export bytes. Preserve original evidence/source digests separately. Keep control-option values stable for submissions and redact display labels and history. Preserve serialized JSON separators.
- **Verification**: Regression tests cover provenance, report hashes, immutable original payloads, public events, question views and partial exports with durable-audit failure behavior. Chromium PDF extraction confirms contact placeholders, with API and TypeScript checks passing.

### [2026-12-12] [PRIVACY/CREDENTIAL-ALIASES] Check named fields at each disclosure boundary
- **Context / Symptom**: Synthetic PAT, cookie, connection and environment-key values survived public projections and native model detectors under alternate field names.
- **Root Cause**: Public, stream and source detectors had different alias sets; substring token matching cannot safely replace an explicit credential classifier.
- **Resolution & Invariant**: Use explicit credential families with prefix-aware environment aliases. Preserve snapshot/paging tokens, usage counters, public keys and integrity hashes. Detect literal values without consuming source/JSON delimiters.
- **Verification**: RED/GREEN alias matrices in API and Python, native model hook tests for short and delimiter-rich values, and negative metadata controls; no real credential required.

### [2026-12-12] [PII/NUMERIC-JSON] Preserve JSON syntax when protecting numeric identifiers
- **Context / Symptom**: New privacy rules exposed differences between source strings and numeric JSON fields; generic card detection can also recognize a bank account by coincidence.
- **Root Cause**: Native PII redaction inserts unquoted text markers, which cannot replace JSON numeric values safely. Applying the generic card redactor first also bypassed a later numeric-field check. Basic keyword matching additionally masked harmless authentication descriptions.
- **Resolution & Invariant**: Apply labelled/literal privacy rules first, then block supported unquoted numeric identity/account disclosures before generic card redaction. API projections quote numeric replacement markers while preserving source-string quoting. Require canonical Basic Base64 with a colon; handle Unicode escapes in named literals.
- **Verification**: RED/GREEN tests cover order, native agent non-dispatch, JSON parsing, Unicode, and Basic prose. Native Root/Researcher, sync/async hooks, public exports and real Chromium PDF tests retain original source and integrity metadata.

### [2026-12-13] [ASSESSMENT/GRAPHIFY-WARMUP] Keep optional indexing off the delegation path
- **Context / Symptom**: A fresh production audit reached its first parallel research tasks after 4m08s; the Graphify cache receipt appeared after 3m21s.
- **Root Cause**: Root prepared the graph synchronously before agent startup, and shared graph reads could wait behind the writer.
- **Resolution & Invariant**: Hydrate and validate the pinned source first, start optional indexing in the sandbox, and fall back to native pinned source while the writer is busy. The graph remains eligible for retrieval only after integrity checks and checksum publication.
- **Verification**: The Root boundary regression failed before the fix and passed after it. Real-shell tests held extraction open, verified immediate lookup fallback under the writer lock, and verified reuse after checksum publication. Production latency for this change is pending deployment.

### [2026-12-13] [ASSESSMENT/DECISION-REPAIR] Keep bounded source coverage distinct from partial inventory
- **Context / Symptom**: After researcher completion, production submitted 14 proposals without accepting a decision and ultimately interrupted for a business question.
- **Root Cause**: Incomplete coverage was repeatedly referenced by the decision. Duplicate classification ran after verification and ignored changes to criterion-local references and legal anchors.
- **Resolution & Invariant**: Preserve existing partial records and allow a separate coverage record for verified, pinned source spans. Reuse an exact structural rejection only when the proposal and relevant authority match; a changed criterion reference must be verified again.
- **Verification**: Production checkpoint failure codes and accepted coverage metadata establish the root cause. Scoped tests exercise recovery from a consumed partial trace and retry with corrected references.

### [2026-12-13] [ASSESSMENT/SELECTED-DECISION-BINDING] Bind decision identifiers before hydration
- **Context / Symptom**: A fresh two-rule production run issued four out-of-audit proposals and two proposals with invalid legal or evidence references before storing both decisions.
- **Root Cause**: The grouped research summary could omit submission identifiers, while tool-side selected membership and reference errors surfaced after decision setup.
- **Resolution & Invariant**: Expose bounded canonical submission identifiers. Refuse out-of-audit rule IDs and unaccepted reference IDs before hydration, and derive direct legal links from the pinned selected rule. Preserve model-authored findings and the verifier.
- **Verification**: Focused tests cover early scope and reference rejection and canonical legal binding.

### [2026-12-14] [ASSESSMENT/RESEARCH-FOLLOWUP] Let a named source gap precede decision writes
- **Context / Symptom**: Three researchers finished the first batch by 3m14s; Root started a follow-up at 10m50s and all three criteria remained undetermined.
- **Root Cause**: The first follow-up was blocked until Root attempted a write or decision. Root then spent turns on rule details, stale snapshots and rejected citation or coverage references while reachable source branches remained unchecked.
- **Resolution & Invariant**: Allow one focused follow-up that names a selected rule and the remaining source question once native same-audit reports exist. Pass bounded same-audit excerpts and only confirmed report paths as candidate data. Preserve quota and authoritative evidence verification.
- **Verification**: Production checkpoint trace identified the reconciliation gate and rejected references. Local regression covers immediate focused follow-up, exhausted quota and bounded report reuse; production outcome and latency still require deployment.

### [2026-12-14] [ASSESSMENT/INDEPENDENT-RESEARCH] Let Root allocate researcher work
- **Context / Symptom**: A three-rule production audit reused reports but paused before saving any decisions. Each initial task received quota 1 and ran as a leaf.
- **Root Cause**: The shared follow-up cap blocked the health-data investigation after the AI follow-up. Separately, the researcher tool projection correctly hid delegation from quota-1 leaves.
- **Resolution & Invariant**: Root chooses distinct follow-up checks and subtree quotas according to the remaining evidence gaps. Honor those allocations under the existing total capacity and recursion controls. Submit supported independent decisions before a customer request pauses the run.
- **Verification**: The local native graph test verifies that Root can explicitly allocate a lead, that its child is nested and returns a report, and that a leaf-only allocation stays flat even with spare quota. A separate regression covers distinct follow-ups for the same rule.

### [2026-12-14] [ASSESSMENT/DECISION-ARGUMENT-SHAPE] Show nested decision arguments at the tool boundary
- **Context / Symptom**: T31 completed parallel research but its first three decision submissions returned `INVALID_TOOL_ARGUMENTS`.
- **Root Cause**: Root supplied bare reference IDs, prose applicability, and criterion `status` or `evidence_ids` where the decision tool expects structured references, an applicability array, and criterion `outcome`.
- **Resolution & Invariant**: Include a schema-valid example with placeholder IDs in the registered tool. Repair shape errors using the same accepted inputs and retain the existing validation and authority gates.
- **Verification**: Production checkpoint errors identify the rejected fields. The focused offline regression validates the example using `SubmitDecisionArgs` and rejects the malformed production shapes.

### [2026-12-14] [GITHUB/ARCHIVE-TAG-DISTANCE] Verify the terminal commit fragment
- **Context / Symptom**: T37-11 failed with `502 PROVIDER_RESPONSE_INVALID` while hydrating a pinned GitHub archive.
- **Root Cause**: Legacy codeload used a tag-distance-SHA suffix. The archive validator treated the entire suffix as a hash.
- **Resolution & Invariant**: Validate the owner and repository prefix and the terminal SHA against the pin, then retain the literal archive wrapper for extraction. A matching fragment elsewhere in the tag cannot substitute for the terminal SHA.
- **Verification**: The observed wrapper failed before the parser change. Regression coverage includes the observed filename, incorrect and short terminal hashes, trailing text, and a wrong owner.

### [2026-12-15] [GITHUB/ARCHIVE-ROOT] Derive the TAR wrapper separately from the attachment
- **Context / Symptom**: After the archive HTTP fix, T37-11 received HTTP 200 and failed when the worker checked the archive root.
- **Root Cause**: Codeload advertised a tag-distance-SHA attachment, while TAR entries used the owner/repository prefix followed directly by the SHA fragment.
- **Resolution & Invariant**: Forward the expected wrapper constructed from the validated repository prefix and pinned SHA fragment. The worker requires that exact directory to contain the complete archive. The API cache is process-local, so redeploy starts with fresh metadata.
- **Verification**: The post-deploy logs, public response headers and TAR listing identify the mismatch. Transport and worker tests assert the SHA-only wrapper and reject contradictory roots.

### [2026-12-15] [ASSESSMENT/DECISION-CONTEXT] Read one rule's exact decision fields after research
- **Context / Symptom**: In T37-11, the first three researchers finished by 2m07s, while Root saved its first decision at 10m02s. Root called rule detail 20 times and made six reads of the same high-level object index across three rules.
- **Root Cause**: The grouped read supplied investigation hints and IDs but no direct view of the exact decision fields. Follow-up handoffs used recency alone, which could leave the target rule's older report out when several sibling reports had arrived.
- **Resolution & Invariant**: Give Root a bounded decision view under the existing pinned token. Retain exact criteria, applicability, logic and gate data. Prefer the named rule's native task receipts for follow-ups. Research reports remain source leads and all verdict checks still apply.
- **Verification**: Production checkpoints identify repeated navigation. Local regressions cover exact bounded decision reads, stale tokens and reuse of an older report for the target rule. Production latency requires the deployed change.

### [2026-12-15] [ASSESSMENT/VERDICT-REPAIR] Derive the aggregate from investigator findings
- **Context / Symptom**: After #841, T37-11 reduced Root calls but reached JSON at 17m27s with three insufficient-evidence rulings and a failed gold verdict match.
- **Root Cause**: The first follow-up batch reopened all three scopes before decisions. Root spent repeated turns correcting an omitted aggregate and confused a potential external control with uncertainty about actual repository-owned code paths.
- **Resolution & Invariant**: Derive a missing aggregate only from supplied typed findings, and bind omitted selected-rule legal links from pinned authority. Preserve hard evidence and semantic checks. Submit ready rules before follow-ups and require a specific code branch that could change a result.
- **Verification**: Checkpoint and before/after JSON comparison establish the observed failure modes. Focused tests replay omitted and empty fields and verify the original criterion outcomes and pinned legal links remain intact.

### [2026-12-15] [ASSESSMENT/RESEARCH-RECONCILIATION] Verify evidence before reopening the selected scope
- **Context / Symptom**: The #842 T37-11 run read rule detail 24 times and paused on an organizational deletion procedure.
- **Root Cause**: The external-fact gate missed the deletion procedure wording. The compact decision view required another read even when it could fit, and naming every rule as a follow-up bypassed report reconciliation.
- **Resolution & Invariant**: Keep organizational deletion procedures outside HITL. Inline the exact pinned decision view within the existing allocation. Require report reconciliation before reopening every selected rule while preserving independent verdicts and targeted follow-ups.
- **Verification**: Focused regressions replay the requested deletion question, compare the inline view against the token-bound detail, and exercise the whole-scope follow-up gate.

### [2026-12-15] [BILLING/SCHEMA-RESAMPLE] Separate replacement samples from transport retries
- **Context / Symptom**: The #843 T37-11 run stopped before the first research batch with BILLING_ADMISSION_ALREADY_SETTLED.
- **Root Cause**: The model emitted a task quota above its schema limit. The worker settled the returned answer, then the schema guard rejected it and provider fallback attempted another sample against the same graph-task billing operation.
- **Resolution & Invariant**: A malformed tool-call response advances the model scope to a deterministic replacement operation. Transport retries retain their existing admission identity. Server settlement and replay fences still apply per operation.
- **Verification**: The focused admission test reproduces the 409 and checks distinct initial and replacement operations with stable IDs across repeated graph execution.

### [2026-12-14] [LEGAL-SOURCE/EFFECT-RELIANCE] Carry forward only resolved cited wording
- **Context / Symptom**: Carry-forward could classify a cited obligation as unchanged even when an unresolved amendment reached it. Same-date amendments could also rewrite a provision in relation-ID order.
- **Root Cause**: The wording reader discarded resolver issues, and deterministic relation sorting was treated as evidence of legal precedence.
- **Resolution & Invariant**: Retain blocking issues on cited nodes and their ancestors, including suggestions and in-force confirmed amendments whose wording cannot be parsed. Treat explicit rejection as a completed review. Prove that both same-date operations succeed in either order against the same starting wording before applying either.
- **Verification**: Resolver and carry-forward regressions cover independent and conflicting ties, preservation of earlier wording, pending and rejected amendments, ancestor scope, future amendments, and unrelated nodes. The bilingual report label resolves through the existing carry-forward form test.

### [2026-12-15] [AI-CONFIGURATION/DEEPSEEK-THINKING] Make vendor defaults visible to the SDK
- **Context / Symptom**: DeepSeek's Anthropic-compatible endpoint enables thinking by default, while the client SDK only detects explicitly supplied thinking settings when binding tools.
- **Root Cause**: Omitting thinking preserves server semantics but can leave the SDK emitting forced client-tool choices that DeepSeek rejects in thinking mode.
- **Resolution & Invariant**: Materialize the documented enabled default for DeepSeek routes only. Preserve complete thinking/tool-result history. Use disabled thinking for tasks that require forced structured output; a connectivity probe is not evidence of structured-output success.
- **Verification**: Offline native-SDK tests assert forced-choice removal, complete assistant history and non-additive reasoning usage. Real provider and assessment verification still require a key.

### [2026-12-17] [ASSESSMENT/SEMANTIC-REVIEW] Keep the independent reviewer out of production decision submission
- **Context / Symptom**: The T38-23 reassessment on #876 repeatedly rejected the auditability proposal with `SEMANTIC_VERIFIER_UNPARSEABLE`.
- **Root Cause**: The runner enabled an extra model gate for the production-resolved model. The trace showed verdict JSON in the generation text while the message content consumed by the reviewer contained only a thinking block.
- **Resolution & Invariant**: Keep the independent reviewer opt-in for evaluations. The production runner submits through the existing pinned evidence, sufficiency and risk gates without a second model review.
- **Verification**: The runner regression fails when production model resolution enables the independent reviewer. Verify live behavior separately after deploying the fix.

### [2026-12-17] [ASSESSMENT/MODEL-REFUSAL] Preserve a distinct terminal provider outcome
- **Context / Symptom**: T38-24 p7 stopped before saving verdicts. The retry's first call and the original p7 first call had equal recorded message contents and invocation options but different provider outcomes.
- **Root Cause**: Anthropic returned a refusal in a successful transport response. The runtime grouped the resulting typed exception under generic model failure. The refusal trigger itself remains unknown.
- **Resolution & Invariant**: Emit a bounded customer reason, log the active phase and available provider metadata, and settle without automatic retries or model changes.
- **Verification**: Regression tests exercise classification, the failed checkpoint settlement, safe metadata extraction and localized notices without calling a provider.

### [2026-12-18] [ASSESSMENT/DECISION-EVIDENCE-SCOPE] Preserve cited evidence and bounded search scope
- **Context / Symptom**: T38-24 omitted aggregate references while supplying finding citations. A later adverse proposal passed after labeling a source excerpt as the decisive witness.
- **Root Cause**: The patch schema makes aggregate references optional, and the scope guard accepted a typed repository citation as a substitute for recorded query coverage.
- **Resolution & Invariant**: Project omitted aggregate references from explicit, validated findings. A repository witness label cannot expand span coverage. Retain Root's authored outcomes and the API's evidence validation.
- **Verification**: Local regressions replay the missing aggregate references and span witness bypass. A scripted benchmark records a bounded query before adverse proposals. Live model behavior requires a deployed trace.

### [2026-12-18] [ASSESSMENT/APPLICABILITY-ANCHORS] Separate scope from pinned conditions
- **Context / Symptom**: T38-24 read the territorial condition and operative scope, then submitted only the scope row.
- **Root Cause**: The compact decision binding exposed rule and criterion IDs, while the shape guard reported only a requirement ID for the missing condition.
- **Resolution & Invariant**: Expose exact applicability basis keys and mandatory condition anchors and use the same pinned logic in local feedback. Applicability findings, citations and criterion outcomes remain authored by Root.
- **Verification**: Local coverage checks ALL and material ANY anchors and retains a NOT_DETERMINED criterion after applicability is complete. Live first-call behavior remains a deployment check.

### [2026-12-18] [EVALS/SCRIPTED-SEARCH-COVERAGE] Record a real query before scripted adverse findings
- **Context / Symptom**: The P14 offline integration lost both adverse trial outputs in Python shard 1.
- **Root Cause**: The shared scripted runner cited a source span and sealed coverage without executing a query. The Root guard rejected the adverse proposal.
- **Resolution & Invariant**: Run a bounded native query before sealing coverage. Keep the production guard, verdict expectations and offline scoring boundary intact.
- **Verification**: The P14 integration asserts search, coverage and decision order for both adverse trials. The focused benchmark and decision suites pass.

### [2026-12-18] [REPOSITORY/ARCHIVE-MEMBER-COUNT] Allow large pinned source trees
- **Context / Symptom**: Fogewise rejected the Dify assessment before model startup with `archive exceeds the maximum member count`.
- **Root Cause**: The shared extractor applied a default 20,000-entry ceiling to files and directories. The pinned archive has 23,906 entries.
- **Resolution & Invariant**: Apply an entry ceiling only when a caller configures one. Keep path validation, explicit caps, byte budgets, compression checks, and pinned ZIP path verification.
- **Verification**: A 25,001-entry TAR failed with the ceiling and passed after removing the default. The focused hydration, archive, and link suite passed 93 tests.

### [2026-12-19] [ASSESSMENT/LOG-RETENTION] Separate observed controls, legal duration and effective settings
- **Context / Symptom**: The Dify audit saved an insufficient-evidence decision after locating configurable workflow cleanup and opened no human request.
- **Root Cause**: The rule grouped repository controls, the legal retention period and effective deployment settings. The default source-only HITL gate excludes deployment questions.
- **Resolution & Invariant**: Keep those three criteria distinct. Root owns the pinned legal threshold. Only the dedicated effective-retention criterion can ask a scoped factual deployment question after investigation with distinct decision consequences.
- **Verification**: A targeted regression reproduced the scope rejection. The revised gate admits the scoped question and continues to block bulk documents and incomplete or equivalent impacts.

### [2026-12-19] [ASSESSMENT/AUDITABILITY] Keep development and operational evidence distinct
- **Context / Symptom**: DeepFace T38-24 saved an insufficient-evidence auditability verdict with separate development and operational gaps under one criterion.
- **Root Cause**: A single criterion bound both lifecycle phases. The default source assessment gate also rejects deployment questions.
- **Resolution & Invariant**: Use separate required phase criteria. Allow a scoped external evidence question only for the matching phase after repository investigation and with distinct material decision consequences.
- **Verification**: Targeted regressions reproduced both a blocked operational evidence question and an allowed development question lacking a second material consequence.

### [2026-12-19] [ASSESSMENT/AI-SECURITY] Bind compensating controls to the assessed processing path
- **Context / Symptom**: DeepFace T38-23 saved an insufficient-evidence decision after establishing repository input controls and leaving effective deployment controls unknown.
- **Root Cause**: One criterion combined the applicable standard, repository safeguards and possible compensating controls. The default deployment scope gate did not distinguish a bounded control setting from a broad operational question.
- **Resolution & Invariant**: Separate the three evidence requirements. Root resolves the pinned legal basis. A factual HITL request for an effective control must name its path, follow repository investigation, and state distinct material consequences.
- **Verification**: Focused regressions reproduced a blocked effective-control question and an allowed question asking the customer to determine the legal standard.

### [2026-12-19] [ASSESSMENT/LICENSE-EVIDENCE] Ask for the terms of an identified distributed component
- **Context / Symptom**: OpenVoice saved an insufficient-evidence finding after reviewing project licensing while some checkpoint and asset terms remained unresolved.
- **Root Cause**: Repository evidence did not establish component-specific provenance or terms, and the generic question gate admitted unanchored legal or incomplete-impact questions.
- **Resolution & Invariant**: Require a source investigation, identified component, one relevant criterion, and distinct decision consequences before asking for factual license evidence. Root interprets the verified terms against distribution.
- **Verification**: Targeted cases cover a checkpoint permission question, missing impact, unspecified inventory, a legal judgment and a bulk request.

### [2026-12-19] [ASSESSMENT/V2-EVIDENCE] Bind material HITL to the pinned catalog
- **Context / Symptom**: Repository observations, missing legal bases and unverified operating facts were conflated across assessments, with inconsistent HITL eligibility.
- **Root Cause**: Most V2 rules provided source search hints but no shared way to distinguish evidence boundaries or state both possible decision effects.
- **Resolution & Invariant**: Keep each rule and its parent legal source pinned. Separate repository evidence, legal basis and effective external facts. The reviewed rule opts into one validated anchor and two distinct decision consequences. Single and batch tools apply the same gate before persistence.
- **Verification**: Verified all 194 rule IDs across 17 dry-run schemas, unchanged legal parents and excluded rows, and 324 focused runtime tests.

### [2026-12-19] [ASSESSMENT/HITL-ADMISSION] Serialize question creation at the write boundary
- **Context / Symptom**: Root middleware rejected batch questions, but two separate calls to the runtime API still created two OPEN requests for the same assessment.
- **Root Cause**: The shared registration transaction locked the case without checking pending questions before inserting a new row.
- **Resolution & Invariant**: Check OPEN requests while holding the same case lock as answer processing. The single-request path can still share an existing request. The batch route only replays existing receipts.
- **Verification**: The API reproducer first returned success for a second question. It now returns conflict until resolution; historical batch replay returns the same request identities without writes.

### [2026-12-18] [API/MONITORING] Preserve claim order after updating a leased batch

- **Context / Symptom**: LCSP-452 PostgreSQL verification observed the correct set of due monitors in the wrong order.
- **Root Cause**: Ordering inside the locking CTE only determines which rows are selected. PostgreSQL does not carry that order through `UPDATE ? RETURNING`.
- **Resolution & Invariant**: Carry the original due time through the update, then order the final result explicitly by that time with stable identity tie-breakers. Preserve atomic claiming and `SKIP LOCKED`.
- **Verification**: The PostgreSQL poll-runner spec failed on the reversed result and passed after the final result ordering was added. It also verifies that concurrent pollers cannot claim the same repository.

### [2026-12-18] [WEB/RUNTIME-QUERY] Share fetch options with cache-only observers

- **Context / Symptom**: A workspace runtime event raised a TanStack Query skip-token warning while the rule picker and active runtime controls were both mounted.
- **Root Cause**: The picker used the runtime controls' query key with a skip-token query function, replacing the fetch options on a query that still had an active observer.
- **Resolution & Invariant**: Use the same fetchable query options for all observers of the runtime state. Disable automatic fetching on cache-only consumers so they can read shared state without making a request.
- **Verification**: The picker test reproduces the warning and the missing runtime refetch, then checks that invalidation triggers one refetch while the picker itself makes none.

### [2026-12-20] [ASSESSMENT/COMPARISON-SCOPE] Report only matches relevant to either evaluation
- **Context / Symptom**: A comparison between selected audits showed large numbers of non-comparable rules across catalog groups despite accepted results.
- **Root Cause**: Matching the full pinned catalogs correctly resolved rule identities, but row projection also emitted matches entirely outside both audit scopes as missing verdicts.
- **Resolution & Invariant**: Apply scope after identity and lineage matching. Keep a match when either assessment includes a member, including its unrun counterpart and all linked split or merge members.
- **Verification**: The domain regression first exposed five unwanted rows and passed after the scope guard. A read-only check of the latest dev reassessment found five in-scope matches out of 194 catalog rules.

### [2026-12-20] [ASSESSMENT/COMPARISON-RUN-RESULTS] Preserve criterion and applicability outcomes in comparison details
- **Context / Symptom**: Readers looking for results from two runs saw the catalog description first and criterion reasoning without its recorded outcome.
- **Root Cause**: The detail projection flattened criterion and applicability decisions into a generic list, then placed authored rule content ahead of the results.
- **Resolution & Invariant**: Read structured outcomes from each pinned decision, show them with the observed evidence above the collapsible rule definition, and distinguish an inapplicable rule from an unmet compliance criterion.
- **Verification**: Chrome compares a recorded Not met to Met change for the same criterion and checks that the authoring content expands independently. A read-only dev check retrieved structured results for the four shared rules.

### [2026-12-20] [ASSESSMENT/FINDING-NARRATIVE] Keep serialized references out of finding explanations

- **Context / Symptom**: A finding explanation displayed a copied references array and internal reference types alongside the narrative.
- **Root Cause**: The finding formatter processed citation identifiers inside the copied suffix as ordinary inline citations and left the JSON syntax visible.
- **Resolution & Invariant**: Keep typed references in their structured payload fields. Remove only the verified trailing reference metadata when presenting legacy explanations, preserving the structured evidence and inline citations.
- **Verification**: The focused finding test compares the rendered result with and without the suffix and confirms the same narrative and evidence presentation.

### [2026-12-20] [ASSESSMENT/PROHIBITION-SCOPE] Evaluate prohibited conduct in the criterion
- **Context / Symptom**: Two assessments of the same pinned impersonation prohibition found no deceptive simulation and recorded different applicability outcomes.
- **Root Cause**: The later proposal treated absence of the prohibited conduct as refutation of the operative scope, even though the pinned rule separately declared the covered actors and the criterion for the conduct.
- **Resolution & Invariant**: Evaluate the actor and independent source-defined triggers or exceptions for applicability. For an applicable prohibition, evaluate the prohibited action against the pinned criterion and require sufficient evidence for its outcome.
- **Verification**: Check that both registered runtime prompts carry the separation rule. A provider replay is needed to measure adherence on the original case.

### [2026-12-21] [ASSESSMENT/SEARCH-COVERAGE] Keep completed searches available for verdict repair

- **Context / Symptom**: In T40 a license decision was rejected after an unrelated authentication query was truncated. A retry recorded only the authentication query.
- **Root Cause**: Recording consumed the whole trace. Search scope treated native text as a shared graph query, and the reminder counted its own rejected searches as work. A complete query receipt hid source citation tools. Continuation checked `ruleCoverage` even though the API returns `coverage`.
- **Resolution & Invariant**: Keep the original partial receipt. On a fresh single-repository search, carry only completed native terms and their paths from a mixed batch without other gaps. Use accepted, commit-matched receipts to guide repair, allow citation before submission, and count saved decisions by `coverage[].decisionRevision`.
- **Verification**: Exercise changed literals, blank retries, missing paths, foreign repositories, failed writes and the reminder followed by a necessary lookup. Verify both reference lists in the accepted decision. A passing replay does not establish agreement with the case rubric.

### [2026-12-21] [ASSESSMENT/T40] Preserve case-specific facts and separate source bindings

- **Context / Symptom**: The isolated DIFY-15 decision refuted the law locator alongside a deployment condition. A merged assessment also lacked the operating facts of the individual cases.
- **Root Cause**: The benchmark exposed source markers as applicability questions, used a different authority name for human facts and returned no usable decision revision. The initial context directed Root away from paged facts.
- **Resolution & Invariant**: Project verified markers as legal sources, pass accepted customer statements with their own IDs and page long statements intact. Keep later answers isolated until resolution. Use per-rule receipts and validate references on each finding.
- **Verification**: Exercise all T40 fixture inputs independently in the Root tools. Score the final verdict and its cited spans separately. Execution failure cannot earn credit for a matching unresolved label.

### [2026-12-21] [ASSESSMENT/SEARCH-COVERAGE] Keep narrowed terms visible on retry

- **Context / Symptom**: In DIFY-15, three partial receipts carried a truncated broad term. The final receipt contained 29 queries.
- **Root Cause**: The first twelve terms hid later refinements and repeated truncated terms generated duplicate repair instructions.
- **Resolution & Invariant**: Preview distinct whole terms in execution order with priority for the newest. Use the same preview at acceptance and repair. Preserve all query observations and paths in the stored receipt.
- **Verification**: Replay a fresh symbol after thirteen carried terms, repeated truncated literals and oversized UTF-8 queries. The preview alone cannot prove that a source branch is absent.

### [2026-12-21] [ASSESSMENT/T40] Preserve the investigation phase and single-rule submission

- **Context / Symptom**: The local case runner selected recovery for a fresh trial. Root queued a resolved server rule again and skipped the receipt handoff for one-rule requests.
- **Root Cause**: Trial context omitted audit scope, the pending queue only recognized a legacy status, and submission required two selected rules.
- **Resolution & Invariant**: Bind trial scope to the checkpoint thread, use RESOLVED for accepted decisions and keep invalidated items pending. Offer a focused turn on completed searches even for one rule. Graph leads are navigation only. Keep original search rows in the trace.
- **Verification**: Replay phase selection, mixed server coverage, single-rule handoff, renamed repository paths, revoked facts and truncated search output. Fixture matches require separate live verdict and citation scores.

### [2026-12-21] [ASSESSMENT/EVAL] Preserve failure state after a risk follow-up

- **Context / Symptom**: DIFY-03 had a compliant decision, but a local trial stopped in FINALIZING with UNRESOLVED and no error code.
- **Root Cause**: The benchmark completion client lacked the optional request body used by the risk tool. Root caught TypeError and returned FAILED, while the zero-copy runner only recognized exceptions.
- **Resolution & Invariant**: Match the client call signature, keep existing blockers and terminal state, and preserve returned failures and partial evidence without a synthetic HITL resume. The benchmark gate does not perform server risk validation.
- **Verification**: Run the finalization replay and failed-stage tests in test_langsmith_runner.py. A selected-rule server audit validates persisted decisions separately from full-report finalization.

### 2026-12-21 - Assessment deletion left audit progress active
- **Context / Symptom**: A local assessment showed active audit progress and hid Pause after deletion was initiated.
- **Root Cause**: Deletion revoked the execution lease without settling open rule audit requests and runtime turns before external cleanup.
- **Invariant**: Cancel open audits and close runtime turns in the owner-scoped revocation transaction so cleanup retries expose terminal progress.
- **Verification**: Assert both updates happen when runtime erasure fails and the cancelled assessment remains visible.

### [2026-12-21] [ASSESSMENT] Let Root submit supported findings without lexical retries

- **Context / Symptom**: T40 DIFY-08 repeatedly submitted a traceability finding without a persisted decision. Other cases hit a provider stream timeout or a gateway content refusal.
- **Root Cause**: The submission tool compared query substrings to criterion identifiers and gap narratives. A mismatch triggered another restricted submission turn. Raw read timeouts and gateway policy errors also needed distinct retry classifications.
- **Resolution & Invariant**: Preserve pinned source and document integrity, accepted IDs, legal shape, risk and API revision checks. Leave relevance to Root. Never retry a content refusal or infer zero billable usage from a dropped stream.
- **Verification**: The bilingual search-pattern replay, one-write agent test, mutated-source test and gateway settlement cases passed locally. Provider availability and live verdict accuracy require separate runtime evidence.

### [2026-12-21] [ASSESSMENT] Recover a selected audit after the API restarts during finish

- **Context / Symptom**: A local checkout restarted the watched API. The worker lost its /finish connection and the next selected command received capacity deferrals with no occupied slots.
- **Root Cause**: The physical slot was released before terminal acknowledgement. The admission returned to the queue while the runtime still held its lease. Reconciliation only recognized cleared leases, so even expiration did not retire that turn.
- **Resolution & Invariant**: Build the T40 API once. Retry only pre-dispatch connection failures of a leased finish with identical headers and payload. Exclude the exact released selected command from fairness, preserve live leases, and settle only after lease clearance or expiry with no replacement. Never use lease age alone as proof of quiescence.
- **Verification**: Confirmed with isolated PostgreSQL capacity tests and the old local selected audit. The report closed its expired turn without another model call. The client tests cover connection refusal, ambiguous delivery and bounded retries.

### [2026-12-21] [ASSESSMENT] Preserve benchmark citation integrity across customer answers

- **Context / Symptom**: The official Vietnamese HITL replay failed on resume. The scripted responses ran out after Root rejected the repository reference.
- **Root Cause**: The benchmark returned its bare trace digest in the API context. Root compares the pinned line digest with the tagged SHA-256 value.
- **Resolution & Invariant**: Format the source digest at the benchmark context boundary only. Retain the original hexadecimal trace field and strict byte verification.
- **Verification**: The exact source, output and fact binding replay failed before the change and passed afterwards, alongside checkpoint recovery and trace integrity tests.

### [2026-12-21] [ASSESSMENT] Preserve production hits in bounded repository searches

- **Context / Symptom**: Two module searches returned test paths before a provider rejected the next Root request. A previous root-only filter had no effect on module searches.
- **Root Cause**: The sandbox filled the limited page in filesystem order before the presentation layer could separate test paths. A leading test subtree could consume the page.
- **Resolution & Invariant**: Prioritize implementation matches before pagination. Disclose omitted test hits and preserve explicit test scopes. Supply bounded candidate coordinates without granting evidence authority. Refresh source IDs from current accepted receipts at submission.
- **Verification**: Replayed both literal queries and a rate-limit query against the pinned local Dify checkout. No test paths were returned. A focused test verifies explicit test traversal. Provider acceptance and final assessment outcomes require a live run.

### [2026-12-21] [ASSESSMENT] Separate criterion sources and preserve exact decision references

- **Context / Symptom**: A local assessment cited key-storage code for transport. Another attempt was rejected three times with mixed receipt UUIDs before the gateway stopped the run.
- **Root Cause**: A span-only receipt was treated as complete search coverage. The submission view mixed all source paths and required copying similar full UUIDs.
- **Resolution & Invariant**: Keep bounded searches available for missing criteria. Rank transport and storage leads separately. Only expose unique aliases for visible, accepted receipts and restore canonical IDs before validation. Never guess a correction for an invalid ID.
- **Verification**: Replayed two local sets of encryption receipts. Only the set with transport configuration supplied transit candidates. Nine source receipts and one complete query receipt round-tripped exactly. Live model latency was not measured.

### [2026-12-21] [DEEPAGENTS] Verify role options at the Messages request boundary

- **Context / Symptom**: Both native researchers inherited Root settings. Direct Messages calls sent 4096 tokens despite a larger profile. DeepSeek rate limits triggered immediate key rotation.
- **Root Cause**: An unbound subagent inherits its parent's model. SDK defaults are independent of model profile fields. DeepSeek concurrency is account-wide. Parsing all block text also admitted non-answer data into JSON.
- **Resolution & Invariant**: Bind the researcher model to delegates and their summaries. Project the configured output limit into the Anthropic client. Keep signed blocks for history and validate only visible answer text. Handle account failures outside key rotation, preserving the paid retry fence.
- **Verification**: Native delegation, SDK request, JSON rejection and multi-key 429 tests failed before the fixes and passed afterwards. Synthetic two-turn SSE verified signed tool history and disjoint token accounting. Live provider acceptance and cache hit rates were not measured.

### [2026-12-22] [ADMIN / DEEPAGENTS] Keep managed model settings consistent through editing and startup

- **Context / Symptom**: Changing thinking mode removed per-role efforts. A worker could reject an Admin-approved compaction threshold on a smaller model.
- **Root Cause**: The form reconstructed only two inference fields. The worker used a role or environment reserve instead of the output limit paired with the saved trigger.
- **Resolution & Invariant**: Preserve overrides until disabled or cleared. Use the explicit threshold and output limit together. Keep role fallback when the threshold is omitted. Verify the running Web upstream before login, since a loopback Web address can forward to a remote API.
- **Verification**: A local browser read a managed model, blocked a threshold exceeding the remaining window and generated a credential-free write payload. The internal API resolved seven roles without provider environment keys. Regression tests cover the exact boundary and incompatible legacy reserves.

### [2026-12-22] [BILLING / DEEPAGENTS] Isolate fixture model identity and preserve admission errors

- **Context / Symptom**: After a model change, five billing suites lost their tariff route and invalid Preparation limits became a generic runtime failure.
- **Root Cause**: E2E fixtures priced a fixed model while loading the deployment allowlist. Boundary startup could reload SERVER from a local environment. Building context middleware first raised ValueError before paid admission could classify invalid bounds.
- **Resolution & Invariant**: Pin the shared test route before starting Nest and its Python subprocesses, select FILE for offline tests and validate applicable admission policies before constructing the agent.
- **Verification**: Reproduced the admission HTTP 500 and the missing UNVERIFIED_PROVIDER_BOUNDS response. All five billing suites passed on disposable PostgreSQL and the focused worker tests passed with a local SERVER configuration present.

### [2026-12-22] [DEEPAGENTS / GRAPHIFY] Bind shared exports to source and layout

- **Context / Symptom**: A graph built during Assessment Root needed to survive sandbox cleanup and serve as the base of a later commit comparison.
- **Root Cause**: Snapshot identifiers change across versions, and Graphify exports can embed absolute source paths. A commit SHA alone cannot identify the authorized retained source or its layout.
- **Resolution & Invariant**: Authorize and hydrate before lookup. Bind the cache to the owner, commit, retained tree, source scope and extractor format. Use the same canonical single-repository path in Root and sequential impact extraction. Keep combined layouts separate and publish only verified artifacts.
- **Verification**: The Docker regression deletes the original sandbox, reuses A during impact analysis, builds B, and restores B into a fresh Root sandbox. Exact symbol tracing checks that the restored graph represents B.

### [2026-12-22] [ASSESSMENT / HITL] Preserve material questions during receipt-backed submission

- **Context / Symptom**: A selected audit accepted a configurable notice as a violation and reused unrelated searches for operational gaps without a customer request.
- **Root Cause**: Focused submission removed the question tool, applicability instructions encouraged presumptions, and a complete receipt could authorize unrelated gaps.
- **Resolution & Invariant**: Submit independent rules before the interrupt. Keep one anchored question available, bind declared business facts to human citations on the affected finding, and match each deferral to an executed query and its pinned topic or cited source span.
- **Verification**: Exercise mixed turns in both tool wrappers, explicit dependency resume, direct API rejection with zero writes and unrelated receipt rejection. These are local regression tests, not live model acceptance.

### [2026-12-22] [CI / DEEPAGENTS] Keep release evidence aligned with collected integrations

- **Context / Symptom**: The Docker candidate job failed after pytest passed all 13 integrations.
- **Root Cause**: The shared-cache regression was collected by an existing integration module, but the exact JUnit allowlist still expected 12 names.
- **Resolution & Invariant**: Update the required JUnit names when adding a case to a release integration module. The gate rejects missing, unexpected, duplicate, failed and skipped cases.
- **Verification**: Replay CI-produced JUnit through the release checker and confirm all 13 required cases pass.

### [2026-12-27] [ASSESSMENT / HITL] Separate gap authority from search coverage

- **Context / Symptom**: A completed search could defer actual retention without asking the operator. Storage location and effective duration were conflated.
- **Root Cause**: Gap kind described search visibility only. The question gate rejected material deployment questions, the focused turn hid skills, and v2 had no material-impact markers.
- **Resolution & Invariant**: Keep operator gaps open under either search kind, even beside a violation. Separate pinned law, repository and independent evidence. Treat selected siblings sharing a condition as leads and attach only confirmed dependencies through the existing request flow.
- **Verification**: Local decision gate, bilingual question tests, v2 import schema checks and disposable PostgreSQL tracking tests. These do not validate live model behavior or approve additional legal sources.

### [2026-12-27] [ASSESSMENT/ROOT-PROGRESS] Track the risk phase separately from rule coverage
- **Context / Symptom** — The selected audit had zero pending rules at model step 19 but ended at step 96 without completing risk assessment.
- **Root Cause** — Polls interleaved with reads escaped consecutive-call detection. Submissions relied on a copied token and omitted required findings. A separate resume lost native history stored in scratch.
- **Resolution & Invariant** — Keep the API-issued phase within the execution. Check exact finding membership, detect repeated work across tool turns and restore native history only under the original scope. A positive revision alone cannot authorize evidence reuse or retirement of a rule packet.
- **Verification** — Reproduce with tests/test_assessment_runtime_progress.py, native sync/async compaction and the isolated P19 Postgres checkpoint roundtrip. Offline packet bytes measure only the projection. Live model cost and legal accuracy require separate assessment evidence.

### [2026-12-27] [ASSESSMENT/FINALIZATION] Reuse the transaction snapshot and verify HITL payloads
- **Context / Symptom** — Finalization timed out twice and typed human requests were rejected before reaching the decision workflow.
- **Root Cause** — Each decision reloaded pinned support. The Python FactNeed serializer omitted the mandatory investigatedRangeIds array. Rephrased searches also reset stagnation on identical legal hits.
- **Resolution & Invariant** — Validate using the same assessment and rule-set rows within one inspection. Check every selected version. Send an empty range list absent immutable discovery references. Count novel pinned hits independently of query wording.
- **Verification** — The 194-decision fixture checks bulk delegate counts. Two historical FactNeed payloads failed only on the omitted field and passed the corrected schema projection. Test audit and risk loops without provider calls. These checks do not measure production latency.

### [2026-12-28] [DEEPAGENTS/LEGAL-PDF] Preserve explicit terminal line advances
- **Context / Symptom** — The three-page architecture PDF lost three characters under pypdf 7.2.0 while all legal chunks still matched.
- **Root Cause** — A final T* before ET has no following text to trigger the parser's deferred line advance.
- **Resolution & Invariant** — Restore one missing newline for native text ending in a text-show operation followed by T* and ET. Preserve pages without this sequence and keep the frozen receipt unchanged.
- **Verification** — Run the managed ingestion suite against the locked parser, including the explicit and absent final-break cases and the original architecture PDF.

### [2026-12-28] [DEEPAGENTS/CI] Align framework versions across both installation paths
- **Context / Symptom** — PR triage and Root admission stopped at pip resolution. Frozen workers still installed older packages.
- **Root Cause** — DeepAgents 0.7.56 requires LangChain 1.7.1 or later, but the manifest pinned 1.6.0. After resolving the packages, seven tests rejected stale framework metadata.
- **Resolution & Invariant** — Keep manifest and lockfile synchronized. Review installed symbols and refresh only changed version and line metadata while retaining every instruction control.
- **Verification** — Check pip and uv separately, validate all 21 registered framework surfaces, and run the instruction lifecycle and triage checks.

### [2026-12-28] [DEEPAGENTS/PII] Retain scan-only middleware updates
- **Context / Symptom** — After the LangChain 1.7.1 upgrade, the privacy guard raised KeyError before admission or the first provider call in Preparation and Assessment Root.
- **Root Cause** — The receipt adapter indexed messages for every nonempty update. LangChain can return only pii_input_fingerprints. Standalone test loops also replaced the entire state with that partial update.
- **Resolution & Invariant** — Pass fingerprint updates through untouched. Bind receipts only for message updates and preserve the strict pairing check. Merge deltas in standalone privacy tests.
- **Verification** — The sync and async regressions in test_model_governance.py failed before the change and passed afterward, including redaction of changed text under a reused message ID.

### [2026-12-28] [DEEPAGENTS/TOOL-FEEDBACK] Keep declared tool failures separate from terminal errors
- **Context / Symptom** — Trustabl reported an uncaught assertion in a malformed-input test. Direct middleware probes also propagated explicit ToolException details.
- **Root Cause** — The fixture asserted inside the tool, and the governance hook validated returned messages only.
- **Resolution & Invariant** — Assert zero fixture executions outside the handler. Convert only ToolException to a fixed non-retryable observation with the original tool name and call ID. Preserve other exception types and the existing schema stop.
- **Verification** — Sync and async tests reproduced the exception before the fix. Scripted native agent calls verified safe feedback and original call identity on both paths.

### [2026-12-29] [ASSESSMENT / HITL] Verify masked citations at tool return
- **Context / Symptom** — Resume rejected a credential-masked repository citation with AUTHORITY_OFFLOAD_IDENTITY_MISMATCH after the human answer was recorded.
- **Root Cause** — LangChain 1.7.1 masks tool results in its sync and async wrappers before checkpoint writes. The before_model adapter no longer sees the original bytes at that point.
- **Resolution & Invariant** — Bind the replacement receipt at the native masking step only after verifying the original receipt. Never repair an unverifiable checkpoint by trusting its current content.
- **Verification** — Exercise both wrapper paths in test_context_retention_p19.py, including a modified original that masks to the same visible text.

### [2026-12-29] [ASSESSMENT / EVIDENCE] Separate operational alternatives from repository findings
- **Context / Symptom** — Completed audits treated a translated README as market evidence and repository silence as proof of a missing external control.
- **Root Cause** — The territory assumption guard missed embedded claims. Some anchored questions were rejected, the paged view dropped evidence examples, and the existing violation witness field was unused.
- **Resolution & Invariant** — Keep pinned legal reads and matching operator questions available. Require a criterion-local observation or a named, cited human dependency for reviewed catalog violations. Preserve Root responsibility for interpreting the evidence.
- **Verification** — Exercise bilingual territorial assumptions, manual and edge controls, paged hints, missing witnesses, raw answers and accepted facts. Verify semantic accuracy separately on fresh decisions.

### [2026-12-29] [ASSESSMENT / ROOT] Preserve validation feedback after catalog discovery
- **Context / Symptom** — Full audits returned only UNKNOWN_LEGAL_CONTEXT for decisions with multiple errors.
- **Root Cause** — Catalog reads cached criteria without their HITL policy, forcing a detail read that rejected the first error before API validation.
- **Resolution & Invariant** — Cache criteria and policy together. Preserve fresh authority checks for selected and metered audits.
- **Verification** — Submit an invalid decision after catalog discovery and assert the combined API failures in test_assessment_root_agent.py.

### [2026-12-29] [ASSESSMENT / OPERATOR FACTS] Keep external controls reachable after search
- **Context / Symptom** — A production database location question was rejected as observable in code. Operational gaps were posted as failed searches and a rule repeated the same coverage error.
- **Root Cause** — The question gate missed Vietnamese hosting language. Root and API trusted the supplied gap source. Coverage repair compared no prior proof. A gateway HTTP 500 had an unknown paid outcome.
- **Resolution & Invariant** — Bind operator questions to pinned criteria, preserve legal gaps, require an operator dependency for adverse IP attribution, and compare rejected citations with the actual receipt terms. Never automatically replay an unsettled paid attempt.
- **Verification** — Exercise the Vietnamese catalog, direct API submissions, revised receipt attempts, visible-only search pointers and checkpoint recovery with both confirmed and unknown usage.

### [2026-12-29] [LEGAL-SOURCE / OCR] Verify commencement against the signed original
- **Context / Symptom** — Decree 333/2026/NĐ-CP was READY with no effective date. Article 30 on page 34 contained an OCR section sign in the month.
- **Root Cause** — The ambiguous month could not establish a calendar date and the publication had no verified metadata binding.
- **Resolution & Invariant** — Match the signed original digest against verified government publication metadata. Retain raw OCR, provision overrides and review fences. Date verification does not authorize normative corpus admission.
- **Verification** — Test pending and re-chunk ingestion, an unrecognized digest and a protected review. Government Portal publication 219244 gives 19 August 2026.
- **Source correction (2026-12-31)** — Use the Công báo publication page and its signed PDF for Decree 333. Issue 499, printed page 79, Article 30 confirms the date. The earlier scan has different bytes. Keep its upload provenance separate from the reviewed commencement citation and keep import verification separate from normative approval.

### [2026-12-31] [LEGAL-SOURCE / ADMISSION] Check activation against the original bytes
- **Context / Symptom** — The signed Gazette 499 PDF resolved during import while version activation still rejected the original.
- **Root Cause** — The publication lookup included Decree 333 but the approved digest set excluded it. A date review alone could not correct an unrecognized upload.
- **Resolution & Invariant** — Include the verified Gazette PDF and its manifest in the approved set. Keep the historical benchmark intact and report rejected originals per document. An earlier scan cannot acquire approval by copying a publication URL.
- **Verification** — Verify all ten pinned files and the negative substitution case. Check the full draft against the same predicate before considering activation.

### [2026-12-31] [ASSESSMENT / TOOL CONTRACTS] Verify the schema the provider receives
- **Context / Symptom** — Material questions failed on free-form consequences and inline rule reads omitted submission keys.
- **Root Cause** — The gate expected labeled alternatives while the model received a list of strings. Field schema overrides alone disappeared during LangChain conversion. The decision example relied on test-supplied fields.
- **Resolution & Invariant** — Publish named alternatives through the type annotation, keep legacy lists replayable, and expose pinned keys before a decision. A refused question supplies no answer.
- **Verification** — Exercise provider schema conversion, first-call example parsing, and inline and paged rule reads. These tests establish the transport contract only.

### [2026-12-31] [ASSESSMENT / RULE READS] Preserve legacy condition logic in decision bindings
- **Context / Symptom** — Returning decision keys on inline rule reads exposed a crash on legacy ALL and ANY values. A pagination test also sized its boundary using overview metadata.
- **Root Cause** — The projector assumed a structured connector and the probe assumed both response envelopes had identical overhead.
- **Resolution & Invariant** — Normalize only the local connector view. Keep the pinned payload intact and calculate continuation limits from a real detail response.
- **Verification** — Reproduce the 12 failures in question policy and rule details. Assert exact ALL and ANY anchors, complete inline payloads and JSON fragments at the 4096/4097 byte boundary.
