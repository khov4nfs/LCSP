# Legal Discovery — source reconnaissance (Task 0)

Date: 2026-12-09. Method: 4 requests to `congbao.chinhphu.vn` and 9 to VBPL hosts, one per second or slower,
generic User-Agent `legal-discovery-recon/1.0`. Fixtures are trimmed copies in
`deepagents/tests/fixtures/legal_discovery/`.

**Decision: `VBPL_DISCOVERY: SKIP`.** Công báo RSS is the only discovery feed. VBPL is used for `check_update`.

## (a) Công báo RSS — `https://congbao.chinhphu.vn/cac-van-ban-moi-ban-hanh.rss`

- HTTP 200, `text/xml`, 50 items, newest first. Item fields: `title`, `description`, `pubDate`, `link`, `guid`.
- `<title>` is **empty in every item**. The document title is in `<description>` (CDATA).
- `link` equals `guid`: `https://congbao.chinhphu.vn/van-ban/<slug>-<numericId>.htm`.
- **The document number is in the slug for 50/50 items** (`nghi-dinh-so-428-2026-nd-cp`). So the detail page is not
  needed for the number. The slug also gives the document type by prefix.
- Types seen: `nghi-dinh` 17, `quyet-dinh` 14, `thong-tu` 10, `van-ban-hop-nhat` 6 (consolidated texts of
  existing law, `vbhn` in the number), `nghi-quyet` 3.
- `pubDate` has day granularity only (`00:00:00 GMT`). There is no issuing body, effective date or issue date in the
  feed.
- Numbers of `QĐ-TTg` have **no year** (`quyet-dinh-so-2335-qd-ttg`, `quyet-dinh-so-54-2026-qd-ttg` both occur).
  The existing corpus has the same shape (`1671-QD-TTg`).
- Detail page (`congbao_detail.html` excerpt): carries type, number as `428/2026/NĐ-CP`, issuing body, issue date,
  effective date, signer, PDF/DOCX links. It shows **no legal-effect status**.

Consequences:
1. The adapter takes number and type from the slug and the title from `description`. A detail fetch is only a
   fallback, for an item whose slug has no `-so-<number>` part (none seen in 50).
2. The cursor is the newest `pubDate`. Because `pubDate` is a day, the adapter skips only items **older** than the
   cursor; same-day items are re-posted and the API upsert is idempotent.
3. Consolidated texts (`van-ban-hop-nhat`) are not new law. The relevance config excludes that type by default.
4. Công báo exposes no effect status, so `CongBaoAdapter.check_update` raises `CONGBAO_CHECK_UNSUPPORTED` and the
   Công báo `CHECK_LIBRARY` job defaults to disabled (plan Task 4 / Task 9).

## (b) VBPL discovery — no stable, polite listing found

- `https://vbpl.vn/` is a Next.js app. The "Văn bản mới" list is server-rendered; no data API path appeared in the
  page HTML or in the homepage page bundle.
- `robots.txt` on `vbpl.vn`: `Allow: /`, `Disallow: /api/`, `Disallow: /Pages/`, declares `sitemap.xml`.
- The sitemap index lists `sitemap/{0..4}.xml`. `sitemap/1.xml` is 4 MB with 5000 URLs, every `lastmod` is the same
  day (the generation date), and entries have no number or issue date. It is not a reliable "new document" signal.
  A diff of the URL set between daily downloads would work but costs several MB per run. Left as a follow-up, not
  built.
- The gateway `https://vbpl-bientap-gateway.moj.gov.vn/api/qtdc/public/doc/<id>` serves one document as JSON
  (already used by `crawl_vbpl_document.py`). The gateway host has no `robots.txt` (404). No list/search endpoint
  was discovered within the 10-request budget.

## (c) VBPL effect-status and change signals (`vbpl_document.json`)

`data.effStatus.{name,code}` (`Còn hiệu lực` / `CHL`), `data.effFrom`, `data.issueDate`, `data.docNum`
(`70/2026/TT-BKHCN`), `data.updatedDate`, `data.documentRelatedList`, `data.documentContent.content` (HTML),
`data.documentFields`, `data.agencyName`. `check_update` uses `effStatus.name` as the status and a SHA-256 of
`extract_text(documentContent.content)` as the content hash, the same representation every time (the existing
crawler's `extract_text`).

The gateway ID is the UUID at the end of the portal URL (`.../chi-tiet/<slug>--<uuid>`). Older documents use a
numeric suffix (`--59419`); whether the gateway accepts numeric IDs was not tested.

## (d) Terms of use and rate

- Both sites allow `/` in `robots.txt`; VBPL disallows `/api/` and `/Pages/` on the portal host only.
- The sites' written terms of use were **not reviewed** here and need a human check before enabling in production.
- Chosen limits: at most 1 request per 2 seconds per host, 1 in flight, 3 retries with exponential backoff, response
  cap 20 MB. Daily run cost: Công báo 1 request, VBPL `check_update` 1 request per library document with a VBPL
  reference.

## (e) How library documents can be matched to a candidate

`LegalSourceDocument.documentId` is **a slug of the title or file name, at most 60 characters**
(`documentIdFrom` in `document-media-type.ts`), not a legal number. It cannot be compared with a candidate number
directly. Plan Task 7 therefore matches on three keys, any of which counts as "already in the library":
1. numbers found in the document `title` by `legalDocumentIdentifiers` (`document-graph.ts`);
2. the number parsed from the `sourceUrl` slug or the `documentId` slug with the Công báo slug rule
   (`-so-<n>[-<year>]-<suffix>`);
3. exact `sourceUrl` equality.

Number normalization (Task 7): uppercase, `Đ`→`D`, `/` and spaces→`-`, so `428/2026/NĐ-CP` and the slug
`428-2026-nd-cp` both become `428-2026-ND-CP`. A number without a year (`2335-QD-TTG`) stores its key with the
issue year (`2335-QD-TTG@2026`) for uniqueness and matches library numbers ignoring the year. Matching by title
can miss a document uploaded under an unrelated file name; the cost is a duplicate candidate the admin dismisses.
