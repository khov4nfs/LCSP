"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { LegalRuleListItem } from "@lcsp/contracts/legal-rule-catalog";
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
 * 2. Mount `AssessmentRuleImportPanel` with target catalog revision, live catalog rules, and current active Rule Set identity.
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
  activeRuleSetVersionId,
  activeRuleSetVersion,
  activeRuleSetCount,
  liveRules,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalogId: string;
  catalogRevision: number;
  legalSourceVersionId?: string | null;
  activeRuleSetVersionId?: string | null;
  activeRuleSetVersion?: string | null;
  activeRuleSetCount?: number | null;
  liveRules?: readonly LegalRuleListItem[];
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(value) => !busy && onOpenChange(value)}>
      <DialogContent className="max-h-dvh overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="flex shrink-0 flex-col gap-1.5 border-b px-4 py-3 pr-12 sm:px-6 sm:py-5 sm:pr-14">
          <DialogTitle className="text-lg sm:text-2xl">{t("importDialogTitle")}</DialogTitle>
          <DialogDescription className="text-xs sm:text-sm">
            {t("importDialogDescription")}
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <AssessmentRuleImportPanel
            catalogId={catalogId}
            catalogRevision={catalogRevision}
            legalSourceVersionId={legalSourceVersionId}
            activeRuleSetVersionId={activeRuleSetVersionId}
            activeRuleSetVersion={activeRuleSetVersion}
            activeRuleSetCount={activeRuleSetCount}
            liveRules={liveRules}
            onClose={() => onOpenChange(false)}
            onBusyChange={setBusy}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
