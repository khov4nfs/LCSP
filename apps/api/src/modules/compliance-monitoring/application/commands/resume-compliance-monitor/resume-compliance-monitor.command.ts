/** Intent: let one of the caller's paused monitors observe changes again. */
export class ResumeComplianceMonitorCommand {
  constructor(
    /** Authenticated owner; never taken from the request. */
    public readonly ownerId: string,
    public readonly monitorId: string,
    public readonly correlationId: string,
    public readonly now: Date = new Date(),
  ) {}
}
