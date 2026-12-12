
// Reveal controls only in rendered text so stored content and action identities stay intact.
import { revealHiddenText } from "@lcsp/contracts/shared";
import Link from "next/link";
import { ExternalLinkIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import { LOCALES } from "@lcsp/contracts/shared";
import type { HumanRequestLegalCitation } from "@lcsp/contracts/assessment-domain";
import { appLocale } from "@/lib/locale";
import { useAssessmentPinnedLegalSourceChunksQuery } from "@/lib/api/legal-source-queries";
import { LegalProvisionHeading } from "@/features/admin/components/molecules/legal-provision-heading";
import { LegalRuleReferencePreview } from "@/features/admin/components/molecules/legal-rule-reference-preview";
import { RequestStatusBadge } from "./request-status-badge";
import { formatHumanReadableLocator } from "@/features/assessment-runtime/utils/legal-rule-presentation";

const INLINE_LOCATOR_RE =
  /\b(?:art|cl|pt|sec|ch|part)-[a-zA-Z0-9đĐ]+(?:::(?:art|cl|pt|sec|ch|part)-[a-zA-Z0-9đĐ]+)*/g;

/** Replace raw canonical locator tokens (e.g. `art-7::cl-5`) inside prose with human-readable labels. */
function formatInlineLocators(text: string): string {
  return text.replace(INLINE_LOCATOR_RE, (match) =>
    formatHumanReadableLocator(match),
  );
}

function PinnedCitationBlock({
  assessmentId,
  citation,
}: {
  assessmentId: string;
  citation: HumanRequestLegalCitation;
}) {
  const query = useAssessmentPinnedLegalSourceChunksQuery({
    assessmentId,
    documentRowId: citation.documentRowId ?? "",
    locator: citation.locator,
    page: 1,
    pageSize: 1,
    enabled: Boolean(assessmentId && citation.documentRowId),
  });
  const chunk = query.data?.chunks.items.find(
    (item) => item.locator === citation.locator,
  );

  return (
    <div className="space-y-2.5 rounded-md border border-border/60 bg-background/80 p-3">
      <p className="text-xs font-semibold text-foreground">
        {revealHiddenText(citation.documentTitle)}
      </p>
      <LegalProvisionHeading
        versionId=""
        documentRowId={citation.documentRowId ?? ""}
        locator={citation.locator}
        digest={citation.contentSha256 ?? undefined}
        hierarchy={chunk?.hierarchy}
        content={chunk?.content ?? citation.rawContent ?? undefined}
      />
      {chunk?.referenceContext ? (
        <LegalRuleReferencePreview
          defaultOpen
          provision={{
            documentTitle: citation.documentTitle,
            description: chunk.content,
            referenceContext: chunk.referenceContext,
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Business purpose: Render a shared information request detail view with status, question prompt, legal context, and optional assessment deep-link.
 * Business rules:
 * - Displays `RequestStatusBadge` so outstanding vs resolved state is unambiguous.
 * - Preserves `unresolvedFact`, `decisionImpact`, and `resolutionAttempts` behind a clear context block.
 * Execution flow:
 * 1. Render status badge and optional assessment context link.
 * 2. Render the question prompt.
 * 3. Render collapsible or structured legal context when present.
 * Failure cases:
 * - Empty context arrays/strings omit the context section cleanly.
 * Side effects:
 * - Pure presentational component shared across M05 (Frame 24) and M06 (Frames 21/83).
 */
export function RequestDetail({
  titleId,
  question,
  open,
  statusLabelOverride,
  assessmentName,
  assessmentHref,
  assessmentId,
  unresolvedFact,
  decisionImpact = [],
  resolutionAttempts = [],
  legalCitations = [],
  whyAskingLabel,
  unresolvedFactLabel,
  decisionImpactLabel,
  resolutionAttemptsLabel,
  defaultExpanded = false,
  className,
}: {
  titleId?: string;
  question: string;
  open: boolean;
  statusLabelOverride?: string;
  assessmentName?: string;
  assessmentHref?: string;
  assessmentId?: string;
  unresolvedFact?: string | null;
  decisionImpact?: readonly string[];
  resolutionAttempts?: readonly string[];
  legalCitations?: readonly HumanRequestLegalCitation[];
  whyAskingLabel?: string;
  unresolvedFactLabel?: string;
  decisionImpactLabel?: string;
  resolutionAttemptsLabel?: string;
  defaultExpanded?: boolean;
  className?: string;
}) {
  const hasContext =
    Boolean(unresolvedFact) ||
    decisionImpact.length > 0 ||
    resolutionAttempts.length > 0 ||
    legalCitations.length > 0;

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <RequestStatusBadge open={open} labelOverride={statusLabelOverride} />
        {assessmentHref ? (
          <Button
            render={<Link href={assessmentHref} />}
            nativeButton={false}
            variant="ghost"
            size="sm"
            className="h-auto gap-1.5 px-2 py-1 text-xs text-brand-deep hover:text-brand"
          >
            <span>
              {revealHiddenText(assessmentName ??
                resolveAppMessage(
                  "pages.workspace.tracking.requestsOpenInAssessment",
                ))}
            </span>
            <ExternalLinkIcon className="size-3" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <p
        id={titleId}
        className="whitespace-pre-wrap text-sm font-medium leading-relaxed text-foreground"
      >
        {revealHiddenText(question)}
      </p>

      {hasContext ? (
        <details
          open={defaultExpanded}
          className="group rounded-lg border border-border bg-muted/30 px-3.5 py-2 text-xs text-muted-foreground transition-colors hover:bg-muted/50"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between font-medium text-foreground/85 select-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <span>
              {revealHiddenText(whyAskingLabel ??
                resolveAppMessage("pages.assessmentConversation.question.whyAsking"))}
            </span>
            <span className="text-[10px] text-muted-foreground transition-transform group-open:rotate-180">
              ▼
            </span>
          </summary>
          <div className="mt-2.5 space-y-1.5 border-t border-border/50 pt-2">
            {unresolvedFact ? (
              <div>
                <span className="font-semibold text-foreground">
                  {revealHiddenText(unresolvedFactLabel ??
                    resolveAppMessage(
                      "pages.assessmentConversation.question.unresolvedFactLabel",
                    ))}
                </span>{revealHiddenText(" ")}
                <span>{revealHiddenText(formatInlineLocators(unresolvedFact))}</span>
              </div>
            ) : null}
            {decisionImpact.length > 0 ? (
              <div>
                <span className="font-semibold text-foreground">
                  {revealHiddenText(decisionImpactLabel ??
                    resolveAppMessage(
                      "pages.assessmentConversation.question.decisionImpactLabel",
                    ))}
                </span>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {decisionImpact.map((impact) => (
                    <li key={impact}>{revealHiddenText(formatInlineLocators(impact))}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {resolutionAttempts.length > 0 ? (
              <div>
                <span className="font-semibold text-foreground">
                  {revealHiddenText(resolutionAttemptsLabel ??
                    resolveAppMessage(
                      "pages.assessmentConversation.question.resolutionAttemptsLabel",
                    ))}
                </span>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {resolutionAttempts.map((attempt) => (
                    <li key={attempt}>{revealHiddenText(formatInlineLocators(attempt))}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {legalCitations.length > 0 ? (
              <div className="space-y-1.5 pt-1">
                <span className="font-semibold text-foreground">
                  {revealHiddenText(appLocale === LOCALES[1] ? "Căn cứ pháp lý:" : "Legal basis:")}
                </span>
                <div className="space-y-2">
                  {legalCitations.map((citation, idx) =>
                    assessmentId && citation.documentRowId ? (
                      <PinnedCitationBlock
                        key={`${citation.documentId}:${citation.locator}:${idx}`}
                        assessmentId={assessmentId}
                        citation={citation}
                      />
                    ) : (
                      <div
                        key={`${citation.documentId}:${citation.locator}:${idx}`}
                        className="space-y-1.5 rounded-md border border-border/60 bg-background/80 p-3"
                      >
                        <p className="font-medium text-foreground">
                          {revealHiddenText(citation.documentTitle)}
                        </p>
                        <LegalProvisionHeading
                          versionId=""
                          documentRowId=""
                          locator={citation.locator}
                          digest={citation.contentSha256 ?? undefined}
                          content={citation.rawContent ?? undefined}
                        />
                      </div>
                    ),
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </details>
      ) : null}
    </div>
  );
}
