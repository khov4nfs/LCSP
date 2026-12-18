import type { CreateComplianceMonitorInput } from "@lcsp/contracts/compliance-monitoring";

/** Intent: subscribe one finished assessment of the caller to continuous compliance monitoring. */
export class CreateComplianceMonitorCommand {
  constructor(
    /** Authenticated owner; never taken from the request body. */
    public readonly ownerId: string,
    public readonly input: CreateComplianceMonitorInput,
    public readonly correlationId: string,
    public readonly now: Date = new Date(),
  ) {}
}
