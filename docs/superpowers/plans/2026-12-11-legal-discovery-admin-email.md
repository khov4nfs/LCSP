# Legal Discovery Admin Email Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** After a discovery run records newly reviewable legal candidates, every eligible admin gets one email for that run, queued in the same transaction as the candidates.

**Architecture:** `LegalDiscoveryIngestionService.recordPage` enqueues one outbox row per admin recipient (event `event.legal-discovery.new-candidates-email.v1`) inside its existing transaction. `OutboxPublisherService` claims those rows with the lease pattern HITL email already uses and hands each to a new `LegalDiscoveryEmailDeliveryService`, which reads preference, locale and still-`PENDING_REVIEW` candidates at send time and mails via `MailService`. One row per recipient means a retry only re-sends to the recipient that failed.

**Tech Stack:** NestJS, Prisma/PostgreSQL, Jest (ESM), zod, Nodemailer through `MailService`.

**Spec:** `docs/superpowers/specs/2026-12-11-legal-discovery-admin-email-design.md`

## Global Constraints

- Contract value sets are `as const` objects in `packages/contracts`, `SCREAMING_SNAKE_CASE` values, no enums, no literal unions. Event names match `event.<domain>.<action>.v1` (`isCanonicalOutboxEventName`).
- Every new or changed business function carries a JSDoc with exactly these headings: **Business purpose:**, **Business rules:**, **Execution flow:**, **Failure cases:**, **Side effects:**. `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs` must pass; never regenerate the baseline.
- Links in the email come only from `oauth.allowedRedirectOrigins[0]` (fallback `http://localhost:3000`), never a Host header.
- HITL email behaviour and its tests must not change.
- No Prisma migration: reuse aggregate type `OUTBOX_AGGREGATE_TYPES.legalSource` (`LEGAL_SOURCE`).
- Run shell commands plainly; `rtk` is not installed on this machine.
- Test commands run from `apps/api`: unit `pnpm exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts <path>`; Postgres specs run only against the disposable local DB (see the gate in `legal-discovery-ingestion.service.postgres.spec.ts`), otherwise they skip.

## Review Focus

