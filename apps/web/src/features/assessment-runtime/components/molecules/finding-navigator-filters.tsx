import { SearchIcon } from "lucide-react";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { resolveAppMessage } from "@/lib/i18n";

import { RULE_FILTER_ALL } from "../../config/rule-selection.config";
import type { RuleFilterOption } from "./rule-filter-bar";

/**
 * Business purpose: Give the customer the Figma `78` Findings navigator controls (`Search findings…` and `All outcomes`, `1789:13229`) to narrow the applicable rules without changing any result.
 * Business rules:
 * - Filters only change which findings are listed; the selected finding and all results are untouched.
 * - Outcome options are supplied by the container from the recorded outcomes; this molecule never invents values.
 * Execution flow:
 * 1. Render the labelled search input.
 * 2. Render the outcome select with an "All outcomes" entry.
 * Failure cases:
 * - None; an empty option list leaves only "All outcomes".
 * Side effects:
 * - Invokes the change callbacks only; no persistence.
 */
export function FindingNavigatorFilters({
  search,
  outcome,
  outcomeOptions,
  onSearchChange,
  onOutcomeChange,
}: {
  search: string;
  outcome: string;
  outcomeOptions: readonly RuleFilterOption[];
  onSearchChange: (value: string) => void;
  onOutcomeChange: (value: string) => void;
}) {
  const allOutcomes = resolveAppMessage(
    "pages.assessmentWorkspace.selectedAudit.filterAllOutcomes",
  );
  const placeholder = resolveAppMessage(
    "pages.assessmentWorkspace.findings.searchFindingsPlaceholder",
  );
  const activeLabel =
    outcome === RULE_FILTER_ALL
      ? allOutcomes
      : (outcomeOptions.find((option) => option.value === outcome)?.label ??
        allOutcomes);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-36 flex-1 basis-40">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          aria-label={placeholder}
          placeholder={placeholder}
          className="h-8.5 rounded-md bg-card pl-9 shadow-xs"
        />
      </div>
      <Select
        value={outcome}
        onValueChange={(value) => onOutcomeChange(String(value))}
      >
        <SelectTrigger
          aria-label={resolveAppMessage(
            "pages.assessmentWorkspace.selectedAudit.filterOutcomeLabel",
          )}
          className="w-full rounded-md bg-card text-foreground shadow-xs data-[size=default]:h-8.5 sm:w-37"
        >
          <SelectValue>{activeLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent
          alignItemWithTrigger={false}
          className="w-auto max-w-80 min-w-(--anchor-width)"
        >
          <SelectItem value={RULE_FILTER_ALL}>{allOutcomes}</SelectItem>
          {outcomeOptions.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
