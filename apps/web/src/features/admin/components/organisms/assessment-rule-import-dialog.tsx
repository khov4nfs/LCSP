"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { AssessmentRuleImportPanel } from "./assessment-rule-import-panel";

/**
 * Business purpose: Present the unified 3-step JSON Import and Explicit Activation workflow inside the catalog modal (Figma Frame 114).
 *
 * Business rules:
 * - Prevents accidental dismissal while a dry-run check, import write, or Rule Set activation mutation is in flight.
 *
 * Execution flow:
 * 1. Render dialog header and description.
 * 2. Mount `AssessmentRuleImportPanel` with target catalog revision and current active Rule Set context.
 *
 * Failure cases:
 * - Validation, dry-run, import, and activation failures remain visible inside the panel.
 *
 * Side effects:
 * - Tracks local busy state to lock modal close during requests.
 */
export function AssessmentRuleImportDialog({
  open,
  onOpenChange,
  catalogId,
  catalogRevision,
  legalSourceVersionId,
  activeRuleSetVersion,
  activeRuleSetCount,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalogId: string;
  catalogRevision: number;
  legalSourceVersionId?: string | null;
  activeRuleSetVersion?: string | null;
  activeRuleSetCount?: number | null;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(value) => !busy && onOpenChange(value)}>
      <DialogContent className="max-h-dvh overflow-y-auto sm:max-w-3xl">
        <DialogHeader className="flex flex-col gap-1.5 border-b pb-4">
          <DialogTitle>{t("importDialogTitle")}</DialogTitle>
          <DialogDescription>{t("importDialogDescription")}</DialogDescription>
        </DialogHeader>
        <AssessmentRuleImportPanel
          catalogId={catalogId}
          catalogRevision={catalogRevision}
          legalSourceVersionId={legalSourceVersionId}
          activeRuleSetVersion={activeRuleSetVersion}
          activeRuleSetCount={activeRuleSetCount}
          onClose={() => onOpenChange(false)}
          onBusyChange={setBusy}
        />
      </DialogContent>
    </Dialog>
  );
}
