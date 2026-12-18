"use client";

// Reveal controls only in rendered text so stored content and action identities stay intact.
import { revealHiddenText } from "@lcsp/contracts/shared";

import { formatRepositoryDocumentSafeLocator } from "@lcsp/contracts/assessment-domain";
import { useState } from "react";
import Link from "next/link";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
} from "@lcsp/contracts/assessment";
import type { MessageKey } from "@lcsp/i18n";

import {
  StatusBadge,
  STATUS_BADGE_TONES,
} from "@/components/atoms/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  useAssessmentDetailQuery,
  useAssessmentProvenanceQuery,
  useRepositorySetupQuery,
} from "@/lib/api/assessment-domain-queries";
import { useRuleAuditCatalogQuery } from "@/lib/api/rule-audit-queries";
import { PinnedProvisionContext } from "@/features/legal-library/components/molecules/pinned-provision-context";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import type { DecisionTurn } from "../../types/conversation.types";
import type { LegalRuleCitationItem } from "../../types/legal-rule-output.types";
import { copy } from "../../utils/conversation-copy";
import { buildLegalRulePresentationModel, formatHumanReadableLocator } from "../../utils/legal-rule-presentation";
import {
  stripApplicabilityAssumptionPrefix,
  type FindingNarrativeContext,
} from "../../utils/finding-narrative";
import {
  resolveLiveEvidenceSourceContext,
  resolveSourceContextsByKey,
} from "../../utils/repository-source-context";
import { CriterionGapNotice } from "../molecules/criterion-gap-notice";
import { EvidenceLinkCard } from "../molecules/evidence-link-card";
import { EvidenceRelationshipViewer } from "../molecules/evidence-relationship-viewer";
import { FindingNarrativeText } from "../molecules/finding-narrative-text";
import { FindingRiskSummary } from "../molecules/finding-risk-summary";
import { LegalExcerptQuote } from "../molecules/legal-excerpt-quote";
import { OriginalLegalExcerpt } from "../molecules/original-legal-excerpt";
import { CITATION_VIEW_STATES } from "../molecules/raw-legal-rule-viewer";

const FINDINGS = "pages.assessmentWorkspace.findings.";
const t = (key: string) => resolveAppMessage(`${FINDINGS}${key}` as MessageKey);

/** Number of linked evidence cards shown before the rest is reached through `View evidence`. */
const VISIBLE_EVIDENCE_CARDS = 4;

/**
 * Business purpose: Offer only assessment-pinned Findings source actions.
 * Business rules: A verified projection needs its historical document row, source version and digest.
 * Execution flow: 1. Return the citation only when it carries all required pins.
 * Failure cases: Missing or rejected provenance permits no source action.
 * Side effects: None.
 */
function pinnedFindingCitation(citation: LegalRuleCitationItem | undefined) {
  return citation?.provenanceVerified &&
    citation.documentRowId &&
    citation.legalSourceVersionId &&
    citation.contentSha256
    ? citation
    : undefined;
}

/**
 * Business purpose: Present one selected finding as the Figma `78 Selected-Rule Audit · Result Detail` panel (`1691:4597`): outcome, conclusion, and the three-step trace (original legal requirement, why the rule applies, linked repository evidence) with the `View evidence` and `Open legal source` actions.
 * Business rules:
 * - A recorded non-applicable rule has a conclusive applicability result and no compliance grade.
 * - The verdict, rationale, legal text and evidence come only from the recorded decision, the pinned legal library and the assessment evidence; nothing is rewritten or invented.
 * - A result without linked evidence says so instead of showing an empty gap as complete.
 * - The primary action retains its verified citation and reads its exact parent provisions from the same pinned document. Additional passages have independent verification.
 * Execution flow:
 * 1. Build the presentation model from the decision turn and assessment, pinned catalog and provenance queries.
 * 2. Render the header, the conclusion box and the three numbered trace steps along the trace rail.
 * 3. Reveal the full evidence relationship view when the customer asks for it.
 * Failure cases:
 * - Missing supporting records use the presentation model's existing fallbacks; an unavailable legal text shows the unavailable notice.
 * Side effects:
 * - Reads cached queries and toggles local disclosure state only.
 */
