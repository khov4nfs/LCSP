import { Query } from "@nestjs/cqrs";
import type { RuleSetDiff } from "@lcsp/contracts/compliance-rule-set";

export class GetComplianceRuleSetDiffQuery extends Query<RuleSetDiff> {
  constructor(
    readonly ruleSetVersionId: string,
    readonly againstRuleSetVersionId: string | null,
    readonly correlationId: string,
  ) {
    super();
  }
}
