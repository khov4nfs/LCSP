import type { ComplianceMonitorListQuery } from "@lcsp/contracts/compliance-monitoring";

/** Intent: list the caller's monitors, optionally for one baseline assessment. */
export class ListComplianceMonitorsQuery {
  constructor(
    /** Authenticated owner; never taken from the request. */
    public readonly ownerId: string,
    public readonly filter: ComplianceMonitorListQuery,
  ) {}
}
