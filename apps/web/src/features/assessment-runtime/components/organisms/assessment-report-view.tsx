"use client";

// Reveal controls only in rendered text so stored content and action identities stay intact.
import { revealHiddenText } from "@lcsp/contracts/shared";

import { formatRepositoryDocumentSafeLocator, type RepositoryDocumentEvidencePayload } from "@lcsp/contracts/assessment-domain";
import Link from "next/link";
import { ArrowLeftIcon, FileTextIcon } from "lucide-react";
import {
  ARTIFACT_LIFECYCLE_STATES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_ARTIFACT_KINDS,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_FINAL_REPORT_V2_SCHEMA_VERSION,
  ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
  ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION,
} from "@lcsp/contracts/assessment-domain";
import {
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES,
  ASSESSMENT_REPORT_SUMMARY_STATEMENTS,
  hasOnlyCompliantOrNotApplicableOutcomes,
  reportApplicabilityNote,
  stripSerializedFindingReferences,
  buildAssessmentReportPresentation,
  type AssessmentReportV1Presentation,
  type AssessmentReportV2Presentation,
  type AssessmentReportV3Presentation,
  type AssessmentReportV4Presentation,
} from "@lcsp/contracts/assessment-report";
import { legalDocumentDisplayName } from "@lcsp/contracts/legal-source";
import {
  buildRepositorySourceLink,
  type CredentialProvider,
} from "@lcsp/contracts/github-integration";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { LoadingText } from "@/components/atoms/loading-text";
import { StatusBadge, STATUS_BADGE_TONES } from "@/components/atoms/status-badge";
import {
  useAssessmentDetailQuery,
  useAssessmentReportQuery,
  useGenerateAssessmentFinalReportMutation,
  useRepositorySetupQuery,
} from "@/lib/api/assessment-domain-queries";
import { useRuleAuditCatalogQuery } from "@/lib/api/rule-audit-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import {
  COMPLIANCE_OUTCOME_TONES,
  UNDETERMINED_OUTCOME_TONE,
} from "../../config/finding-outcome.config";
import {
  copy,
  formatReportEnum,
  formatReportVersionLabel,
} from "../../utils/conversation-copy";
import { formatHumanReadableLocator } from "../../utils/legal-rule-presentation";
import type { FindingNarrativeContext } from "../../utils/finding-narrative";
import {
  resolveSourceContextsByKey,
  type LiveEvidenceSourceContext,
} from "../../utils/repository-source-context";
import {
  resolveReportRuleContext,
  type CatalogRuleEntry,
} from "../../utils/report-rule-context";
import {
  AgentLogDownloadLink,
  AssessmentReportActions,
} from "../molecules/assessment-report-actions";
import { ReassessmentHistoryList } from "@/features/assessment-reassessment/components/molecules/reassessment-history-list";
import { ReassessmentOriginBanner } from "@/features/assessment-reassessment/components/molecules/reassessment-origin-banner";
import { CriterionGapNotice } from "../molecules/criterion-gap-notice";
import { FindingNarrativeText } from "../molecules/finding-narrative-text";
import { ReportApplicabilityGuidance } from "../molecules/report-applicability-guidance";
import { ReportRepositorySet } from "../molecules/report-repository-set";
import {
  ReportRiskSection,
  formatObligationRiskLabel,
} from "../molecules/report-risk-section";

// Format related legal contexts using localized relation kinds and readable legal citations instead of raw requirement IDs.
function formatRelatedLegalContexts(
  contexts: AssessmentReportV3Presentation["obligationCatalog"][number]["relatedLegalContexts"],
): string {
  return contexts
    .map((ctx) => {
      const kindLabel = formatReportEnum(
        "labels.contextRelationKinds",
        ctx.kind,
      );
      const sources = ctx.sourceRefs
        .map((source) => {
          const docName = legalDocumentDisplayName(
            source.documentId,
            source.documentTitle,
          );
          const locator = source.locator
            ? formatHumanReadableLocator(source.locator)
            : "";
          return locator ? `${docName} (${locator})` : docName;
        })
        .join(", ");
      return sources ? `${kindLabel}: ${sources}` : kindLabel;
    })
    .join("; ");
}

type ReportSourceContext = {
  provider: CredentialProvider;
  canonicalRepositoryUrl: string;
  commitSha: string;
  snapshotId?: string;
};

/**
 * Business purpose: Bind an assessment report to the exact repository snapshot that supplied its source evidence.
 * Business rules: The setup connection, snapshot, report snapshot ID, provider, repository full name and pinned commit must agree before links are made.
 * Execution flow: 1. Read the current authorized setup projection. 2. Compare its snapshot identity to the report traceability fields. 3. Return only canonical provider context when every identity field matches.
 * Failure cases: Missing, disconnected, stale, or contradictory setup metadata returns null and leaves report evidence internal.
 * Side effects: Pure projection of already fetched assessment metadata; no source or report data is changed.
 */
function resolveReportSourceContext(
  setup: ReturnType<typeof useRepositorySetupQuery>["data"],
  repositorySnapshotId: string,
  commitSha: string,
): ReportSourceContext | null {
  const connection = setup?.connection;
  const snapshot = setup?.snapshot;
  if (
    !connection?.canonicalRepositoryUrl ||
    !snapshot ||
    snapshot.id !== repositorySnapshotId ||
    snapshot.assessmentId !== setup?.assessmentId ||
    snapshot.connectionId !== connection.connectionId ||
    snapshot.provider !== connection.provider ||
    snapshot.repositoryFullName !== connection.repositoryFullName ||
    snapshot.commitSha !== commitSha
  ) {
    return null;
  }
  return {
    provider: connection.provider,
    canonicalRepositoryUrl: connection.canonicalRepositoryUrl,
    commitSha: snapshot.commitSha,
    snapshotId: snapshot.id,
  };
}

/**
 * Business purpose: Render a persisted evidence locator as a safe provider link when pinned repository provenance is available.
 * Business rules: Only repository-source evidence with a canonical path and positive ordered line range can link; other evidence and invalid provenance remain plain text.
 * Execution flow: 1. Parse the stored path and line range. 2. Ask the shared source-link builder to validate and construct the provider URL. 3. Render the locator with that URL or as internal text.
 * Failure cases: Missing context, malformed locator, or rejected path returns a code label without an external URL.
 * Side effects: Opens an external source page only when the user follows the generated link; evidence remains unchanged.
 */
function EvidenceSourceLocator({
  evidenceType,
  safeLocator,
  sourceContext,
  documentProvenance,
}: {
  evidenceType: string;
  safeLocator: string | null;
  sourceContext: ReportSourceContext | null;
  documentProvenance?: RepositoryDocumentEvidencePayload;
}) {
  if (!safeLocator) return null;
  const match = /^(.+):([1-9]\d*)-([1-9]\d*)$/u.exec(safeLocator);
  const href = documentProvenance && evidenceType === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT && sourceContext?.snapshotId === documentProvenance.snapshotId && safeLocator === formatRepositoryDocumentSafeLocator(documentProvenance)
    ? buildRepositorySourceLink({ ...sourceContext, path: documentProvenance.path })
    : evidenceType === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE &&
    match &&
    sourceContext
      ? buildRepositorySourceLink({
          ...sourceContext,
          path: match[1],
          startLine: Number(match[2]),
          endLine: Number(match[3]),
        })
      : null;
  return href ? (
    <a
      className="underline"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      <code className="break-all text-xs">{revealHiddenText(safeLocator)}</code>
    </a>
  ) : (
    <code className="break-all text-xs">{revealHiddenText(safeLocator)}</code>
  );
}

