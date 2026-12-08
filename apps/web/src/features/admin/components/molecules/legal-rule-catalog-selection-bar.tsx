"use client";

import { XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppLocale } from "@/components/providers/locale-provider";
import { formatAppMessage } from "@/lib/i18n";
import { LEGAL_RULE_WORKFLOW_MODE_CONFIG } from "../../config/legal-rule-catalog.config";
import type { LegalRuleCatalogSelectionBarProps } from "../../types/legal-rule-catalog.types";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";

/**
 * Business purpose: Keep the catalog-wide selection and its single next action reachable while the Admin browses documents.
 *
 * Business rules:
 * - It is shown only when the active mode has a catalog-wide selection, and acts on that mode alone.
 * - Submitting or clearing here never touches the other mode's selection or any document-scoped action.
 *
 * Execution flow:
 * 1. Show the localized selected count for the whole catalog.
 * 2. Offer clearing the selection and submitting it for preparation or activation.
 *
 * Failure cases:
 * - Submit is disabled while a request is running or when the parent reports the selection cannot be submitted.
 *
 * Side effects:
 * - Read-only presentation; clear and submit are delegated to the parent.
 */
export function LegalRuleCatalogSelectionBar({
  mode,
  count,
  disabled,
  canSubmit,
  onClear,
  onSubmit,
}: LegalRuleCatalogSelectionBarProps) {
  const locale = useAppLocale();
  const config = LEGAL_RULE_WORKFLOW_MODE_CONFIG[mode];
  return (
    <section
      aria-label={t("catalogWideActions")}
      className="sticky bottom-4 z-10 flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border bg-card p-3 shadow-lg"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{t("catalogWideActions")}</h3>
        <Badge role="status" variant="secondary" className="tabular-nums">
          {formatAppMessage("pages.legalRuleCatalog.catalogSelectedCount", {
            count: count.toLocaleString(locale),
          })}
        </Badge>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={onClear}
        >
          <XIcon className="mr-1.5 size-4" />
          {t(config.clear)}
        </Button>
        <Button
          size="sm"
          variant={config.variant}
          aria-label={t(config.submitLabel)}
          disabled={disabled || !canSubmit}
          onClick={onSubmit}
        >
          {t(config.submit)}
        </Button>
      </div>
    </section>
  );
}
