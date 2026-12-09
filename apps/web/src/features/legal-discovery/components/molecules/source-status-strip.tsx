"use client";

import type { JobState } from "@lcsp/contracts/legal-discovery";

import { resolveAppMessage } from "@/lib/i18n";

import {
  JOB_KIND_MESSAGE_KEYS,
  SOURCE_MESSAGE_KEYS,
} from "../../config/legal-discovery.config";
import {
  failureCodeLabel,
  formatDiscoveryTimestamp,
} from "../../utils/legal-discovery-display";

const t = resolveAppMessage;

/**
 * Business purpose: Let administrators see at a glance whether each official source is being read, when it
 * last worked, and what last went wrong.
 *
 * Business rules:
 * - One line per source and job: the last successful run, or "not run yet".
 * - A problem is shown only while it is newer than the last success; otherwise the job reads as healthy.
 * - Read-only: the schedule is deploy-time configuration, not edited here.
 *
 * Execution flow:
 * 1. For each job state, render the source and job names and the last successful run.
 * 2. Add the plain-language problem when the last failure is newer than the last success.
 *
 * Failure cases:
 * - An unknown failure code is shown as generic copy, never as the raw code.
 *
 * Side effects:
 * - None.
 */
export function SourceStatusStrip({ items }: { items: readonly JobState[] }) {
  if (items.length === 0) return null;
  return (
    <section
      aria-label={t("pages.legalDiscovery.sourceStatus.title")}
      className="flex flex-col gap-2 rounded-lg border bg-card p-4"
      data-component="SourceStatusStrip"
    >
      <h2 className="text-sm font-semibold">{t("pages.legalDiscovery.sourceStatus.title")}</h2>
      <ul className="flex flex-col gap-1 text-sm">
        {items.map((job) => {
          const failureIsCurrent =
            job.lastFailureAt !== null &&
            (job.lastSuccessAt === null || job.lastFailureAt > job.lastSuccessAt);
          return (
            <li key={`${job.source}:${job.jobKind}`} className="flex flex-wrap gap-x-3">
              <span className="font-medium">
                {t(SOURCE_MESSAGE_KEYS[job.source])} · {t(JOB_KIND_MESSAGE_KEYS[job.jobKind])}
              </span>
              <span className="text-muted-foreground">
                {t("pages.legalDiscovery.sourceStatus.lastSuccess")}:{" "}
                {job.lastSuccessAt
                  ? formatDiscoveryTimestamp(job.lastSuccessAt)
                  : t("pages.legalDiscovery.sourceStatus.neverRun")}
              </span>
              {failureIsCurrent && job.lastFailureAt ? (
                <span className="text-status-danger">
                  {t("pages.legalDiscovery.sourceStatus.lastFailure")}:{" "}
                  {formatDiscoveryTimestamp(job.lastFailureAt)} — {failureCodeLabel(job.lastFailureCode)}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
