import type { AuthUserRole } from "@lcsp/contracts/auth";

export class GenerateAssessmentFinalReportCommand {
  constructor(
    public readonly assessmentId: string,
    public readonly actorUserId: string,
    public readonly subjectRole: AuthUserRole,
    public readonly correlationId: string,
  ) {}
}
