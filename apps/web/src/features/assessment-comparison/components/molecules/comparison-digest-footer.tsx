import { Download } from "lucide-react";
import type { AssessmentComparison } from "@lcsp/contracts/assessment-domain";
import { buttonVariants } from "@/components/ui/button";
import type { ComparisonCopy } from "../../types/comparison.types";
import { assessmentComparisonExportHref } from "../../utils/comparison-href";

// Keep complete digests readable and copyable, including on narrow screens.
export function ComparisonDigestFooter({
  comparison,
  copy,
}: {
  comparison: AssessmentComparison;
  copy: ComparisonCopy;
}) {
  const digests = [
    [
      copy("assessment.comparison.digest.previous"),
      comparison.base.reportDigest,
    ],
    [
      copy("assessment.comparison.digest.current"),
      comparison.target.reportDigest,
    ],
    [copy("assessment.comparison.digest.lineage"), comparison.lineage.digest],
    [
      copy("assessment.comparison.digest.comparison"),
      comparison.comparisonDigest,
    ],
  ] as const;
  return (
    <footer className="space-y-3 rounded-xl border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="font-semibold">
          {copy("assessment.comparison.digest.label")}
        </h2>
        <a
          className={buttonVariants({ variant: "outline", size: "sm" })}
          href={assessmentComparisonExportHref(
            comparison.base.assessmentId,
            comparison.target.assessmentId,
          )}
          download
        >
          <Download aria-hidden="true" /> {copy("assessment.comparison.export")}
        </a>
      </div>
      {comparison.lineage.pendingReviewCount > 0 ? (
        <p className="text-sm text-status-warning">
          {copy("assessment.comparison.lineage.pending", {
            count: comparison.lineage.pendingReviewCount,
          })}
        </p>
      ) : null}
      <dl className="grid min-w-0 gap-3 md:grid-cols-2">
        {digests.map(([label, digest]) => (
          <div className="min-w-0" key={label}>
            <dt className="text-xs font-medium">{label}</dt>
            <dd className="wrap-anywhere font-mono text-xs text-muted-foreground">
              {digest}
            </dd>
          </div>
        ))}
      </dl>
    </footer>
  );
}
