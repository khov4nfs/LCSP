"use client";

import { resolveAppMessage } from "@/lib/i18n";

/**
 * Business purpose: One linked-evidence line of Figma `22 Assessment · Provenance` (`E1 · name · source location` with an `Open ›` action), so a customer can jump from a finding to the repository material that supports it.
 * Business rules:
 * - The label is the recorded evidence reference; nothing is added to it.
 * - Opening is an explicit action; the row never navigates by itself.
 * Execution flow:
 * 1. Render the numbered label and the location text on the left.
 * 2. Render the open action on the right and call `onOpen` when the row is activated.
 * Failure cases:
 * - A missing location falls back to the neutral "source location" wording.
 * Side effects:
 * - Invokes `onOpen`; otherwise presentational.
 */
export function EvidenceReferenceRow({
  index,
  title,
  location,
  onOpen,
}: {
  index: number;
  title: string;
  location?: string | null;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-slot="evidence-reference-row"
      onClick={onOpen}
      className="flex w-full min-w-0 items-center justify-between gap-3 rounded-sm bg-brand-mint/70 px-2.5 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-brand-mint focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="truncate">
        E{index} · {title} ·{" "}
        {location ??
          resolveAppMessage(
            "pages.assessmentWorkspace.source.evidenceLocationFallback",
          )}
      </span>
      <span className="shrink-0 text-xs text-foreground">
        {resolveAppMessage("pages.assessmentWorkspace.source.openEvidence")}
      </span>
    </button>
  );
}
