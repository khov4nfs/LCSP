# Automated Legal Discovery (2 sources) — Design

Date: 2026-12-09
Status: Draft for review
Scope: Công báo điện tử (RSS) and Cơ sở dữ liệu quốc gia về văn bản pháp luật (VBPL) only

## Intent and why

The single legal library only grows when an administrator finds a new law and imports it by hand.
New laws, decrees and circulars appear continuously, and nothing tells the platform that one was
published or that a document already in the library changed legal effect. The product owner wants
LCSP to watch the official sources on a schedule, with no LLM, and surface what matters.

The product owner's decision on what happens when a new law is found: **discovery never touches the
library.** It only creates *candidates* for an administrator to approve or dismiss. Approval reuses the
existing import flow; activation stays a separate, manual administrator step.

Why not automatic: activating a version supersedes the live corpus and starts Rule Set Preparation
(LLM cost, effect on assessments), and a rules-only relevance filter will produce false positives that
would pollute the single open DRAFT and block manual work.

## Goals

1. Detect newly published documents from the Công báo "văn bản mới ban hành" RSS feed and from VBPL.
2. Filter candidates for relevance with deterministic, configurable rules (no LLM).
3. Persist candidates, deduplicated across the two sources, and let an administrator approve or dismiss
   them from the admin UI.
4. On approval, import the document into the library's open DRAFT through the existing
   `documents/import` flow.
5. For documents already in the library, detect a change of legal effect or an amendment and raise a
   "needs update" alert. The system never edits library content on its own.
6. One adapter per source behind a small common interface, so a change in VBPL's structure touches only
   the VBPL adapter.

## Non-goals and anti-goals

- No other sources (Cổng Chính phủ, Bộ KH&CN, EUR-Lex). The adapter interface must make a third source an
  additive change, but none is built.
- No LLM anywhere in discovery, filtering or alerting.
- Never auto-import, auto-activate, auto-create Rule Sets or auto-modify library documents. Anti-goal: any
  path where an unreviewed document reaches the ACTIVE corpus.
- Not a general crawler. No arbitrary URL crawling or bulk scraping; only the two configured sources.
- Deferred, not built now: weekly full-corpus reconciliation, unresolved-reference re-checks,
  "effective date upcoming" alerts, push notification of new candidates (v1 is in-app list and count; the admin email for new candidates is specified in `2026-12-11-legal-discovery-admin-email-design.md`).

## Constraints

- Repo rules apply: contract value sets as `as const` objects in `packages/contracts` in
  `SCREAMING_SNAKE_CASE` (no enums, no literal unions); closed DB sets as Prisma enums; API
  `{ ok, data }` / `{ ok: false, problem }` envelope; five-heading business-logic docs on every new or
  changed business function (`pnpm run check:business-logic-docs`); customer-facing copy through
  `@lcsp/i18n` keys in en and vi; Atomic Design placement and Tailwind v4.3 built-ins in the web app; BFF
  routes through `lib/server` helpers; mock data only under `apps/web/src/public/assets/mocks`; shared
  `apiRequest` and `*-queries.ts` for client calls.
- Be a polite client: prefer the RSS feed to crawling pages, HTTPS only, host allowlist per adapter,
  bounded response size, request-rate limit, retry with exponential backoff, a generic non-identifying
  User-Agent, and a per-source kill switch in configuration.
- Existing import accepts only HTTPS, port 443, hostname (no IP literal), public addresses
  (`safe-url-fetcher.service.ts`). Candidate source URLs must satisfy this or the approval would fail.
- Only one DRAFT may be open in the library (`legal-library-draft-constraint.ts`); approval must work with
  that rule, not around it.
- CI must not call live sites; adapters are tested against recorded fixtures.

## Approaches considered

1. **Candidate queue with admin approval (chosen).** Discovery is read-only with respect to the library.
   Safe, simple to reason about, reuses import. Cost: needs a small admin page and a persistence model.
2. Auto-import into the DRAFT, admin only activates. Fewer clicks, but false positives pollute the single
   DRAFT and block manual work. Rejected.
3. Fully automatic through activation. Replaces the live corpus and triggers paid preparation without
   review. Rejected.

## What exists today (reuse, do not rebuild)

- Per-document crawlers, operator-only: `deepagents/tools/legal/sources/scripts/crawl_congbao_docx.py`
  and `crawl_vbpl_document.py` (VBPL gateway `vbpl-bientap-gateway.moj.gov.vn`). They fetch known IDs;
  there is no feed or listing code. Their hardened HTTP session, host checks and size limits are the model
  for the adapters.
- Import: `POST /admin/legal-source-versions/:id/documents/import {url}` stores the original by hash and
  queues `command.legal-source.document-ingest.requested.v1` through the outbox.
