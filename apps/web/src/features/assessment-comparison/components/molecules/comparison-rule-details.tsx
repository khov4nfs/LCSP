import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, ChevronDown } from "lucide-react";
import {
  RULE_COMPARISON_VERDICTS,
  type RuleComparison,
} from "@lcsp/contracts/assessment-domain";
import { revealHiddenText } from "@lcsp/contracts/shared";
import { stripSerializedFindingReferences } from "@/features/assessment-runtime/utils/finding-narrative";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { COMPARISON_TRANSITION_TONES } from "../../config/comparison.config";
import type {
  ComparisonCopy,
  ComparisonReportPair,
} from "../../types/comparison.types";
import { ComparisonDetailRow } from "./comparison-detail-row";
import { verdictChanged } from "../../utils/comparison-view";
import {
  ComparisonApplicabilityFindings,
  ComparisonCriterionResults,
} from "./comparison-run-findings";
import {
  ComparisonRuleVersionHeader,
  ComparisonRuleVersionStatus,
  useComparisonRuleVersion,
} from "./comparison-rule-version";

// Read only the selected pair and use one shared row for each kind of result.
export function ComparisonRuleDetails({
  rule,
  reports,
  copy,
  onBack,
}: {
  rule: RuleComparison;
  reports: ComparisonReportPair;
  copy: ComparisonCopy;
  onBack: () => void;
}) {
  const base = useComparisonRuleVersion(
    reports.base,
    rule.previousRuleId,
    rule.previousDecisionId,
    rule.previousVerdict,
  );
  const target = useComparisonRuleVersion(
    reports.target,
    rule.currentRuleId,
    rule.currentDecisionId,
    rule.currentVerdict,
  );
  const beforeLabel = copy("assessment.comparison.previousLabel");
  const afterLabel = copy("assessment.comparison.currentLabel");
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    // On mobile the detail replaces the list; desktop keyboard focus stays with its sidebar choice.
    if (!window.matchMedia("(min-width: 1024px)").matches)
      heading.current?.focus();
    else heading.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const empty = (
    <p className="text-muted-foreground">
      {copy("assessment.comparison.ruleDetails.emptySection")}
    </p>
  );
  // Both snapshots may contain copied tool metadata; the evidence row uses structured data.
  const renderRationale = (version: typeof base) =>
    version.detail ? (
      <p className="whitespace-pre-wrap">
        {revealHiddenText(
          stripSerializedFindingReferences(version.detail.rationale),
        )}
      </p>
    ) : (
      <ComparisonRuleVersionStatus version={version} copy={copy} />
    );
  const renderRow = (
    title: string,
    render: (version: typeof base) => ReactNode,
  ) => (
    <ComparisonDetailRow
      title={title}
      beforeLabel={beforeLabel}
      afterLabel={afterLabel}
      before={render(base) ?? empty}
      after={render(target) ?? empty}
    />
  );
  const hasDetails = !!(base.detail || target.detail);

  return (
    <article
      id="comparison-rule-detail"
      aria-labelledby="comparison-selected-rule"
      className="min-w-0 rounded-lg border bg-card"
    >
      <header className="space-y-2 p-3 sm:p-4">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onBack}
          className="lg:hidden"
        >
          <ArrowLeft aria-hidden="true" />{" "}
          {copy("assessment.comparison.ruleDetails.backToRules")}
        </Button>
        <h3
          id="comparison-selected-rule"
          ref={heading}
          tabIndex={-1}
          className="wrap-break-word text-lg font-semibold"
        >
          {rule.concept}
        </h3>
        {verdictChanged(rule) !== null ? (
          <Badge
            variant="outline"
            className={COMPARISON_TRANSITION_TONES.UNCHANGED}
          >
            {copy(
              verdictChanged(rule)
                ? "assessment.comparison.verdictChanged"
                : "assessment.comparison.verdictUnchanged",
            )}
          </Badge>
        ) : null}
        {rule.notComparableReason ? (
          <p className="text-sm text-muted-foreground">
            {copy(`assessment.comparison.reason.${rule.notComparableReason}`)}
          </p>
        ) : null}
      </header>
      <div className="grid grid-cols-2 divide-x border-t bg-muted/20">
        <div className="min-w-0 p-3 sm:p-4">
          <ComparisonRuleVersionHeader
            version={base}
            label={beforeLabel}
            copy={copy}
          />
        </div>
        <div className="min-w-0 p-3 sm:p-4">
          <ComparisonRuleVersionHeader
            version={target}
            label={afterLabel}
            copy={copy}
          />
        </div>
      </div>
      {renderRow(
        copy("assessment.comparison.ruleDetails.rationale"),
        renderRationale,
      )}
      {base.detail?.applicabilityFindings.length ||
      target.detail?.applicabilityFindings.length
        ? renderRow(
            copy("assessment.comparison.ruleDetails.applicability"),
            ({ detail }) =>
              detail?.applicabilityFindings.length ? (
                <ComparisonApplicabilityFindings
                  findings={detail.applicabilityFindings}
                  copy={copy}
                />
              ) : null,
          )
        : null}
      {hasDetails
        ? renderRow(
            copy("assessment.comparison.ruleDetails.criteria"),
            ({ detail, verdict }) =>
              detail &&
              (detail.criteria.length ||
                verdict === RULE_COMPARISON_VERDICTS.NOT_APPLICABLE) ? (
                <ComparisonCriterionResults
                  criteria={detail.criteria}
                  verdict={verdict}
                  copy={copy}
                />
              ) : null,
          )
        : null}
      {base.detail?.findings.length || target.detail?.findings.length
        ? renderRow(
            copy("assessment.comparison.ruleDetails.observedFacts"),
            ({ detail }) =>
              detail?.findings.length ? (
                <ul className="list-disc space-y-1 pl-4">
                  {[...new Set(detail.findings)].map((finding) => (
                    <li key={finding}>{revealHiddenText(finding)}</li>
                  ))}
                </ul>
              ) : null,
          )
        : null}
      {hasDetails
        ? renderRow(
            copy("assessment.comparison.ruleDetails.evidence"),
            ({ detail }) =>
              detail ? (
                detail.evidence.length ? (
                  <ul className="list-disc space-y-1 pl-4">
                    {detail.evidence.map(
                      ({ evidenceId, repository, safeLocator }) => (
                        <li key={evidenceId}>
                          {repository ? (
                            <span className="font-medium">
                              {revealHiddenText(repository)} ·{" "}
                            </span>
                          ) : null}
                          {safeLocator
                            ? revealHiddenText(safeLocator)
                            : copy(
                                "assessment.comparison.ruleDetails.evidenceLocationUnavailable",
                              )}
                        </li>
                      ),
                    )}
                  </ul>
                ) : (
                  <p className="text-muted-foreground">
                    {copy("assessment.comparison.ruleDetails.noEvidence")}
                  </p>
                )
              ) : null,
          )
        : null}
      {hasDetails
        ? renderRow(
            copy("assessment.comparison.ruleDetails.citations"),
            ({ detail }) =>
              detail?.legalReferences.length ? (
                <ul className="list-disc space-y-1 pl-4">
                  {detail.legalReferences.map((reference) => (
                    <li key={JSON.stringify(reference)}>
                      {revealHiddenText(reference.documentId)} ·{" "}
                      {revealHiddenText(reference.locator)}
                    </li>
                  ))}
                </ul>
              ) : null,
          )
        : null}
      {hasDetails ? (
        <Collapsible className="border-t">
          <CollapsibleTrigger className="w-full justify-between px-3 py-2 text-sm font-medium sm:px-4">
            {copy("assessment.comparison.ruleDetails.rule")}
            <ChevronDown
              aria-hidden="true"
              className="size-4 shrink-0 transition-transform group-data-panel-open:rotate-180"
            />
          </CollapsibleTrigger>
          <CollapsiblePanel className="grid grid-cols-2 divide-x border-t text-sm">
            {[base.detail, target.detail].map((detail, index) => (
              <div
                key={index}
                role="group"
                aria-label={index === 0 ? beforeLabel : afterLabel}
                className="min-w-0 space-y-2 p-3 wrap-anywhere sm:p-4"
              >
                {detail ? (
                  <>
                    <p className="font-medium">
                      {revealHiddenText(detail.concept)}
                    </p>
                    <p className="whitespace-pre-wrap">
                      {revealHiddenText(detail.legalIntent)}
                    </p>
                    {detail.applicabilityGuidance ? (
                      <p className="whitespace-pre-wrap text-muted-foreground">
                        {revealHiddenText(detail.applicabilityGuidance)}
                      </p>
                    ) : null}
                    {[...new Set(detail.requirements)].map((requirement) => (
                      <p key={requirement} className="whitespace-pre-wrap">
                        {revealHiddenText(requirement)}
                      </p>
                    ))}
                  </>
                ) : (
                  empty
                )}
              </div>
            ))}
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </article>
  );
}
