import type { AssessmentSourceExcerptQuery } from "@lcsp/contracts/assessment-domain";

export class ReadEvidenceSourceQuery {
  constructor(
    public readonly assessmentId: string,
    public readonly evidenceId: string,
    public readonly selection: AssessmentSourceExcerptQuery,
    public readonly userId: string,
    public readonly correlationId: string,
  ) {}
}
