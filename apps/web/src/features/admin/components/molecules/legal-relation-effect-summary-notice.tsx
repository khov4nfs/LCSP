"use client";

import type { MessageKey } from "@lcsp/i18n";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { LEGAL_RELATION_I18N_ROOT } from "../../config/legal-relation-display.config";
import type { LegalRelationEffectSummary } from "../../types/legal-relation-effect-summary.types";

const SUMMARY_ROOT = `${LEGAL_RELATION_I18N_ROOT}.activationSummary`;

/**
 * Business purpose: Show an Administrator, at the moment of activation, which auto-confirmed relations will repeal
 * provisions, are waiting for an effective date, or are overruled by a manual status, so a wrong one can be rejected first.
 * Business rules:
 * - The counts come from the server's effect evaluation; nothing is hidden when a count is zero except its own line.
 * - Nothing is rendered when no relation changes legal effect.
 * Execution flow:
 * 1. Build one line per non-zero count.
 * 2. Render the lines in a single status alert.
 * Failure cases:
 * - None: an all-zero summary renders nothing.
 * Side effects:
 * - None: presentation only.
 */
export function LegalRelationEffectSummaryNotice({
  summary,
}: {
  summary: LegalRelationEffectSummary;
}) {
  const lines = [
    { key: "acting", count: summary.acting },
    { key: "waitingForDate", count: summary.waitingForDate },
    { key: "blocked", count: summary.blocked },
  ].filter((line) => line.count > 0);
  if (lines.length === 0) return null;
  return (
    <Alert role="status">
      <AlertDescription className="space-y-1">
        <p className="font-medium">
          {resolveAppMessage(`${SUMMARY_ROOT}.title` as MessageKey)}
        </p>
        {lines.map((line) => (
          <p key={line.key}>
            {formatAppMessage(`${SUMMARY_ROOT}.${line.key}` as MessageKey, {
              count: String(line.count),
            })}
          </p>
        ))}
      </AlertDescription>
    </Alert>
  );
}
