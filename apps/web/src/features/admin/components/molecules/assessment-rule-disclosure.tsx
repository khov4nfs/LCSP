import { ChevronDownIcon } from "lucide-react";
import type {
  AssessmentRuleDisclosureProps,
  AssessmentRuleReviewFieldsProps,
} from "../../types/compliance-rule-set-result.types";
import { ComplianceRuleSetResultValueList } from "./compliance-rule-set-result-value-list";

export function AssessmentRuleDisclosure({
  concept,
  badge,
  onOpenChange,
  children,
}: AssessmentRuleDisclosureProps) {
  return (
    <details
      className="group/rule rounded-md border border-border/70 open:border-primary/30"
      onToggle={
        onOpenChange
          ? (event) => onOpenChange(event.currentTarget.open)
          : undefined
      }
    >
      {/* Native disclosure keeps the entire title row usable by mouse, touch and keyboard. */}
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-md px-3 py-2 font-medium hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none">
        <span className="min-w-0 flex-1 wrap-break-word">{concept}</span>
        {badge}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-5 shrink-0 text-muted-foreground group-open/rule:rotate-180 group-open/rule:text-primary"
        />
      </summary>
      <div className="border-t border-border/70 p-3">{children}</div>
    </details>
  );
}

export function AssessmentRuleReviewFields({
  limits,
  investigationGoals,
}: AssessmentRuleReviewFieldsProps) {
  // Use the same stored fields and empty labels wherever the admin opens a rule.
  return (
    <dl className="space-y-3">
      <ComplianceRuleSetResultValueList
        labelKey="pages.complianceRuleSets.result.assessmentLimits"
        values={limits}
      />
      <ComplianceRuleSetResultValueList
        labelKey="pages.complianceRuleSets.result.investigationGoals"
        values={investigationGoals}
      />
    </dl>
  );
}
