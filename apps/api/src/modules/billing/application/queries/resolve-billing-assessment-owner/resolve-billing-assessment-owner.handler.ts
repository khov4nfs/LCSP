import { Inject } from "@nestjs/common";
import { QueryHandler } from "@nestjs/cqrs";
import type { IQueryHandler } from "@nestjs/cqrs";
import {
  BILLING_USAGE_KERNEL,
  type BillingUsagePort,
} from "../../shared/billing-usage.kernel.js";
import { ResolveBillingAssessmentOwnerQuery } from "./resolve-billing-assessment-owner.query.js";

@QueryHandler(ResolveBillingAssessmentOwnerQuery)
export class ResolveBillingAssessmentOwnerHandler implements IQueryHandler<ResolveBillingAssessmentOwnerQuery> {
  constructor(
    @Inject(BILLING_USAGE_KERNEL)
    private readonly billing: BillingUsagePort,
  ) {}

  /**
   * Business purpose: Resolve the owner to whom an Assessment or Preparation usage receipt
   *   belongs.
   *
   * Business rules:
   * - Use Assessment ownership when an Assessment ID is supplied; otherwise use the validated
   *   Preparation run identity.
   * - System-requested Preparation can resolve to no customer owner; this lookup does not
   *   authorize a debit.
   * - A physical attempt callback must match the immutable server-issued admission before
   *   its owner is resolved; a late callback remains valid against the original admission.
   *
   * Execution flow:
   * 1. Validate admission identity when the callback reports an attempt status.
   * 2. Choose the applicable ownership lookup and return the billing kernel’s result.
   *
   * Failure cases:
   * - Missing workflows/requesters, mismatched admission identity and repository failures
   *   propagate from the kernel; the request boundary must supply a valid workflow identity.
   *
   * Side effects:
   * - Delegated read-only admission and ownership lookups; no usage or wallet records are written.
   */
  async execute(query: ResolveBillingAssessmentOwnerQuery) {
    // Why: An authenticated worker can still send an invocation belonging to another run.
    // How: Check the server-issued admission before resolving the owner and recording telemetry.
    // Invariant: A late callback remains tied to its original admission, not a newer lease.
    if (query.attempt)
      await this.billing.authorizeAttemptTelemetry(query.attempt);
    return query.assessmentId
      ? this.billing.resolveAssessmentOwner(query.assessmentId)
      : this.billing.resolvePreparationOwner(query.preparationRunId!);
  }
}
