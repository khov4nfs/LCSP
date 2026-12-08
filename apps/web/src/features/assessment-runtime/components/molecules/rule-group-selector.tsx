"use client";

import { ChevronRightIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { copy } from "../../utils/conversation-copy";
import type { SelectableRuleGroup } from "../../types/selectable-rule-list.types";

export interface RuleGroupSummaryCard extends SelectableRuleGroup {
  selectedCount: number;
  suggestedCount: number;
}

/**
 * Business purpose: Let customers pick a reviewed rule group first before inspecting its individual rules.
 * Business rules:
 * - Each card surfaces its approved rule count, how many rules are already selected (including Discovery defaults), and how many were suggested by Discovery.
 * - Opening a group switches to that group's rule list without altering selection state; quick select/clear remains explicit.
 * Execution flow:
 * 1. Render a responsive grid of group cards.
 * 2. Emit `onOpenGroup(groupId)` when the customer clicks to inspect a group's rules.
 * Failure cases:
 * - Empty group lists render nothing.
 * Side effects:
 * - Pure presentational molecule; delegates selection and navigation via callbacks.
 */
export function RuleGroupSelector({
  groups,
  onOpenGroup,
}: {
  groups: readonly RuleGroupSummaryCard[];
  onOpenGroup: (groupId: string) => void;
}) {
  if (groups.length === 0) return null;

  return (
    <div
      data-slot="rule-group-selector"
      className="grid gap-3 border-t border-border p-4 md:grid-cols-2"
    >
      {groups.map((group) => {
        const allSelected =
          group.count > 0 && group.selectedCount === group.count;
        const partiallySelected =
          group.selectedCount > 0 && group.selectedCount < group.count;
        return (
        <div
          key={group.groupId}
          data-group-card={group.groupId}
          className={cn(
            "flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 transition-colors hover:border-brand/40",
            group.selectedCount > 0 && "border-brand/40 bg-brand-mint/15",
          )}
        >
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                {/* Why: Replace separate select/clear group buttons with one accessible checkbox toggle. */}
                <Checkbox
                  className="mt-0.5 shrink-0"
                  aria-label={allSelected ? group.clearLabel : group.selectLabel}
                  checked={allSelected}
                  indeterminate={partiallySelected}
                  disabled={allSelected ? !group.canClear : !group.canSelect}
                  onCheckedChange={() =>
                    allSelected ? group.onClear() : group.onSelect()
                  }
                />
                {/* Why: Keep group title free of trailing rule count since the selection ratio badge already displays total rules. */}
                <button
                  type="button"
                  onClick={() => onOpenGroup(group.groupId)}
                  className="min-w-0 flex-1 text-left text-sm font-semibold text-foreground hover:text-brand focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {group.name}
                </button>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {group.suggestedCount > 0 ? (
                  <Badge variant="secondary">
                    {copy("ruleAudit.suggestedInGroup", {
                      count: group.suggestedCount,
                    })}
                  </Badge>
                ) : null}
                <Badge variant="outline">
                  {copy("ruleAudit.groupSelectedCount", {
                    selected: group.selectedCount,
                    total: group.count,
                  })}
                </Badge>
              </div>
            </div>
            {group.description ? (
              <p className="text-xs text-muted-foreground">
                {group.description}
              </p>
            ) : null}
          </div>

          <div className="flex items-center justify-end border-t border-border/70 pt-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenGroup(group.groupId)}
            >
              <span>{copy("ruleAudit.viewGroupRules")}</span>
              <ChevronRightIcon data-icon="inline-end" aria-hidden="true" />
            </Button>
          </div>
        </div>
        );
      })}
    </div>
  );
}
