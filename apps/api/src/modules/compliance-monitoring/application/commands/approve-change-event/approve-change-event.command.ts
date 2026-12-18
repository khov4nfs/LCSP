import type { ApproveChangeEventInput } from "@lcsp/contracts/compliance-monitoring";

/** Intent: the owner approves one change event, starting the reassessment it proposes. */
export class ApproveChangeEventCommand {
  constructor(
    /** Authenticated owner; never taken from the request. */
    public readonly ownerId: string,
    public readonly monitorId: string,
    public readonly eventId: string,
    public readonly body: ApproveChangeEventInput,
    public readonly correlationId: string,
  ) {}
}
