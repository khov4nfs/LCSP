/** Outbox event types published by continuous compliance monitoring. */
export const COMPLIANCE_MONITORING_OUTBOX_EVENT_TYPES = {
  changeEmail: "event.compliance-monitoring.change-email.v1",
} as const;
export type ComplianceMonitoringOutboxEventType =
  (typeof COMPLIANCE_MONITORING_OUTBOX_EVENT_TYPES)[keyof typeof COMPLIANCE_MONITORING_OUTBOX_EVENT_TYPES];
