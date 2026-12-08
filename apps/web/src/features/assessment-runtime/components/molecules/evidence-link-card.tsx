import { resolveAppMessage } from "@/lib/i18n";

/**
 * Business purpose: Render one linked repository evidence card of Figma `78` (`E1 · …` / `… · View source ›`) so the customer can jump from a finding to the evidence behind it.
 * Business rules:
 * - The index, title and detail come from the recorded evidence item; nothing is invented.
 * - The whole card is one button that opens the evidence view; it never navigates away on its own.
 * Execution flow:
 * 1. Render `E{index} · {title}` and the detail line followed by `View source ›`.
 * 2. Call `onOpen` when the card is activated.
 * Failure cases:
 * - A missing detail renders only the `View source ›` affordance.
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
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-slot="evidence-link-card"
      onClick={onOpen}
      className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-brand/25 bg-brand-mint/70 px-3 py-2.5 text-left transition-colors hover:bg-brand-mint focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="truncate text-sm font-medium text-foreground">
        E{index} · {title}
      </span>
      <span className="truncate text-xs text-brand-deep">
        {detail ? `${detail} · ` : ""}
        {resolveAppMessage(
          "pages.assessmentWorkspace.findings.detailViewSource",
        )}
      </span>
    </button>
  );
}
