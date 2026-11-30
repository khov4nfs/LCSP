import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Business purpose: Show how much evidence backs a finding or rule as plain row text (Figma `2 items`), keeping a missing-evidence gap visibly distinct.
 * Business rules:
 * - A count of zero is never shown as "0 items": it is reported as the localized missing-evidence gap so the customer cannot mistake it for a complete result.
 * Execution flow:
 * 1. Resolve the missing-evidence or counted copy from the localized message catalog.
 * 2. Render it as inline text, in the warning tone when the evidence is missing.
 * Failure cases:
 * - None; the count is trusted as provided by the caller.
 * Side effects:
 * - Pure presentational component.
 */
export function EvidenceCountText({
  evidenceCount,
  className,
}: {
  evidenceCount: number;
  className?: string;
}) {
  const isMissing = evidenceCount === 0;
  return (
    <span
      data-evidence-state={isMissing ? "missing" : "counted"}
      className={cn(
        isMissing ? "text-status-warning" : "text-muted-foreground",
        className,
      )}
    >
      {isMissing
        ? resolveAppMessage("pages.assessmentWorkspace.findings.missingEvidence")
        : evidenceCount === 1
          ? resolveAppMessage(
              "pages.assessmentWorkspace.findings.evidenceCountOne",
            )
          : resolveAppMessage(
              "pages.assessmentWorkspace.findings.evidenceCount",
            ).replace("{count}", String(evidenceCount))}
    </span>
  );
}
