"use client";

import { useEffect, useState } from "react";
import {
  FileCodeIcon,
  FileTextIcon,
  SearchIcon,
  AlertCircleIcon,
  ArrowUpRightIcon,
  CopyIcon,
  CheckIcon,
  MessageSquareIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ASSESSMENT_EVIDENCE_TYPES, formatRepositoryDocumentSafeLocator } from "@lcsp/contracts/assessment-domain";
import { cn } from "@/lib/utils";
import {
  buildRepositorySourceLink,
  type CredentialProvider,
} from "@lcsp/contracts/github-integration";
import type { LegalRuleEvidenceItem } from "../../types/legal-rule-output.types";
import { copy } from "../../utils/conversation-copy";
import { summarizeSearchEvidence } from "../../utils/search-evidence-presentation";
import { HumanAnswerExchange } from "./human-answer-exchange";
import { SearchEvidenceSummaryView } from "./search-evidence-summary";
import { SourceExcerpt } from "./source-excerpt";

type EvidenceRelationshipViewerProps = {
  evidenceList: LegalRuleEvidenceItem[];
  hasEvidenceGap: boolean;
  onNavigateToObligation?: (criterionId?: string | null) => void;
  /** The item the customer opened; it is scrolled to and outlined. */
  focusedEvidenceId?: string | null;
  sourceContext?: {
    provider: CredentialProvider;
    canonicalRepositoryUrl: string;
    commitSha: string;
    snapshotId?: string;
  } | null;
};

/**
 * Business purpose: Display persisted evidence and optional external source citations tied to a pinned repository snapshot.
 * Business rules: External links are generated only for repository-source evidence with validated provider URL, full commit SHA, safe relative path, and valid line range; internal evidence remains visible if provenance is incomplete.
 * Execution flow: 1. Render the evidence and excerpts. 2. Derive a provider-specific link from trusted snapshot context. 3. Offer the link only when the shared builder validates it.
 * Failure cases: Unsafe paths or missing provenance omit the external link without hiding or changing evidence.
 * Side effects: Reads evidence props and opens a provider URL only after the customer follows the link; no evidence is modified.
 */
