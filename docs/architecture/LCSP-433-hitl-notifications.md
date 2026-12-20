# LCSP-433 — Unified HITL Multi-Channel Notification System

## 1. Purpose & Design Overview

The Human-in-the-Loop (HITL) notification system notifies the canonical **Customer owner** of an `Assessment` whenever new `AssessmentHumanRequest` items are opened (`HUMAN_RESOLUTION_CHANGED` with `toStatus = OPEN`). A single persistent notification lifecycle in PostgreSQL + Prisma drives four coordinated delivery surfaces:

1. **Transactional Email (`MailService` + `OutboxPublisherService`)** — Localized (`en` / `vi`) email containing safe LCSP branding, Assessment name, outstanding question count, and trusted deep link `/assessments/{assessmentId}?requestId={requestId}`.
2. **In-App Top-Right Toast (`Sonner`)** — Displayed only when the LCSP tab is visible (`document.visibilityState === "visible"`) and focused (`document.hasFocus() === true`), deduplicated across open tabs via `BroadcastChannel` + `localStorage` claims.
3. **Browser Tab Indicator** — Updates `document.title` (`({count}) LCSP`) and renders an SVG badged LCSP favicon (and `navigator.setAppBadge` when supported), persisted via authoritative unread counts across reloads/navigation and restored when `unreadCount === 0`.
4. **Native Desktop Notification (Service Worker `/sw.js`)** — Shown via `ServiceWorkerRegistration.showNotification` when `visibilityState === "visible"` and `hasFocus === false`, `desktopEnabled === true`, and `Notification.permission === "granted"`. Clicking focuses/navigates an existing LCSP tab or opens the canonical deep link.

## 2. Canonical Domain & Persistence

Prisma schema (`apps/api/prisma/schema.prisma`, migration `apps/api/prisma/migrations/20261204120000_add_hitl_notifications/migration.sql`):

- `Notification`:
  - Owner-scoped (`recipientUserId` -> `User`), references `assessmentId` and primary `humanRequestId`.
  - Grouped **per creation batch** via `(recipientUserId, type, dedupeKey)` unique index (`dedupeKey = "hitl-batch:{batchKey}"`) to avoid duplicate emails/toasts during multi-question batches while preserving full open/resolution history.
  - Independent `readAt` timestamp and `resolutionState` (`OPEN`, `RESOLVED`, `SUPERSEDED`, `CANCELLED`) + `resolvedAt`.
  - Stores safe customer metadata only (`assessmentName`, `questionCountInBatch`, `deepLinkPath`) — never raw customer answers, repository paths, credentials, or internal reasoning.
- `NotificationPreference`:
  - Per-user persisted settings (`inAppEnabled = true`, `emailEnabled = true`, `desktopEnabled = false`).
- `OutboxAggregateType.NOTIFICATION` + `NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail` (`event.notification.human-input-email.v1`).

## 3. Lifecycle & Resolution Rules

- **Open Trigger**: `OpenHumanRequestsBatchHandler` and `OpenHumanRequestHandler` invoke `NotificationLifecycleService.recordHumanInputBatchOpenedInTx(...)` inside the same database transaction as `AssessmentHumanRequest` creation and `AssessmentEventAppenderService`. This atomically upserts the `Notification` and enqueues the `OutboxMessage` (no synchronous SMTP inside the transaction).
- **Resolution Transitions**:
  - `AnswerHumanRequestHandler` marks the notification `RESOLVED` **only** when `resolvedHumanRequestId` is produced (an accepted fact resolves the `AssessmentHumanRequest`). Answers marked `doesNotKnow`, unresolved answers, or pending proposals keep `resolutionState = OPEN`.
  - `DeleteAssessmentHandler` transitions any `OPEN` notifications on the assessment to `CANCELLED`.
  - Manual read state (`readAt` via Notification Center / "Mark all as read") keeps `resolutionState = OPEN`, while terminal transitions (`RESOLVED`, `SUPERSEDED`, `CANCELLED`) automatically populate `readAt` when still unread and preserve prior manual `readAt` timestamps.

## 4. Asynchronous Email Delivery & Retry Architecture

- `OutboxRepository.withPendingBatch` excludes `NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail` so RabbitMQ broker outages never starve customer email alerts.
- `OutboxPublisherService.poll()` invokes `OutboxRepository.withPendingBatchByEventType(NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail, ...)` and delegates to `NOTIFICATION_OUTBOX_DELIVERER` (`HumanRequestEmailDeliveryService`).
- Delivery skips cleanly if the recipient disabled `emailEnabled`, if no open requests remain in the batch (`resolutionState !== OPEN`), or if `SMTP_HOST` is unconfigured.
- Transient SMTP failures record exponential retry/DLQ via `OutboxPublisherService.recordDeliveryFailure` without rolling back `AssessmentHumanRequest` creation.

## 5. Authorization & Security Boundaries

- `NotificationsController` (`GET /notifications`, `GET /notifications/unread-count`, `PATCH /notifications/:id/read`, `POST /notifications/read-all`, `GET /notifications/preferences`, `PATCH /notifications/preferences`) requires `@RequireRoles(AUTH_USER_ROLES.customer)` and queries Prisma strictly with `recipientUserId = request.rbacContext.userId`.
- Trusted email link origins are resolved exclusively from `configService.get<string[]>("auth.allowedRedirectOrigins")` (`OAUTH_ALLOWED_REDIRECT_ORIGINS`) — never from untrusted `Host` headers.

## 6. Operational Environment & Deployment Requirements

- **Backend SMTP Environment Variables**:
  - `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
- **Trusted Origin Variable**:
  - `OAUTH_ALLOWED_REDIRECT_ORIGINS` (first valid `http:`/`https:` origin is used for email CTA deep links).
- **Database Migration**:
  - Apply `20261204120000_add_hitl_notifications` with `pnpm --filter @lcsp/api exec prisma migrate deploy`.
- **Service Worker (`/sw.js`)**:
  - Requires HTTPS in production (or `http://localhost` / `http://127.0.0.1` in local development). `apps/web/next.config.ts` serves `/sw.js` with `Cache-Control: no-cache, no-store, must-revalidate` and `Content-Type: application/javascript; charset=utf-8`.