- Admin who disabled email (`NotificationPreference.emailEnabled = false`) gets nothing and the outbox row still completes (no retry loop). Pinned in Task 3.
- Every candidate in the run was already approved or dismissed before the email is sent: no email, row completes. Pinned in Task 3.
- Two admins, SMTP fails for one: only that row retries, the other admin is not mailed twice. Pinned in Tasks 3 and 4.
- A candidate of 200 laws in one run: email shows the first 10 and an "and N more" line, subject still states the true count. Pinned in Task 2.
- Law title containing HTML or `{{x}}` is escaped in the HTML body. Pinned in Task 2.
- A FILTERED_OUT candidate later promoted to `PENDING_REVIEW` by a second sighting counts as newly reviewable and is emailed (my call, extends the spec's "newly created" wording; the admin has never seen it). Pinned in Task 5.

---

### Task 1: Contracts for the email outbox event

**Files:**
- Modify: `packages/contracts/src/legal-discovery/constants.ts`
- Modify: `packages/contracts/src/legal-discovery/schemas.ts`
- Test: `packages/contracts/test/legal-discovery-email-outbox.spec.ts`

**Interfaces:**
- Produces (from `@lcsp/contracts/legal-discovery`):
  - `LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES = { newCandidatesEmail: "event.legal-discovery.new-candidates-email.v1" } as const`
  - `legalDiscoveryEmailOutboxPayloadSchema` = `z.object({ recipientUserId: z.string().min(1), source: <source enum>, candidateIds: z.array(z.string().min(1)).min(1), correlationId: z.string().min(1) })`
  - `type LegalDiscoveryEmailOutboxPayload = z.infer<typeof legalDiscoveryEmailOutboxPayloadSchema>`

- [ ] **Step 1: Write the failing test** in the new spec: the event name passes `isCanonicalOutboxEventName` (from `@lcsp/contracts/outbox`); the schema accepts `{recipientUserId:"u1", source:"CONG_BAO", candidateIds:["c1"], correlationId:"x"}`; it rejects an empty `candidateIds`, an unknown source and a missing `recipientUserId`.
- [ ] **Step 2: Run it** (`pnpm --filter @lcsp/contracts exec jest` equivalent used by the package; copy the invocation from a sibling spec such as `assessment-budget.spec.ts`). Expected: FAIL, symbols undefined.
- [ ] **Step 3: Add the constant and schema** next to the existing sources schema in `schemas.ts`; reuse the existing `sourceSchema`.
- [ ] **Step 4: Run the spec and `pnpm --dir ../.. run build:runtime-packages`** so `apps/api` sees the new exports. Expected: PASS and a clean build.
- [ ] **Step 5: Commit** `feat(contracts): LCSP-446 add legal discovery email outbox event`.

---

### Task 2: Email template (subject, text, HTML)

**Files:**
- Create: `apps/api/src/modules/legal-discovery/infrastructure/delivery/legal-discovery-email.template.ts`
- Create: `apps/api/src/platform/mail/templates/legal-discovery-email.html` (copy the structure and logo `cid` usage of `human-request-email.html`; placeholders `{{subject}} {{logoCid}} {{heading}} {{intro}} {{countSummary}} {{lawsHtml}} {{ctaLabel}} {{reviewLink}} {{footer}}`)
- Test: `apps/api/src/modules/legal-discovery/infrastructure/delivery/legal-discovery-email.template.spec.ts`

**Interfaces:**
- Consumes: `renderMailTemplate`, `loadMailAssetBuffer` (`platform/mail/mail-template.renderer.ts`), `LCSP_EMAIL_LOGO_CID` and `renderHumanRequestEmailAttachments` from the HITL template (reuse the attachment function; do not duplicate the logo loading), `resolveResponseLanguage` and `RESPONSE_LANGUAGES` from `@lcsp/contracts/shared`.
- Produces:
  - `type LegalDiscoveryEmailLaw = { documentNumber: string | null; title: string; documentType: string | null; source: LegalDiscoverySource; effectiveDate: string | null }`
  - `type LegalDiscoveryEmailInput = { locale: string; totalCount: number; laws: readonly LegalDiscoveryEmailLaw[]; reviewLink: string }` (`laws` is already capped by the caller at `LEGAL_DISCOVERY_EMAIL_MAX_LAWS = 10`, exported from this file)
  - `buildLegalDiscoveryEmailSubject(locale: string, totalCount: number): string`
  - `renderLegalDiscoveryEmailText(input): string`
  - `renderLegalDiscoveryEmailHtml(input): string`
- Copy is inline en/vi in this file, following the HITL template precedent in `apps/api` (API emails do not use `@lcsp/i18n`; that rule covers `apps/web`).

- [ ] **Step 1: Write failing tests**: vi subject for 1 law and for 12 laws (`[LCSP] Có 12 văn bản pháp luật mới cần xem xét`), en subject (`[LCSP] 12 new legal documents to review`); unknown locale falls back to vi; text and HTML contain `reviewLink`; when `totalCount > laws.length` both include an "and N more" line with `totalCount - laws.length` (en `and 190 more`, vi `và 190 văn bản khác`); a title `<script>x</script> {{subject}}` appears escaped in the HTML and no raw `<script>` survives.
- [ ] **Step 2: Run** the spec. Expected: FAIL, module missing.
- [ ] **Step 3: Implement** the three functions and the HTML file; build `lawsHtml` by escaping each field before joining (`renderMailTemplate` escapes values, so pass the law rows as a pre-escaped fragment only if the renderer would double-escape; otherwise render rows as plain text lines in one placeholder). Choose the simpler of the two that keeps the escaping test green. Each function gets the five-heading JSDoc.
- [ ] **Step 4: Run** the spec. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-446 add legal discovery email template`.

---

### Task 3: Delivery service

**Files:**
- Create: `apps/api/src/platform/mail/notification-email-address.ts` (move `resolveOwnerNotificationEmail` and `maskEmail` out of `human-request-email-delivery.service.ts`, exported as `resolveNotificationEmail(user)` and `maskEmail(email)`; the HITL service imports them; behaviour byte-for-byte unchanged)
- Modify: `apps/api/src/modules/notifications/infrastructure/delivery/human-request-email-delivery.service.ts`
- Create: `apps/api/src/modules/legal-discovery/infrastructure/delivery/legal-discovery-email-delivery.service.ts`
- Test: `apps/api/src/modules/legal-discovery/infrastructure/delivery/legal-discovery-email-delivery.service.spec.ts`

**Interfaces:**
- Consumes: Task 1 schema and constant; Task 2 template functions; `MailService.isConfigured()/send()`; `OutboxMessageEntity`; the mock style of `human-request-email-delivery.service.spec.ts`.
- Produces: `@Injectable() class LegalDiscoveryEmailDeliveryService implements LegalDiscoveryEmailDeliverer` with `deliverLegalDiscoveryEmail(message: OutboxMessageEntity, tx: Prisma.TransactionClient): Promise<void>`; constructor `(configService: ConfigService<AppConfig>, mailService: MailService)` (reads through the `tx` it is given, like HITL, so it needs no `PrismaService`). `LegalDiscoveryEmailDeliverer` is defined in Task 4.

- [ ] **Step 1: Write failing tests** (mocked `tx`, `MailService`, `ConfigService`): (a) happy path sends one mail to the resolved address with vi subject, link `${origin}/admin/legal-discovery`, attachments present; (b) locale comes from `NotificationPreference.locale`, default `vi`; (c) `emailEnabled=false` sends nothing and resolves; (d) SMTP not configured sends nothing, logs, resolves; (e) recipient is no longer an ACTIVE admin, or has no deliverable address: nothing sent, resolves; (f) zero candidates still `PENDING_REVIEW` (the `tx.legalDiscoveryCandidate.findMany` mock returns `[]`): nothing sent, resolves; (g) 12 candidates: `laws` has 10, `totalCount` is 12; (h) `MailService.send` rejection propagates; (i) malformed payload throws; (j) candidates are read with `where: { id: { in: candidateIds }, status: PENDING_REVIEW }`, ordered by `issuedDate desc`.
- [ ] **Step 2: Run** the spec. Expected: FAIL.
- [ ] **Step 3: Extract the two helpers** and re-point the HITL service; run `human-request-email-delivery.service.spec.ts` unchanged. Expected: PASS.
- [ ] **Step 4: Implement the service**. Recipient: `tx.user.findFirst` selecting the same contact fields HITL selects plus `role` and `accessStatus`, filtered to ACTIVE ADMIN (map contract constants to Prisma through `prisma-enum-mappers.ts`; add `toPrismaUserAccessStatus` there if no helper exists for `USER_ACCESS_STATUSES`). Log lines mask the address with `maskEmail`. Full five-heading JSDoc on `deliverLegalDiscoveryEmail`.
- [ ] **Step 5: Run** both specs. Expected: PASS.
- [ ] **Step 6: Commit** `feat(api): LCSP-446 deliver legal discovery email to admins`.

---

### Task 4: Outbox plumbing

**Files:**
- Create: `apps/api/src/platform/outbox/legal-discovery-email-deliverer.port.ts` (token `LEGAL_DISCOVERY_EMAIL_DELIVERER = Symbol("LEGAL_DISCOVERY_EMAIL_DELIVERER")` and `interface LegalDiscoveryEmailDeliverer { deliverLegalDiscoveryEmail(message: OutboxMessageEntity, tx: Prisma.TransactionClient): Promise<void> }`). Separate port instead of extending `NotificationOutboxDeliverer`, so HITL mocks and tests stay untouched (a deviation from the spec's wording, same effect).
- Modify: `apps/api/src/platform/outbox/outbox.repository.ts` (`withPendingBatch` SQL, next to the `humanInputEmail` exclusion near line 222: add `AND "eventType" <> ${LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES.newCandidatesEmail}`)
- Modify: `apps/api/src/platform/outbox/outbox-publisher.service.ts`
- Modify: `apps/api/src/platform/outbox/outbox.module.ts` (provide `LegalDiscoveryEmailDeliveryService` and bind the token with `useExisting`, as done for HITL)
- Test: `apps/api/src/platform/outbox/outbox.repository.spec.ts`, `apps/api/src/platform/outbox/outbox-publisher.service.spec.ts`

**Interfaces:**
- Consumes: Task 3 service; existing `claimPendingBatchByEventType(eventType, batchSize, leaseMs)`, `getReadClient()`, `inTransaction`, `markPublished(tx, id, now, false, true)`, `recordDeliveryFailure`.
- Produces: `OutboxPublisherService` gets an optional constructor parameter `@Optional() @Inject(LEGAL_DISCOVERY_EMAIL_DELIVERER) legalDiscoveryDeliverer?: LegalDiscoveryEmailDeliverer` appended after `notificationDeliverer`, and a private `deliverLegalDiscoveryEmailBatch(deliverer, batchSize, maxAttempts, failures): Promise<void>` called in `poll()` right after the HITL batch.

- [ ] **Step 1: Write failing tests**: repository: the `withPendingBatch` query text excludes the new event type (mirror the existing HITL exclusion assertion near `outbox.repository.spec.ts:414-434`). Publisher: (a) a claimed new-candidates row is delivered through the deliverer with `getReadClient()` and finalized with `markPublished(..., false, true)`; (b) a deliverer rejection records a failure through the existing retry/DLQ path for that row only and the next row is still delivered; (c) no `legalDiscoveryDeliverer` provided: the new batch is skipped and `poll()` behaves as before; (d) HITL rows still route to `deliverHumanInputEmail` exactly as in the existing tests (leave those tests untouched and green).
- [ ] **Step 2: Run** both specs. Expected: new tests FAIL.
- [ ] **Step 3: Implement** the SQL exclusion, the port file, the batch method (claim with `outbox.notificationClaimLeaseMs`, deliver each message individually with no coalescing, finalize and failure handling copied in shape from the lease branch of `deliverHumanInputEmailBatch`, no mock-compat fallback needed), the `poll()` call, and the module wiring. Five-heading JSDoc on the new method.
- [ ] **Step 4: Run** both full specs plus `human-request-email-delivery.service.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): LCSP-446 route legal discovery email through the outbox publisher`.

---

### Task 5: Enqueue from `recordPage`, docs and gates

**Files:**
- Modify: `apps/api/src/modules/legal-discovery/application/services/legal-discovery-ingestion.service.ts`
- Modify: constructor call sites: `legal-discovery-ingestion.service.postgres.spec.ts` (two places) and `legal-discovery-backfill.service.postgres.spec.ts` (one place); the Nest module needs no change (`LegalDiscoveryModule` already imports `OutboxModule`, which exports `OutboxRepository`)
- Modify: `docs/superpowers/specs/2026-12-09-legal-discovery-design.md` (replace the "email/push notification of new candidates" deferral with a pointer to the 2026-12-11 spec)
- Test: `apps/api/src/modules/legal-discovery/application/services/legal-discovery-ingestion.service.postgres.spec.ts`

**Interfaces:**
- Consumes: Task 1 constant and schema; `OutboxRepository.enqueue(input, tx)`; `buildOutboxMessageInput` from `@lcsp/contracts/outbox`; pattern at `prisma-notifications.repository.ts:197-225`.
- Produces: `LegalDiscoveryIngestionService` constructor becomes `(prisma, audit, backfill, outbox: OutboxRepository)`. `recordCandidate` and `mergeIntoExisting` return `{ outcome: "created" | "merged" | "skipped"; reviewableCandidateId?: string }`, setting `reviewableCandidateId` only when a row was created as `PENDING_REVIEW` or promoted from `FILTERED_OUT` to `PENDING_REVIEW`. `recordPage`'s return value is unchanged.

- [ ] **Step 1: Write failing tests** (postgres spec, gated like the existing ones; read outbox rows with `prisma.outboxMessage.findMany({ where: { eventType } })`, create ADMIN users in setup and delete them and their outbox rows in `afterEach`): (a) a DISCOVER page with 2 passing and 1 below-threshold candidate and 2 ACTIVE admins plus 1 SUSPENDED admin and 1 customer enqueues exactly 2 rows, one per ACTIVE admin, each payload listing only the 2 `PENDING_REVIEW` candidate ids; (b) posting the identical page again enqueues nothing new; (c) a page with only FILTERED_OUT candidates, only merges, or only already-in-library items enqueues nothing; (d) a BACKFILL page with new candidates enqueues nothing; (e) a second sighting that promotes a FILTERED_OUT candidate enqueues rows containing that candidate id; (f) if the audit write fails the whole page rolls back and no outbox row exists (reuse the existing failing-audit test pattern near line 351); (g) zero ACTIVE admins: candidates are stored and nothing is enqueued, no error.
- [ ] **Step 2: Run** the postgres spec against the local disposable DB (`pnpm run test:db -- legal-discovery-ingestion`). Expected: new tests FAIL; if the DB is unavailable the spec skips, so start it with the repo's test-postgres script before relying on results.
- [ ] **Step 3: Implement** the return-type change and, inside the page transaction after the candidates loop and only when `!isBackfill` and at least one `reviewableCandidateId` was collected: query ACTIVE admins (`tx.user.findMany({ select: { id: true } })`, enum values through `prisma-enum-mappers.ts`) and enqueue one outbox row per admin with `buildOutboxMessageInput({ aggregateType: legalSource, aggregateId: input.source, eventType: newCandidatesEmail, correlationId: input.correlationId, causationId: input.correlationId, actor: { id: LEGAL_DISCOVERY_SYSTEM_ACTOR, type: AUDIT_ACTOR_TYPES.service }, result: "NEW_CANDIDATES", redactionStatus: redacted, idempotencyKey: \`legal-discovery-email:${input.correlationId}:${adminId}\`, payload })` where `payload` satisfies `legalDiscoveryEmailOutboxPayloadSchema`. Update the JSDoc of `recordPage` (Business rules: email enqueued only for non-backfill pages with newly reviewable candidates; Side effects: plus one outbox row per active admin) and of `recordCandidate`/`mergeIntoExisting` for the changed returns.
- [ ] **Step 4: Update the three constructor call sites** (pass `{ enqueue: () => Promise.resolve("unused") } as never` where the test does not exercise outbox) and the design-doc pointer.
- [ ] **Step 5: Run gates** from the repo root: the ingestion and backfill postgres specs, `pnpm --filter api exec tsc --noEmit` (use the package's actual typecheck script), `pnpm --filter api run lint`, `pnpm run check:business-logic-docs`, `pnpm run test:business-logic-docs`, and the AGENTS.md literal-union/enum search (`rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` over the changed files). Expected: all pass, no new hits.
- [ ] **Step 6: Run** `graphify update .` and commit `feat(api): LCSP-446 email admins when discovery finds new laws`.
