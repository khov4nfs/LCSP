import type { RbacRequestContext } from "../../../../../platform/rbac/interfaces/rbac-request.interface.js";

/** Query for streaming the original pinned legal document binary authorized by assessment ownership. */
export class GetAssessmentPinnedLegalSourceOriginalQuery {
  constructor(
    public readonly assessmentId: string,
    public readonly documentRowId: string,
    public readonly actor: RbacRequestContext,
    public readonly correlationId: string,
  ) {}
}
