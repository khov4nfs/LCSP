"use client";

import type { LegalDiscoveryCandidateStatus } from "@lcsp/contracts/legal-discovery";

import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";

import {
  CANDIDATE_STATUS_MESSAGE_KEYS,
  LEGAL_DISCOVERY_FILTER_STATUSES,
} from "../../config/legal-discovery.config";

const t = resolveAppMessage;

type CandidateStatusFilterProps = {
  value: LegalDiscoveryCandidateStatus;
  onChange: (status: LegalDiscoveryCandidateStatus) => void;
};

/**
 * Business purpose: Let an administrator switch between the review queue and the other candidate lists
 * (filtered out, failed, added, dismissed).
 *
 * Business rules:
 * - The review queue is the default; each choice is labelled with the localized status name.
 *
 * Execution flow:
 * 1. Render one toggle per filterable status, marking the current one pressed.
 *
 * Failure cases:
 * - None.
 *
 * Side effects:
 * - None; the choice is reported through `onChange`.
 */
export function CandidateStatusFilter({ value, onChange }: CandidateStatusFilterProps) {
  return (
    <div
      role="group"
      aria-label={t("pages.legalDiscovery.filters.statusLabel")}
      className="flex flex-wrap items-center gap-2"
    >
      {LEGAL_DISCOVERY_FILTER_STATUSES.map((status) => (
        <Button
          key={status}
          type="button"
          size="sm"
          variant={status === value ? "default" : "outline"}
          aria-pressed={status === value}
          onClick={() => onChange(status)}
        >
          {t(CANDIDATE_STATUS_MESSAGE_KEYS[status])}
        </Button>
      ))}
    </div>
  );
}
