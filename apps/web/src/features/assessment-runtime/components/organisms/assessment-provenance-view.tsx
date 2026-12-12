"use client";

// Reveal controls only in rendered text so stored content and action identities stay intact.
import { revealHiddenText } from "@lcsp/contracts/shared";

import Link from "next/link";
import {
  ArrowLeftIcon,
  DownloadIcon,
  GitCommitIcon,
  ScrollTextIcon,
  CpuIcon,
  FileCheckIcon,
  HelpCircleIcon,
  BoxesIcon,
  HistoryIcon,
} from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAssessmentProvenanceQuery } from "@/lib/api/assessment-domain-queries";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_AUDIT_MODES,
  TRACKING_RULE_OUTCOMES,
} from "@lcsp/contracts/assessment-domain";
import { LOCALES } from "@lcsp/contracts/shared";
import { appLocale } from "@/lib/locale";
import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import { copy } from "../../utils/conversation-copy";
import {
  formatProvenanceActorType,
  formatProvenanceArtifactKind,
  formatProvenanceArtifactState,
  formatProvenanceEventType,
  formatProvenanceEvidenceType,
  formatProvenanceExecutionState,
  formatProvenanceFactAuthority,
  formatProvenanceHumanStatus,
} from "../../utils/provenance-business-labels";
import { legalLibraryVersionLabel } from "@/features/admin/utils/legal-library-version-overview";

/**
 * The assessment provenance record: pinned repository and rule set, runtime lineage, the customer's answers and the integrity fingerprint.
 * `embedded` renders only the record, without its own page header and scroll area, so the Source & evidence tab can show it as the "Technical provenance" section.
 */
