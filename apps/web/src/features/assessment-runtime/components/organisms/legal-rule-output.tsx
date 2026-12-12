"use client";

// Reveal controls only in rendered text so stored content and action identities stay intact.
import { revealHiddenText } from "@lcsp/contracts/shared";

import { Badge } from "@/components/ui/badge";
import { StatusBadge, STATUS_BADGE_TONES } from "@/components/atoms/status-badge";
import { Button } from "@/components/ui/button";
import {
  useAssessmentDetailQuery,
  useAssessmentProvenanceQuery,
  useRepositorySetupQuery,
} from "@/lib/api/assessment-domain-queries";
import { useActiveLegalLibraryQuery } from "@/lib/api/legal-source-queries";
import { useRuleAuditCatalogQuery } from "@/lib/api/rule-audit-queries";
import { cn } from "@/lib/utils";
import { RULE_DECISION_COMPLIANCE_OUTCOMES } from "@lcsp/contracts/assessment";
import type { AssessmentRepositorySetup } from "@lcsp/contracts/assessment-domain";
import {
  AlertTriangleIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronUpIcon,
  FileCode2Icon,
  InfoIcon,
  ListTreeIcon,
  MessageSquareShareIcon,
  ScaleIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import type { DecisionTurn } from "../../types/conversation.types";
import { CRITERION_OUTCOME_BADGE_VARIANTS } from "../../config/finding-outcome.config";
import { copy } from "../../utils/conversation-copy";
import { buildLegalRulePresentationModel } from "../../utils/legal-rule-presentation";
import { ComplianceReasoningSummary } from "../molecules/compliance-reasoning-summary";
import { CriterionGapNotice } from "../molecules/criterion-gap-notice";
import { EvidenceRelationshipViewer } from "../molecules/evidence-relationship-viewer";
import { RawLegalRuleViewer } from "../molecules/raw-legal-rule-viewer";

type LegalRuleOutputProps = {
  turn: DecisionTurn;
};

type ActiveDetailSection =
  "evidence" | "rawRule" | "synthesis" | "applicability" | null;

/**
 * Business purpose: Bind live evidence links to the exact active repository snapshot shown by the assessment setup API.
 * Business rules: Connection and snapshot must agree on provider, repository, connection ID, assessment, and pinned commit; incomplete provenance does not produce a link.
 * Execution flow: 1. Read the setup connection and snapshot. 2. Compare their association and identity fields. 3. Return the canonical source context only on an exact match.
 * Failure cases: Missing or contradictory setup metadata returns null while preserving the internal evidence view.
 * Side effects: Pure projection of fetched setup data; no assessment or evidence records are changed.
 */
export function resolveLiveEvidenceSourceContext(
  setup: AssessmentRepositorySetup | undefined,
) {
  const connection = setup?.connection;
  const snapshot = setup?.snapshot;
  if (
    !connection?.canonicalRepositoryUrl ||
    !snapshot ||
    snapshot.assessmentId !== setup?.assessmentId ||
    snapshot.connectionId !== connection.connectionId ||
    snapshot.provider !== connection.provider ||
    snapshot.repositoryFullName !== connection.repositoryFullName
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
 * Business purpose: Present a recorded compliance decision with its legal basis and evidence.
 * Business rules: Keep source content intact and translate interface captions using the active locale.
 * Execution flow:
 * 1. Resolve the decision, linked sources and evidence into the existing presentation model.
 * 2. Show the result and let customers expand its supporting details or ask a follow-up question.
 * Failure cases: Missing supporting records use the presentation model's existing fallbacks.
 * Side effects: Reads cached assessment queries and updates local disclosure and composer state.
 */
export function LegalRuleOutput({ turn }: LegalRuleOutputProps) {
  const assessmentId = turn.record.assessmentId;
  const detailQuery = useAssessmentDetailQuery(assessmentId);
  const catalogQuery = useRuleAuditCatalogQuery(assessmentId);
  const libraryQuery = useActiveLegalLibraryQuery();
  const provenanceQuery = useAssessmentProvenanceQuery(assessmentId);
  const repositorySetupQuery = useRepositorySetupQuery(assessmentId);

  // Progressive disclosure: default to collapsed executive view for instant scannability
  const [activeSection, setActiveSection] = useState<ActiveDetailSection>(null);

  const applicabilityRef = useRef<HTMLDivElement>(null);
  const obligationRef = useRef<HTMLDivElement>(null);
  const evidenceRef = useRef<HTMLDivElement>(null);
  const conclusionRef = useRef<HTMLDivElement>(null);
  const rawRuleRef = useRef<HTMLDivElement>(null);

  const model = buildLegalRulePresentationModel({
    turn,
    catalog: catalogQuery.data,
    library: libraryQuery.data,
    provenance: provenanceQuery.data,
    detail: detailQuery.data,
  });

  const isCompliant =
    model.compliance.outcome === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT;
  const isNonCompliant =
    model.compliance.outcome ===
    RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT;
  // The auditor looked and could not settle the rule: a finished result with its own label, not a pending "undetermined".
  const isInsufficientEvidence =
    model.compliance.outcome ===
    RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE;

  // What the auditor could not establish, shown beside the verdict so the customer needs no toggle to see why.
  const undeterminedGaps = model.obligation.criteria.flatMap((criterion) =>
    criterion.gap ? [criterion.gap] : [],
  );

  const toggleSection = (section: ActiveDetailSection) => {
    setActiveSection((curr) => (curr === section ? null : section));
  };

  const handleNavigateToObligation = (criterionId?: string | null) => {
    setActiveSection("applicability");
    if (criterionId) {
      setTimeout(() => {
        const el = document.getElementById(`criterion-${criterionId}`);
        if (el) {
          el.scrollIntoView({ behavior: "smooth", block: "center" });
          el.classList.add("ring-2", "ring-primary");
          setTimeout(() => el.classList.remove("ring-2", "ring-primary"), 2000);
        }
      }, 100);
    }
  };

  /**
   * Business purpose: Help the customer ask about the currently displayed legal requirement.
   * Business rules: Use the selected language and preserve the requirement's concept and locator.
   * Execution flow:
   * 1. Build the translated question and focus the existing composer when present.
   * Failure cases: Without a composer, no draft is changed.
   * Side effects: Replaces the local composer draft; does not submit a message.
   */
  const handleAskAboutRule = () => {
    const prompt = copy("decision.askAboutRulePrompt", {
      concept: model.identity.concept,
      locator: model.identity.locator,
    });
    const composer = document.querySelector<
      HTMLTextAreaElement | HTMLInputElement
    >(
      'textarea[data-slot="chat-input"], input[data-slot="chat-input"], textarea',
    );
    if (composer) {
      composer.value = prompt;
      composer.focus();
    }
  };

  const primaryEvidence = model.evidenceList[0];

  return (
    <article
      id={`decision-${turn.decisionId}`}
      data-slot="legal-rule-output"
      data-decision-id={turn.decisionId}
      data-decision-outcome={model.compliance.outcome}
      data-rule-id={turn.assessmentRuleId}
      className={cn(
        "flex w-full flex-col gap-4 rounded-xl border bg-card p-4 sm:p-5 shadow-xs transition-all",
        isCompliant
          ? "border-status-success-border"
          : isNonCompliant
            ? "border-status-danger-border"
            : "border-border",
      )}
    >
      {/* 1. EXECUTIVE VERDICT HEADER (Nhìn phát biết kết quả liền trong 2 giây) */}
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-foreground tracking-tight wrap-break-word">
                {revealHiddenText(model.identity.concept)}
              </h3>
              <Badge
                variant="outline"
                className="border-primary/40 bg-primary/10 text-primary font-semibold text-xs"
              >
                <ShieldCheckIcon className="mr-1 size-3.5" aria-hidden="true" />
                {copy("decision.applicableRuleBadge")}
              </Badge>
            </div>

            <p
              data-slot="applicability-summary"
              className="text-xs text-muted-foreground"
            >
              {copy(
                model.evidenceList.length === 0
                  ? "decision.applicableEvidenceSummaryNone"
                  : model.evidenceList.length === 1
                    ? "decision.applicableEvidenceSummaryOne"
                    : "decision.applicableEvidenceSummary",
                { count: model.evidenceList.length },
              )}
            </p>

            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <BookOpenIcon
                className="size-3.5 text-primary shrink-0"
                aria-hidden="true"
              />
              <span className="font-medium text-foreground/80 wrap-break-word">
                {revealHiddenText(model.identity.documentTitle)} · {revealHiddenText(model.identity.locator)}
              </span>
            </div>
          </div>

          {/* Compliance Outcome Badge - High Visual Contrast */}
          <div className="flex items-center gap-2 shrink-0">
            <span
              data-slot="compliance-outcome-badge"
              data-tone={
                isCompliant
                  ? STATUS_BADGE_TONES.success
                  : isNonCompliant
                    ? STATUS_BADGE_TONES.danger
                    : STATUS_BADGE_TONES.warning
              }
            >
              <StatusBadge
                tone={
                  isCompliant
                    ? STATUS_BADGE_TONES.success
                    : isNonCompliant
                      ? STATUS_BADGE_TONES.danger
                      : STATUS_BADGE_TONES.warning
                }
              >
                {revealHiddenText(isCompliant
                  ? copy("decision.outcomes.COMPLIANT")
                  : isNonCompliant
                    ? copy("decision.outcomes.NON_COMPLIANT")
                    : isInsufficientEvidence
                      ? copy("decision.outcomes.INSUFFICIENT_EVIDENCE")
                      : copy("decision.outcomes.UNDETERMINED"))}
              </StatusBadge>
            </span>
          </div>
        </div>

        {/* BOTTOM-LINE VERDICT BANNER (Không văn bản thừa, lãnh đạo đọc 1 câu hiểu ngay) */}
        <div
          className={cn(
            "rounded-lg border p-3.5 transition-colors",
            isCompliant
              ? "border-status-success-border bg-status-success-bg"
              : isNonCompliant
                ? "border-status-danger-border bg-status-danger-bg"
                : "border-status-warning-border bg-status-warning-bg",
          )}
        >
          <div className="flex items-start gap-3">
            {isCompliant ? (
              <CheckCircle2Icon className="size-5 text-status-success shrink-0 mt-0.5" aria-hidden="true" />
            ) : isNonCompliant ? (
              <AlertTriangleIcon className="size-5 text-status-danger shrink-0 mt-0.5" aria-hidden="true" />
            ) : (
              <InfoIcon className="size-5 text-status-warning shrink-0 mt-0.5" aria-hidden="true" />
            )}
            <div className="flex-1 space-y-1">
              <p className="text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap">
                {revealHiddenText(model.compliance.rationale)}
              </p>
              {isInsufficientEvidence && undeterminedGaps.length > 0 ? (
                <ul
                  data-slot="insufficient-evidence-gaps"
                  className="list-disc space-y-0.5 pl-4 text-xs text-foreground"
                >
                  {undeterminedGaps.map((gap, index) => (
                    <li key={`${index}-${gap.missingInformation}`}>
                      <span className="font-medium">
                        {copy("decision.gap.missingInformation")}:
                      </span>{revealHiddenText(" ")}
                      {revealHiddenText(gap.missingInformation)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        </div>

        {/* Quick Highlights: File code vi phạm, nghĩa vụ (scannable chips) */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {primaryEvidence?.path ? (
            <span className="inline-flex items-center gap-1.5 rounded-md border border-border/80 bg-muted/40 px-2.5 py-1 font-mono text-xs text-foreground">
              <FileCode2Icon
                className="size-3 text-muted-foreground"
                aria-hidden="true"
              />
              <span>{revealHiddenText(primaryEvidence.path)}</span>
              {primaryEvidence.startLine && (
                <span className="text-muted-foreground">
                  (L{primaryEvidence.startLine}–{primaryEvidence.endLine})
                </span>
              )}
            </span>
          ) : null}

          <span className="inline-flex items-center gap-1.5 rounded-md border border-border/80 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
            <ScaleIcon
              className="size-3 text-muted-foreground"
              aria-hidden="true"
            />
            <span>{revealHiddenText(model.obligation.summary || model.obligation.title)}</span>
          </span>
        </div>
      </header>

      {/* 2. PROGRESSIVE DISCLOSURE ACTION BAR (Các nút bấm xem chi tiết khi người dùng cần) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-b border-border/60 py-2">
        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label={copy("decision.details")}
        >
          <Button
            type="button"
            aria-expanded={activeSection === "evidence"}
            variant={activeSection === "evidence" ? "secondary" : "outline"}
            size="sm"
            onClick={() => toggleSection("evidence")}
            className="h-8 text-xs font-medium gap-1.5"
          >
            <FileCode2Icon
              className="size-3.5 text-primary"
              aria-hidden="true"
            />
            <span>
              {copy("decision.viewEvidence", {
                count: model.evidenceList.length,
              })}
            </span>
            {activeSection === "evidence" ? (
              <ChevronUpIcon className="size-3" aria-hidden="true" />
            ) : (
              <ChevronDownIcon className="size-3" aria-hidden="true" />
            )}
          </Button>

          <Button
            type="button"
            aria-expanded={activeSection === "rawRule"}
            variant={activeSection === "rawRule" ? "secondary" : "outline"}
            size="sm"
            onClick={() => toggleSection("rawRule")}
            className="h-8 text-xs font-medium gap-1.5"
          >
            <BookOpenIcon
              className="size-3.5 text-indigo-500"
              aria-hidden="true"
            />
            <span>{copy("decision.rawLegalRule")}</span>
            {activeSection === "rawRule" ? (
              <ChevronUpIcon className="size-3" aria-hidden="true" />
            ) : (
              <ChevronDownIcon className="size-3" aria-hidden="true" />
            )}
          </Button>

          <Button
            type="button"
            aria-expanded={activeSection === "synthesis"}
            variant={activeSection === "synthesis" ? "secondary" : "outline"}
            size="sm"
            onClick={() => toggleSection("synthesis")}
            className="h-8 text-xs font-medium gap-1.5"
          >
            <ListTreeIcon
              className="size-3.5 text-purple-500"
              aria-hidden="true"
            />
            <span>{copy("decision.reasoning")}</span>
            {activeSection === "synthesis" ? (
              <ChevronUpIcon className="size-3" aria-hidden="true" />
            ) : (
              <ChevronDownIcon className="size-3" aria-hidden="true" />
            )}
          </Button>

          <Button
            type="button"
            aria-expanded={activeSection === "applicability"}
            variant={
              activeSection === "applicability" ? "secondary" : "outline"
            }
            size="sm"
            onClick={() => toggleSection("applicability")}
            className="h-8 text-xs font-medium gap-1.5"
          >
            <InfoIcon className="size-3.5 text-sky-500" aria-hidden="true" />
            <span>{copy("decision.applicabilityTitle")}</span>
            {activeSection === "applicability" ? (
              <ChevronUpIcon className="size-3" aria-hidden="true" />
            ) : (
              <ChevronDownIcon className="size-3" aria-hidden="true" />
            )}
          </Button>
        </div>

        <Button
          type="button"
          data-slot="ask-follow-up-rule"
          variant="outline"
          size="sm"
          onClick={handleAskAboutRule}
          className="h-8 text-xs border-primary/30 text-primary hover:bg-primary/10 gap-1.5 ml-auto"
        >
          <MessageSquareShareIcon className="size-3.5" aria-hidden="true" />
          <span>{copy("decision.askAboutRule")}</span>
        </Button>
      </div>

      {/* 4. DETAIL DRAWERS (Chỉ bung mở khi người dùng bấm nút tương ứng) */}
      <div className="space-y-4">
        {/* Detail A: Evidence Relationship Viewer */}
        <div
          ref={evidenceRef}
          className={cn(activeSection === "evidence" ? "block" : "hidden")}
        >
          <section
            aria-labelledby={`evidence-title-${turn.decisionId}`}
            className="flex flex-col gap-3 rounded-lg border border-border/70 bg-card p-4 shadow-2xs"
          >
            <header className="flex items-center justify-between gap-2 border-b border-border/40 pb-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <FileCode2Icon
                  className="size-4 text-primary"
                  aria-hidden="true"
                />
                <h4 id={`evidence-title-${turn.decisionId}`}>
                  {copy("decision.evidenceAndTraceabilityTitle")}
                </h4>
              </div>
              <span className="text-xs text-muted-foreground font-medium">
                {copy("decision.evidenceCount", {
                  count: model.evidenceList.length,
                })}
              </span>
            </header>
            <EvidenceRelationshipViewer
              evidenceList={model.evidenceList}
              hasEvidenceGap={model.hasEvidenceGap}
              sourceContext={resolveLiveEvidenceSourceContext(
                repositorySetupQuery.data,
              )}
              onNavigateToObligation={handleNavigateToObligation}
            />
          </section>
        </div>

        {/* Detail B: Raw Legal Rule Viewer (supports multiple pinned citations or explicit missing state) */}
        <div
          ref={rawRuleRef}
          className={cn(
            activeSection === "rawRule" ? "flex flex-col gap-3" : "hidden",
          )}
        >
          {model.citations.length > 0 ? (
            model.citations.map((cit) => (
              <RawLegalRuleViewer
                key={`${cit.documentId}::${cit.locator}`}
                documentTitle={cit.documentTitle}
                documentNumber={cit.documentNumber}
                locator={cit.locator}
                sourceUrl={cit.sourceUrl}
                effectiveStatus={cit.effectiveStatus}
                effectiveDate={cit.effectiveDate}
                documentRowId={cit.documentRowId}
                assessmentId={assessmentId}
                hasOriginal={cit.hasOriginal}
                rawContent={cit.rawContent}
                contentSha256={cit.contentSha256}
                legalSourceVersionId={cit.legalSourceVersionId}
                provenanceVerified={cit.provenanceVerified}
                legalRequirementTitle={cit.legalRequirementTitle}
                allowLibraryFallback={false}
              />
            ))
          ) : (
            <p
              data-citation-status="MISSING"
              className="rounded-lg border border-dashed border-border bg-muted/20 p-4 text-xs text-muted-foreground"
            >
              {copy("decision.missingLegalCitationBody")}
            </p>
          )}
        </div>

        {/* Detail C: 5-Step Reasoning Synthesis */}
        <div
          ref={conclusionRef}
          className={cn(activeSection === "synthesis" ? "block" : "hidden")}
        >
          <section
            aria-labelledby={`synthesis-title-${turn.decisionId}`}
            className="flex flex-col gap-3 rounded-lg border border-border/70 bg-card p-4 shadow-2xs"
          >
            <header className="flex items-center justify-between gap-2 border-b border-border/40 pb-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <ListTreeIcon
                  className="size-4 text-purple-500"
                  aria-hidden="true"
                />
                <h4 id={`synthesis-title-${turn.decisionId}`}>
                  {copy("decision.reasoningAndConclusionTitle")}
                </h4>
              </div>
            </header>
            <ComplianceReasoningSummary
              synthesis={model.synthesis}
              outcome={model.compliance.outcome}
              onAskAboutRule={handleAskAboutRule}
            />
          </section>
        </div>

        {/* Detail D: Applicability & Legal Basis */}
        <div
          ref={applicabilityRef}
          className={cn(activeSection === "applicability" ? "block" : "hidden")}
        >
          <div
            data-slot="applicability-explanation"
            className="flex flex-col gap-4 rounded-lg border border-border/70 bg-card p-4 shadow-2xs text-xs"
          >
            <header className="flex items-center justify-between gap-2 border-b border-border/40 pb-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <InfoIcon className="size-4 text-sky-500" aria-hidden="true" />
                <h4 id={`applicability-title-${turn.decisionId}`}>
                  {copy("decision.applicabilityTitle")}
                </h4>
              </div>
            </header>

            {/* Target Activity */}
            <div className="space-y-1">
              <span className="font-semibold text-foreground">
                1. {copy("decision.targetActivity")}:
              </span>
              <p className="text-muted-foreground leading-relaxed pl-3.5">
                {revealHiddenText(model.applicability.targetActivity)}
              </p>
            </div>

            {/* Applicability Criteria */}
            <div className="space-y-1">
              <span className="font-semibold text-foreground">
                2. {copy("decision.applicabilityCriteria")}:
              </span>
              <p className="text-muted-foreground leading-relaxed pl-3.5">
                {revealHiddenText(model.applicability.conditions.join("; ") ||
                  model.applicability.targetActivity)}
              </p>
            </div>

            {/* Supporting Basis */}
            <div className="space-y-1">
              <span className="font-semibold text-foreground">
                3. {copy("decision.supportingBasis")}:
              </span>
              <p className="text-muted-foreground leading-relaxed pl-3.5">
                {revealHiddenText(model.applicability.basisFindings
                  .map((b) => b.rationale)
                  .join("; ") || model.applicability.targetActivity)}
              </p>
            </div>

            {/* Criteria Breakdown (Không hiển thị ID kỹ thuật) */}
            {model.obligation.criteria.length > 0 && (
              <div
                ref={obligationRef}
                className="pt-2 border-t border-border/40"
              >
                <span className="font-semibold text-foreground block mb-2">
                  {copy("decision.criteria")} (
                  {model.obligation.criteria.length}):
                </span>
                <ul className="flex flex-col gap-2">
                  {model.obligation.criteria.map((criterion, idx) => {
                    return (
                      <li
                        key={idx}
                        id={`criterion-${criterion.criterionId}`}
                        className="flex flex-col gap-1 rounded-md border border-border/60 bg-muted/30 p-2.5 transition-shadow"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-foreground">
                            {revealHiddenText(criterion.rationale ||
                              copy("decision.criterionTitle"))}
                          </span>
                          <Badge
                            variant={
                              CRITERION_OUTCOME_BADGE_VARIANTS[
                                criterion.outcome
                              ]
                            }
                            className="text-xs py-0 shrink-0"
                          >
                            {copy(`decision.outcomes.${criterion.outcome}`)}
                          </Badge>
                        </div>
                        {criterion.gap ? (
                          <CriterionGapNotice gap={criterion.gap} />
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}