export function EvidenceRelationshipViewer({
  evidenceList,
  hasEvidenceGap,
  onNavigateToObligation,
  focusedEvidenceId,
  sourceContext,
}: EvidenceRelationshipViewerProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (!focusedEvidenceId) return;
    document
      .getElementById(`evidence-${focusedEvidenceId}`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [focusedEvidenceId]);

  const handleCopy = (text: string, id: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  if (hasEvidenceGap || evidenceList.length === 0) {
    return (
      <div
        data-slot="evidence-gap"
        className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-50/40 p-4 text-xs text-amber-900 dark:border-amber-500/20 dark:bg-amber-950/20 dark:text-amber-200"
      >
        <AlertCircleIcon className="mt-0.5 size-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
        <div className="space-y-1">
          <p className="font-semibold">{copy("decision.evidenceGap")}</p>
          <p className="text-muted-foreground dark:text-amber-300/80">
            {copy("decision.evidenceGapNotice")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div data-slot="evidence-relationship-viewer" className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3">
        {evidenceList.map((item, index) => {
          const isSource =
            item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE;
          const document = item.documentProvenance;
          const isDocument = item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT;
          const locationLabel = document ? formatRepositoryDocumentSafeLocator(document) : item.path
            ? `${item.path}${item.startLine ? `:${item.startLine}-${item.endLine}` : ""}`
            : item.evidenceId;
          const sourceLink =
            (isSource || (isDocument && document && sourceContext?.snapshotId === document.snapshotId && sourceContext.commitSha === item.repositoryCommit)) && item.path && sourceContext
              ? buildRepositorySourceLink({
                  ...sourceContext,
                  path: item.path,
                  startLine: item.startLine,
                  endLine: item.endLine,
                })
              : null;

          return (
            <li
              key={item.evidenceId || index}
              id={`evidence-${item.evidenceId}`}
              data-focused={item.evidenceId === focusedEvidenceId || undefined}
              className={cn(
                "flex flex-col gap-2 rounded-lg border border-border/80 bg-card p-3.5 shadow-2xs transition-colors hover:border-primary/40",
                item.evidenceId === focusedEvidenceId && "border-primary ring-2 ring-ring/40",
              )}
            >
              {/* Evidence Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="flex items-center gap-1 font-mono text-xs">
                    {isDocument ? (
                      <FileTextIcon className="size-3 text-indigo-500" aria-hidden="true" />
                    ) : isSource ? (
                      <FileCodeIcon className="size-3 text-indigo-500" aria-hidden="true" />
                    ) : item.exchange ? (
                      <MessageSquareIcon className="size-3 text-emerald-600" aria-hidden="true" />
                    ) : (
                      <SearchIcon className="size-3 text-sky-500" aria-hidden="true" />
                    )}
                    <span>{copy(isDocument ? "provenance.evidenceTypes.REPOSITORY_DOCUMENT" : isSource ? "decision.evidenceTypeRepo" : item.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE ? "decision.evidenceTypeInspection" : item.type === ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER ? "provenance.evidenceTypes.HUMAN_ANSWER" : "decision.evidence")}</span>
                  </Badge>

                  {item.repositoryKey ? (
                    <Badge
                      variant="secondary"
                      className="font-mono text-xs"
                      data-slot="evidence-repository"
                    >
                      {item.repositoryKey}
                    </Badge>
                  ) : null}

                  {item.path ? (
                    <span className="font-mono text-xs font-semibold text-foreground break-all">
                      {item.path}
                    </span>
                  ) : item.type ===
                      ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE ||
                    item.exchange ? null : (
                    <span className="text-xs font-medium text-foreground">
                      {copy("decision.evidenceArtifact")}
                    </span>
                  )}

                  {document ? (
                    <Badge variant="secondary" className="font-mono text-xs" data-slot="document-locator">
                      {locationLabel.slice(document.path.length + 1)}
                    </Badge>
                  ) : null}
                  {item.startLine && item.endLine && (
                    <Badge variant="secondary" className="font-mono text-xs">
                      {copy("decision.evidenceLocation")}: {item.startLine}–{item.endLine}
                    </Badge>
                  )}
                </div>

                {/* Actions & Copy */}
                <div className="flex items-center gap-1.5">
                  {sourceLink ? (
                    <a
                      href={sourceLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                    >
                      <span>{copy("decision.viewOriginalFile")}</span>
                      <ArrowUpRightIcon className="size-3" aria-hidden="true" />
                    </a>
                  ) : null}
                  {item.path && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleCopy(locationLabel, item.evidenceId)}
                      className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
                    >
                      {copiedId === item.evidenceId ? (
                        <CheckIcon className="size-3.5 text-emerald-600" aria-hidden="true" />
                      ) : (
                        <CopyIcon className="size-3.5" aria-hidden="true" />
                      )}
                      <span className="sr-only">{copy("decision.copyPath")}</span>
                    </Button>
                  )}

                  {item.supportedCriterionId && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => onNavigateToObligation?.(item.supportedCriterionId)}
                      className="h-7 text-xs gap-1 font-medium"
                    >
                      <span>{copy("decision.jumpToObligation")}</span>
                      <ArrowUpRightIcon className="size-3" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>

              {/* Role in Compliance Assessment */}
              <div className="flex items-start gap-2 text-xs text-muted-foreground">
                <span className="shrink-0 font-medium text-foreground">
                  {copy("decision.evidenceRole")}:
                </span>
                <span className="line-clamp-2">{item.role}</span>
              </div>

              {document ? (
                <details className="text-xs text-muted-foreground" data-slot="document-provenance">
                  <summary className="cursor-pointer">SHA-256</summary>
                  <code className="break-all">{document.originalSha256}</code>
                </details>
              ) : null}
              {item.exchange ? (
                <HumanAnswerExchange exchange={item.exchange} />
              ) : null}

              {/* Code Excerpt or Inspection Scopes */}
              {item.excerpt && (
                <div className="rounded-md border border-border/60 bg-muted/40 p-2.5 font-mono text-xs leading-relaxed overflow-x-auto">
                  <pre className="whitespace-pre">{item.excerpt}</pre>
                </div>
              )}

              {isSource && item.path && item.assessmentId ? (
                <SourceExcerpt
                  assessmentId={item.assessmentId}
                  evidenceId={item.evidenceId}
                  selection={{}}
                  label={copy("decision.code.show")}
                  defaultOpen={item.evidenceId === focusedEvidenceId}
                />
              ) : null}

              {/* Customer-readable search summary: no raw tool names, empty searches collapsed. */}
              {(item.scopes?.length ?? 0) > 0 ||
              (item.queries?.length ?? 0) > 0 ? (
                <SearchEvidenceSummaryView
                  summary={summarizeSearchEvidence({
                    scopes: item.scopes,
                    queries: item.queries,
                  })}
                  code={
                    item.assessmentId
                      ? {
                          assessmentId: item.assessmentId,
                          evidenceId: item.evidenceId,
                          focused: item.evidenceId === focusedEvidenceId,
                        }
                      : undefined
                  }
                />
              ) : null}
              {item.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE &&
              !item.queries?.some((query) => query.matches?.length) ? (
                <p className="text-xs text-muted-foreground">
                  {copy("decision.searchCodeNotRecorded")}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