- Change detection: `LegalChangeDetectorBoundary` consumes `cron.legal-source.check-updates.v1`, but
  **nothing produces that command** (only contracts and tests mention it).
- Infrastructure: RabbitMQ consumer in `deepagents/tools/common/capabilities/agent_runtime/`, the API
  outbox, interval-timer sweepers in the API (billing sweeper is the pattern), `WorkerApiClient` for the
  worker to call the API.
- `OFFICIAL_LEGAL_CORPUS` already treats Công báo as the authoritative text source.

## Design

### Components

```
API scheduler (timer, per-job interval, kill switch)
   └─ outbox → RabbitMQ: cron.legal-discovery.run.v1 { source, jobKind }
        └─ Python worker boundary (like LegalChangeDetectorBoundary)
             ├─ adapter (CongBao | Vbpl).discover(cursor) → raw candidates + next cursor
             ├─ relevance filter (config-driven, deterministic)
             └─ WorkerApiClient → API: upsert candidates, save cursor

API: LegalDiscoveryCandidate store + admin endpoints
   ├─ list / dismiss / approve  (approve → existing import into open DRAFT)
   └─ alerts for library documents (effect/amendment changes)

Web admin: candidates page (list, filter by status, approve / dismiss, count badge)
```

### Adapter interface (Python, `deepagents/tools/legal/discovery/adapters/`)

```
base.py        LegalSourceAdapter: discover(cursor) -> DiscoveryPage
                                    check_update(document_ref) -> UpdateObservation
congbao.py     RSS: https://congbao.chinhphu.vn/cac-van-ban-moi-ban-hanh.rss
vbpl.py        VBPL gateway/listing
```

- `discover` returns normalized `RawCandidate` records (source, external id, document number, title,
  document type, issuing body, issue date, effective date if present, source URL) and an opaque next cursor.
- `check_update` returns the current legal-effect status and amendment signals for a document already in the
  library, reusing the existing VBPL effect vocabulary.
- The pasted spec's `search` and `fetch_document` are not part of the interface: nothing needs search, and
  fetching bytes is already the import flow's job.

### Cross-source deduplication

The same law appears in both sources. A candidate is identified by its normalized document number
(e.g. `134-2025-QH15`, the same normalization used by `OFFICIAL_LEGAL_CORPUS`), with a fallback key of
(source, external id) when no number can be parsed. One candidate keeps every source reference. The import
URL prefers VBPL when both sources hold the law (changed by `2026-12-09-vbpl-backfill-design.md`: only a VBPL
import carries the effect status and the re-check link); otherwise it is the Công báo address. Documents already in the library, or
already decided (dismissed or imported), are not proposed again.

### Relevance filter

Configuration file (new, `deepagents/config/legal_discovery_relevance.json`): accent-insensitive keyword
groups (technology, AI, data protection, cybersecurity, electronic transactions, and similar), allowed
document types, issuing bodies of interest, and a score threshold. Output: a score and the list of matched
reasons. Candidates below the threshold are stored as `FILTERED_OUT`, hidden by default, so tuning is
possible and the same document is not re-evaluated every run. The initial vocabulary is a proposal that the
product owner can edit without code changes.

### Candidate lifecycle

`PENDING_REVIEW` → `APPROVED` → `IMPORTED` or `IMPORT_FAILED` (retryable); `PENDING_REVIEW` →
`DISMISSED`; `FILTERED_OUT` can be promoted to `PENDING_REVIEW` by an administrator. Values live in
`packages/contracts` and as a Prisma enum.

Approval: authorize with a new PBAC action, take the open DRAFT (or create one from the default base version
via `chooseDefaultBaseVersionId`), call the existing import service with the candidate's URL, record the
decision, actor and audit event. If import fails the candidate becomes `IMPORT_FAILED` with the reason and
can be retried. Approval never activates a version.

Concurrency and the manual DRAFT: finding or creating the open DRAFT is get-or-create under the library's
existing draft lock, so two simultaneous approvals end up on the same DRAFT instead of one failing. The
approval dialog names the DRAFT the document will be added to, so an administrator editing it by hand is
never surprised. A failure from the import itself (not from the lock) is `IMPORT_FAILED`, retried only by
hand.

### Worker-to-API writes

The worker writes candidates, cursors and alerts through new endpoints on the API's existing worker-facing
surface, authenticated with the same worker API key header that `WorkerApiClient` already sends for
`ingest_validated_legal_source_draft`. Those writes have no human actor; the audit trail records a fixed
system actor (`legal-discovery`). Approve and dismiss are admin actions and record the administrator.

### "Already in the library" check

