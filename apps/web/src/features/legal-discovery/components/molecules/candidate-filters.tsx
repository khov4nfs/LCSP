"use client";

import { ChevronDown, RotateCcw } from "lucide-react";
import type {
  LegalDiscoveryCandidateStatus,
  LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";

import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";

import {
  CANDIDATE_STATUS_MESSAGE_KEYS,
  LEGAL_DISCOVERY_DEFAULT_FILTER,
  LEGAL_DISCOVERY_FILTER_SOURCES,
  LEGAL_DISCOVERY_FILTER_STATUSES,
  SOURCE_MESSAGE_KEYS,
} from "../../config/legal-discovery.config";
import type { CandidateFiltersProps } from "../../types/legal-discovery.types";

const t = resolveAppMessage;

// The browser supplies the picker and keyboard behavior. Both fields share the admin field styling.
const selectClassName =
  "block h-11 w-full min-w-0 appearance-none text-ellipsis rounded-lg border border-input bg-background py-2 pr-9 pl-3 text-sm font-medium text-foreground outline-none transition-colors hover:border-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50";
const chevronClassName =
  "pointer-events-none absolute inset-y-0 right-3 my-auto size-4 text-muted-foreground";

/**
 * Business purpose: Let the administrator narrow the review queue by candidate status and official source.
 * Business rules: A status is always selected. All sources means no source constraint.
 * Execution flow: 1. Show both active choices. 2. Report filter changes or restore the initial review queue.
 * Failure cases: The browser exposes only the supported status and source options.
 * Side effects: Reports selection changes to the page, which owns the list query.
 */
export function CandidateFilters({
  status,
  source,
  onStatusChange,
  onSourceChange,
  onReset,
}: CandidateFiltersProps) {
  const canReset = status !== LEGAL_DISCOVERY_DEFAULT_FILTER || source !== null;

  return (
    // Stack fields on narrow screens so the full name of the national database can fit.
    <div
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3 sm:flex-row sm:items-end sm:p-4"
      data-component="CandidateFilters"
    >
      <div className="grid min-w-0 flex-1 gap-3 sm:max-w-xl sm:grid-cols-2">
        <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">
          <span>{t("pages.legalDiscovery.filters.statusLabel")}</span>
          <span className="relative min-w-0">
            <select
              className={selectClassName}
              value={status}
              onChange={(event) =>
                onStatusChange(
                  event.currentTarget.value as LegalDiscoveryCandidateStatus,
                )
              }
            >
              {LEGAL_DISCOVERY_FILTER_STATUSES.map((option) => (
                <option key={option} value={option}>
                  {t(CANDIDATE_STATUS_MESSAGE_KEYS[option])}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" className={chevronClassName} />
          </span>
        </label>
        <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">
          <span>{t("pages.legalDiscovery.filters.sourceLabel")}</span>
          <span className="relative min-w-0">
            <select
              className={selectClassName}
              value={source ?? ""}
              onChange={(event) =>
                onSourceChange(
                  (event.currentTarget.value as LegalDiscoverySource) || null,
                )
              }
            >
              <option value="">
                {t("pages.legalDiscovery.filters.allSources")}
              </option>
              {LEGAL_DISCOVERY_FILTER_SOURCES.map((option) => (
                <option key={option} value={option}>
                  {t(SOURCE_MESSAGE_KEYS[option])}
                </option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" className={chevronClassName} />
          </span>
        </label>
      </div>
      <Button
        type="button"
        variant="ghost"
        className="h-11 self-start px-3 text-muted-foreground sm:self-end"
        disabled={!canReset}
        onClick={onReset}
      >
        <RotateCcw aria-hidden="true" />
        {t("pages.legalDiscovery.filters.reset")}
      </Button>
    </div>
  );
}
