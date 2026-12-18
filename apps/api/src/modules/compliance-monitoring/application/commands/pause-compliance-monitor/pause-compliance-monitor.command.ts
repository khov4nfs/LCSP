/** Intent: stop one of the caller's monitors from observing changes until the caller resumes it. */
export class PauseComplianceMonitorCommand {
  constructor(
    /** Authenticated owner; never taken from the request. */
    public readonly ownerId: string,
    public readonly monitorId: string,
    public readonly correlationId: string,
  ) {}
}
