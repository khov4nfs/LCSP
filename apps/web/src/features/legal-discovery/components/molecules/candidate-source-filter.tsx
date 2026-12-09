"use client";

import type { LegalDiscoverySource } from "@lcsp/contracts/legal-discovery";

import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";

import {
  LEGAL_DISCOVERY_FILTER_SOURCES,
  SOURCE_MESSAGE_KEYS,
} from "../../config/legal-discovery.config";

const t = resolveAppMessage;

type CandidateSourceFilterProps = {
  /** The chosen source, or null for all sources. */
  value: LegalDiscoverySource | null;
  onChange: (source: LegalDiscoverySource | null) => void;
};

/**
 * Business purpose: Let an administrator look at the laws found in one official source, or in all of them,
 * which matters once a backfill has offered many documents.
 *
 * Business rules:
 * - "All sources" is the default; each source is labelled with its plain name.
 *
 * Execution flow:
 * 1. Render an "all" toggle and one toggle per source, marking the current one pressed.
 *
 * Failure cases:
 * - None.
 *
 * Side effects:
 * - None; the choice is reported through `onChange`.
 */
export function CandidateSourceFilter({ value, onChange }: CandidateSourceFilterProps) {
  return (
    <div
      role="group"
      aria-label={t("pages.legalDiscovery.filters.sourceLabel")}
      className="flex flex-wrap items-center gap-2"
    >
      <Button
        type="button"
        size="sm"
        variant={value === null ? "default" : "outline"}
        aria-pressed={value === null}
        onClick={() => onChange(null)}
      >
        {t("pages.legalDiscovery.filters.allSources")}
      </Button>
      {LEGAL_DISCOVERY_FILTER_SOURCES.map((source) => (
        <Button
          key={source}
          type="button"
          size="sm"
          variant={source === value ? "default" : "outline"}
          aria-pressed={source === value}
          onClick={() => onChange(source)}
        >
          {t(SOURCE_MESSAGE_KEYS[source])}
        </Button>
      ))}
    </div>
  );
}