export function FindingDetailPanel({ turn }: { turn: DecisionTurn }) {
  const assessmentId = turn.record.assessmentId;
  const detailQuery = useAssessmentDetailQuery(assessmentId);
  const catalogQuery = useRuleAuditCatalogQuery(assessmentId);
  const provenanceQuery = useAssessmentProvenanceQuery(assessmentId);
  const repositorySetupQuery = useRepositorySetupQuery(assessmentId);
  const [showEvidence, setShowEvidence] = useState(false);
  const [focusedEvidenceId, setFocusedEvidenceId] = useState<string | null>(null);

  const model = buildLegalRulePresentationModel({
    turn,
    catalog: catalogQuery.data,
    provenance: provenanceQuery.data,
    detail: detailQuery.data,
  });
  // Keep the quote and link on the primary requirement rather than substituting a different citation.
  const primaryCitation = model.citations[0];
  const pinnedCitation = pinnedFindingCitation(primaryCitation);
  const additionalCitations = model.citations.slice(1);

  const primarySourceContext = resolveLiveEvidenceSourceContext(
    repositorySetupQuery.data,
  );
  const sourceContextsByKey = resolveSourceContextsByKey(
    repositorySetupQuery.data,
  );
  const narrativeContext: FindingNarrativeContext = {
    evidenceList: model.evidenceList,
    provenance: provenanceQuery.data,
    sourceContext: primarySourceContext,
    sourceContextsByKey,
  };
  const openEvidenceItem = (evidenceId: string) => {
    setShowEvidence(true);
    setFocusedEvidenceId(evidenceId);
  };

  // An excluded rule has no compliance grade, so applicability takes precedence over the fallback.
  const applicability = turn.record.decision.applicability;
  const isNotApplicable =
    applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE;
  const outcome = isNotApplicable ? applicability : model.compliance.outcome;
  const isCompliant = outcome === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT;
  const isNonCompliant =
    outcome === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT;
  // A finished "could not be established" result keeps the warning tone but has its own verdict wording.
  const isInsufficientEvidence =
    outcome === RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE;
  // Criteria the auditor could not determine, each with what was missing and what was checked.
  const undeterminedCriteria = model.obligation.criteria.filter(
    (criterion) =>
      criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
  );
  const tone = isNotApplicable
    ? STATUS_BADGE_TONES.neutral
    : isCompliant
      ? STATUS_BADGE_TONES.success
      : isNonCompliant
        ? STATUS_BADGE_TONES.danger
        : STATUS_BADGE_TONES.warning;
  const evidenceCount = model.evidenceList.length;
  const sourceLabel = [model.identity.documentTitle, model.identity.locator]
    .filter(Boolean)
    .join(" · ");
  const verdictKey = isNotApplicable
    ? "decision.verdict.notApplicable"
    : isCompliant
      ? "decision.verdict.compliant"
      : isNonCompliant
        ? "decision.verdict.nonCompliant"
        : isInsufficientEvidence
          ? "decision.verdict.insufficientEvidence"
          : "decision.verdict.undetermined";

  const steps = [
    { key: "original", label: t("detailStepOriginal") },
    {
      key: "why",
      label: t(isNotApplicable ? "detailStepWhyNotApplicable" : "detailStepWhy"),
    },
    { key: "evidence", label: t("detailStepEvidence") },
  ];

  return (
    <article
      id={`decision-${turn.decisionId}`}
      data-slot="finding-detail-panel"
      data-decision-id={turn.decisionId}
      data-decision-outcome={outcome}
      data-rule-id={turn.assessmentRuleId}
      className="relative flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card p-4 shadow-md sm:p-5"
    >
      <span
        aria-hidden="true"
        className="absolute top-3.5 -left-px h-11.5 w-0.75 rounded-xs bg-brand"
      />
      <header className="space-y-2">
        <h3 className="text-2xl leading-tight font-semibold text-foreground">
          {revealHiddenText(model.identity.concept)}
        </h3>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border pb-3">
          <span data-slot="compliance-outcome-badge" data-tone={tone}>
            <StatusBadge tone={tone}>
              {copy(`decision.outcomes.${outcome}`)}
            </StatusBadge>
          </span>
          <span
            data-slot="applicability-summary"
            className="text-xs text-muted-foreground"
          >
            {revealHiddenText(t(
              evidenceCount === 0
                ? "detailEvidenceSummaryNone"
                : evidenceCount === 1
                  ? "detailEvidenceSummaryOne"
                  : "detailEvidenceSummary",
            )
              .replace("{count}", String(evidenceCount))
              .replace(
                "{applicability}",
                copy(`decision.outcomes.${applicability}`),
              ))}
          </span>
        </div>
      </header>

      <div
        data-slot="finding-conclusion"
        className={cn(
          "rounded-lg border px-3 py-2.5",
          isNotApplicable
            ? "border-border bg-muted"
            : isCompliant
              ? "border-status-success-border bg-status-success-bg"
              : isNonCompliant
                ? "border-status-danger-border bg-status-danger-bg"
                : "border-status-warning-border bg-status-warning-bg",
        )}
      >
        <p
          className={cn(
            "text-sm font-medium",
            isNotApplicable
              ? "text-foreground"
              : isCompliant
                ? "text-status-success"
                : isNonCompliant
                  ? "text-status-danger"
                  : "text-status-warning",
          )}
        >
          {copy(verdictKey)}
        </p>
        <p className="mt-0.5 text-xs whitespace-pre-wrap text-muted-foreground">
          <FindingNarrativeText
            text={model.compliance.rationale}
            context={narrativeContext}
            onSelectEvidence={openEvidenceItem}
          />
        </p>
        {undeterminedCriteria.length > 0 ? (
          <ul
            data-slot="finding-undetermined-criteria"
            className="mt-2 flex flex-col gap-2"
          >
            {undeterminedCriteria.map((criterion) => (
              <li key={criterion.criterionId} className="space-y-1">
                <p className="text-xs text-foreground">
                  <FindingNarrativeText
                    text={criterion.rationale}
                    context={narrativeContext}
                    onSelectEvidence={openEvidenceItem}
                  />
                </p>
                {criterion.gap ? (
                  <CriterionGapNotice
                    gap={criterion.gap}
                    narrativeContext={narrativeContext}
                    onSelectEvidence={openEvidenceItem}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      <FindingRiskSummary
        decision={turn.record.decision}
        narrativeContext={narrativeContext}
        onSelectEvidence={openEvidenceItem}
      />

      <ol className="relative flex flex-col gap-4">
        <span
          aria-hidden="true"
          className="absolute top-2 bottom-4 left-1.25 w-0.5 rounded-xs bg-brand/50"
        />
        {steps.map((step, index) => (
          <li key={step.key} className="relative pl-7">
            <span
              aria-hidden="true"
              className="absolute top-1.5 left-0 size-3 rounded-full border-2 border-brand bg-card"
            />
            <h4 className="text-base font-semibold text-foreground">
              {index + 1}
              <span className="ml-2">{revealHiddenText(step.label)}</span>
            </h4>
            {step.key === "original" ? (
              <div className="mt-1 space-y-2">
                <p className="text-xs font-medium text-brand-deep">
                  {revealHiddenText(t("detailExcerptLabel").replace("{source}", sourceLabel))}
                </p>
                {/* Give the verified excerpt its legal context without falling back to the current library. */}
                {pinnedCitation?.documentRowId ? (
                  <div className="space-y-3">
                    <PinnedProvisionContext
                      assessmentId={assessmentId}
                      documentRowId={pinnedCitation.documentRowId}
                      locator={pinnedCitation.locator}
                      contentSha256={pinnedCitation.contentSha256 ?? undefined}
                    />
                    <p className="font-semibold">
                      {revealHiddenText(formatHumanReadableLocator(pinnedCitation.locator.split("::").at(-1) ?? pinnedCitation.locator))}
                    </p>
                    <LegalExcerptQuote
                      documentRowId={null}
                      locator={pinnedCitation.locator}
                      verifiedText={pinnedCitation.rawContent}
                    />
                  </div>
                ) : <LegalExcerptQuote documentRowId={null} locator="" />}
                {primaryCitation?.provenanceVerified === false ? (
                  <p
                    data-citation-status={CITATION_VIEW_STATES.UNVERIFIED}
                    className="text-xs text-muted-foreground"
                  >
                    {copy("decision.citationUnverifiedStatus")}
                  </p>
                ) : null}
                {additionalCitations.length > 0 ? (
                  <details className="rounded-md border border-border px-3 py-2">
                    <summary className="cursor-pointer text-sm font-medium">
                      {revealHiddenText(t("additionalLegalSources"))}
                    </summary>
                    <div className="mt-2 flex min-w-0 flex-col gap-2">
                      {additionalCitations.map((citation) => {
                        // Each source fails closed on its own pins, independently of the primary citation.
                        const pinned = pinnedFindingCitation(citation);
                        return (
                          <OriginalLegalExcerpt
                            key={`${citation.documentId}::${citation.locator}`}
                            {...citation}
                            assessmentId={assessmentId}
                            documentRowId={pinned?.documentRowId ?? null}
                            rawContent={pinned?.rawContent ?? null}
                            sourceUrl={pinned?.sourceUrl ?? null}
                            allowLibraryFallback={false}
                          />
                        );
                      })}
                    </div>
                  </details>
                ) : null}
              </div>
            ) : null}
            {step.key === "why" ? (
              <p className="mt-1 text-sm text-muted-foreground">
                <FindingNarrativeText
                  text={stripApplicabilityAssumptionPrefix(
                    model.applicability.targetActivity ||
                      model.applicability.basisFindings
                        .map((basis) => basis.rationale)
                        .join("; "),
                  )}
                  context={narrativeContext}
                  onSelectEvidence={openEvidenceItem}
                />
              </p>
            ) : null}
            {step.key === "evidence" ? (
              evidenceCount === 0 ? (
                <p className="mt-1 text-sm text-status-warning">
                  {revealHiddenText(t("detailNoEvidence"))}
                </p>
              ) : (
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  {model.evidenceList
                    .slice(0, VISIBLE_EVIDENCE_CARDS)
                    .map((evidence, evidenceIndex) => (
                      <EvidenceLinkCard
                        key={evidence.evidenceId}
                        index={evidenceIndex + 1}
                        // Resolve evidence type tokens (e.g. SEARCH_COVERAGE) via @lcsp/i18n when no file path exists.
                        title={
                          evidence.path ??
                          copy(`provenance.evidenceTypes.${evidence.type}`)
                        }
                        detail={
                          evidence.documentProvenance
                      ? formatRepositoryDocumentSafeLocator(evidence.documentProvenance).slice(evidence.documentProvenance.path.length + 1)
                      : evidence.startLine
                            ? `L${evidence.startLine}–${evidence.endLine ?? evidence.startLine}`
                            : null
                        }
                        onOpen={() => {
                          setShowEvidence(true);
                          setFocusedEvidenceId(evidence.evidenceId);
                        }}
                      />
                    ))}
                </div>
              )
            ) : null}
          </li>
        ))}
      </ol>

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Button
          type="button"
          aria-expanded={showEvidence}
          onClick={() => setShowEvidence((open) => !open)}
        >
          {revealHiddenText(t("viewEvidence"))}
        </Button>
        {pinnedCitation?.documentRowId ? (
          <Link
            href={`/laws/${encodeURIComponent(pinnedCitation.documentRowId)}?locator=${encodeURIComponent(pinnedCitation.locator)}&assessmentId=${encodeURIComponent(assessmentId)}`}
            className={buttonVariants({ variant: "outline" })}
          >
            {revealHiddenText(t("openLegalSource"))}
          </Link>
        ) : null}
      </div>

      {showEvidence ? (
        <section
          aria-label={copy("decision.evidenceAndTraceabilityTitle")}
          className="rounded-lg border border-border bg-muted/20 p-3"
        >
          <EvidenceRelationshipViewer
            evidenceList={model.evidenceList}
            focusedEvidenceId={focusedEvidenceId}
            hasEvidenceGap={model.hasEvidenceGap}
            sourceContext={primarySourceContext}
            sourceContextsByKey={sourceContextsByKey}
          />
        </section>
      ) : null}
    </article>
  );
}
