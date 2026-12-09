"use client";

import type { MessageKey } from "@lcsp/i18n";
import {
  LEGAL_RELATION_REVIEW_STATES,
  type LegalRelationReviewDecision,
  type LegalRelationReviewState,
} from "@lcsp/contracts/legal-source";

import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import { LEGAL_RELATION_I18N_ROOT } from "../../config/legal-relation-display.config";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an Administrator reject an auto-confirmed repeal or replacement, confirm a suggested amendment, or confirm a rejected relation again.
 * Business rules:
 * - The action that would repeat the current decision is hidden, so a decision can always be changed but never
 *   re-sent as a no-op; the server still decides whether the decision is allowed.
 * Execution flow:
 * 1. Render Confirm unless the relation is already confirmed and Reject unless it is already rejected.
 * 2. Report the chosen decision to the parent; disable both buttons while a decision is being sent.
 * Failure cases:
 * - None here; rejections arrive through the parent's mutation error.
 * Side effects:
 * - None: presentation only; the parent owns the request.
 */
export function LegalRelationReviewActions({
  reviewState,
  pending,
  onReview,
}: {
  reviewState: LegalRelationReviewState;
  pending: boolean;
  onReview: (decision: LegalRelationReviewDecision) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {reviewState !== LEGAL_RELATION_REVIEW_STATES.CONFIRMED ? (
        <Button
          size="sm"
          disabled={pending}
          onClick={() => onReview(LEGAL_RELATION_REVIEW_STATES.CONFIRMED)}
        >
          {t(`${LEGAL_RELATION_I18N_ROOT}confirm`)}
        </Button>
      ) : null}
      {reviewState !== LEGAL_RELATION_REVIEW_STATES.REJECTED ? (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => onReview(LEGAL_RELATION_REVIEW_STATES.REJECTED)}
        >
          {t(`${LEGAL_RELATION_I18N_ROOT}reject`)}
        </Button>
      ) : null}
    </div>
  );
}
