# VBPL backfill and import — design

Date: 2026-12-09. Branch: `feat/LCSP-446-automation-legal-documents`. Builds on
`2026-12-09-legal-discovery-design.md` (candidate queue, admin approve/dismiss, worker, scheduler) and the recon in
`docs/superpowers/research/2026-12-09-legal-discovery-source-recon.md`.

## Intent

The legal library is filled today by an administrator uploading PDF files one by one. The first release of
legal discovery only finds laws published *after* it was switched on (the Công báo feed lists about 50 recent
documents), so a new deployment still starts with an empty library and a lot of manual uploading.

This change lets an administrator load the *existing* laws the product cares about from the national legal database
(VBPL, `vbpl.vn`) into the library through the same review queue, without downloading or uploading any PDF. VBPL
becomes the main way laws get in; PDF upload stays as the fallback.

## Goals

- A one-time, administrator-started **backfill** that scans VBPL's published document list, keeps only documents that
  match the tracked subjects and are currently in force, and offers each as a candidate in the existing "New laws"
  review queue (source VBPL).
- **Approving a VBPL candidate imports the document's text from VBPL** into the open DRAFT, so no PDF is needed. The
  document keeps its VBPL link, official effect status and effective date, so the existing library re-check
  (`CHECK_LIBRARY`) works on it afterwards.
- The scan is **resumable**: it takes many hours at the polite request rate and must survive restarts and
  interruptions without starting over or repeating work.
- Progress is visible to the administrator (how far the scan is, how many candidates it has found) and the scan can be
  stopped.

## Non-goals

- Removing the PDF upload feature, or changing it. It stays for documents VBPL does not hold or where the signed
  original is needed. (Decided in conversation: VBPL replaces upload for most cases; upload remains.)
- Finding *new* VBPL laws after the backfill (a recurring sitemap comparison). Not built here; it would need to
  persist the set of URLs seen.
- Automatic approval, activation of a library version, or any change to the library without an administrator
  decision. Backfill only creates candidates.
- Proposing documents that are fully expired, or local-authority documents (see decisions).
- Clearing VBPL's terms of use. A person must review them before the backfill is enabled in production; the feature is
  off by default.

## Anti-goals

- Flooding the review queue with thousands of irrelevant documents, so that administrators stop reading it.
- Putting load on VBPL beyond what the existing polite limits allow (at most one request per 2 seconds, one in flight,
  backoff on errors, no redirects, size cap).
- A library document whose stored text cannot be traced back to the exact VBPL page and the time it was fetched.

## What was learned about VBPL (probe of 2026-12-09, ~11 requests at 1 per 2 s)

- `https://vbpl.vn/sitemap.xml` lists `sitemap/{0..4}.xml`. File 0 holds only site pages (4 URLs). Files 1–4 hold about
  5,000 document URLs each (about 4 MB per file), roughly half with numeric ids (`...--59419`, older documents) and
  half with UUID ids.
- Each document URL ends in a slug made of the document's title without diacritics, for example
  `thong-tu-so-16-2013-tt-bkhcn-ban-hanh-quy-chuan-ky-thuat-...--59419`. The slug carries type, number and title, so
  the subject keywords can be matched on the URL **before** any gateway request.
- `https://vbpl-bientap-gateway.moj.gov.vn/api/qtdc/public/doc/<id>` answered HTTP 200 for both numeric and UUID ids
  (5 of 5 tested, including a 1996 document). The JSON has `docNum`, `docType`, `issueDate`, `agencyName`,
  `effStatus.name`, `effFrom`, `documentRelatedList`, and `documentContent.content` (the full text as HTML, 7 KB to
  470 KB in the sample).
- The sitemap contains many fully expired documents and many local-authority ones (for example a 2023 UBND decision
  and a HĐND resolution in a sample of five).

## Approaches considered

**How to import a VBPL document when an administrator approves it**