The API performs it during candidate upsert, so the worker only posts. A candidate is considered present
when its normalized number matches a library document's `documentId`, or its source URL matches a library
document's `sourceUrl`, in any version of the library. No schema change or backfill is made. When neither
matches but the title looks the same, the candidate is still proposed, and a number-only match is the
reliable case; the plan's recon step measures how often library `documentId`s are number-shaped.

### Library document alerts

A daily `CHECK_LIBRARY` discovery job enumerates documents of the ACTIVE version whose `sourceUrl` or
provenance points at Công báo or VBPL, asks the adapter's read-only `check_update` for each, and records the
observation (effect status plus a content hash taken from the same source and form every time). An alert is
raised when the observed effect status differs from the library document's stored `sourceEffectStatus`, or
when the content hash differs from the previous observation of that document; the first observation is only
a baseline for the content hash. A change creates one "needs update" alert, deduplicated by (document,
observed state), so the same change alerts once.

Correction found while planning: the existing `cron.legal-source.check-updates.v1` handler
(`LegalChangeDetectorBoundary`) registers a snapshot and runs `OfficialLegalSourceAcquisition`, which starts
Rule Set Preparation and activates the legal source. That violates the "never modify the library" rule, so
discovery does **not** reuse or produce that command. Alerts come only from the new read-only path. An administrator can acknowledge it. Alerts appear as a second tab on the same admin page as the
candidates. An alert is informational, links to the document, and never changes it. Documents without a
recognized source reference are skipped.

### Schedule (initial, configurable)

| Job | Initial frequency |
|---|---|
| Công báo RSS discovery | every 6 hours |
| VBPL discovery | daily |
| Library document effect/amendment check | daily |

Each job has an enabled flag and an interval in configuration. A run is idempotent: re-running it or
receiving the same command twice upserts the same candidates.

### Failure behavior

A source being down, rate-limited or changing structure fails only that job, with backoff, and is surfaced
through logs/metrics and a per-source "last successful run" shown to the administrator. The cursor only
advances after the page was persisted. A parse failure of an individual item is recorded and skipped, never
aborting the page.

### Testing

- Adapters: recorded RSS and VBPL fixtures; no live network in CI.
- Filter: table-driven cases from real titles.
- API: approve/dismiss/idempotency, one-open-DRAFT interaction, authorization, problem envelope.
- Web: candidates page states (empty, loading, error, import failed).
- Run `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs`.

## Open risks the plan must settle first

1. **VBPL discovery endpoint is not verified.** The repository only fetches known VBPL documents. The first
   task of the plan is a time-boxed reconnaissance of what VBPL exposes for listing recent documents. If
   there is no stable, polite way to list new documents, VBPL is used only for `check_update` and
   cross-referencing, and Công báo RSS is the sole discovery feed. That outcome is acceptable and does not
   change the rest of the design.
   VBPL scheduled discovery is conditional on this recon. If there is no stable listing, that job is not
   built. `check_update` for VBPL locates a document by the gateway ID found in the library document's
   `sourceUrl`/provenance.
2. **RSS content is unverified.** The feed URL comes from the product owner's note. The adapter must confirm
   which fields it carries (document number, type, issuing body, dates). If the number is missing it is
   parsed from the title first, and only then from the candidate's detail page, fetched once per candidate
   within the same host allowlist and rate limit. If numbers are mostly absent, dedup falls back to
   (source, external id) and cross-source dedup is weak; the recon step reports this rate.
3. **Source terms of use and request limits** must be checked and reflected in the configured rate limits.

## Decisions I made (for the reader to check)

- Scheduler lives in the API (timer plus outbox command), not in the Python worker, to match the existing
  `cron.*` command and sweeper patterns.
- Candidates and alerts are stored in the API's Postgres (Prisma), written by the worker through
  `WorkerApiClient`.
- Adapter interface drops `search` and `fetch_document` from the pasted proposal.
- Dedup key is the normalized document number; the VBPL address is the preferred import URL (superseded the earlier Công báo preference in `2026-12-09-vbpl-backfill-design.md`, because only a VBPL import carries the effect status and re-check link).
- Filtered-out candidates are stored rather than discarded.
- Deferred: weekly reconciliation, unresolved-reference checks, effective-date reminders, outbound
  notifications.
- Configuration (relevance vocabulary, job enabled flags and intervals) is deploy-time in v1: files and
  environment, no admin editor. The admin page shows each source's last successful run read-only.
- Alerts get a second tab on the same admin page, with an acknowledge action, rather than a separate page.
- Worker writes use the existing worker API key and a fixed system audit actor.

## Left to the builder

Table and column design, command and queue names beyond the existing `cron.*` convention, exact config file
schema, PBAC action naming, page layout within the Atomic Design rules, fixture capture method, and the
precise normalization rules for document numbers.
