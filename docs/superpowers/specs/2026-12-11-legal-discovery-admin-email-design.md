# Legal Discovery: email to admins when new laws are found — Design

Date: 2026-12-11
Status: Draft for approval
Size: small change (short design)
Builds on: `2026-12-09-legal-discovery-design.md` (this lifts its deferred "email of new candidates" item)

## Intent and why

Discovery turns newly published laws into `PENDING_REVIEW` candidates, but an administrator only learns
about them by opening the admin page. The product owner wants admins told by email when a discovery run
finds new laws, so they review them promptly.

## Goals

1. After a discovery run records new reviewable candidates, every eligible admin gets one email for that run.
2. The email never gets lost with the candidates: it is queued in the same transaction as the candidates.
3. SMTP trouble never fails or slows the discovery worker's write.

## Non-goals and anti-goals

- Not per-law emails and not a scheduled digest (the product owner chose one email per run).
- No email for FILTERED_OUT candidates, candidates that only merge an extra source into an existing row,
  skipped (already in library or not proposable) items, or library "needs update" alerts. Alerts can reuse
  this mechanism later.
- No email from VBPL backfill pages: an admin starts the backfill deliberately and it posts many pages.
- Anti-goal: a mail storm, or any path where a mail failure rolls back or blocks candidate storage.
- No push or desktop notification, and no new in-app notification type.

## Constraints

- Repo rules apply: contract constants as `as const` in `packages/contracts` (`SCREAMING_SNAKE_CASE`
  values, no enums or literal unions), five-heading business-logic docs on every new or changed business
  function, customer-facing copy via `@lcsp/i18n` keys (en and vi), API envelope unchanged.
- Links are built only from the trusted configured origin (`oauth.allowedRedirectOrigins[0]`), never a Host
  header, as the HITL email does.
- The outbox publisher and `NotificationOutboxDeliverer` port are shared with HITL email. HITL behaviour
  and its tests must not change.

## Approaches

1. **Outbox row in the page transaction plus a dedicated deliverer (chosen).** Transactional, retried,
   DLQ-able, same shape as HITL email. Cost: extends the shared outbox publisher and deliverer port.
2. Call `MailService.send` directly after the transaction commits. Simpler, but an SMTP failure or crash
   after commit loses the email permanently (the cursor already moved) and the worker waits on SMTP.
   Rejected.

## Design (the product owner's decisions, then my calls)

Decided with the product owner:
- One email per discovery run, via outbox (approach 1).
- Only newly created `PENDING_REVIEW` candidates count; backfill posts send nothing; no SMTP configured means
  skip with a log, as HITL does.
- Recipients: every `ADMIN` user whose access status is ACTIVE, honouring `NotificationPreference.emailEnabled`
  and `locale`; address chosen by `primaryEmailAddressPolicy` like HITL.
- Content: count of new laws, up to about 10 of them (number, title, document type, source, effective date),
  a "and N more" line, and a link to `/admin/legal-discovery`.

Shape (my calls unless marked, for the builder to settle):
- `recordPage` (`legal-discovery-ingestion.service.ts`) already returns per-page counts. When the job kind is
  not backfill and `created > 0`, it enqueues one outbox row inside the same transaction. The row carries
  the source, the run's correlation id and the ids of the candidates created in this page, not a rendered
  email, so recipients and preferences are read at delivery time.
- `recordCandidate` is changed to report which candidate it created, but only for `PENDING_REVIEW` ones;
  FILTERED_OUT creations do not count toward the email.
- New contract constant `LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES` (event name follows
  `event.<domain>.<action>.v1`) and a zod payload schema in `packages/contracts`.
- New deliverer (in the legal-discovery module, implementing an added method on
  `NotificationOutboxDeliverer`); `OutboxPublisherService` routes the new event type to it, alongside the
  existing HITL routing. Delivery reads candidates still in `PENDING_REVIEW` at send time (so ones already
  decided are left out) and skips cleanly if none remain, no recipients exist, or SMTP is unconfigured.
- A recipient's send failure propagates so the publisher retries or sends to the DLQ. Retries must not
  re-send to recipients already mailed (builder to decide how, for example one outbox row per recipient
  created at delivery, or tracking sent recipients in the row).
- Template and subject live next to the HITL template pattern, copy via `@lcsp/i18n` keys in en and vi,
  with the table of laws and brand lockup rendered the way the existing email templates already do it.
- Tests: ingestion (enqueues only for non-backfill, `created > 0`, PENDING_REVIEW; rolls back with the
  page), deliverer (recipients, preference opt-out, locale, skip cases, retry without duplicates), and a
  publisher regression test proving HITL routing is unchanged.

## Left to the builder

Exact outbox payload fields, how duplicate sends are prevented on retry, the maximum list length, and the
exact copy and layout within the existing email template style.
