import type { RuleComparison } from "@lcsp/contracts/assessment-domain";
import { Button } from "@/components/ui/button";
import type { ComparisonRuleSelection } from "../../types/comparison.types";
import { comparisonRuleKey } from "../../utils/comparison-view";

// Use an ordinary keyboard-accessible button for every row, including one-sided lineage members.
export function ComparisonRuleChoice({
  rule,
  selectedRuleKey,
  onSelectRule,
}: ComparisonRuleSelection & { rule: RuleComparison }) {
  const key = comparisonRuleKey(rule);
  const selected = selectedRuleKey === key;
  return (
    <Button
      type="button"
      variant={selected ? "secondary" : "ghost"}
      aria-current={selected ? "true" : undefined}
      aria-controls="comparison-rule-detail"
      data-comparison-rule={key}
      onClick={() => onSelectRule(key)}
      className="h-auto w-full min-w-0 justify-start whitespace-normal wrap-break-word px-2 py-1.5 text-left"
    >
      {rule.concept}
    </Button>
  );
}
