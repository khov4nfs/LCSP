import type { AssessmentReportRepositoryPresentation } from "@lcsp/contracts/assessment-report";

import { copy, formatReportEnum } from "../../utils/conversation-copy";

/**
 * Business purpose: Show the customer which repositories one report covers, which directories were checked, and how
 * much of each repository's source was visible in plain business terms without technical commits or digests.
 * Business rules:
 * - One card per pinned repository in pinned order; repository full name, inspected directory, localized scope/visibility, limitations, and evidence count remain visible.
 * - Technical identifiers (`repositoryKey`, git commit hashes, and `repositorySetDigest`) are omitted from customer views while preserved in provenance exports.
 * - A limited scope is called out per repository instead of being averaged away.
 * Execution flow:
 * 1. Render one entry per repository with its full name, inspected directory, localized scope/visibility, limitations, and evidence count.
 * Failure cases:
 * - Nothing renders for an empty list; a report always has at least one repository.
 * Side effects:
 * - None; presentation only.
 */
// Why: Customer report views previously rendered raw repositoryKey tokens, 40-char git commits, SHA-256 repositorySetDigest hashes, and canonical enum constants.
// How: Present only the human repository name, localized directory fallback, localized scope/visibility/limitation labels, and evidence count while accepting optional `repositorySetDigest` for caller compatibility.
// Invariant: Per-repository limitation boundaries remain explicit and localized across both single- and multi-repository reports.
export function ReportRepositorySet({
  repositories,
}: {
  repositories: readonly AssessmentReportRepositoryPresentation[];
  repositorySetDigest?: string;
}) {
  if (repositories.length === 0) return null;
  const labels = (key: string) => copy(`labels.${key}`);
  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
      aria-label={labels("repositories")}
      data-slot="report-repository-set"
    >
      <h2 className="text-lg font-semibold">{labels("repositories")}</h2>
      <ul className="grid gap-3 sm:grid-cols-2">
        {repositories.map((repository) => {
          const scopeText = `${formatReportEnum("labels.sourceScopeModes", repository.sourceScope.mode)} · ${formatReportEnum("labels.sourceVisibilityStates", repository.sourceScope.visibility)}`;
          const limitationText = repository.sourceScope.limitationReasons
            .map((reason) =>
              formatReportEnum("labels.limitationReasons", reason),
            )
            .join("; ");
          return (
            <li
              key={repository.repositoryKey}
              className="min-w-0 rounded-lg border border-border bg-card p-3 text-sm"
            >
              <p className="break-words font-medium">
                {repository.repositoryFullName}
              </p>
              <dl className="mt-2 grid gap-1 text-xs">
                <div>
                  <dt className="text-muted-foreground">{labels("prefix")}</dt>
                  <dd className="break-words">
                    {repository.sourcePathPrefix ?? labels("entireRepository")}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {labels("repositoryScope")}
                  </dt>
                  <dd>
                    {scopeText}
                    {limitationText ? ` (${limitationText})` : ""}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {labels("repositoryEvidence")}
                  </dt>
                  <dd>{repository.evidenceIds.length}</dd>
                </div>
              </dl>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
