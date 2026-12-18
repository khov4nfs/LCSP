import type { Prisma } from "@prisma/client";
import type { OutboxMessageEntity } from "./outbox-message.entity.js";

/**
 * Why: Let OutboxPublisherService deliver continuous-monitoring owner e-mails without a module cycle on ComplianceMonitoringModule.
 * How: A platform port token implemented by the compliance-monitoring delivery service and optionally injected into the publisher.
 * Invariant: SMTP errors propagate so the publisher records bounded retry/DLQ; skips return normally so the row completes.
 */
export const COMPLIANCE_CHANGE_EMAIL_DELIVERER = Symbol(
  "COMPLIANCE_CHANGE_EMAIL_DELIVERER",
);

export interface ComplianceChangeEmailDeliverer {
  deliverComplianceChangeEmail(
    message: OutboxMessageEntity,
    tx: Prisma.TransactionClient,
  ): Promise<void>;
}
