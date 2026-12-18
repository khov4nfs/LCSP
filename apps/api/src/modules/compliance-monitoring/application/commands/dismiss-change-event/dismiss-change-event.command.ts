/** Intent: the owner dismisses one change event, so it no longer asks for approval. */
export class DismissChangeEventCommand {
  constructor(
    /** Authenticated owner; never taken from the request. */
    public readonly ownerId: string,
    public readonly monitorId: string,
    public readonly eventId: string,
    public readonly correlationId: string,
  ) {}
}
