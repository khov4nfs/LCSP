import {
  StatusBadge,
  type StatusBadgeTone,
} from "@/components/atoms/status-badge";
import { cn } from "@/lib/utils";

import { EvidenceCountText } from "./evidence-count-text";

/**
 * Business purpose: Render one `ListRow` of the Figma `78` Findings navigator (`1789:13231`): rule name, legal reference, evidence count and outcome badge, with the selected row marked by the mint fill and brand rail.
 * Business rules:
 * - The reference line can name the grouped rules; evidence is always shown through `EvidenceCountText` so a gap stays visible.
 * - A provision with different recorded outcomes has no single outcome badge.
 * - Selection is exposed with `aria-current` and not by colour alone.
 * Execution flow:
 * 1. Render the name, optional reference and evidence lines on the left and the badge on the right.
 * 2. Call `onSelect` when the row is activated.
 * Failure cases:
 * - None; all values are supplied by the caller.
 * Side effects:
 * - Invokes `onSelect`; otherwise presentational.
 */
export function FindingNavigatorRow({
  ruleId,
  name,
  reference,
  evidenceCount,
  outcomeLabel,
  outcomeTone,
  selected,
  onSelect,
}: {
  /** Technical rule id, kept as `data-rule-id` for deterministic DOM targeting and never displayed. */
  ruleId?: string;
  name: string;
  reference?: string | null;
  evidenceCount: number;
  outcomeLabel?: string;
  outcomeTone: StatusBadgeTone;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      data-rule-id={ruleId}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "relative flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring",
        selected ? "bg-brand-mint" : "hover:bg-muted/40",
      )}
    >
      {selected ? (
        <span
          aria-hidden="true"
          className="absolute top-1 left-0 h-[calc(100%-0.5rem)] w-0.75 rounded-xs bg-brand"
        />
      ) : null}
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="line-clamp-1 text-sm font-semibold text-foreground">
          {name}
        </span>
        {reference ? (
          <span className="truncate text-xs text-muted-foreground">
            {reference}
          </span>
        ) : null}
        <EvidenceCountText evidenceCount={evidenceCount} className="text-xs" />
      </span>
      {outcomeLabel ? (
        <StatusBadge tone={outcomeTone} className="shrink-0">
          {outcomeLabel}
        </StatusBadge>
      ) : null}
    </button>
  );
}
