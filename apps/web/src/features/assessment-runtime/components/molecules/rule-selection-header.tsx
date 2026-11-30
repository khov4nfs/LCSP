import type { ReactNode } from "react";

/**
 * Business purpose: Render the page heading of the selected-rule audit selection step (Figma `76 Selected-Rule Audit · Rule Selection`, `1692:4826`) with the primary run action beside it.
 * Business rules:
 * - Presentation only: the action is supplied by the form container, which owns eligibility and duplicate-submit protection.
 * Execution flow:
 * 1. Render the heading and subtitle.
 * 2. Render the supplied action at the end of the row.
 * Failure cases:
 * - None; missing action simply omits the button.
 * Side effects:
 * - None; pure presentational molecule.
 */
export function RuleSelectionHeader({
  headingId,
  title,
  subtitle,
  action,
}: {
  headingId: string;
  title: string;
  subtitle: string;
  action?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
      <div className="min-w-0 flex-1 basis-64 space-y-1">
        <h2
          id={headingId}
          className="text-2xl leading-tight font-semibold tracking-tight sm:text-3xl text-foreground"
        >
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{subtitle}</p>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}
