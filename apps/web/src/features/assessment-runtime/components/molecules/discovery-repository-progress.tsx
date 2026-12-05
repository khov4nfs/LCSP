"use client";

import {
  ASSESSMENT_DISCOVERY_RUN_STATUSES,
  type AssessmentDiscoveryRunView,
} from "@lcsp/contracts/assessment-domain";
import { Button } from "@/components/ui/button";

import { DISCOVERY_RUN_STATUS_COPY_KEYS } from "../../config/discovery-run-status-copy";
import { copy } from "../../utils/conversation-copy";

/**
 * Business purpose: Show the customer how far the source scan of each pinned repository has come and let them
 * choose whose results to review.
 * Business rules:
 * - One row per repository run, in the order the repositories were pinned; the status is the API's, never inferred.
 * - Choosing a repository only changes what is displayed; it never starts a scan or selects an audit rule.
 * Execution flow:
 * 1. Announce the selected repository's active phase and render repository controls for batches.
 * 2. Mark the viewed repository and report a pick to the parent.
 * Failure cases:
 * - Settled runs leave findings and failure feedback to the overview.
 * Side effects:
 * - None beyond calling the supplied selection callback.
 */
export function DiscoveryRepositoryProgress({
  runs,
  viewedKey,
  onView,
}: {
  runs: readonly AssessmentDiscoveryRunView[];
  viewedKey: string | null;
  onView: (repositoryKey: string) => void;
}) {
  const viewedRun =
    runs.find((run) => (run.repositoryKey ?? run.runId) === viewedKey) ??
    runs[0];
  // Keep one live region mounted so polling can announce a phase change for the viewed run.
  const message =
    viewedRun?.status === ASSESSMENT_DISCOVERY_RUN_STATUSES.queued
      ? copy("ruleAudit.discovery.queuedMessage")
      : viewedRun?.status === ASSESSMENT_DISCOVERY_RUN_STATUSES.running
        ? copy("ruleAudit.discovery.scanMessage")
        : null;
  return (
    <>
      <div role="status" className="flex items-start gap-3 text-sm">
        {viewedRun && viewedRun.status !== ASSESSMENT_DISCOVERY_RUN_STATUSES.completed ? (
          <>
            {/* Keep static status dot for non-running states; place running spinner to the right of the status label. */}
            {viewedRun.status !== ASSESSMENT_DISCOVERY_RUN_STATUSES.running ? (
              <span
                aria-hidden="true"
                className="mt-1 size-2.5 shrink-0 rounded-full bg-current text-muted-foreground"
              />
            ) : null}
            <div className="min-w-0 space-y-1">
              <p className="inline-flex items-center gap-2 font-medium">
                <span>{copy(DISCOVERY_RUN_STATUS_COPY_KEYS[viewedRun.status])}</span>
                {viewedRun.status === ASSESSMENT_DISCOVERY_RUN_STATUSES.running ? (
                  <span
                    aria-hidden="true"
                    className="size-4 shrink-0 animate-spin rounded-full border-2 border-primary/25 border-t-primary motion-reduce:animate-none"
                  />
                ) : null}
              </p>
              {message ? <p className="text-muted-foreground">{message}</p> : null}
            </div>
          </>
        ) : null}
      </div>
      {runs.length > 1 ? (
        <section
          aria-label={copy("ruleAudit.discovery.repositories")}
          className="space-y-2"
          data-slot="discovery-repository-progress"
        >
          <p className="font-medium">
            {copy("ruleAudit.discovery.repositories")}
          </p>
          <ul className="flex flex-wrap gap-2">
            {runs.map((run) => {
              const key = run.repositoryKey ?? run.runId;
              return (
                <li key={run.runId}>
                  <Button
                    type="button"
                    variant={key === viewedKey ? "secondary" : "outline"}
                    size="sm"
                    aria-pressed={key === viewedKey}
                    aria-label={copy("ruleAudit.discovery.showRepository", {
                      repository: key,
                    })}
                    onClick={() => onView(key)}
                  >
                    {key}{run.status !== ASSESSMENT_DISCOVERY_RUN_STATUSES.completed ? ` · ${copy(DISCOVERY_RUN_STATUS_COPY_KEYS[run.status])}` : null}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </>
  );
}
