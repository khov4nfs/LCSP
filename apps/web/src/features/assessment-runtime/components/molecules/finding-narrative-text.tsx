"use client";

import { revealHiddenText } from "@lcsp/contracts/shared";
import { ArrowUpRightIcon } from "lucide-react";

import {
  formatFindingNarrativeParts,
  type FindingNarrativeContext,
} from "../../utils/finding-narrative";

/**
 * Business purpose: Render customer-readable finding narrative text with clickable inline hyperlinks for cited evidence items.
 * Business rules:
 * - External hyperlinks (`<a>`) are rendered only when the shared provenance validator provides a non-null `href`.
 * - When no external repository URL is available, falls back to an internal evidence selector button (if provided) or plain text without fabricating links.
 * Execution flow:
 * 1. Parse text into text and evidence segments via `formatFindingNarrativeParts`.
 * 2. Render text segments with `revealHiddenText` and evidence segments as links or interactive triggers.
 * Failure cases:
 * - Missing context or unlinked evidence degrades gracefully to plain readable text.
 * Side effects:
 * - Pure presentation component; clicking an external link opens the pinned source file in a new tab.
 */
export function FindingNarrativeText({
  text,
  context,
  onSelectEvidence,
}: {
  text: string;
  context: FindingNarrativeContext;
  onSelectEvidence?: (evidenceId: string) => void;
}) {
  const segments = formatFindingNarrativeParts(text, context);

  return (
    <>
      {segments.map((segment, index) => {
        if (segment.kind === "text") {
          return (
            <span key={`t-${index}`}>{revealHiddenText(segment.value)}</span>
          );
        }

        if (segment.href) {
          return (
            <a
              key={`e-${index}-${segment.evidenceId}`}
              href={segment.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-baseline gap-0.5 rounded-xs font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>{revealHiddenText(segment.label)}</span>
              <ArrowUpRightIcon
                className="inline size-3 shrink-0 self-center"
                aria-hidden="true"
              />
            </a>
          );
        }

        if (onSelectEvidence) {
          return (
            <button
              key={`b-${index}-${segment.evidenceId}`}
              type="button"
              onClick={() => onSelectEvidence(segment.evidenceId)}
              className="inline rounded-xs font-medium text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {revealHiddenText(segment.label)}
            </button>
          );
        }

        return (
          <span key={`s-${index}-${segment.evidenceId}`}>
            {revealHiddenText(segment.label)}
          </span>
        );
      })}
    </>
  );
}
