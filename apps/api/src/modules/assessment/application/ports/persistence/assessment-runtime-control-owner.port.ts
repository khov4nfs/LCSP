import type { RbacRequestContext } from "../../../../../platform/rbac/interfaces/rbac-request.interface.js";

// Why: Runtime-control queries must authorize ownership without coupling the application handler to Prisma.
// How: The infrastructure adapter implements this narrow owner-read boundary.
// Invariant: An unauthorized assessment never reaches the runtime-control read.
export const ASSESSMENT_RUNTIME_CONTROL_OWNER = Symbol(
  "ASSESSMENT_RUNTIME_CONTROL_OWNER",
);

export interface AssessmentRuntimeControlOwner {
  requireOwner(input: {
    assessmentId: string;
    actor: RbacRequestContext;
    correlationId: string;
  }): Promise<void>;
}
