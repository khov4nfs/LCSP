/** Intent: read one of the caller's monitors. */
export class GetComplianceMonitorQuery {
  constructor(
    /** Authenticated owner; never taken from the request. */
    public readonly ownerId: string,
    public readonly monitorId: string,
    public readonly correlationId: string,
  ) {}
}
