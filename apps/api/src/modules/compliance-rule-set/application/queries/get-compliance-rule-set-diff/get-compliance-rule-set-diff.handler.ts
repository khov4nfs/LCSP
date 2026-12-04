import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { ComplianceRuleSetDiffLoader } from "../../../infrastructure/persistence/compliance-rule-set-diff.loader.js";
import { GetComplianceRuleSetDiffQuery } from "./get-compliance-rule-set-diff.query.js";

/** Reads one stored Rule Set's differences from the version it replaced (or an explicit one). */
@QueryHandler(GetComplianceRuleSetDiffQuery)
export class GetComplianceRuleSetDiffHandler implements IQueryHandler<GetComplianceRuleSetDiffQuery> {
  constructor(private readonly diffs: ComplianceRuleSetDiffLoader) {}

  /**
   * Business purpose: Let an Admin review what changed between a stored Rule Set and the version it replaced or an explicit comparison version.
   *
   * Business rules:
   * - Only ACTIVE or SUPERSEDED Rule Sets are comparable; the loader owns that eligibility decision.
   *
   * Execution flow:
   * 1. Delegate the comparison of the candidate and its resolved base to the diff loader.
   *
   * Failure cases:
   * - A missing or non-readable version rejects with COMPLIANCE_RULE_SET_NOT_FOUND (404) from the loader.
   *
   * Side effects:
   * - Read-only; nothing is persisted or published.
   */
  execute(query: GetComplianceRuleSetDiffQuery) {
    return this.diffs.load(
      query.ruleSetVersionId,
      query.againstRuleSetVersionId,
      query.correlationId,
    );
  }
}
