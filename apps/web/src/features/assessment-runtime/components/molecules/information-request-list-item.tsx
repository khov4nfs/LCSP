import {
  StatusBadge,
  type StatusBadgeTone,
} from "@/components/atoms/status-badge";
import { cn } from "@/lib/utils";

/**
 * Business purpose: Render one request row of the Figma `83` Information requests list (`Account data storage` / `Decree 147 · scope clarification` / `Needs information`) so the customer can choose which open question to read.
 * Business rules:
 * - The title is the affected rule's name and the second line its legal reference; neither is invented when the rule is not in the catalog.
 * - The selected row is marked with `aria-current` and the mint fill, not by colour alone.
 * Execution flow:
 * 1. Render the title, optional reference and status badge.
 * 2. Call `onSelect` when the row is activated.
 * Failure cases:
 * - A missing reference simply omits the second line.
 * Side effects:
 * - Invokes `onSelect`; otherwise presentational.
 */
export function InformationRequestListItem({
  title,
  reference,
  statusLabel,
  statusTone,
  selected,
  onSelect,
}: {
  title: string;
  reference?: string | null;
  statusLabel: string;
  statusTone: StatusBadgeTone;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      className={cn(
        "flex w-full flex-col items-start gap-1.5 rounded-lg px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring",
        selected ? "bg-brand-mint" : "hover:bg-muted/40",
      )}
    >
      <span className="text-base font-semibold text-foreground">{title}</span>
      {reference ? (
        <span className="text-xs text-muted-foreground">{reference}</span>
      ) : null}
      <StatusBadge tone={statusTone}>{statusLabel}</StatusBadge>
    </button>
  );
}
