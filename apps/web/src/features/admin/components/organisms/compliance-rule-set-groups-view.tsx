import type { MessageKey } from "@lcsp/i18n";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import type { ComplianceRuleSetGroupsViewProps } from "../../types/compliance-rule-set-groups.types";
import {
  groupRulesByMainGroup,
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../../utils/rule-set-group-view";
import { RuleSetGroupSection } from "../molecules/rule-set-group-section";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an admin see a Rule Set's Assessment Rules arranged by main group, with a jump list of how many rules each group holds.
 *
 * Business rules:
 * - Only groups that hold rules are shown, in taxonomy order, plus an ungrouped section for rules that declare none.
 * - A Rule Set with no rules says so rather than rendering an empty page.
 *
 * Execution flow:
 * 1. Bucket the rules by declared main group.
 * 2. Render a chip per bucket linking to its section, then the sections.
 *
 * Failure cases:
 * - No rules renders the empty notice; nothing is fetched here.
 *
 * Side effects:
 * - Pure rendering; the in-page links only scroll.
 */
export function ComplianceRuleSetGroupsView({
  rules,
  locale,
}: ComplianceRuleSetGroupsViewProps) {
  const buckets = groupRulesByMainGroup(rules);
  if (!buckets.length)
    return (
      <Alert>
        <AlertDescription>
          {t("pages.complianceRuleSets.groups.empty")}
        </AlertDescription>
      </Alert>
    );
  return (
    <>
      <nav
        aria-label={t("pages.complianceRuleSets.groups.summary")}
        className="flex flex-wrap gap-2"
      >
        {buckets.map((bucket) => (
          <a
            key={bucket.groupId ?? "UNGROUPED"}
            href={`#${ruleSetGroupAnchorId(bucket.groupId)}`}
          >
            <Badge variant="outline">
              {ruleSetGroupText(bucket.groupId, locale)?.name ??
                t("pages.complianceRuleSets.groups.ungrouped")}
              {" · "}
              {formatAppMessage("pages.complianceRuleSets.groups.ruleCount", {
                count: bucket.rules.length,
              })}
            </Badge>
          </a>
        ))}
      </nav>
      {buckets.map((bucket) => (
        <RuleSetGroupSection
          key={bucket.groupId ?? "UNGROUPED"}
          groupId={bucket.groupId}
          rules={bucket.rules}
          locale={locale}
        />
      ))}
    </>
  );
}
