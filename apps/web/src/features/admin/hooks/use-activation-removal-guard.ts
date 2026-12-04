"use client";

import { useState } from "react";
import type { LegalRuleActivationRequest } from "@lcsp/contracts/legal-rule-catalog";
import { useLegalRuleActivationPreview } from "@/lib/api/rule-set-diff-queries";
import {
  isRemovalAcknowledgementRejection,
  resolveAcknowledgeRemovalsPayload,
  resolveActivationConfirmGate,
  resolveActivationPreviewStatus,
} from "../utils/rule-set-diff-state";

/**
 * Business purpose: Keep one publication confirmation honest about removals: load the server's change preview for the exact pinned selection, hold the Admin's acknowledgement, and tell the caller whether Confirm is allowed and what to add to the publish request.
 *
 * Business rules:
 * - The preview is requested only while a pinned request exists (`request` is not null); without it nothing is loaded and Confirm stays closed.
 * - Confirm is allowed only after the preview loaded and, when it reports removals, after the Admin ticked the acknowledgement (see resolveActivationConfirmGate).
 * - The acknowledgement belongs to one pinned selection: callers reset it whenever a snapshot is opened, closed, cleared or published so an old tick never carries to a new one.
 * - The acknowledgement also belongs to the ACTIVE version the preview was computed against: if a re-read preview reports a different ACTIVE version, the tick no longer counts and the Admin must review again.
 * - acknowledgeRemovals is added to the publish request, together with that ACTIVE version id, only when the preview required it and the Admin ticked it; the server re-enforces the same guard and refuses an acknowledgement for a version that is no longer ACTIVE.
 *
 * Execution flow:
 * 1. Request the read-only preview for the pinned request.
 * 2. Map the query state and acknowledgement onto the confirm gate.
 * 3. Expose the gate, the optional acknowledgement payload fragment and a reset for the acknowledgement.
 * 4. After a publication rejected for missing acknowledgement, re-read the preview so the Admin sees the removals the server found.
 *
 * Failure cases:
 * - A failed or pending preview, or one that is being re-read while older data is cached, keeps Confirm closed; the Admin reopens the review to retry a failure.
 * - A rejection other than the acknowledgement guard does not refetch the preview.
 *
 * Side effects:
 * - One read-only preview request per pinned selection (plus one refetch after a guard rejection); local acknowledgement state. Nothing is published here.
 */
export function useActivationRemovalGuard(
  catalogId: string,
  request: LegalRuleActivationRequest | null,
) {
  // The tick remembers the ACTIVE version it was given for, so a preview re-read against a newer ACTIVE version voids it.
  const [acknowledgedAgainst, setAcknowledgedAgainst] = useState<string | null>(
    null,
  );
  const preview = useLegalRuleActivationPreview(catalogId, request);
  const requiresAcknowledgement = preview.data?.requiresAcknowledgement ?? false;
  const activeRuleSetVersionId = preview.data?.activeRuleSetVersionId ?? null;
  const acknowledged =
    acknowledgedAgainst !== null && acknowledgedAgainst === activeRuleSetVersionId;
  const gate = resolveActivationConfirmGate({
    previewStatus: resolveActivationPreviewStatus({
      isError: preview.isError,
      hasData: preview.data !== undefined,
      isFetching: preview.isFetching,
    }),
    requiresAcknowledgement,
    acknowledged,
  });

  /**
   * Business purpose: Make sure an acknowledgement given for one pinned selection cannot be applied to another.
   * Business rules:
   * - Callers invoke it whenever the pinned snapshot is created, cleared, closed or published.
   * Execution flow:
   * 1. Set the acknowledgement back to unticked.
   * Failure cases:
   * - None; idempotent.
   * Side effects:
   * - Updates local acknowledgement state only.
   */
  function resetAcknowledgement() {
    setAcknowledgedAgainst(null);
  }

  /**
   * Business purpose: Record the Admin's tick or untick of the removal acknowledgement for the ACTIVE version currently previewed.
   * Business rules:
   * - A tick is bound to the ACTIVE version of the loaded preview; without a loaded preview nothing can be acknowledged.
   * Execution flow:
   * 1. Store the previewed ACTIVE version id when ticked, nothing when unticked.
   * Failure cases:
   * - None; ticking before the preview loaded records nothing.
   * Side effects:
   * - Updates local acknowledgement state only.
   */
  function setAcknowledged(value: boolean) {
    setAcknowledgedAgainst(value ? activeRuleSetVersionId : null);
  }

  /**
   * Business purpose: Show the Admin the removals the server found when publication was refused for a missing acknowledgement the preview had not predicted.
   * Business rules:
   * - Only the removal-acknowledgement rejection triggers a re-read; other failures do not change what the preview says.
   * Execution flow:
   * 1. Recognise the guard rejection.
   * 2. Re-request the read-only preview for the same pinned selection.
   * Failure cases:
   * - Other errors are ignored here; a failed re-read leaves Confirm closed through the preview error state.
   * Side effects:
   * - One read-only preview request; nothing is published.
   */
  function refreshAfterRejection(error: unknown) {
    if (isRemovalAcknowledgementRejection(error)) void preview.refetch();
  }

  return {
    preview,
    acknowledged,
    setAcknowledged,
    resetAcknowledgement,
    canConfirm: gate.canConfirm,
    /** Spread into the publish request: the acknowledgement pinned to the previewed ACTIVE version, only when required and ticked. */
    acknowledgePayload: resolveAcknowledgeRemovalsPayload({
      requiresAcknowledgement,
      acknowledged,
      activeRuleSetVersionId,
    }),
    refreshAfterRejection,
  };
}
