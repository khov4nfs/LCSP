import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  type RuleCatalogGroupId,
} from "@lcsp/contracts/assessment-domain";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type {
  ComparisonCatalogBucket,
  ComparisonPresentation,
} from "../../types/comparison.types";
import { verdictChanged } from "../../utils/comparison-view";

// Keep transition counts next to the disclosure so readers can choose a group before loading rule details.
export function ComparisonGroupBreakdown({
  bucket,
  children,
  copy,
  locale,
  initiallyOpen,
}: ComparisonPresentation & {
  bucket: ComparisonCatalogBucket;
  children: ReactNode;
  initiallyOpen: boolean;
}) {
  // A shared URL opens its group on entry. Later navigations preserve the user's disclosure state.
  const [defaultOpen] = useState(initiallyOpen);
  const { group, rows, lineageGroups } = bucket;
  const rules = [...rows, ...lineageGroups.flatMap((lineage) => lineage.rules)];
  const definition =
    group && Object.hasOwn(RULE_CATALOG_GROUP_DEFINITIONS, group)
      ? RULE_CATALOG_GROUP_DEFINITIONS[group as RuleCatalogGroupId]
      : null;
  const label = definition
    ? definition[locale === "vi" ? "nameVi" : "nameEn"]
    : (group ?? copy("assessment.comparison.ungrouped"));
  const changed = rules.filter((rule) => verdictChanged(rule) === true).length;
  const unchanged = rules.filter(
    (rule) => verdictChanged(rule) === false,
  ).length;

  return (
    <Collapsible
      defaultOpen={defaultOpen}
      className="rounded-lg border bg-card"
    >
      <CollapsibleTrigger className="w-full justify-between gap-3 px-4 py-3">
        <span className="min-w-0 space-y-1">
          <span className="block wrap-break-word font-medium">{label}</span>
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <span>
              {copy("assessment.comparison.groupRuleCount", {
                count: rules.length,
              })}
            </span>
            <span>
              {copy("assessment.comparison.verdictChanged")} {changed}
            </span>
            <span>
              {copy("assessment.comparison.verdictUnchanged")} {unchanged}
            </span>
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform group-data-panel-open:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsiblePanel keepMounted className="space-y-3 border-t p-3 sm:p-4">
        {children}
      </CollapsiblePanel>
    </Collapsible>
  );
}
