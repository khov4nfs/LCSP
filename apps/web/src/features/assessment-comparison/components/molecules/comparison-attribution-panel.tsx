import {
  CHANGE_FACTORS,
  CHANGE_FACTOR_STATES,
  type AssessmentComparison,
} from "@lcsp/contracts/assessment-domain";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { ComparisonCopy } from "../../types/comparison.types";

// Always explain the limits of attribution, including when a sole candidate is available.
export function ComparisonAttributionPanel({
  attribution,
  copy,
}: {
  attribution: AssessmentComparison["attribution"];
  copy: ComparisonCopy;
}) {
  return (
    <section aria-labelledby="comparison-attribution">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 id="comparison-attribution">
              {copy("assessment.comparison.attribution.heading")}
            </h2>
          </CardTitle>
          <CardDescription>
            {copy("assessment.comparison.attribution.noCause")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {attribution.soleCandidate ? (
            <p className="text-sm font-medium">
              {copy("assessment.comparison.attribution.sole", {
                factor: copy(
                  `assessment.comparison.factor.${attribution.soleCandidate}`,
                ),
              })}
            </p>
          ) : null}
          <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
            {Object.values(CHANGE_FACTORS).map((factor) => (
              <div
                key={factor}
                className="flex items-center justify-between gap-2 rounded-md border border-border p-2 text-sm"
              >
                <dt>{copy(`assessment.comparison.factor.${factor}`)}</dt>
                <dd>
                  <Badge
                    variant={
                      attribution.factors[factor] ===
                      CHANGE_FACTOR_STATES.CHANGED
                        ? "default"
                        : "secondary"
                    }
                  >
                    {copy(
                      `assessment.comparison.factorState.${attribution.factors[factor]}`,
                    )}
                  </Badge>
                </dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </section>
  );
}
