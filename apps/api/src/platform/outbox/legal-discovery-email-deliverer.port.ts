import type { Prisma } from "@prisma/client";
import type { OutboxMessageEntity } from "./outbox-message.entity.js";

/**
 * Why: Let OutboxPublisherService deliver legal-discovery admin emails without a module cycle on LegalDiscoveryModule.
 * How: A platform port token implemented by the legal-discovery delivery service and optionally injected into the publisher.
 * Invariant: SMTP errors propagate so the publisher records bounded retry/DLQ; skips return normally so the row completes.
 */
export const LEGAL_DISCOVERY_EMAIL_DELIVERER = Symbol(
  "LEGAL_DISCOVERY_EMAIL_DELIVERER",
);

export interface LegalDiscoveryEmailDeliverer {
  deliverLegalDiscoveryEmail(
    message: OutboxMessageEntity,
    tx: Prisma.TransactionClient,
  ): Promise<void>;
}
