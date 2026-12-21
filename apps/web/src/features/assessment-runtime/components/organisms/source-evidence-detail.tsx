"use client";

import { formatRepositoryDocumentSafeLocator } from "@lcsp/contracts/assessment-domain";
import { useState } from "react";
import Link from "next/link";
import type { MessageKey } from "@lcsp/i18n";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  useAssessmentDetailQuery,
  useAssessmentProvenanceQuery,
  useRepositorySetupQuery,
} from "@/lib/api/assessment-domain-queries";
import { useActiveLegalLibraryQuery } from "@/lib/api/legal-source-queries";
import { useRuleAuditCatalogQuery } from "@/lib/api/rule-audit-queries";
import { resolveAppMessage } from "@/lib/i18n";

import type { DecisionTurn } from "../../types/conversation.types";
import { copy } from "../../utils/conversation-copy";
import { buildLegalRulePresentationModel } from "../../utils/legal-rule-presentation";
import { EvidenceReferenceRow } from "../molecules/evidence-reference-row";
import { EvidenceRelationshipViewer } from "../molecules/evidence-relationship-viewer";
import { LegalExcerptQuote } from "../molecules/legal-excerpt-quote";
import {
  resolveLiveEvidenceSourceContext,
  resolveSourceContextsByKey,
} from "../../utils/repository-source-context";

const SOURCE = "pages.assessmentWorkspace.source.";
const t = (key: string) => resolveAppMessage(`${SOURCE}${key}` as MessageKey);

/**
 * Business purpose: Present, for the selected finding, where its conclusion comes from, as the Figma `22 Assessment · Provenance` detail card (`Source & evidence`): the pinned repository source, the original legal reference with its text, and the linked repository evidence.
 * Business rules:
 * - The repository source, legal reference, legal text and evidence come only from the pinned assessment, the legal library and the recorded decision; nothing is rewritten or invented.
 * - A finding without linked evidence says so instead of showing an empty list as complete.
 * - `Open legal source` is offered only when the legal library or an external source URL is known.
 * Execution flow:
 * 1. Build the presentation model from the decision turn and the cached assessment, catalog, library and provenance queries.
 * 2. Render the repository source, the legal reference with its excerpt and the linked evidence rows.
 * 3. Reveal the full evidence relationship view when the customer opens an evidence row or asks for the detail.
 * Failure cases:
 * - Missing supporting records use the presentation model's fallbacks; an unavailable legal text shows the unavailable notice.
 * Side effects:
 * - Reads cached queries and toggles local disclosure state only.
 */
export function SourceEvidenceDetail({
  turn,
  repositoryLabel,
}: {
  turn: DecisionTurn;
  repositoryLabel: string | null;
}) {
  const assessmentId = turn.record.assessmentId;
  const detailQuery = useAssessmentDetailQuery(assessmentId);
  const catalogQuery = useRuleAuditCatalogQuery(assessmentId);
  const libraryQuery = useActiveLegalLibraryQuery();
  const provenanceQuery = useAssessmentProvenanceQuery(assessmentId);
  const repositorySetupQuery = useRepositorySetupQuery(assessmentId);
  const [showEvidence, setShowEvidence] = useState(false);
  const [focusedEvidenceId, setFocusedEvidenceId] = useState<string | null>(null);

  const model = buildLegalRulePresentationModel({
    turn,
    catalog: catalogQuery.data,
    library: libraryQuery.data,
    provenance: provenanceQuery.data,
    detail: detailQuery.data,
  });
  const evidenceCount = model.evidenceList.length;
  const primaryCitation = model.citations[0];
  const referenceLabel = [model.identity.documentTitle, model.identity.locator]
    .filter(Boolean)
    .join(" · ");

  return (
    <article
      data-slot="source-evidence-detail"
      data-rule-id={turn.assessmentRuleId}
      className="relative flex min-w-0 flex-col gap-4 rounded-2xl border border-border bg-card p-4 shadow-md sm:p-5"
    >
      <span
        aria-hidden="true"
        className="absolute top-3.5 -left-px h-11.5 w-0.75 rounded-xs bg-brand"
      />
      <header className="space-y-1">
        <h3 className="text-2xl leading-tight font-semibold text-foreground">
          {t("title")}
        </h3>
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
      </header>

      {repositoryLabel ? (
        <div
          data-slot="repository-source"
          className="rounded-xl border border-brand/25 bg-brand-mint/60 px-4 py-3"
        >
          <p className="text-xs text-muted-foreground">
            {t("repositorySource")}
          </p>
          <p className="text-base font-semibold text-foreground">
            {repositoryLabel}
          </p>
        </div>
      ) : null}

      <section className="space-y-1.5">
        <h4 className="text-base font-semibold text-foreground">
          {t("originalReference")}
        </h4>
        {referenceLabel ? (
          <p className="text-sm font-medium text-brand-deep">
            {referenceLabel}
          </p>
        ) : null}
        {/* Why: Prefer the verified pinned excerpt and raw citation locator from model.citations before falling back to library chunk search. */}
        <LegalExcerptQuote
          documentRowId={
            primaryCitation?.documentRowId ?? model.identity.documentRowId
          }
          locator={primaryCitation?.locator ?? model.identity.locator}
          verifiedText={primaryCitation?.rawContent ?? null}
        />
      </section>

      <section className="space-y-1.5">
        <h4 className="text-base font-semibold text-foreground">
          {t("linkedEvidence").replace("{count}", String(evidenceCount))}
        </h4>
        {evidenceCount === 0 ? (
          <p className="text-sm text-status-warning">
            {resolveAppMessage(
              "pages.assessmentWorkspace.findings.detailNoEvidence",
            )}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5 border-t border-border pt-1.5">
            {model.evidenceList.map((evidence, index) => (
              <li key={evidence.evidenceId}>
                <EvidenceReferenceRow
                  index={index + 1}
                  // Resolve evidence type tokens (e.g. SEARCH_COVERAGE) via @lcsp/i18n when no file path exists.
                  title={
                    evidence.path ??
                    copy(`provenance.evidenceTypes.${evidence.type}`)
                  }
                  location={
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
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Button
          type="button"
          aria-expanded={showEvidence}
          onClick={() => setShowEvidence((open) => !open)}
        >
          {t("viewEvidenceDetail")}
        </Button>
        {model.identity.documentRowId ? (
          <Link
            href={`/laws/${encodeURIComponent(model.identity.documentRowId)}`}
            className={buttonVariants({ variant: "outline" })}
          >
            {resolveAppMessage(
              "pages.assessmentWorkspace.findings.openLegalSource",
            )}
          </Link>
        ) : model.identity.sourceUrl ? (
          <a
            href={model.identity.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: "outline" })}
          >
            {resolveAppMessage(
              "pages.assessmentWorkspace.findings.openLegalSource",
            )}
          </a>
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
            sourceContext={resolveLiveEvidenceSourceContext(
              repositorySetupQuery.data,
            )}
            sourceContextsByKey={resolveSourceContextsByKey(
              repositorySetupQuery.data,
            )}
          />
        </section>
      ) : null}
    </article>
  );
}