function Field({
  label,
  value,
}: {
  label: string;
  value: string | number | null;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{revealHiddenText(label)}</dt>
      <dd className="break-words text-sm">
        {/* Field also receives plain narrative strings through its ReactNode contract. */}
        {typeof value === "string" ? revealHiddenText(value) : value ?? copy("labels.unavailable")}
      </dd>
    </div>
  );
}

function References({
  references,
}: {
  references: Array<{
    reference: { type: string; factId?: string; evidenceId?: string };
  }>;
}) {
  if (references.length === 0) return <span>{copy("labels.unavailable")}</span>;
  return (
    <ul className="list-disc space-y-1 pl-5">
      {references.map((item, index) => (
        <li
          key={`${item.reference.type}-${item.reference.factId ?? item.reference.evidenceId ?? index}`}
        >
          <code className="break-all text-xs">
            {revealHiddenText(item.reference.factId ??
              item.reference.evidenceId ??
              item.reference.type)}
          </code>
        </li>
      ))}
    </ul>
  );
}

function V1Report({ model }: { model: AssessmentReportV1Presentation }) {
  return (
    <>
      <p className="rounded-md border bg-muted/30 p-3 text-sm">
        {copy("v1Compatibility")}
      </p>
      <section
        className="flex flex-col gap-2"
        aria-labelledby="report-v1-summary"
      >
        <h2 id="report-v1-summary" className="text-lg font-semibold">
          {copy("summary")}
        </h2>
        <p className="whitespace-pre-wrap text-sm">{revealHiddenText(model.legacy.summary)}</p>
      </section>
      <section
        className="flex flex-col gap-4"
        aria-labelledby="report-v1-findings"
      >
        <h2 id="report-v1-findings" className="text-lg font-semibold">
          {copy("findings")}
        </h2>
        <ul className="flex flex-col gap-5">
          {model.legacy.findings.map((finding) => (
            <li
              key={finding.decisionId}
              className="flex flex-col gap-2 border-b pb-4"
              data-finding-rule={finding.assessmentRuleId}
            >
              <h3 className="font-medium">{revealHiddenText(finding.assessmentRuleId)}</h3>
              <p className="whitespace-pre-wrap text-sm">{revealHiddenText(finding.summary)}</p>
              {finding.recommendations.length > 0 ? (
                <ul className="list-disc pl-5 text-sm">
                  {finding.recommendations.map((item) => (
                    <li key={item}>{revealHiddenText(item)}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

/**
 * Business purpose: Present the immutable V2 assessment report and its supporting repository evidence.
 * Business rules: External source links are rendered only when the report's snapshot-bound context is complete and the shared URL builder validates each locator.
 * Execution flow: 1. Render report facts and conclusions. 2. Attach provider links to valid repository-source locators. 3. Keep other evidence and incomplete provenance internal.
 * Failure cases: Invalid source locators render as plain text without affecting report presentation.
 * Side effects: Read-only rendering; following an external link navigates to the pinned provider commit.
 */
function V2Report({
  model,
  sourceContext,
}: {
  model: AssessmentReportV2Presentation;
  sourceContext: ReportSourceContext | null;
}) {
  const labels = (key: string) => copy(`labels.${key}`);
  const applicabilityLabel = (value: string) =>
    value === "APPLICABLE" ? labels("applicable") : labels("notApplicable");
  const complianceLabel = (value: string | null) => {
    if (value === "COMPLIANT") return labels("compliantResult");
    if (value === "NON_COMPLIANT") return labels("nonCompliantResult");
    return labels("notApplicable");
  };
  return (
    <>
      <section
        className="grid gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:grid-cols-2"
        aria-label={copy("title")}
      >
        <Field
          label={labels("assessmentId")}
          value={model.header.assessmentId}
        />
        <Field label={labels("artifactId")} value={model.header.artifactId} />
        <Field
          label={labels("schemaVersion")}
          value={model.header.schemaVersion}
        />
        <Field
          label={labels("repository")}
          value={model.header.repositorySnapshotId}
        />
        <Field label={labels("commit")} value={model.header.repositoryCommit} />
        <Field
          label={labels("legalSource")}
          value={`${model.header.legalSourceVersion} (${model.header.legalSourceVersionId})`}
        />
        <Field
          label={labels("ruleSet")}
          value={`${model.header.ruleSetVersion} (${model.header.ruleSetVersionId})`}
        />
        <Field
          label={copy("labels.published")}
          value={labels("publishedResult")}
        />
      </section>
      <section
        id="report-result"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-result"
      >
        <h2 id="report-section-result" className="text-lg font-semibold">
          {copy("sections.result")}
        </h2>
        <dl className="grid gap-3 sm:grid-cols-4">
          <Field label={labels("total")} value={model.summary.totalRules} />
          <Field
            label={labels("compliant")}
            value={model.summary.applicableCompliant}
          />
          <Field
            label={labels("nonCompliant")}
            value={model.summary.applicableNonCompliant}
          />
          <Field
            label={labels("notApplicable")}
            value={model.summary.notApplicable}
          />
        </dl>
        <p className="text-sm">
          {revealHiddenText(model.summary.statement === "NO_NON_COMPLIANT_FINDINGS"
            ? labels("noFindings")
            : `${labels("nonCompliant")}: ${model.summary.applicableNonCompliant}`)}
        </p>
        {model.summary.priorityIssues.length > 0 ? (
          <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-background text-xs font-medium text-muted-foreground">
                <tr>
                  <th className="p-3">{labels("provision")}</th>
                  <th className="p-3">{labels("derivedRule")}</th>
                  <th className="p-3">{labels("rationale")}</th>
                  <th className="p-3">{labels("actions")}</th>
                </tr>
              </thead>
              <tbody>
                {model.summary.priorityIssues.map((issue) => (
                  <tr
                    key={issue.assessmentRuleId}
                    className="border-t border-border align-top"
                  >
                    <td className="p-3 font-medium">{revealHiddenText(issue.obligation)}</td>
                    <td className="p-3">{revealHiddenText(issue.rule)}</td>
                    <td className="p-3">{revealHiddenText(issue.issue)}</td>
                    <td className="p-3">
                      {revealHiddenText(issue.action || labels("unavailable"))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      <section
        id="report-applicability-facts"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-applicability"
      >
        <h2 id="report-section-applicability" className="text-lg font-semibold">
          {copy("sections.applicabilityFacts")}
        </h2>
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-background text-xs font-medium text-muted-foreground">
              <tr>
                <th className="p-3">{labels("conditions")}</th>
                <th className="p-3">{labels("facts")}</th>
                <th className="p-3">{labels("evidence")}</th>
              </tr>
            </thead>
            <tbody>
              {model.applicabilityFacts.map((item) => (
                <tr key={item.assessmentRuleId} className="border-t">
                  <td className="p-3">
                    <div className="font-medium">{revealHiddenText(item.assessmentRuleId)}</div>
                    {item.conditions.length ? (
                      <ul className="list-disc pl-5">
                        {item.conditions.map((condition) => (
                          <li key={condition}>{revealHiddenText(condition)}</li>
                        ))}
                      </ul>
                    ) : (
                      labels("unavailable")
                    )}
                  </td>
                  <td className="p-3">
                    <ul className="list-disc pl-5">
                      {item.facts.map((fact) => (
                        <li key={fact.factId}>
                          {revealHiddenText(fact.statement)}{revealHiddenText(" ")}
                          <code className="break-all text-xs">
                            [{revealHiddenText(fact.factId)}]
                          </code>
                        </li>
                      ))}
                    </ul>
                  </td>
                  <td className="p-3">
                    <ul className="list-disc pl-5">
                      {item.evidence.map((evidence) => (
                        <li key={evidence.evidenceId}>
                          {revealHiddenText(formatReportEnum(
                            "provenance.evidenceTypes",
                            evidence.type,
                          ))}
                          {revealHiddenText(evidence.safeLocator ? " · " : "")}
                          <EvidenceSourceLocator
                            evidenceType={evidence.type}
                            safeLocator={evidence.safeLocator}
                            documentProvenance={evidence.documentProvenance}
                            sourceContext={sourceContext}
                          />{revealHiddenText(" ")}
                          <code className="break-all text-xs">
                            [{revealHiddenText(evidence.evidenceId)}]
                          </code>
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section
        id="report-obligation-catalog"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-catalog"
      >
        <h2 id="report-section-catalog" className="text-lg font-semibold">
          {copy("sections.obligationCatalog")}
        </h2>
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-background text-xs font-medium text-muted-foreground">
              <tr>
                <th className="p-3">{labels("obligation")}</th>
                <th className="p-3">{labels("rule")}</th>
                <th className="p-3">{labels("applicability")}</th>
                <th className="p-3">{labels("compliance")}</th>
              </tr>
            </thead>
            <tbody>
              {model.obligationCatalog.map((item) => (
                <tr key={item.assessmentRuleId} className="border-t">
                  <td className="p-3">
                    {item.legalRequirements.map((requirement) => (
                      <div key={requirement.id}>
                        <div className="font-medium">{revealHiddenText(requirement.title)}</div>
                        <div className="text-xs text-muted-foreground">
                          {revealHiddenText(requirement.proposition)}
                        </div>
                        <code className="break-all text-xs">
                          {revealHiddenText(requirement.id)}
                        </code>
                      </div>
                    ))}
                  </td>
                  <td className="p-3">
                    <a
                      className="underline"
                      href={`#report-rule-${encodeURIComponent(item.assessmentRuleId)}`}
                    >
                      {revealHiddenText(item.assessmentRuleId)}
                    </a>
                  </td>
                  <td className="p-3">
                    {revealHiddenText(applicabilityLabel(item.applicability))}
                  </td>
                  <td className="p-3">{revealHiddenText(complianceLabel(item.compliance))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section
        id="report-obligation-details"
        className="flex scroll-mt-6 flex-col gap-5"
        aria-labelledby="report-section-details"
      >
        <h2 id="report-section-details" className="text-lg font-semibold">
          {copy("sections.obligationDetails")}
        </h2>
        {model.obligationDetails.map((detail) => (
          <article
            id={`report-rule-${encodeURIComponent(detail.assessmentRuleId)}`}
            key={detail.assessmentRuleId}
            className="flex scroll-mt-6 flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
          >
            <h3 className="text-base font-semibold">
              {revealHiddenText(detail.assessmentRuleId)}
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <h4 className="text-xs text-muted-foreground">
                  {labels("obligation")}
                </h4>
                <ul className="list-disc pl-5 text-sm">
                  {detail.legalRequirements.map((item) => (
                    <li key={item.id}>
                      {revealHiddenText(item.title)}: {revealHiddenText(item.proposition)}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h4 className="text-xs text-muted-foreground">
                  {labels("applicability")}
                </h4>
                <p className="text-sm">
                  {revealHiddenText(applicabilityLabel(detail.applicability))}
                </p>
                <p className="text-sm">{revealHiddenText(complianceLabel(detail.compliance))}</p>
              </div>
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("conditions")}
              </h4>
              <p className="whitespace-pre-wrap text-sm">
                {revealHiddenText([
                  ...detail.conditions,
                  ...detail.qualifiers,
                  ...detail.exceptions,
                  detail.applicabilityGuidance,
                ]
                  .filter(Boolean)
                  .join("\n") || labels("unavailable"))}
              </p>
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("obligation")}
              </h4>
              <p className="text-sm">{revealHiddenText(detail.concept)}</p>
              <p className="text-sm">{revealHiddenText(detail.legalIntent)}</p>
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("observedFacts")}
              </h4>
              <p className="break-words text-sm">
                {detail.observedFacts.length
                  ? detail.observedFacts.map((fact) => (
                      <span key={fact.factId} className="block">
                        {revealHiddenText(fact.statement)}{revealHiddenText(" ")}
                        <code className="break-all text-xs">
                          [{revealHiddenText(fact.factId)}]
                        </code>
                      </span>
                    ))
                  : labels("unavailable")}
              </p>
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("evidence")}
              </h4>
              {detail.evidence.length
                ? detail.evidence.map((evidence) => (
                    <p
                      key={evidence.evidenceId}
                      className="break-words text-sm"
                    >
                      {revealHiddenText(formatReportEnum(
                        "provenance.evidenceTypes",
                        evidence.type,
                      ))}
                      {revealHiddenText(evidence.safeLocator ? " · " : "")}
                      <EvidenceSourceLocator
                        evidenceType={evidence.type}
                        safeLocator={evidence.safeLocator}
                            documentProvenance={evidence.documentProvenance}
                        sourceContext={sourceContext}
                      />{revealHiddenText(" ")}
                      · {revealHiddenText(evidence.contentSha256)} [{revealHiddenText(evidence.evidenceId)}]
                    </p>
                  ))
                : labels("unavailable")}
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("criteria")}
              </h4>
              {detail.criterionDecisions.length
                ? detail.criterionDecisions.map((criterion) => (
                    <p key={criterion.criterionId} className="text-sm">
                      {revealHiddenText(criterion.statement)} ·{revealHiddenText(" ")}
                      {revealHiddenText(formatReportEnum("decision.outcomes", criterion.outcome))}{revealHiddenText(" ")}
                      · {revealHiddenText(criterion.rationale)}
                    </p>
                  ))
                : labels("unavailable")}
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("rationale")}
              </h4>
              {/* Copied citation metadata is omitted from prose; source links render separately. */}
              <p className="whitespace-pre-wrap text-sm">
                {revealHiddenText(stripSerializedFindingReferences(detail.rationale))}
              </p>
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("legalBasis")}
              </h4>
              <ul className="list-disc pl-5 text-sm">
                {detail.legalReferences.map((reference) => (
                  <li key={`${reference.documentId}-${reference.locator}`}>
                    <span className="break-words">
                      {revealHiddenText(reference.documentId)} · {revealHiddenText(reference.locator)} ·{revealHiddenText(" ")}
                      {revealHiddenText(reference.contentSha256)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("references")}
              </h4>
              <References references={detail.decisionReferences} />
              {detail.criterionDecisions.map((criterion) => (
                <div key={criterion.criterionId} className="mt-2">
                  <p className="text-xs text-muted-foreground">
                    {revealHiddenText(criterion.criterionId)}
                  </p>
                  <References references={criterion.references} />
                </div>
              ))}
            </div>
            {detail.recommendations.length > 0 ? (
              <div>
                <h4 className="text-xs text-muted-foreground">
                  {labels("actions")}
                </h4>
                <ul className="list-disc pl-5 text-sm">
                  {detail.recommendations.map((action) => (
                    <li key={action}>{revealHiddenText(action)}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </article>
        ))}
      </section>
      <section
        id="report-action-plan"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-actions"
      >
        <h2 id="report-section-actions" className="text-lg font-semibold">
          {copy("sections.actionPlan")}
        </h2>
        {model.actionPlan.length ? (
          <ul className="flex flex-col gap-3">
            {model.actionPlan.map((item) => (
              <li
                key={item.assessmentRuleId}
                className="rounded-xl border border-border bg-card p-4 shadow-xs"
              >
                <p className="font-medium">{revealHiddenText(item.obligation)}</p>
                <ul className="list-disc pl-5 text-sm">
                  {item.actions.map((action) => (
                    <li key={action}>{revealHiddenText(action)}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{labels("empty")}</p>
        )}
      </section>
      <section
        id="report-scope-traceability"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-traceability"
      >
        <h2 id="report-section-traceability" className="text-lg font-semibold">
          {copy("sections.scopeTraceability")}
        </h2>
        <dl className="grid gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:grid-cols-2">
          <Field
            label={labels("assessmentId")}
            value={model.scopeTraceability.assessmentId}
          />
          <Field
            label={labels("artifactId")}
            value={model.scopeTraceability.artifactId}
          />
          <Field
            label={labels("schemaVersion")}
            value={model.scopeTraceability.schemaVersion}
          />
          <Field
            label={labels("repository")}
            value={model.scopeTraceability.repositorySnapshotId}
          />
          <Field
            label={labels("commit")}
            value={model.scopeTraceability.repositoryCommit}
          />
          <Field
            label={labels("legalSource")}
            value={`${model.scopeTraceability.legalSourceVersion} (${model.scopeTraceability.legalSourceVersionId})`}
          />
          <Field
            label={labels("ruleSet")}
            value={`${model.scopeTraceability.ruleSetVersion} (${model.scopeTraceability.ruleSetVersionId})`}
          />
          <Field
            label={labels("limitations")}
            value={
              model.scopeTraceability.scopeLimitations.join("; ") ||
              labels("unavailable")
            }
          />
        </dl>
        <p className="break-words text-xs text-muted-foreground">
          {labels("rule")}:{revealHiddenText(" ")}
          {revealHiddenText(model.scopeTraceability.assessmentRuleIds.join(", "))}
        </p>
      </section>
    </>
  );
}

/**
 * Business purpose: Present a V3 report, and the multi-repository V4 report that shares its sections, in business-readable customer language.
 * Business rules:
 * - Render accepted obligations, facts, cited evidence paths, localized scope/visibility boundaries, and remediation actions while omitting raw UUIDs, commits, hashes, and internal rule/requirement codes.
 * - A V4 report lists every pinned repository with its own directory and localized scope/visibility, and a limited repository raises the report-wide warning.
 * - Evidence entries of a V4 report name the repository they came from; technical cryptographic pins remain available via Provenance/JSON download rather than inline report copy.
 * - External citations stay bound to the report's validated pinned snapshot; a V4 report has no single snapshot, so its citations remain plain text.
 * Execution flow:
 * 1. Build lookup maps from internal repository keys and rule IDs to business-readable names and obligation titles.
 * 2. Derive limited scopes and format localized warnings, header baseline metadata, repository set cards, and the six business report sections.
 * Failure cases:
 * - None; pure presentation of the validated model.
 * Side effects:
 * - None.
 */
// Why: Customer-facing Web V3/V4 reports previously displayed raw UUIDs, git commits, schema version enums, rule/requirement/criterion codes, and raw relation enum constants alongside business text.
// How: Map internal identifiers to obligation titles, repository full names, localized scope/visibility/limitation labels, and readable legal citations while preserving technical provenance on dedicated audit views.
// Invariant: Accepted verdicts, repository attribution, and snapshot-verified evidence links remain unchanged.
function reportDetailNarrativeContext(
  evidence: AssessmentReportV3Presentation["obligationDetails"][number]["evidence"],
  sourceContext: ReportSourceContext | null,
  sourceContextsByKey?: ReadonlyMap<string, LiveEvidenceSourceContext> | null,
): FindingNarrativeContext {
  return {
    evidenceList: evidence.map((item) => {
      const locator = item.safeLocator ?? "";
      const match = /^(.+):([1-9]\d*)-([1-9]\d*)$/u.exec(locator);
      const repoKey =
        (item as { repositoryKey?: string | null }).repositoryKey ?? null;
      return {
        evidenceId: item.evidenceId,
        type: item.type,
        repositoryKey: repoKey,
        path: item.documentProvenance?.path ?? match?.[1] ?? (locator || null),
        startLine: match ? Number(match[2]) : null,
        endLine: match ? Number(match[3]) : null,
        excerpt: null,
        role: "",
        supportedCriterionId: null,
        queries: null,
        scopes: null,
        ...(item.documentProvenance
          ? { documentProvenance: item.documentProvenance }
          : {}),
      };
    }),
    sourceContext,
    sourceContextsByKey,
  };
}

function V3Report({
  model,
  sourceContext,
  sourceContextsByKey,
  catalogRules = [],
}: {
  model: AssessmentReportV3Presentation | AssessmentReportV4Presentation;
  sourceContext: ReportSourceContext | null;
  sourceContextsByKey?: ReadonlyMap<string, LiveEvidenceSourceContext> | null;
  catalogRules?: ReadonlyArray<CatalogRuleEntry>;
}) {
  // Match the stored partial-report template so the web view can omit the count prose while retaining other summaries.
  const narrativeSummary = model.summary.narrativeSummary;
  const showNarrativeSummary =
    narrativeSummary &&
    !/^Compliance assessment report generated from \d+ of \d+ evaluated rules \(\d+ compliant, \d+ non-compliant, \d+ not applicable(?:, \d+ not determined \(insufficient evidence\))?\)\. Remaining rules had not completed evaluation when generated\.$/u.test(
      narrativeSummary,
    );
  const catalogRuleById = new Map(
    catalogRules.map((rule) => [rule.assessmentRuleId, rule]),
  );
  const detailByRuleId = new Map(
    model.obligationDetails.map((detail) => [detail.assessmentRuleId, detail]),
  );
  const repositories =
    "repositories" in model.header ? model.header.repositories : null;
  const repositoryNameByKey = new Map(
    (repositories ?? []).map((repo) => [
      repo.repositoryKey,
      repo.repositoryFullName,
    ]),
  );
  const obligationTitleByRuleId = new Map(
    model.obligationDetails.map((detail) => [
      detail.assessmentRuleId,
      detail.legalRequirements.map((req) => req.title).join("; ") ||
        detail.assessmentRuleId,
    ]),
  );
  // Build deterministic NV-xx, BC-xx, and KN-xx business codes matching printable PDF cross-references.
  const nvCodeByRuleId = new Map(
    model.obligationDetails.map((detail, idx) => [
      detail.assessmentRuleId,
      `NV-${String(idx + 1).padStart(2, "0")}`,
    ]),
  );
  const findingRiskByRuleId = new Map(
    model.riskAssessment.findings.map((finding) => [
      finding.assessmentRuleId,
      finding,
    ]),
  );
  const bcCodeByKey = new Map<string, string>();
  const registerBcCode = (
    repositoryKey: string | null | undefined,
    type: string,
    locatorOrId: string,
  ) => {
    const key = `${repositoryKey ?? ""}::${type}::${locatorOrId}`;
    let code = bcCodeByKey.get(key);
    if (!code) {
      code = `BC-${String(bcCodeByKey.size + 1).padStart(2, "0")}`;
      bcCodeByKey.set(key, code);
    }
    return code;
  };
  for (const factGroup of model.applicabilityFacts) {
    for (const ev of factGroup.evidence) {
      registerBcCode(
        (ev as { repositoryKey?: string | null }).repositoryKey,
        ev.type,
        ev.safeLocator ?? ev.contentSha256 ?? ev.evidenceId,
      );
    }
  }
  for (const detail of model.obligationDetails) {
    for (const ev of detail.evidence) {
      registerBcCode(
        (ev as { repositoryKey?: string | null }).repositoryKey,
        ev.type,
        ev.safeLocator ?? ev.contentSha256 ?? ev.evidenceId,
      );
    }
  }
  const labels = (key: string) => copy(`labels.${key}`);
  const applicabilityLabel = (value: string) =>
    value === RULE_DECISION_APPLICABILITIES.APPLICABLE
      ? labels("applicable")
      : labels("notApplicable");
  const complianceLabel = (value: string | null) => {
    if (value === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT)
      return labels("compliantResult");
    if (value === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT)
      return labels("nonCompliantResult");
    // A rule the auditor could not settle must never read as "not applicable".
    if (value === RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE)
      return labels("insufficientEvidenceResult");
    return labels("notApplicable");
  };
  const scopes = repositories
    ? repositories.map((repository) => ({
        label: repository.repositoryFullName as string | null,
        prefix: repository.sourcePathPrefix,
        declared: repository.sourceScope,
      }))
    : [
        {
          label: null as string | null,
          prefix: model.header.sourcePathPrefix,
          declared: model.header.sourceScope,
        },
      ];
  const limitedScopes = scopes.filter(
    ({ declared }) =>
      declared.visibility !==
        ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL ||
      declared.limitationReasons.length > 0,
  );

  return (
    <>
      {limitedScopes.length > 0 ? (
        <Alert variant="destructive">
          <AlertDescription>
            {limitedScopes.map(({ label, prefix, declared }) => (
              <span key={label ?? "single"} className="block">
                {revealHiddenText(label ? `${label}: ` : "")}
                {revealHiddenText(formatReportEnum(
                  "labels.sourceScopeModes",
                  declared.mode,
                ))} ·{revealHiddenText(" ")}
                {revealHiddenText(formatReportEnum(
                  "labels.sourceVisibilityStates",
                  declared.visibility,
                ))}
                {revealHiddenText(prefix ? ` (${prefix})` : "")}
                {declared.limitationReasons.length > 0 ? (
                  <span className="mt-1 block text-xs">
                    {revealHiddenText(declared.limitationReasons
                      .map((reason) =>
                        formatReportEnum("labels.limitationReasons", reason),
                      )
                      .join("; "))}
                  </span>
                ) : null}
              </span>
            ))}
          </AlertDescription>
        </Alert>
      ) : null}
      {repositories && "repositorySetDigest" in model.header ? (
        <ReportRepositorySet
          repositories={repositories}
          repositorySetDigest={model.header.repositorySetDigest}
        />
      ) : null}
      <section
        className="grid gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:grid-cols-2"
        aria-label={copy("title")}
      >
        {repositories ? null : (
          <>
            <Field
              label={labels("scopeMode")}
              value={formatReportEnum(
                "labels.sourceScopeModes",
                model.header.sourceScope.mode,
              )}
            />
            <Field
              label={labels("scopeVisibility")}
              value={formatReportEnum(
                "labels.sourceVisibilityStates",
                model.header.sourceScope.visibility,
              )}
            />
            <Field
              label={labels("prefix")}
              value={
                model.header.sourcePathPrefix ?? labels("entireRepository")
              }
            />
          </>
        )}
        <Field
          label={labels("legalSource")}
          value={formatReportVersionLabel(model.header.legalSourceVersion)}
        />
        <Field
          label={labels("ruleSet")}
          value={formatReportVersionLabel(model.header.ruleSetVersion)}
        />
        <Field label={labels("published")} value={labels("publishedResult")} />
      </section>
      <section
        id="report-result"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-result"
      >
        <h2 id="report-section-result" className="text-lg font-semibold">
          {copy("sections.result")}
        </h2>
        <div
          className={cn(
            "grid grid-cols-2 gap-3",
            model.summary.insufficientEvidence > 0
              ? "sm:grid-cols-5"
              : "sm:grid-cols-4",
          )}
        >
          <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
            <div className="text-xs text-muted-foreground">
              {labels("totalRules")}
            </div>
            <div className="text-2xl font-semibold">
              {model.summary.totalRules}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
            <div className="text-xs text-muted-foreground">
              {labels("compliant")}
            </div>
            <div className="text-2xl font-semibold text-emerald-600">
              {model.summary.applicableCompliant}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
            <div className="text-xs text-muted-foreground">
              {labels("nonCompliant")}
            </div>
            <div className="text-2xl font-semibold text-rose-600">
              {model.summary.applicableNonCompliant}
            </div>
          </div>
          {/* Shown only when the auditor left rules unsettled, so ordinary reports keep their four-tile layout. */}
          {model.summary.insufficientEvidence > 0 ? (
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
              <div className="text-xs text-muted-foreground">
                {labels("insufficientEvidence")}
              </div>
              <div className="text-2xl font-semibold text-amber-600">
                {model.summary.insufficientEvidence}
              </div>
            </div>
          ) : null}
          <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
            <div className="text-xs text-muted-foreground">
              {labels("notApplicable")}
            </div>
            <div className="text-2xl font-semibold text-muted-foreground">
              {model.summary.notApplicable}
            </div>
          </div>
        </div>
        {showNarrativeSummary ? (
          <div className="rounded-xl border border-border bg-card p-4 text-sm shadow-xs">
            {revealHiddenText(narrativeSummary)}
          </div>
        ) : null}
        {/* Do not present compliance status or remediation priority as a risk level. */}
        <div className="rounded-xl border border-border bg-card p-4 text-sm shadow-xs">
          <p className="font-medium">{copy("risk.title")}</p>
          <dl className="mt-2 grid gap-2 sm:grid-cols-2">
            <Field
              label={copy("risk.statutory")}
              value={
                model.statutoryRiskClassification?.riskLevel
                  ? formatReportEnum(
                      "risk.levels",
                      model.statutoryRiskClassification.riskLevel,
                    )
                  : formatReportEnum(
                      "risk.status",
                      model.statutoryRiskClassification?.status ??
                        model.riskAssessment.statutoryAiRisk,
                    )
              }
            />
            <Field
              label={copy("risk.findings")}
              // Rule outcomes describe the assessed scope without assigning a risk score.
              value={
                hasOnlyCompliantOrNotApplicableOutcomes(model.summary)
                  ? labels("noNonCompliant")
                  : model.riskAssessment.aggregateFindingRisk.riskLevel
                    ? formatReportEnum(
                        "risk.levels",
                        model.riskAssessment.aggregateFindingRisk.riskLevel,
                      )
                    : formatReportEnum(
                        "risk.status",
                        model.riskAssessment.aggregateFindingRisk.status,
                      )
              }
            />
          </dl>
          {model.riskAssessment.aggregateFindingRisk.riskLevel === null &&
            model.riskAssessment.aggregateFindingRisk.highestKnownRiskLevel && (
              <p className="mt-2">
                {copy("risk.highestKnown")}:{revealHiddenText(" ")}
                {revealHiddenText(formatReportEnum(
                  "risk.levels",
                  model.riskAssessment.aggregateFindingRisk
                    .highestKnownRiskLevel,
                ))}
              </p>
            )}
        </div>
        <ReportRiskSection model={model} catalogRules={catalogRules} />
        {model.summary.statement ===
        ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS ? (
          <p className="text-sm font-medium">{labels("noNonCompliant")}</p>
        ) : null}
        {/* Never claim a clean result while some rules could not be determined. */}
        {model.summary.statement ===
        ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS_WITH_UNDETERMINED_RULES ? (
          <p className="text-sm font-medium">
            {labels("noNonCompliantWithUndetermined")}
          </p>
        ) : null}
        {model.summary.priorityIssues.length ? (
          <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-background text-xs font-medium text-muted-foreground">
                <tr>
                  <th className="p-3">{labels("provision")}</th>
                  <th className="p-3">{labels("derivedRule")}</th>
                  <th className="p-3">{labels("issue")}</th>
                  <th className="p-3">{labels("action")}</th>
                </tr>
              </thead>
              <tbody>
                {model.summary.priorityIssues.map((item) => {
                  const ruleDetail = detailByRuleId.get(item.assessmentRuleId);
                  const catalogRule = catalogRuleById.get(
                    item.assessmentRuleId,
                  );
                  const ruleContext = resolveReportRuleContext(
                    ruleDetail,
                    catalogRule,
                  );
                  return (
                    <tr
                      key={item.assessmentRuleId}
                      className="border-t border-border align-top"
                    >
                      <td className="p-3 font-medium">{revealHiddenText(item.obligation)}</td>
                      <td className="p-3">
                        <div className="font-medium text-foreground">
                          {revealHiddenText(item.rule)}
                        </div>
                        {ruleContext.qualifiers.length > 0 ? (
                          <div className="mt-2 space-y-1 text-xs">
                            <p className="font-medium text-foreground/85">
                              {labels("ruleQualifiers")}
                            </p>
                            <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                              {ruleContext.qualifiers.map((q) => (
                                <li key={q}>{revealHiddenText(q)}</li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        {ruleContext.investigationGoals.length > 0 ? (
                          <div className="mt-2 space-y-1 text-xs">
                            <p className="font-medium text-foreground/85">
                              {labels("ruleInvestigationGoals")}
                            </p>
                            <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                              {ruleContext.investigationGoals.map((goal) => (
                                <li key={goal}>{revealHiddenText(goal)}</li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                      </td>
                      <td className="p-3">{revealHiddenText(item.issue)}</td>
                      <td className="p-3">{revealHiddenText(item.action)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      <section
        id="report-applicability-facts"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-applicability"
      >
        <h2 id="report-section-applicability" className="text-lg font-semibold">
          {copy("sections.applicabilityFacts")}
        </h2>
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-background text-xs font-medium text-muted-foreground">
              <tr>
                <th className="p-3">{labels("conditions")}</th>
                <th className="p-3">{labels("facts")}</th>
                <th className="p-3">{labels("evidence")}</th>
              </tr>
            </thead>
            <tbody>
              {model.applicabilityFacts.map((item) => (
                <tr key={item.assessmentRuleId} className="border-t">
                  <td className="p-3">
                    <div className="font-medium">
                      {revealHiddenText(obligationTitleByRuleId.get(item.assessmentRuleId) ??
                        item.assessmentRuleId)}
                    </div>
                    {item.conditions.length ? (
                      <ul className="list-disc pl-5">
                        {item.conditions.map((condition) => (
                          <li key={condition}>{revealHiddenText(condition)}</li>
                        ))}
                      </ul>
                    ) : (
                      labels("unavailable")
                    )}
                  </td>
                  <td className="p-3">
                    <ul className="list-disc pl-5">
                      {item.facts.map((fact) => (
                        <li key={fact.factId}>{revealHiddenText(fact.statement)}</li>
                      ))}
                    </ul>
                  </td>
                  <td className="p-3">
                    <ul className="list-disc pl-5">
                      {item.evidence.map((evidence) => {
                        const repoKey = (
                          evidence as { repositoryKey?: string | null }
                        ).repositoryKey;
                        const repoName = repoKey
                          ? (repositoryNameByKey.get(repoKey) ?? repoKey)
                          : null;
                        return (
                          <li key={evidence.evidenceId}>
                            <span className="mr-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold">
                              {revealHiddenText(registerBcCode(
                                repoKey,
                                evidence.type,
                                evidence.safeLocator ??
                                  evidence.contentSha256 ??
                                  evidence.evidenceId,
                              ))}
                            </span>
                            {repoName ? (
                              <span className="font-medium">{revealHiddenText(repoName)} · </span>
                            ) : null}
                            {revealHiddenText(formatReportEnum(
                              "provenance.evidenceTypes",
                              evidence.type,
                            ))}
                            {revealHiddenText(evidence.safeLocator ? " · " : "")}
                            <EvidenceSourceLocator
                              evidenceType={evidence.type}
                              safeLocator={evidence.safeLocator}
                            documentProvenance={evidence.documentProvenance}
                              sourceContext={sourceContext}
                            />
                          </li>
                        );
                      })}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section
        id="report-obligation-catalog"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-catalog"
      >
        <h2 id="report-section-catalog" className="text-lg font-semibold">
          {copy("sections.obligationCatalog")}
        </h2>
        <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-xs">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border bg-background text-xs font-medium text-muted-foreground">
              <tr>
                <th className="p-3">{labels("obligations")}</th>
                <th className="p-3">{labels("applicability")}</th>
                <th className="p-3">{labels("compliance")}</th>
                <th className="p-3">{copy("risk.findingsColumnLevel")}</th>
              </tr>
            </thead>
            <tbody>
              {model.obligationCatalog.map((item) => {
                const catalogFinding = findingRiskByRuleId.get(
                  item.assessmentRuleId,
                );
                return (
                  <tr key={item.assessmentRuleId} className="border-t">
                    <td className="p-3">
                      <ul className="list-disc pl-5">
                        {item.legalRequirements.map((requirement) => (
                          <li key={requirement.id} className="font-medium">
                            {revealHiddenText(requirement.title)}
                          </li>
                        ))}
                      </ul>
                      {item.relatedLegalContexts.length ? (
                        <div className="mt-1 text-xs text-muted-foreground">
                          {revealHiddenText(formatRelatedLegalContexts(
                            item.relatedLegalContexts,
                          ))}
                        </div>
                      ) : null}
                    </td>
                    <td className="p-3">
                      {revealHiddenText(applicabilityLabel(item.applicability))}
                    </td>
                    <td className="p-3">{revealHiddenText(complianceLabel(item.compliance))}</td>
                    <td className="p-3">
                      {/* Match the risk register even when no severity was recorded. */}
                      {revealHiddenText(formatObligationRiskLabel(
                        item,
                        catalogFinding?.riskLevel,
                        catalogFinding?.status,
                      ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section
        id="report-obligation-details"
        className="flex scroll-mt-6 flex-col gap-6"
        aria-labelledby="report-section-details"
      >
        <h2 id="report-section-details" className="text-lg font-semibold">
          {copy("sections.obligationDetails")}
        </h2>
        {model.obligationDetails.map((detail) => {
          // Use the same compliance tones as the assessment findings. Out-of-scope obligations stay muted.
          const applies =
            detail.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE;
          const verdict =
            applies && detail.compliance !== null
              ? complianceLabel(detail.compliance)
              : applicabilityLabel(detail.applicability);
          const verdictTone = applies
            ? (COMPLIANCE_OUTCOME_TONES[detail.compliance ?? ""] ??
              UNDETERMINED_OUTCOME_TONE)
            : STATUS_BADGE_TONES.muted;
          const detailNarrativeContext = reportDetailNarrativeContext(
            detail.evidence,
            sourceContext,
            sourceContextsByKey,
          );
          return (
          <article
            key={detail.assessmentRuleId}
            id={`finding-${nvCodeByRuleId.get(detail.assessmentRuleId) ?? "NV-01"}`}
            className="flex scroll-mt-6 flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-xs"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b pb-2">
              <h3 className="flex flex-wrap items-center gap-2 font-semibold">
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                  {revealHiddenText(nvCodeByRuleId.get(detail.assessmentRuleId) ?? "NV-01")}
                </span>
                <span>
                  {revealHiddenText(obligationTitleByRuleId.get(detail.assessmentRuleId) ??
                    detail.assessmentRuleId)}
                </span>
              </h3>
              {/* Keep the heading to one verdict badge per obligation. */}
              <StatusBadge tone={verdictTone}>
                {revealHiddenText(verdict)}
              </StatusBadge>
            </div>
            <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("obligations")}
              </h4>
              <ul className="list-disc pl-5 text-sm">
                {detail.legalRequirements.map((item) => (
                  <li key={item.id}>
                    <span className="font-medium">{revealHiddenText(item.title)}</span>:{revealHiddenText(" ")}
                    {revealHiddenText(item.proposition)}
                  </li>
                ))}
              </ul>
              {detail.relatedLegalContexts.length ? (
                <div className="mt-2 text-xs text-muted-foreground">
                  <span className="font-medium">{labels("legalBasis")}: </span>
                  {revealHiddenText(formatRelatedLegalContexts(detail.relatedLegalContexts))}
                </div>
              ) : null}
            </div>
            {/* Keep scope guidance readable and give the conclusion its own line. */}
            <div className="grid gap-3">
              <ReportApplicabilityGuidance detail={detail} />
              {/* Source links use the report's structured evidence, independent of the prose. */}
              <Field
                label={labels("rationale")}
                value={stripSerializedFindingReferences(detail.rationale)}
              />
            </div>
            {/* What the auditor could not establish for each undetermined criterion, and what it checked. */}
            {detail.criterionDecisions.some((criterion) => criterion.gap) ? (
              <div data-slot="report-undetermined-criteria">
                <h4 className="text-xs text-muted-foreground">
                  {labels("undeterminedCriteria")}
                </h4>
                <ul className="mt-2 divide-y divide-border">
                  {detail.criterionDecisions.map((criterion) => {
                    if (!criterion.gap) return null;

                    // Older reports can store agent guidance as the statement. Keep the auditor's rationale and gap visible.
                    const statement = reportApplicabilityNote(
                      criterion.statement,
                    );
                    return (
                      <li
                        key={criterion.criterionId}
                        className="space-y-2 py-3 first:pt-0 last:pb-0"
                      >
                        {statement ? (
                          <p className="wrap-break-word text-sm font-medium">
                            {revealHiddenText(statement)}
                          </p>
                        ) : null}
                        {criterion.rationale.trim() ? (
                          <p className="wrap-break-word text-sm">
                            <FindingNarrativeText
                              text={criterion.rationale}
                              context={detailNarrativeContext}
                            />
                          </p>
                        ) : null}
                        <CriterionGapNotice
                          gap={criterion.gap}
                          narrativeContext={detailNarrativeContext}
                        />
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
            {model.riskAssessment.findings
              .filter(
                (finding) =>
                  finding.assessmentRuleId === detail.assessmentRuleId,
              )
              .map((finding) => (
                <div
                  key={finding.assessmentRuleId}
                  className="space-y-2 border-t pt-3 text-sm"
                >
                  <p className="font-medium">
                    {copy("risk.findingLevel")}:{revealHiddenText(" ")}
                    {revealHiddenText(finding.riskLevel
                      ? formatReportEnum("risk.levels", finding.riskLevel)
                      : formatReportEnum("risk.status", finding.status))}
                  </p>
                  {finding.reviewedBasis && (
                    <>
                      <p>
                        <strong>
                          {copy("risk.impact")}:{revealHiddenText(" ")}
                          {revealHiddenText(formatReportEnum(
                            "risk.levels",
                            finding.reviewedBasis.impact.level,
                          ))}
                        </strong>{revealHiddenText(" ")}
                        —{" "}
                        <FindingNarrativeText
                          text={finding.reviewedBasis.impact.rationale}
                          context={detailNarrativeContext}
                        />
                      </p>
                      <p>
                        <strong>
                          {copy("risk.exposure")}:{revealHiddenText(" ")}
                          {revealHiddenText(formatReportEnum(
                            "risk.levels",
                            finding.reviewedBasis.exposure.level,
                          ))}
                        </strong>{revealHiddenText(" ")}
                        —{" "}
                        <FindingNarrativeText
                          text={finding.reviewedBasis.exposure.rationale}
                          context={detailNarrativeContext}
                        />
                      </p>
                      <p className="text-xs text-muted-foreground">
                        <strong>{copy("risk.legalBasis")}:</strong>{revealHiddenText(" ")}
                        {revealHiddenText(Array.isArray(finding.reviewedBasis.legalBasis)
                          ? finding.reviewedBasis.legalBasis
                              .map((basis) => {
                                const matchedRef = detail.legalReferences.find(
                                  (ref) =>
                                    ref.documentId === basis.documentId &&
                                    (!basis.locator ||
                                      ref.locator === basis.locator),
                                );
                                const docName = legalDocumentDisplayName(
                                  basis.documentId,
                                  matchedRef?.documentTitle,
                                );
                                const loc = basis.locator
                                  ? formatHumanReadableLocator(basis.locator)
                                  : "";
                                return loc ? `${docName} (${loc})` : docName;
                              })
                              .join("; ")
                          : String(finding.reviewedBasis.legalBasis ?? ""))}
                      </p>
                    </>
                  )}
                </div>
              ))}
            {/* Omit empty headings while preserving any facts and source links. */}
            {detail.observedFacts.length > 0 && <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("observedFacts")}
              </h4>
              <ul className="list-disc pl-5 text-sm">
                {detail.observedFacts.map((fact) => (
                  <li key={fact.factId}>
                    {revealHiddenText(fact.statement)}{revealHiddenText(" ")}
                    <span className="text-xs text-muted-foreground">
                      (
                      {revealHiddenText(formatReportEnum(
                        "provenance.factAuthorities",
                        fact.authority,
                      ))}
                      )
                    </span>
                  </li>
                ))}
              </ul>
            </div>}
            {detail.evidence.length > 0 && <div>
              <h4 className="text-xs text-muted-foreground">
                {labels("evidence")}
              </h4>
              <ul className="list-disc pl-5 text-sm">
                {detail.evidence.map((evidence) => {
                  const repoKey = (
                    evidence as { repositoryKey?: string | null }
                  ).repositoryKey;
                  const repoName = repoKey
                    ? (repositoryNameByKey.get(repoKey) ?? repoKey)
                    : null;
                  return (
                    <li key={evidence.evidenceId}>
                      <span className="mr-1 rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold">
                        {revealHiddenText(registerBcCode(
                          repoKey,
                          evidence.type,
                          evidence.safeLocator ??
                            evidence.contentSha256 ??
                            evidence.evidenceId,
                        ))}
                      </span>
                      {repoName ? (
                        <span className="font-medium">{revealHiddenText(repoName)} · </span>
                      ) : null}
                      {revealHiddenText(formatReportEnum(
                        "provenance.evidenceTypes",
                        evidence.type,
                      ))}
                      {revealHiddenText(evidence.safeLocator ? " · " : "")}
                      <EvidenceSourceLocator
                        evidenceType={evidence.type}
                        safeLocator={evidence.safeLocator}
                            documentProvenance={evidence.documentProvenance}
                        sourceContext={sourceContext}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>}
            {detail.recommendations.length > 0 ? (
              <div>
                <h4 className="text-xs text-muted-foreground">
                  {labels("actions")}
                </h4>
                <ul className="list-disc pl-5 text-sm">
                  {detail.recommendations.map((action) => (
                    <li key={action}>{revealHiddenText(action)}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </article>
          );
        })}
      </section>
      <section
        id="report-action-plan"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-actions"
      >
        <h2 id="report-section-actions" className="text-lg font-semibold">
          {copy("sections.actionPlan")}
        </h2>
        {model.actionPlan.length ? (
          <ul className="flex flex-col gap-3">
            {model.actionPlan.map((item, idx) => (
              <li
                key={item.actionId}
                className="rounded-xl border border-border bg-card p-4 shadow-xs"
              >
                <div className="flex items-center gap-2">
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-semibold">
                    {revealHiddenText(`KN-${String(idx + 1).padStart(2, "0")}`)}
                  </span>
                  <span className="rounded bg-muted px-2 py-0.5 text-xs font-semibold">
                    {revealHiddenText(formatReportEnum("labels.actionPriorities", item.priority))}
                  </span>
                  <p className="font-medium">{revealHiddenText(item.obligation)}</p>
                </div>
                <p className="mt-1 pl-5 text-sm">{revealHiddenText(item.action)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{labels("empty")}</p>
        )}
      </section>
      <section
        id="report-scope-traceability"
        className="flex scroll-mt-6 flex-col gap-4"
        aria-labelledby="report-section-traceability"
      >
        <h2 id="report-section-traceability" className="text-lg font-semibold">
          {copy("sections.scopeTraceability")}
        </h2>
        <dl className="grid gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:grid-cols-2">
          {repositories ? null : (
            <>
              <Field
                label={labels("scopeMode")}
                value={formatReportEnum(
                  "labels.sourceScopeModes",
                  model.scopeTraceability.sourceScope.mode,
                )}
              />
              <Field
                label={labels("scopeVisibility")}
                value={formatReportEnum(
                  "labels.sourceVisibilityStates",
                  model.scopeTraceability.sourceScope.visibility,
                )}
              />
              <Field
                label={labels("prefix")}
                value={
                  model.scopeTraceability.sourcePathPrefix ??
                  labels("entireRepository")
                }
              />
            </>
          )}
          <Field
            label={labels("legalSource")}
            value={formatReportVersionLabel(
              model.scopeTraceability.legalSourceVersion,
            )}
          />
          <Field
            label={labels("ruleSet")}
            value={formatReportVersionLabel(
              model.scopeTraceability.ruleSetVersion,
            )}
          />
          <Field
            label={labels("limitations")}
            value={
              model.scopeTraceability.scopeLimitations
                .map((reason) =>
                  formatReportEnum("labels.limitationReasons", reason),
                )
                .join("; ") || labels("unavailable")
            }
          />
        </dl>
      </section>
    </>
  );
}

/**
 * Business purpose: Show the authorized final report or allow generating one directly when evaluated rule decisions already exist.
 * Business rules: Source links require exact agreement between the report snapshot/commit and the owner-authorized repository setup projection; partial assessments with resolved decisions can generate an ACTIVE report directly instead of failing on a missing artifact.
 * Execution flow: 1. Load assessment, report and repository setup metadata. 2. Offer on-demand report generation when no artifact exists yet but decisions do. 3. Validate snapshot-bound link context and render the selected report schema.
 * Failure cases: Query or report validation failures use the existing report error state; incomplete repository metadata suppresses only external links.
 * Side effects: Reads cached report/setup queries; optional user-triggered generation invokes `POST /api/assessments/:id/final-report`.
 */
export function AssessmentReportView({
  assessmentId,
  artifactId,
  embedded = false,
}: {
  assessmentId: string;
  artifactId?: string;
  embedded?: boolean;
}) {
  const detail = useAssessmentDetailQuery(assessmentId);
  const repositorySetup = useRepositorySetupQuery(assessmentId);
  const ruleAuditCatalog = useRuleAuditCatalogQuery(assessmentId);
  const generateReport = useGenerateAssessmentFinalReportMutation(assessmentId);
  const artifact = detail.data?.case?.artifacts.find(
    (item) =>
      item.kind === ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT &&
      item.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE &&
      (!artifactId || item.artifactId === artifactId),
  );
  const report = useAssessmentReportQuery(
    assessmentId,
    artifact?.artifactId ?? null,
  );
  const back = embedded ? null : (
    <Link
      href={`/assessments/${encodeURIComponent(assessmentId)}`}
      className={buttonVariants({ variant: "ghost", size: "sm" })}
    >
      <ArrowLeftIcon aria-hidden="true" />
      {copy("back")}
    </Link>
  );
  if (detail.isPending || (artifact && report.isPending))
    return (
      <p
        className={
          embedded
            ? "py-6 text-sm text-muted-foreground"
            : "p-6 text-sm text-muted-foreground"
        }
        role="status"
      >
        <LoadingText text={copy("loading")} />
      </p>
    );
  // Why: Direct `/assessments/:id/report` navigation before full completion used to display a failure alert even when evaluated decisions existed.
  // How: Offer the same customer-initiated generation trigger whenever `decisions.length > 0` and no ACTIVE artifact exists yet.
  // Invariant: Zero-decision or query-error states continue failing cleanly without masking genuine fetch errors.
  if (
    !detail.isError &&
    !artifact &&
    (detail.data?.case?.decisions.length ?? 0) > 0
  ) {
    return (
      <div
        className={embedded ? "flex flex-col gap-3" : "flex flex-col gap-4 p-6"}
      >
        {back}
        <div className="space-y-3 rounded-xl border border-border bg-card p-6">
          <h2 className="text-lg font-semibold">
            {resolveAppMessage("pages.assessmentWorkspace.report.interimTitle")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {resolveAppMessage("pages.assessmentWorkspace.report.interimBody")}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={generateReport.isPending}
              onClick={() => generateReport.mutate()}
              data-report-action="generate-partial"
            >
              <FileTextIcon aria-hidden="true" />
              {resolveAppMessage(
                generateReport.isPending
                  ? "pages.assessmentWorkspace.report.generatingReport"
                  : "pages.assessmentWorkspace.report.generateReport",
              )}
            </Button>
            {/* Allow exporting recorded agent activity even before generating a final report artifact. */}
            <AgentLogDownloadLink assessmentId={assessmentId} />
          </div>
          {generateReport.isError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {resolveAppMessage(
                  "pages.assessmentWorkspace.report.generateFailed",
                )}
              </AlertDescription>
            </Alert>
          ) : null}
        </div>
      </div>
    );
  }
  if (detail.isError || !artifact || report.isError || !report.data)
    return (
      <div
        className={embedded ? "flex flex-col gap-3" : "flex flex-col gap-3 p-6"}
      >
        {back}
        <Alert variant="destructive">
          <AlertDescription>{copy("failed")}</AlertDescription>
        </Alert>
      </div>
    );
  const model = buildAssessmentReportPresentation(report.data);
  // A multi-repository (V4) report has no single pinned snapshot to link citations to.
  const sourceContext =
    "legacy" in model || "repositories" in model.header
      ? null
      : resolveReportSourceContext(
          repositorySetup.data,
          model.header.repositorySnapshotId,
          model.header.repositoryCommit,
        );
  const sourceContextsByKey = resolveSourceContextsByKey(repositorySetup.data);
  // Why: The workspace Report tab embeds the report directly without duplicating the standalone full-page scroll wrapper or back button.
  // How: Branch container classes and heading level via `embedded`, matching AssessmentProvenanceView.
  // Invariant: Action buttons (including PDF/JSON downloads) remain identical in standalone and embedded modes.
  return (
    <article
      data-slot="assessment-report"
      className={
        embedded
          ? "flex w-full flex-col gap-6 [&>*]:shrink-0"
          : "mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-6 overflow-y-auto px-4 py-6"
      }
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        {embedded ? (
          <h2 className="text-xl font-semibold tracking-tight">
            {copy("title")}
          </h2>
        ) : (
          back
        )}
        <AssessmentReportActions
          assessmentId={assessmentId}
          artifactId={model.header.artifactId}
          pdfSupported
          agentLogSupported
          reassessSupported
        />
      </header>
      {embedded ? null : (
        <h1 className="text-2xl font-semibold tracking-tight">
          {copy("title")}
        </h1>
      )}
      {/* Lineage both ways: where this report's assessment came from, and what was made from it. */}
      <ReassessmentOriginBanner assessmentId={assessmentId} />
      <ReassessmentHistoryList assessmentId={assessmentId} />
      {"legacy" in model ? (
        <V1Report model={model} />
      ) : model.version === ASSESSMENT_FINAL_REPORT_V2_SCHEMA_VERSION ? (
        <V2Report model={model} sourceContext={sourceContext} />
      ) : model.version === ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION ||
        model.version === ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION ? (
        <V3Report
          model={model}
          sourceContext={sourceContext}
          sourceContextsByKey={sourceContextsByKey}
          catalogRules={ruleAuditCatalog.data?.rules}
        />
      ) : (
        <Alert variant="destructive">
          <AlertDescription>{copy("failed")}</AlertDescription>
        </Alert>
      )}
      <footer className="border-t pt-4 text-xs text-muted-foreground">
        {copy("disclaimer")}
      </footer>
    </article>
  );
}
