import { Query } from "@nestjs/cqrs";
import type { AttemptTelemetryAuthority } from "../../shared/billing-usage.kernel.js";

export class ResolveBillingAssessmentOwnerQuery extends Query<string | null> {
  constructor(
    public readonly assessmentId?: string,
    public readonly preparationRunId?: string,
    public readonly attempt?: AttemptTelemetryAuthority,
  ) {
    super();
  }
}
