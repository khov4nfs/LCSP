import {
  AUDIT_REDACTION_STATUSES,
  type AuditActorRef,
  type AuditRedactionStatus,
  sanitizeEventPayload,
} from "../audit/audit-event.types.ts";

export const OUTBOX_STATUSES = {
  pending: "PENDING",
  /** Only the enrolled PostgreSQL writer role may publish this Assessment's events. */
  ownedPending: "OWNED_PENDING",
  published: "PUBLISHED",
  failed: "FAILED",
  dlq: "DLQ",
  /** Terminal and non-replayable: a retired V1 command archived and cancelled at cutover. */
  cancelled: "CANCELLED",
} as const;

export const OUTBOX_AUDIT_EVENT_TYPES = {
  retryScheduled: "OUTBOX_RETRY_SCHEDULED",
  dlqEntered: "OUTBOX_DLQ_ENTERED",
  dlqReplayDenied: "OUTBOX_DLQ_REPLAY_DENIED",
  dlqReplayed: "OUTBOX_DLQ_REPLAYED",
  dlqDiscarded: "OUTBOX_DLQ_DISCARDED",
  dlqDiscardDenied: "OUTBOX_DLQ_DISCARD_DENIED",
} as const;

export const OUTBOX_ERROR_CODES = {
  dlqMessageNotFound: "OUTBOX_DLQ_MESSAGE_NOT_FOUND",
  dlqReplayUnsafeTarget: "OUTBOX_DLQ_REPLAY_UNSAFE_TARGET",
  dlqDiscardUnsafeTarget: "OUTBOX_DLQ_DISCARD_UNSAFE_TARGET",
} as const;

export const OUTBOX_MESSAGE_SCHEMA_VERSION = "outbox.message.v1";

export const OUTBOX_EVENT_EXCHANGES = {
  commands: "lcsp.commands.v1",
  events: "lcsp.events.v1",
} as const;

export const OUTBOX_AGGREGATE_TYPES = {
  billingPayment: "BILLING_PAYMENT",
  billingWallet: "BILLING_WALLET",
  // Why: Enables transactional outbox emission for WP8 Phase B2 customer model tariff lifecycle events.
  // How: Canonical SCREAMING_SNAKE_CASE value aligned 1:1 with Prisma OutboxAggregateType.CUSTOMER_MODEL_TARIFF.
  // Invariants: Mapped exhaustively in apps/api prisma-enum-mappers.ts.
  customerModelTariff: "CUSTOMER_MODEL_TARIFF",
  assessment: "ASSESSMENT",
  authUser: "AUTH_USER",
  legalSourceVersion: "LEGAL_SOURCE_VERSION",
  legalSource: "LEGAL_SOURCE",
  complianceRuleSetVersion: "COMPLIANCE_RULE_SET_VERSION",
  repositoryScanJob: "REPOSITORY_SCAN_JOB",
  repositorySnapshot: "REPOSITORY_SNAPSHOT",
  // Why: Enables durable transactional outbox emission for customer HITL notifications.
  // How: Canonical SCREAMING_SNAKE_CASE value aligned 1:1 with Prisma OutboxAggregateType.NOTIFICATION.
  // Invariants: Mapped exhaustively in apps/api prisma-enum-mappers.ts.
  notification: "NOTIFICATION",
  // Why: Lets continuous compliance monitoring enqueue owner e-mails transactionally with the state change.
  // How: Canonical SCREAMING_SNAKE_CASE value aligned 1:1 with Prisma OutboxAggregateType.COMPLIANCE_MONITOR.
  // Invariants: Mapped exhaustively in apps/api prisma-enum-mappers.ts.
  complianceMonitor: "COMPLIANCE_MONITOR",
} as const;

export type OutboxStatus =
  (typeof OUTBOX_STATUSES)[keyof typeof OUTBOX_STATUSES];

export type OutboxAggregateType =
  (typeof OUTBOX_AGGREGATE_TYPES)[keyof typeof OUTBOX_AGGREGATE_TYPES];

export interface OutboxMessageInput {
  aggregateType: OutboxAggregateType;
  aggregateId: string;
  eventType: string;
  schemaVersion?: string;
  assessmentId?: string | null;
  correlationId?: string;
  causationId?: string;
  actor?: AuditActorRef;
  result?: string;
  redactionStatus?: AuditRedactionStatus;
  idempotencyKey?: string;
  payload: Record<string, unknown>;
}

export interface OutboxMessage extends OutboxMessageInput {
  id: string;
  status: OutboxStatus;
  attempts: number;
  lastAttemptAt: Date | null;
  publishedAt: Date | null;
  errorMessage: string | null;
  createdAt: Date;
}

export type MaterialOutboxMessageInput = Omit<
  OutboxMessageInput,
  "schemaVersion" | "payload" | "redactionStatus"
> & {
  correlationId: string;
  causationId: string;
  actor: AuditActorRef;
  result: string;
  redactionStatus: AuditRedactionStatus;
  idempotencyKey: string;
  payload?: Record<string, unknown>;
};

const CANONICAL_OUTBOX_EVENT_PATTERN =
  /^(command|event)\.[a-z0-9-]+(?:\.[a-z0-9-]+)+\.v1$/;

export function isCanonicalOutboxEventName(eventType: string): boolean {
  return CANONICAL_OUTBOX_EVENT_PATTERN.test(eventType);
}

export function buildOutboxMessageInput(
  input: MaterialOutboxMessageInput,
): OutboxMessageInput {
  if (!isCanonicalOutboxEventName(input.eventType)) {
    throw new Error(`Outbox event name is not canonical: ${input.eventType}`);
  }

  const safePayload = sanitizeEventPayload(input.payload) ?? {};
  const redactionStatus =
    input.redactionStatus ?? AUDIT_REDACTION_STATUSES.redacted;

  return {
    ...input,
    schemaVersion: OUTBOX_MESSAGE_SCHEMA_VERSION,
    redactionStatus,
    payload: {
      ...safePayload,
      schemaVersion: OUTBOX_MESSAGE_SCHEMA_VERSION,
      ...(input.assessmentId ? { assessmentId: input.assessmentId } : {}),
      correlationId: input.correlationId,
      causationId: input.causationId,
      actor: input.actor,
      result: input.result,
      redactionStatus,
      idempotencyKey: input.idempotencyKey,
    },
  };
}