export function AssessmentProvenanceView({
  assessmentId,
  embedded = false,
}: {
  assessmentId: string;
  embedded?: boolean;
}) {
  const provenance = useAssessmentProvenanceQuery(assessmentId);

  const backLink = (
    <Link
      href={`/assessments/${encodeURIComponent(assessmentId)}`}
      className={buttonVariants({ variant: "ghost", size: "sm" })}
    >
      <ArrowLeftIcon className="size-4" aria-hidden="true" />
      {copy("provenance.back")}
    </Link>
  );

  if (provenance.isPending) {
    return (
      <div
        className="flex h-full min-h-0 w-full items-center justify-center p-6"
        role="status"
      >
        <p className="text-sm text-muted-foreground">
          {copy("provenance.loading")}
        </p>
      </div>
    );
  }

  if (provenance.isError || !provenance.data) {
    return (
      <div className="mx-auto flex h-full min-h-0 w-full max-w-4xl flex-col gap-4 p-6">
        <div>{backLink}</div>
        <Alert variant="destructive">
          <AlertDescription>{copy("provenance.failed")}</AlertDescription>
        </Alert>
      </div>
    );
  }

  const data = provenance.data;
  const scope = data.auditScope;
  const isSelectedScope =
    scope?.auditMode === ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED;
  const downloadUrl = `/api/assessments/${encodeURIComponent(assessmentId)}/provenance/download`;

  const facts = data.acceptedFacts;
  const conceptByRuleId = new Map(
    data.coverage.map((item) => [item.assessmentRuleId, item.concept]),
  );
  const factById = new Map(facts.map((fact) => [fact.factId, fact]));
  const evidenceById = new Map(
    data.acceptedEvidence.map((ev) => [ev.evidenceId, ev]),
  );
  const formatFactSummary = (statement: string) => {
    const marker = "Agent-authored question (context only):";
    const markerIndex = statement.indexOf(marker);
    if (markerIndex === -1) {
      return { primaryAnswer: statement, questionContext: null };
    }
    return {
      primaryAnswer: statement
        .slice(0, markerIndex)
        .replace(/^Customer answer:\s*/i, "")
        .trim(),
      questionContext: statement.slice(markerIndex + marker.length).trim(),
    };
  };
  const outcomeLabel = (applicability: string, compliance: string | null) => {
    if (applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE) {
      return resolveAppMessage(
        `pages.workspace.tracking.outcome.${TRACKING_RULE_OUTCOMES.NOT_APPLICABLE}` as MessageKey,
      );
    }
    if (compliance === TRACKING_RULE_OUTCOMES.COMPLIANT) {
      return resolveAppMessage(
        `pages.workspace.tracking.outcome.${TRACKING_RULE_OUTCOMES.COMPLIANT}` as MessageKey,
      );
    }
    if (compliance === TRACKING_RULE_OUTCOMES.NON_COMPLIANT) {
      return resolveAppMessage(
        `pages.workspace.tracking.outcome.${TRACKING_RULE_OUTCOMES.NON_COMPLIANT}` as MessageKey,
      );
    }
    // A rule the auditor could not settle keeps its own label instead of falling back to the raw applicability value.
    if (compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE) {
      return copy("decision.outcomes.INSUFFICIENT_EVIDENCE");
    }
    return applicability;
  };

  return (
    <article
      data-slot="assessment-provenance"
      className={
        embedded
          ? "flex w-full flex-col gap-6 [&>*]:shrink-0"
          : "mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-6 overflow-y-auto px-4 py-6 md:px-6 [&>*]:shrink-0"
      }
    >
      {/* Header */}
      {embedded ? (
        <div className="flex justify-end">
          <a
            href={downloadUrl}
            data-slot="export-provenance-button"
            download={`assessment-${assessmentId}-provenance.json`}
            className={buttonVariants({ size: "sm" })}
          >
            <DownloadIcon className="size-4" aria-hidden="true" />
            {copy("provenance.downloadProvenance")}
          </a>
        </div>
      ) : (
        <header className="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
          <div className="flex items-center gap-3">
            {backLink}
            <div>
              <h1 className="text-xl font-semibold tracking-tight">
                {revealHiddenText(data.name)}
              </h1>
              <p className="text-xs text-muted-foreground">
                {copy("provenance.title")}
              </p>
            </div>
          </div>
          <a
            href={downloadUrl}
            data-slot="export-provenance-button"
            download={`assessment-${assessmentId}-provenance.json`}
            className={buttonVariants({ size: "sm" })}
          >
            <DownloadIcon className="size-4" aria-hidden="true" />
            {copy("provenance.downloadProvenance")}
          </a>
        </header>
      )}

      {/* Pinned Foundations */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <GitCommitIcon className="size-4 text-primary" aria-hidden="true" />
          {copy("provenance.pins")}
        </h2>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Card>
            <CardHeader className="pb-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-sm font-semibold">
                  {copy("provenance.repository")}
                </CardTitle>
                {data.pins?.pinnedAt ? (
                  <span className="text-xs text-muted-foreground">
                    Pinned At: {revealHiddenText(new Date(data.pins.pinnedAt).toLocaleString())}
                  </span>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="space-y-3 text-xs text-muted-foreground">
              {data.pins && data.pins.repositories.length > 0 ? (
                <ul
                  className="space-y-2.5"
                  aria-label={copy("provenance.repositories")}
                >
                  {data.pins.repositories.map((repository) => (
                    <li
                      key={repository.repositoryKey}
                      className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-3"
                    >
                      <div className="font-medium text-foreground">
                        {revealHiddenText(repository.repositoryKey)} ·{revealHiddenText(" ")}
                        {revealHiddenText(repository.repositoryFullName)}
                      </div>
                      <dl className="grid gap-1 text-xs">
                        <div className="flex flex-wrap items-baseline gap-1.5">
                          <dt className="font-medium text-muted-foreground">Commit:</dt>
                          <dd>
                            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground break-all">
                              {revealHiddenText(repository.repositoryCommit)}
                            </code>
                          </dd>
                        </div>
                        {repository.sourcePathPrefix ? (
                          <div className="flex flex-wrap items-baseline gap-1.5">
                            <dt className="font-medium text-muted-foreground">Path:</dt>
                            <dd className="font-mono break-all">
                              {revealHiddenText(repository.sourcePathPrefix)}
                            </dd>
                          </div>
                        ) : null}
                      </dl>
                    </li>
                  ))}
                </ul>
              ) : (
                <dl className="space-y-1.5">
                  <div>
                    <dt className="inline font-medium text-foreground">Commit:</dt>{revealHiddenText(" ")}
                    <dd className="inline">
                      <code className="font-mono text-foreground">
                        {revealHiddenText(data.pins?.repositoryCommit ?? "N/A")}
                      </code>
                    </dd>
                  </div>
                </dl>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold">
                {copy("provenance.ruleSet")}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              <dl className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-0.5">
                  <dt className="font-medium text-muted-foreground">
                    Legal Source Version
                  </dt>
                  <dd className="font-medium text-foreground">
                    {revealHiddenText(data.pins?.ruleSet?.legalSourceVersion
                      ? legalLibraryVersionLabel(
                          data.pins.ruleSet.legalSourceVersion,
                        )
                      : "N/A")}
                  </dd>
                </div>
                <div className="space-y-0.5">
                  <dt className="font-medium text-muted-foreground">
                    {copy("provenance.ruleSetRuleCount")}
                  </dt>
                  <dd className="font-medium text-foreground tabular-nums">
                    {data.pins?.ruleSet?.assessmentRuleCount ?? 0}
                  </dd>
                </div>
                {isSelectedScope && scope ? (
                  <div className="space-y-0.5 sm:col-span-2">
                    <dt className="font-medium text-muted-foreground">
                      {copy("provenance.selectedScope")}
                    </dt>
                    <dd className="text-foreground">
                      {copy("context.selectedProgressValue", {
                        done: scope.ready,
                        total: scope.requested,
                      })}{revealHiddenText(" ")}
                      ·{revealHiddenText(" ")}
                      {copy("ruleAudit.notRequested", {
                        count: scope.notRequested,
                      })}
                    </dd>
                  </div>
                ) : null}
              </dl>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Runtime Execution Lineage (collapsed by default, technical IDs omitted) */}
      <details className="rounded-xl border border-border/80 bg-card px-4 py-3">
        <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold select-none">
          <CpuIcon className="size-4 text-primary" aria-hidden="true" />
          {copy("provenance.lineage")}
        </summary>
        <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border/60 pt-3 text-xs sm:grid-cols-2">
          <div>
            <span className="block font-medium text-muted-foreground">
              {copy("provenance.lineage")}
            </span>
            <Badge variant="secondary" className="mt-0.5">
              {revealHiddenText(formatProvenanceExecutionState(data.runtime?.executionState))}
            </Badge>
          </div>
          <div>
            <span className="block font-medium text-muted-foreground">
              {copy("provenance.events")}
            </span>
            <span className="font-medium text-foreground tabular-nums">
              {data.runtime?.eventSequence ?? 0}
            </span>
          </div>
        </div>
      </details>

      {/* Human Resolution History */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <HelpCircleIcon className="size-4 text-primary" aria-hidden="true" />
          {copy("provenance.humanResolutions")} ({data.humanResolutions.length})
        </h2>
        {data.humanResolutions.length === 0 ? (
          <p className="rounded-md border border-dashed p-4 text-xs text-muted-foreground">
            No human resolution questions were required for this assessment.
          </p>
        ) : (
          <div className="space-y-3">
            {data.humanResolutions.map((hr) => (
              <Card key={hr.requestId}>
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <CardTitle className="text-sm font-medium">
                      {revealHiddenText(hr.question)}
                    </CardTitle>
                    <Badge
                      variant={hr.status === "RESOLVED" ? "default" : "outline"}
                    >
                      {revealHiddenText(formatProvenanceHumanStatus(hr.status))}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2 text-xs">
                  <p className="text-muted-foreground">
                    <span className="font-medium text-foreground">
                      {revealHiddenText(appLocale === LOCALES[1]
                        ? "Thông tin cần làm rõ:"
                        : "Information needed:")}
                    </span>{revealHiddenText(" ")}
                    {revealHiddenText(hr.unresolvedFact)}
                  </p>
                  {hr.answers.length > 0 ? (
                    <div className="space-y-1.5 rounded-md bg-muted/50 p-2.5">
                      <span className="font-medium text-foreground">
                        {revealHiddenText(appLocale === LOCALES[1] ? "Trả lời:" : "Answer:")}
                      </span>
                      {hr.answers.map((ans, idx) => (
                        <div
                          key={idx}
                          className="border-t border-border/50 pt-1.5 first:border-0 first:pt-0"
                        >
                          <p className="font-sans text-foreground">
                            {ans.doesNotKnow ? "Marked as unknown" : ans.answer}
                          </p>
                          <span className="text-muted-foreground">
                            {revealHiddenText(appLocale === LOCALES[1]
                              ? "Trả lời lúc "
                              : "Answered at ")}
                            {revealHiddenText(new Date(ans.answeredAt).toLocaleString())}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Accepted Facts */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <FileCheckIcon className="size-4 text-primary" aria-hidden="true" />
          {copy("provenance.facts")} ({facts.length})
        </h2>
        <Card>
          <CardContent className="space-y-2.5 pt-4 text-xs">
            {facts.length === 0 ? (
              <p className="text-muted-foreground">No facts accepted.</p>
            ) : (
              facts.map((fact) => {
                const { primaryAnswer, questionContext } = formatFactSummary(
                  fact.statement,
                );

                return (
                  <div
                    key={fact.factId}
                    className="space-y-1.5 rounded-lg border border-border/70 bg-muted/20 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="outline" data-authority={fact.authority}>
                        {revealHiddenText(formatProvenanceFactAuthority(fact.authority))}
                      </Badge>
                      {fact.evidenceIds.length > 0 ? (
                        <span className="text-muted-foreground">
                          {fact.evidenceIds.length} reference(s)
                        </span>
                      ) : null}
                    </div>
                    {questionContext ? (
                      <p className="text-muted-foreground">{revealHiddenText(questionContext)}</p>
                    ) : null}
                    <p className="font-medium text-foreground">
                      {revealHiddenText(primaryAnswer)}
                    </p>
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      </section>

      {/* Decisions & Coverage */}
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <ScrollTextIcon className="size-4 text-primary" aria-hidden="true" />
          {copy("provenance.decisions")} ({data.decisions.length})
        </h2>
        <Card>
          <CardContent className="space-y-2.5 pt-4 text-xs">
            {data.decisions.length === 0 ? (
              <p className="text-muted-foreground">
                No rule decisions recorded yet.
              </p>
            ) : (
              data.decisions.map((dec) => {
                // Prefer the human-readable rule concept from coverage; fall back to stripped rule ID.
                const cleanRuleLabel = dec.assessmentRuleId.replace(
                  /^[0-9a-f-]{36}:/i,
                  "",
                );
                const ruleTitle =
                  conceptByRuleId.get(dec.assessmentRuleId) ??
                  conceptByRuleId.get(cleanRuleLabel) ??
                  cleanRuleLabel;
                const linkedFacts = dec.decision.references.flatMap((ref) => {
                  if (ref.type !== RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT) {
                    return [];
                  }
                  const fact = factById.get(ref.factId);
                  return fact ? [fact] : [];
                });
                const linkedEvidence = dec.decision.references.flatMap((ref) => {
                  if (
                    ref.type !==
                    RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE
                  ) {
                    return [];
                  }
                  const ev = evidenceById.get(ref.evidenceId);
                  return ev ? [ev] : [];
                });
                const isApplicable =
                  dec.decision.applicability ===
                  RULE_DECISION_APPLICABILITIES.APPLICABLE;

                return (
                  <div
                    key={dec.decisionId}
                    className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">
                        {revealHiddenText(ruleTitle)}
                      </span>
                      <Badge variant={isApplicable ? "default" : "secondary"}>
                        {revealHiddenText(outcomeLabel(
                          dec.decision.applicability,
                          dec.decision.compliance,
                        ))}
                      </Badge>
                    </div>
                    <p className="text-muted-foreground">
                      {revealHiddenText(dec.decision.rationale)}
                    </p>
                    {linkedFacts.length > 0 || linkedEvidence.length > 0 ? (
                      <div className="space-y-1.5 rounded-md border border-border/60 bg-background/80 p-2.5">
                        {linkedFacts.length > 0 ? (
                          <div className="space-y-1">
                            <span className="font-medium text-foreground">
                              {copy("provenance.facts")}:
                            </span>
                            <ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">
                              {linkedFacts.map((fact) => (
                                <li key={fact.factId}>
                                  {revealHiddenText(formatFactSummary(fact.statement).primaryAnswer)}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        {linkedEvidence.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                            <span className="font-medium text-foreground">
                              {copy("provenance.evidence")}:
                            </span>
                            {linkedEvidence.map((ev) => (
                              <Badge key={ev.evidenceId} variant="outline">
                                {revealHiddenText(formatProvenanceEvidenceType(ev.type))}
                                {revealHiddenText(ev.repositoryKey ? ` · ${ev.repositoryKey}` : "")}
                              </Badge>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </CardContent>
        </Card>
      </section>

      {/* Canonical Event Timeline (collapsed by default so 100+ internal events don't flood the page) */}
      <details className="rounded-xl border border-border/80 bg-card px-4 py-3">
        <summary className="flex cursor-pointer items-center gap-2 text-sm font-semibold select-none">
          <HistoryIcon className="size-4 text-primary" aria-hidden="true" />
          {copy("provenance.events")} ({data.events.length})
        </summary>
        <div className="mt-3 space-y-2 border-t border-border/60 pt-3 text-xs">
          {data.events.length === 0 ? (
            <p className="text-muted-foreground">No events recorded.</p>
          ) : (
            <div className="max-h-80 divide-y overflow-y-auto pr-1">
              {data.events.map((evt) => (
                <div
                  key={evt.eventId}
                  className="flex items-center justify-between py-2 first:pt-0 last:pb-0"
                >
                  <div className="flex items-center gap-2">
                    <span className="w-8 font-mono text-muted-foreground">
                      #{evt.sequence}
                    </span>
                    <Badge variant="outline">
                      {revealHiddenText(formatProvenanceEventType(evt.eventType))}
                    </Badge>
                    <span className="text-muted-foreground">
                      {revealHiddenText(formatProvenanceActorType(evt.actorType))}
                    </span>
                  </div>
                  <span className="text-muted-foreground">
                    {revealHiddenText(new Date(evt.timestamp).toLocaleTimeString())}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>

      {/* Generated Artifacts */}
      {data.artifacts.length > 0 ? (
        <section className="space-y-3">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <BoxesIcon className="size-4 text-primary" aria-hidden="true" />
            {copy("provenance.artifacts")} ({data.artifacts.length})
          </h2>
          <Card>
            <CardContent className="space-y-2 pt-4 text-xs">
              {data.artifacts.map((art) => (
                <div
                  key={art.artifactId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2.5"
                >
                  <div className="flex items-center gap-2">
                    <Badge variant="default">
                      {revealHiddenText(formatProvenanceArtifactKind(art.kind))}
                    </Badge>
                  </div>
                  <div className="flex items-center gap-3 text-muted-foreground">
                    <span>
                      {revealHiddenText(formatProvenanceArtifactState(art.lifecycleState))}
                    </span>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </section>
      ) : null}
    </article>
  );
}