- **A — fetch from the gateway at approval time (chosen).** `importFromUrl` recognizes a VBPL portal URL, fetches the
  gateway JSON through the existing public-URL safety fetcher, wraps it into one fixed HTML snapshot and adds it to the
  draft through the normal document path. Synchronous, reuses the approval flow and the existing safety checks, always
  imports the current text. Costs one extra gateway request per approval.
- **B — store the text when the scan finds it.** Approval would only copy it. No second request, but thousands of
  candidate rows would carry up to hundreds of KB of HTML each, and the text could be weeks old when approved.

**How to enumerate documents:** matching the subject keywords on the sitemap URL slug first, and calling the gateway
only for the matches, was chosen over calling the gateway for all ~20,000 URLs (more than 11 hours of requests, almost
all wasted on irrelevant documents).

## Design

### 1. Backfill job

A new job kind `BACKFILL` for source `VBPL`, run by the existing Python discovery worker like the other jobs. One
command processes one batch and the API chains the next one, so there is no long-running process to lose.

1. **Start/stop.** An administrator starts the backfill from the Legal discovery page (and can stop it). It never runs
   on its own, and the whole feature is disabled unless `LEGAL_DISCOVERY_VBPL_BACKFILL_ENABLED=true`. The job state
   records whether it is running, stopped or finished, plus a cursor and counters.
2. **Batch.** A batch downloads the sitemap file named by the cursor (files 1–4), reads URLs from the cursor offset,
   and for each URL:
   1. Match the **slug** against the relevance keyword groups (same accent-insensitive matcher and same
      `legal_discovery_relevance.json`). No match: skip, no request.
   2. Match: fetch the gateway document. Read number, type, issuing agency, issue date, effect status, effective date.
   3. Drop it if the effect status is fully expired or the document is local-authority (decisions below), or if the
      existing relevance filter and document-type gates reject it using the real number, type and agency.
   4. Otherwise it is a candidate: source VBPL, `importUrl` = the portal URL, with the gateway's metadata.
   The batch stops after a fixed number of gateway requests (for example 100, about 4 minutes) or the end of the
   file, and posts its candidates together with the new cursor in one call (the existing "cursor moves only with the
   saved candidates" rule).
3. **Which documents become candidates.** The gateway's effect status is classified with the same classifier the
   library re-check uses (`domain/effect-state.ts`). In force, partly expired and not yet in force are proposed (a
   not-yet-in-force law is exactly a new law the product wants). Expired, suspended, no longer applicable and any
   unrecognized status are skipped and only counted. Documents the gateway read that the relevance or type gates
   reject are stored as `FILTERED_OUT` like Công báo's, so they are not re-read by the same run and an
   administrator can still promote one. Expired and local-authority documents are never stored.
4. **Chaining.** When the API records a `BACKFILL` page and the job is still running and the cursor is not finished,
   it queues the next batch through the outbox. When the last file is finished, the state becomes finished.
5. **Progress.** The cursor is the sitemap file number and URL offset. The page shows "file N of 4", how many URLs were
   scanned, how many gateway documents were read and how many candidates were found, from counters kept with the
   job state.
6. **Failures.** A gateway error on one document skips it and counts it. A run of consecutive failures (source down,
   blocked) stops the backfill with a failure code the page shows in plain words; the cursor stays so the
   administrator can start it again later. A changed sitemap shape (not XML, no document URLs in files 1–4) stops it
   with its own failure code rather than finishing with zero results.
7. **Candidates.** Candidates are the existing candidate rows. They are matched to library documents and to Công báo
   candidates with the same number-based identity as today, so a law found by both sources is one candidate with two
   references. When both sources hold a law, the candidate's import address is the **VBPL** one (this changes the
   current merge rule, which prefers Công báo), because only a VBPL import carries the official effect status and
   the VBPL link the library re-check needs; the Công báo reference stays listed.
8. **Restart and recovery.** Start on a stopped or failed backfill resumes from its cursor. Start on a finished one
   begins again from file 1 (candidate identity makes repeats harmless; the cost is the repeated gateway requests).
   A backfill marked running with no progress for 30 minutes (a lost command or a dead worker) is treated as stalled:
   Start re-queues the next batch from the cursor, and the page says it looks stalled. Only the cursor and counters
   are persisted; no list of seen URLs is kept (a later recurring comparison would add one).

