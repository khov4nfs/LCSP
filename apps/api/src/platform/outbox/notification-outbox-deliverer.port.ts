import type { Prisma } from "@prisma/client";
import type { OutboxMessageEntity } from "./outbox-message.entity.js";

/**
 * Why: Allow OutboxPublisherService to dispatch local HITL email outbox rows without creating a circular module dependency on NotificationsModule.
 * How: Define a platform port token implemented by NotificationsDeliveryModule and optionally injected into OutboxPublisherService.
 * Invariant: Delivery executes inside the caller's locked outbox transaction semantics for status tracking while external SMTP errors propagate into bounded retry/DLQ handling.
 */
export const NOTIFICATION_OUTBOX_DELIVERER = Symbol(
  "NOTIFICATION_OUTBOX_DELIVERER",
);

export interface NotificationOutboxDeliverer {
  deliverHumanInputEmail(
    message: OutboxMessageEntity,
    tx: Prisma.TransactionClient,
  ): Promise<void>;
}
