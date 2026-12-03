import type { MessageKey } from "@lcsp/i18n";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { RuleSetGroupSectionProps } from "../../types/compliance-rule-set-groups.types";
import {
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../../utils/rule-set-group-view";
import { ComplianceRuleSetResultAssessmentRule } from "./compliance-rule-set-result-assessment-rule";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Show one main group of a Rule Set with its rules so an admin can check what customers will find under that group.
 *
 * Business rules:
 * - Group name and description come from the shared taxonomy in the admin's language; the ungrouped section explains why a rule has no group and how to fix it.
 * - Each rule is shown with the same read-only detail used on the Rule Set result page.
 *
 * Execution flow:
 * 1. Resolve the group's labels, or the ungrouped copy.
 * 2. Render the header with the rule count, then one expandable row per rule.
 *
 * Failure cases:
 * - None: the section only renders what it is given.
 *
 * Side effects:
 * - Pure rendering; nothing is read or changed.
 */
export function RuleSetGroupSection({
  groupId,
  rules,
  locale,
}: RuleSetGroupSectionProps) {
  const text = ruleSetGroupText(groupId, locale);
  return (
    <Card
      id={ruleSetGroupAnchorId(groupId)}
      data-rule-group={groupId ?? "UNGROUPED"}
    >
      <CardHeader>
        <CardTitle>
          {text?.name ?? t("pages.complianceRuleSets.groups.ungrouped")}
        </CardTitle>
        <CardDescription>
          {text?.description ??
            t("pages.complianceRuleSets.groups.ungroupedHelp")}
        </CardDescription>
        <div>
          <Badge variant="secondary">
            {formatAppMessage("pages.complianceRuleSets.groups.ruleCount", {
              count: rules.length,
            })}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {rules.map((rule) => (
          <ComplianceRuleSetResultAssessmentRule
            key={rule.assessmentRuleId}
            rule={rule}
          />
        ))}
      </CardContent>
    </Card>
  );
}
