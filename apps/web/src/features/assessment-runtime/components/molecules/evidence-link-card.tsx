import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Business purpose: Render one linked repository evidence card of Figma `78` (`E1 · …` / `… · View source ›`) so the customer can jump from a finding to the evidence behind it.
 * Business rules:
 * - The index, title and detail come from the recorded evidence item; nothing is invented.
 * - When an evidence viewer is available, the whole card opens it. Otherwise the card only presents recorded evidence.
 * Execution flow:
 * 1. Render the numbered title and detail, with the source action only for interactive cards.
 * 2. Call `onOpen` when the card is activated.
 * Failure cases:
 * - A missing detail leaves the title and any available source action.
 * Side effects:
 * - Invokes `onOpen`; otherwise presentational.
 */
export function EvidenceLinkCard({
  index,
  title,
  detail,
  onOpen,
}: {
  index: number;
  title: string;
  detail?: string | null;
  onOpen?: () => void;
}) {
  // Comparison snapshots only carry summary fields, so cards without a viewer remain read-only.
  const Element = onOpen ? "button" : "div";
  return (
    <Element
      type={onOpen ? "button" : undefined}
      data-slot="evidence-link-card"
      onClick={onOpen}
      className={cn(
        "flex min-w-0 flex-col gap-0.5 rounded-lg border border-brand/25 bg-brand-mint/70 px-3 py-2.5 text-left",
        onOpen &&
          "transition-colors hover:bg-brand-mint focus-visible:outline-2 focus-visible:outline-ring",
      )}
    >
      <span
        className={cn(
          "text-sm font-medium text-foreground",
          onOpen ? "truncate" : "wrap-anywhere",
        )}
      >
        E{index} · {title}
      </span>
      {detail || onOpen ? (
        <span
          className={cn(
            "text-xs text-brand-deep",
            onOpen ? "truncate" : "wrap-anywhere",
          )}
        >
          {detail}
          {onOpen ? (
            <>
              {detail ? " · " : ""}
              {resolveAppMessage(
                "pages.assessmentWorkspace.findings.detailViewSource",
              )}
            </>
          ) : null}
        </span>
      ) : null}
    </Element>
  );
}
