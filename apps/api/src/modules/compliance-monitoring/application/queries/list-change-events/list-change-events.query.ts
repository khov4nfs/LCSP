import type { ComplianceChangeEventListQuery } from "@lcsp/contracts/compliance-monitoring";

/** Intent: list the change events of one of the caller's monitors. */
export class ListChangeEventsQuery {
  constructor(
    /** Authenticated owner; never taken from the request. */
    public readonly ownerId: string,
    public readonly monitorId: string,
    public readonly filter: ComplianceChangeEventListQuery,
    public readonly correlationId: string,
  ) {}
}
