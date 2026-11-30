import { SearchIcon } from "lucide-react";

import { Checkbox } from "@/components/ui/checkbox";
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

export interface RuleFilterOption {
  value: string;
  label: string;
}

/**
 * Business purpose: Give the customer the Figma `CardHeader / DataTableToolbar` controls (`1711:9260`) to narrow the legal requirements by search text, legal source and previous result, and to select everything that matches.
 * Business rules:
 * - The source and outcome options are supplied from the backend catalog by the container; this bar never invents values.
 * - Changing a filter only changes which rules are visible; it never alters the current selection.
 * - `Select all matching` is a checkbox that reflects whether every selectable matching rule is already chosen.
 * Execution flow:
 * 1. Render the labelled search input.
 * 2. Render the legal source and outcome selects, each with an "All" entry.
 * 3. Render the `Select all matching` checkbox.
 * Failure cases:
 * - With nothing selectable among the matches the checkbox is disabled.
 * Side effects:
 * - Invokes the supplied change callbacks only; no persistence.
 */
export function RuleFilterBar({
  search,
  source,
  outcome,
  sourceOptions,
  outcomeOptions,
  allMatchingSelected,
  selectAllDisabled,
  onSearchChange,
  onSourceChange,
  onOutcomeChange,
  onToggleSelectAll,
}: {
  search: string;
  source: string;
  outcome: string;
  sourceOptions: readonly RuleFilterOption[];
  outcomeOptions: readonly RuleFilterOption[];
  allMatchingSelected: boolean;
  selectAllDisabled: boolean;
  onSearchChange: (value: string) => void;
  onSourceChange: (value: string) => void;
  onOutcomeChange: (value: string) => void;
  onToggleSelectAll: () => void;
}) {
  const allSources = resolveAppMessage(
    "pages.assessmentWorkspace.selectedAudit.filterAllSources",
  );
  const allOutcomes = resolveAppMessage(
    "pages.assessmentWorkspace.selectedAudit.filterAllOutcomes",
  );
  const selectAllLabel = resolveAppMessage(
    "pages.assessmentWorkspace.selectedAudit.selectAllMatching",
  );
  const labelOf = (
    options: readonly RuleFilterOption[],
    value: string,
    fallback: string,
  ) =>
    value === RULE_FILTER_ALL
      ? fallback
      : (options.find((option) => option.value === value)?.label ?? fallback);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
      <div className="relative min-w-40 flex-1 basis-48 @3xl:max-w-88">
        <SearchIcon
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          type="search"
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          aria-label={resolveAppMessage(
            "pages.assessmentConversation.ruleAudit.search",
          )}
          placeholder={resolveAppMessage(
            "pages.assessmentWorkspace.selectedAudit.searchPlaceholder",
          )}
          className="h-8.5 rounded-md bg-card pl-9 shadow-xs"
        />
      </div>
      <Select
        value={source}
        onValueChange={(value) => onSourceChange(String(value))}
      >
        <SelectTrigger
          aria-label={resolveAppMessage(
            "pages.assessmentWorkspace.selectedAudit.filterSourceLabel",
          )}
          className="w-full rounded-md bg-card text-foreground shadow-xs data-[size=default]:h-8.5 sm:w-44 @3xl:w-55"
        >
          <SelectValue>{labelOf(sourceOptions, source, allSources)}</SelectValue>
        </SelectTrigger>
        <SelectContent
          alignItemWithTrigger={false}
          className="w-auto max-w-80 min-w-(--anchor-width)"
        >
          <SelectItem value={RULE_FILTER_ALL}>{allSources}</SelectItem>
          {sourceOptions.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={outcome}
        onValueChange={(value) => onOutcomeChange(String(value))}
      >
        <SelectTrigger
          aria-label={resolveAppMessage(
            "pages.assessmentWorkspace.selectedAudit.filterOutcomeLabel",
          )}
          className="w-full rounded-md bg-card text-foreground shadow-xs data-[size=default]:h-8.5 sm:w-40 @3xl:w-50"
        >
          <SelectValue>
            {labelOf(outcomeOptions, outcome, allOutcomes)}
          </SelectValue>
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
      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-brand-deep select-none sm:ml-auto">
        <Checkbox
          aria-label={selectAllLabel}
          checked={allMatchingSelected}
          disabled={selectAllDisabled}
          onCheckedChange={onToggleSelectAll}
        />
        <span>{selectAllLabel}</span>
      </label>
    </div>
  );
}
