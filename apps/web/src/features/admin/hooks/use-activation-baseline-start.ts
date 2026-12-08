"use client";

import { useState } from "react";
import type { LegalRuleListItem } from "@lcsp/contracts/legal-rule-catalog";
import { useActiveBaseline } from "@/lib/api/rule-set-diff-queries";
import type { ActivationBaselineNotice } from "../types/rule-set-diff";
import {
  buildBaselineActivationSelection,
  resolveBaselineSelection,
} from "../utils/rule-set-diff-state";

/**
 * Business purpose: Let an Admin seed the activation selection with the rules the ACTIVE Rule Set already contains, so unchanged rules are not forgotten when publishing a new version.
 *
 * Business rules:
 * - Only CURRENT baseline results still identical in the catalog are selected (see buildBaselineActivationSelection); STALE and MISSING rules are left for an explicit Admin decision.
 * - When nothing can be carried over the Admin's current selection must stay as it was and a notice is shown instead; its skipped count (baseline items that need review or preparation) lets the notice tell an empty baseline from one whose results all need work.
 * - The caller applies the returned selection at the catalog revision it passed in; nothing is published here.
 *
 * Execution flow:
 * 1. Load the ACTIVE baseline for the catalog.
 * 2. Stop with the unavailable notice when it has no CURRENT result to carry over.
 * 3. Collect every prepared result of the catalog at the displayed revision through the caller's read.
 * 4. Match baseline items to those candidates and record the selected/skipped counts.
 * 5. Hand the matched selection back, or the unavailable notice when none matched.
 *
 * Failure cases:
 * - A failed baseline or candidate read returns null without a notice and leaves the selection untouched; the hook exposes `isError` for the baseline request so the workflow can show its generic request-error alert (the candidate read failure is already covered by the workflow's own alert).
 *
 * Side effects:
 * - Two read-only requests and local notice state; the selection and publication are owned by the caller.
 */
export function useActivationBaselineStart(
  catalogId: string,
  collectCandidates: (
    expectedRevision: number,
  ) => Promise<Map<string, LegalRuleListItem>>,
) {
  const baseline = useActiveBaseline(catalogId);
  const [notice, setNotice] = useState<ActivationBaselineNotice | null>(null);

  /**
   * Business purpose: Drop a stale carry-over outcome once the Admin's selection has changed by other means.
   * Business rules:
   * - The notice describes one attempt; any later selection change makes its counts untrue.
   * Execution flow:
   * 1. Remove the notice.
   * Failure cases:
   * - None; idempotent.
   * Side effects:
   * - Updates local notice state only.
   */
  function clearNotice() {
    setNotice(null);
  }

  /**
   * Business purpose: Compute the carry-over selection for the displayed catalog revision.
   * Business rules:
   * - Returns a selection only when at least one baseline result is still current; otherwise it returns null so the caller keeps the existing selection.
   * Execution flow:
   * 1. Read the baseline, collect the catalog candidates, match them and publish the notice counts.
   * Failure cases:
   * - Request failures return null without a notice (baseline failures surface through `isError`); an empty baseline returns null with a zero-skipped notice, and a baseline whose items are all stale, missing or changed returns null with a notice counting them as skipped.
   * Side effects:
   * - Read-only requests and local notice state.
   */
  async function start(
    expectedRevision: number,
  ): Promise<Map<string, LegalRuleListItem> | null> {
    const result = await baseline.mutateAsync().catch(() => null);
    if (!result) return null;
    if (resolveBaselineSelection(result).selected.length === 0) {
      setNotice({ selected: 0, skipped: result.items.length });
      return null;
    }
    const candidates = await collectCandidates(expectedRevision).catch(
      () => null,
    );
    if (!candidates) return null;
    const { selection, skippedCount } = buildBaselineActivationSelection(
      result,
      candidates,
    );
    if (selection.size === 0) {
      setNotice({ selected: 0, skipped: skippedCount });
      return null;
    }
    setNotice({ selected: selection.size, skipped: skippedCount });
    return selection;
  }

  return {
    start,
    notice,
    isPending: baseline.isPending,
    isError: baseline.isError,
    clearNotice,
  };
}
