import { TriangleAlert } from "lucide-react";
import type { AssessmentComparison } from "@lcsp/contracts/assessment-domain";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { ComparisonCopy } from "../../types/comparison.types";

// A different legal basis or rule scope qualifies the summary before readers see the verdict counts.
export function ComparisonScopeNotice({
  scope,
  copy,
}: {
  scope: AssessmentComparison["scope"];
  copy: ComparisonCopy;
}) {
  if (scope.equivalent) return null;
  return (
    <Alert className="border-status-warning/40">
      <TriangleAlert aria-hidden="true" className="text-status-warning" />
      <AlertTitle>{copy("assessment.comparison.scope.heading")}</AlertTitle>
      <AlertDescription className="min-w-0">
        <p>{copy("assessment.comparison.scope.notEquivalent")}</p>
        {!scope.sameRuleSet ? (
          <p>{copy("assessment.comparison.scope.differentRuleSet")}</p>
        ) : null}
        <dl className="grid gap-2 sm:grid-cols-2">
          {scope.onlyInBaseScope.length ? (
            <div>
              <dt className="font-medium">
                {copy("assessment.comparison.scope.onlyBase")}
              </dt>
              <dd className="wrap-anywhere">
                {scope.onlyInBaseScope.join(", ")}
              </dd>
            </div>
          ) : null}
          {scope.onlyInTargetScope.length ? (
            <div>
              <dt className="font-medium">
                {copy("assessment.comparison.scope.onlyTarget")}
              </dt>
              <dd className="wrap-anywhere">
                {scope.onlyInTargetScope.join(", ")}
              </dd>
            </div>
          ) : null}
        </dl>
        <p>{copy("assessment.comparison.statutoryNotice")}</p>
      </AlertDescription>
    </Alert>
  );
}
