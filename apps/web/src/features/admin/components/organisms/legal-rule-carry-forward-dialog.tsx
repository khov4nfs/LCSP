"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { LegalRuleCarryForwardPanel } from "./legal-rule-carry-forward-panel";

/**
 * Business purpose: Present the carry-forward workflow in a modal over the catalog.
 *
 * Business rules:
 * - The dialog cannot be dismissed while a check or a real run is in flight, so a late result never lands on a closed screen.
 *
 * Execution flow:
 * 1. Render the title.
 * 2. Mount the carry-forward panel for the target catalog.
 *
 * Failure cases:
 * - Failures stay visible inside the panel.
 *
 * Side effects:
 * - Tracks local busy state to lock closing during requests.
 */
export function LegalRuleCarryForwardDialog({
  open,
  onOpenChange,
  catalogId,
  baseOptions,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalogId: string;
  baseOptions: ReadonlyArray<{ value: string; label: string }>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(value) => !busy && onOpenChange(value)}>
      <DialogContent className="max-h-[85dvh] sm:max-w-2xl">
        <DialogHeader className="flex flex-col gap-1.5 border-b pb-4">
          <DialogTitle>{t("carryForward.title")}</DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <LegalRuleCarryForwardPanel
            catalogId={catalogId}
            baseOptions={baseOptions}
            onClose={() => onOpenChange(false)}
            onBusyChange={setBusy}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