### 2. Importing a VBPL candidate (approve)

Approval is unchanged for the administrator. For a candidate whose URL is a VBPL portal document URL:

1. The import fetches the gateway JSON for the id at the end of the portal URL, through the same safe fetcher
   (https only, public host, size cap, no redirects), with the gateway host added to what the import may fetch.
2. It builds one HTML snapshot: the title, a small facts block (number, type, issuing agency, issue date, effective
   date, official effect status) and the gateway's content HTML. The size limit for the snapshot is the library's
   existing maximum document size; a law whose snapshot is larger fails as `IMPORT_FAILED` with a "too large" reason
   rather than being cut. The file name is built from the number and title with an `.html` extension; corpus role
   and structure profile take the same defaults as any other URL import (structure profile automatic).
3. The document is added to the open DRAFT through the normal add-document path with: media type HTML; origin URL
   import; source URL = the **portal URL** (so duplicate detection, the candidate-to-library match and the VBPL
   library re-check all recognize it); the effect status and effective date from the gateway; provenance recording the
   gateway URL, fetch time and HTTP status. The existing ingestion then extracts structure and provisions as for any
   other HTML document.
4. Failures (gateway error, document gone, empty content) become the candidate's `IMPORT_FAILED` with a plain-language
   reason, retryable, exactly as today.

### 3. Administrator page

On the existing Legal discovery page: a "Load from the national legal database" panel with Start / Stop, the
progress described above, and the current problem if any. New copy in English and Vietnamese, no technical ids or
raw states. With thousands of candidates possible, the candidate list gains **paging** ("show more", using the next-page
cursor the API already returns) and a **source filter** (all, Official Gazette, national legal database). Bulk
dismiss is out of scope. VBPL candidates show the VBPL source badge.

## Decisions I made (please correct)

- **Pre-filter on the URL slug.** Cuts the gateway work from ~20,000 requests to the matches. A document whose title
  does not contain a tracked keyword is never offered, same as the Công báo filter.
- **Only documents currently in force or partly in force are proposed.** Fully expired laws are skipped. They are
  not useful as a starting library and would dominate the queue.
- **Local-authority documents are skipped** (number suffix `UBND`, `HĐND`), configurable. The library is national law.
  If wrong, provincial rules the product needs are missing and must be uploaded.
- **Both sources found a law: VBPL wins** as the import address (see 7), against the earlier "Công báo preferred"
  rule. If wrong, such laws import as Công báo pages and get no VBPL effect status or re-check.
- **Effect statuses** proposed: in force, partly expired, not yet in force; the rest skipped (see 3).
- **Queue paging and a source filter are in scope**, bulk actions are not.
- **Stalled backfill after 30 minutes without progress; finished backfill restarts from the beginning** (see 8).
- **Batch size and failure threshold** are configuration, with defaults of 100 gateway requests per batch and stop
  after 10 consecutive failures.
- **The snapshot is HTML** (a media type the library already ingests), not extracted plain text, so the existing
  structure extraction runs unchanged.

## Risks and things the builder must verify

- **Ingestion quality of VBPL HTML.** Whether the existing HTML ingestion produces good articles/clauses from VBPL's
  content HTML is untested; check with real samples (a decree and a law) before relying on it.
- **Volume.** The number of candidates after filtering is unknown until the scan runs. Paging and the source filter
  (page section) are there so the page stays usable with a few thousand pending candidates.
- **Sitemap files are about 4 MB.** Each batch re-downloads the file it is in, which is acceptable at about 100
  gateway requests per download.
- **VBPL terms of use** are not reviewed; the feature is off by default until a person has.

## Left to the builder

Job-state storage for run state, last-progress time and counters, the exact cursor format, the API endpoints for start/stop/progress,
the snapshot HTML layout, the local-authority and in-force rules as config, tests and fixtures (record a small
sitemap file and several gateway documents), and the i18n keys.
