/**
 * Why: Define canonical Single Source of Truth (SSOT) notification constants shared across API, outbox, and web.
 * How: Use `as const` objects with SCREAMING_SNAKE_CASE values so Prisma mappers, API envelopes, and UI consumers stay aligned.
 * Invariant: Never introduce TypeScript `enum` or non-canonical casing for contract value sets.
 */

export const NOTIFICATION_TYPES = {
  humanInputRequired: "HUMAN_INPUT_REQUIRED",
} as const;

export type NotificationType =
  (typeof NOTIFICATION_TYPES)[keyof typeof NOTIFICATION_TYPES];

/**
 * Resolution lifecycle of a notification tied to an underlying HumanRequest.
 * Kept strictly independent from customer read state (`readAt`).
 */
export const NOTIFICATION_RESOLUTION_STATES = {
  open: "OPEN",
  resolved: "RESOLVED",
  superseded: "SUPERSEDED",
  cancelled: "CANCELLED",
} as const;

export type NotificationResolutionState =
  (typeof NOTIFICATION_RESOLUTION_STATES)[keyof typeof NOTIFICATION_RESOLUTION_STATES];

export const NOTIFICATION_CHANNELS = {
  email: "EMAIL",
  inApp: "IN_APP",
  desktop: "DESKTOP",
} as const;

export type NotificationChannel =
  (typeof NOTIFICATION_CHANNELS)[keyof typeof NOTIFICATION_CHANNELS];

/**
 * Canonical outbox event name for asynchronous, idempotent, retryable HITL email delivery.
 * Matches `CANONICAL_OUTBOX_EVENT_PATTERN` (`event.<domain>.<action>.v1`).
 */
export const NOTIFICATION_OUTBOX_EVENT_TYPES = {
  humanInputEmail: "event.notification.human-input-email.v1",
} as const;

export const NOTIFICATION_ERROR_CODES = {
  notFound: "NOTIFICATION_NOT_FOUND",
  validationFailed: "NOTIFICATION_VALIDATION_FAILED",
  invalidPreference: "NOTIFICATION_PREFERENCE_INVALID",
} as const;

export type NotificationErrorCode =
  (typeof NOTIFICATION_ERROR_CODES)[keyof typeof NOTIFICATION_ERROR_CODES];

export const NOTIFICATION_LIST_LIMITS = {
  defaultLimit: 20,
  maxLimit: 50,
} as const;
