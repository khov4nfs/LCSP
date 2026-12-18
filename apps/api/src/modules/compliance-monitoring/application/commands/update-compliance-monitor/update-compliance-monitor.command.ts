import type { UpdateComplianceMonitorRequest } from "@lcsp/contracts/compliance-monitoring";

/** Intent: change the policy or scope of one of the caller's monitors. */
export class UpdateComplianceMonitorCommand {
  constructor(
    /** Authenticated owner; never taken from the request body. */
    public readonly ownerId: string,
    public readonly monitorId: string,
    public readonly input: UpdateComplianceMonitorRequest,
    public readonly correlationId: string,
  ) {}
}
