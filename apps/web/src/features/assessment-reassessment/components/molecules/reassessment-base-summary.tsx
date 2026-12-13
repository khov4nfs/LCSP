"use client";

import type { ReassessmentOptions } from "@lcsp/contracts/assessment-domain";

import { useAppLocale } from "@/components/providers/locale-provider";

import { reassessmentCopy } from "../../utils/reassessment-copy";
import { shortCommit } from "../../utils/reassessment-request";

/**
 * Business purpose: Remind the customer exactly what the original assessment covered, so they can decide what to change.
 * Business rules:
 * - Shows each repository with the commit that was assessed and the legal version used; no technical identifiers.
 * Execution flow:
 * 1. Resolve the headings in the active locale. 2. List the repositories with their short commits.
 * Failure cases:
 * - None; the options view always has at least one repository.
 * Side effects:
 * - Presentational only.
 */
export function ReassessmentBaseSummary({
  options,
}: {
  options: ReassessmentOptions;
}) {
  const locale = useAppLocale();
  return (
    <section
      aria-labelledby="reassessment-base-heading"
      className="rounded-lg border border-border bg-card p-4"
    >
      <h2 id="reassessment-base-heading" className="text-sm font-semibold">
        {reassessmentCopy(locale, "assessment.reassessment.base.heading")}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {reassessmentCopy(locale, "assessment.reassessment.base.ruleSet", {
          version: options.baseRuleSet.version,
        })}
      </p>
      <ul className="mt-3 space-y-2">
        {options.repositories.map((repository) => (
          <li
            key={repository.baseRepositorySnapshotId}
            className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm"
          >
            <span className="font-medium break-all">
              {reassessmentCopy(locale, "assessment.reassessment.base.repository", {
                repository: repository.repositoryFullName,
              })}
            </span>
            <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs">
              {reassessmentCopy(locale, "assessment.reassessment.base.commit", {
                commit: shortCommit(repository.commit),
              })}
            </code>
            {repository.sourcePathPrefix ? (
              <span className="text-xs break-all text-muted-foreground">
                {reassessmentCopy(
                  locale,
                  "assessment.reassessment.repositories.sourceFolder",
                  { path: repository.sourcePathPrefix },
                )}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
