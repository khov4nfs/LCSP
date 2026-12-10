import type { RbacRequestContext } from "../../../../../platform/rbac/interfaces/rbac-request.interface.js";

/** Query for reading pinned legal document chunks (with optional locator page jump) authorized by assessment ownership. */
export class GetAssessmentPinnedLegalSourceChunksQuery {
  constructor(
    public readonly assessmentId: string,
    public readonly documentRowId: string,
    public readonly actor: RbacRequestContext,
    public readonly page: number,
    public readonly pageSize: number,
    public readonly locator: string | undefined,
    public readonly correlationId: string,
    public readonly search?: string,
  ) {}
}
