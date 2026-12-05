"use client";

import type { MessageKey } from "@lcsp/i18n";
import {
  LEGAL_RELATION_REVIEWABLE_KINDS,
  type LegalDocumentRelationView,
  type LegalRelationReviewDecision,
} from "@lcsp/contracts/legal-source";

import { Badge } from "@/components/ui/badge";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import {
  LEGAL_RELATION_EFFECT_LABEL_KEYS,
  LEGAL_RELATION_GRANULARITY_LABEL_KEYS,
  LEGAL_RELATION_I18N_ROOT,
  LEGAL_RELATION_KIND_LABEL_KEYS,
  LEGAL_RELATION_REVIEW_STATE_LABEL_KEYS,
  LEGAL_RELATION_WARNING_EFFECT_STATES,
} from "../../config/legal-relation-display.config";
import { LegalRelationReviewActions } from "./legal-relation-review-actions";

const t = (key: string) => resolveAppMessage(key as MessageKey);

const LOCATOR_SEGMENT_LABELS: Record<string, string> = {
  chapter: "Chương",
  section: "Mục",
  article: "Điều",
  clause: "Khoản",
  point: "Điểm",
};

function formatReadableLocator(locator: string | null | undefined): string {
  if (!locator) return "";
  const parts = locator.split("/").filter(Boolean);
  const formatted: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const kind = parts[i];
    const value = parts[i + 1];
    const label = kind ? LOCATOR_SEGMENT_LABELS[kind] : undefined;
    if (label && value) {
      formatted.push(
        `${label} ${kind === "chapter" ? value.toUpperCase() : value}`,
      );
    }
  }
  return formatted.length > 0 ? formatted.join(" · ") : locator;
}

function extractReferencedDocumentTitle(
  fromContent?: string | null,
  fromTitle?: string | null,
  evidenceText?: string | null,
): string | null {
  const candidates = [fromContent, fromTitle, evidenceText].filter(
    (value): value is string => Boolean(value && value.trim()),
  );
  const pattern =
    /(?:của|theo|với)\s+((?:Bộ luật|Luật|Nghị định|Thông tư|Quyết định|Nghị quyết|Pháp lệnh|Chỉ thị)\s+[^.\n,;]{3,140})/iu;
  for (const text of candidates) {
    const normalized = text.replace(/\s+/gu, " ").trim();
    const match = pattern.exec(normalized);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

/**
 * Business purpose: Show how documents of a Legal Source Version relate to each other, with the evidence for
 * each relation and the warnings an Administrator must notice before relying on it.
 * Business rules:
 * - Review actions appear only when the version is editable and the relation kind can change legal effect.
 * - A relation whose effect is waiting for a date or blocked by a manual status is shown with a visible warning.
 * - Targets outside the library are named as such instead of being hidden.
 * - A relation flagged by the API shows a badge alongside its current review state.
 * Execution flow:
 * 1. Render one card per relation: kind, granularity, review state, source, target and the evidence text.
 * 2. Add the prior-rejection badge, effect warning and permitted review actions when applicable.
 * Failure cases:
 * - An empty list renders nothing; the parent owns empty and error states.
 * Side effects:
 * - None: presentation only; decisions are reported through onReview.
 */
export function LegalRelationList({
  relations,
  canReview,
  pendingRelationId,
  onReview,
}: {
  relations: LegalDocumentRelationView[];
  canReview: boolean;
  pendingRelationId: string | null;
  onReview: (relationId: string, decision: LegalRelationReviewDecision) => void;
}) {
  return (
    <ul className="space-y-3">
      {relations.map((relation) => (
        <li
          key={relation.id}
          className="space-y-2 rounded-lg border bg-card p-3 text-sm"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge>{t(LEGAL_RELATION_KIND_LABEL_KEYS[relation.kind])}</Badge>
            {relation.granularity ? (
              <Badge variant="outline">
                {t(LEGAL_RELATION_GRANULARITY_LABEL_KEYS[relation.granularity])}
              </Badge>
            ) : null}
            <Badge variant="secondary">
              {t(LEGAL_RELATION_REVIEW_STATE_LABEL_KEYS[relation.reviewState])}
            </Badge>
            {/* A prior rejection is advisory and can coexist with the current review state. */}
            {relation.changedSinceRejection ? (
              <Badge variant="outline">
                {t(`${LEGAL_RELATION_I18N_ROOT}changedSinceRejection`)}
              </Badge>
            ) : null}
            {relation.effectiveDate ? (
              <span className="text-xs text-muted-foreground">
                {formatAppMessage(
                  `${LEGAL_RELATION_I18N_ROOT}effectiveDateLabel` as MessageKey,
                  { date: relation.effectiveDate },
                )}
              </span>
            ) : null}
          </div>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 rounded-md border border-border/70 bg-muted/20 p-2.5">
              <dt className="text-xs font-medium text-muted-foreground">
                {t(`${LEGAL_RELATION_I18N_ROOT}fromLabel`)}
              </dt>
              <dd className="space-y-1 text-xs">
                <p className="font-semibold text-foreground wrap-break-word">
                  {relation.fromDocumentTitle ?? relation.fromDocumentId}
                </p>
                {relation.fromHierarchy ? (
                  <div className="space-y-1">
                    {relation.fromHierarchy.chapter ? (
                      <p className="font-medium text-foreground/85 wrap-break-word">
                        {relation.fromHierarchy.chapter}
                      </p>
                    ) : null}
                    {relation.fromHierarchy.article ? (
                      <p className="pl-2 font-medium text-foreground/85 wrap-break-word">
                        {relation.fromHierarchy.article}
                      </p>
                    ) : null}
                    {relation.fromHierarchy.clause ? (
                      <p className="pl-4 leading-relaxed whitespace-pre-line text-muted-foreground">
                        {relation.fromHierarchy.clause}
                      </p>
                    ) : null}
                    {relation.fromHierarchy.point ? (
                      <p className="pl-6 leading-relaxed whitespace-pre-line text-muted-foreground">
                        {relation.fromHierarchy.point}
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <>
                    {relation.fromLocator || relation.fromTitle ? (
                      <p className="font-medium text-foreground/85 wrap-break-word">
                        {[
                          formatReadableLocator(relation.fromLocator),
                          relation.fromTitle,
                        ]
                          .filter(Boolean)
                          .join(" — ")}
                      </p>
                    ) : null}
                    {relation.fromContent ? (
                      <p className="leading-relaxed whitespace-pre-line text-muted-foreground">
                        {relation.fromContent}
                      </p>
                    ) : null}
                  </>
                )}
              </dd>
            </div>
            <div className="space-y-1.5 rounded-md border border-border/70 bg-muted/20 p-2.5">
              <dt className="text-xs font-medium text-muted-foreground">
                {t(`${LEGAL_RELATION_I18N_ROOT}toLabel`)}
              </dt>
              <dd className="space-y-1 text-xs">
                {relation.toDocumentId ? (
                  <>
                    <p className="font-semibold text-foreground wrap-break-word">
                      {relation.toDocumentTitle ?? relation.toDocumentId}
                    </p>
                    {relation.toHierarchy ? (
                      <div className="space-y-1">
                        {relation.toHierarchy.chapter ? (
                          <p className="font-medium text-foreground/85 wrap-break-word">
                            {relation.toHierarchy.chapter}
                          </p>
                        ) : null}
                        {relation.toHierarchy.article ? (
                          <p className="pl-2 font-medium text-foreground/85 wrap-break-word">
                            {relation.toHierarchy.article}
                          </p>
                        ) : null}
                        {relation.toHierarchy.clause ? (
                          <p className="pl-4 leading-relaxed whitespace-pre-line text-muted-foreground">
                            {relation.toHierarchy.clause}
                          </p>
                        ) : null}
                        {relation.toHierarchy.point ? (
                          <p className="pl-6 leading-relaxed whitespace-pre-line text-muted-foreground">
                            {relation.toHierarchy.point}
                          </p>
                        ) : null}
                      </div>
                    ) : (
                      <>
                        {relation.toLocator || relation.toTitle ? (
                          <p className="font-medium text-foreground/85 wrap-break-word">
                            {[
                              formatReadableLocator(relation.toLocator),
                              relation.toTitle,
                            ]
                              .filter(Boolean)
                              .join(" — ")}
                          </p>
                        ) : null}
                        {relation.toContent ? (
                          <p className="leading-relaxed whitespace-pre-line text-muted-foreground">
                            {relation.toContent}
                          </p>
                        ) : null}
                      </>
                    )}
                  </>
                ) : (
                  (() => {
                    const referencedTitle =
                      relation.toDocumentTitle ??
                      extractReferencedDocumentTitle(
                        relation.fromContent,
                        relation.fromTitle,
                        relation.evidenceText,
                      );
                    return (
                      <>
                        {referencedTitle ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="font-semibold text-foreground wrap-break-word">
                              {referencedTitle}
                            </p>
                            <Badge variant="outline" className="shrink-0 font-normal">
                              {t(`${LEGAL_RELATION_I18N_ROOT}unresolvedTarget`)}
                            </Badge>
                          </div>
                        ) : (
                          <p className="text-muted-foreground">
                            {t(`${LEGAL_RELATION_I18N_ROOT}unresolvedTarget`)}
                          </p>
                        )}
                        <p className="font-medium text-foreground/85 wrap-break-word">
                          {relation.targetText}
                        </p>
                      </>
                    );
                  })()
                )}
              </dd>
            </div>
          </dl>
          <p>
            <span className="text-xs text-muted-foreground">
              {t(`${LEGAL_RELATION_I18N_ROOT}evidenceLabel`)}:{" "}
            </span>
            {relation.evidenceText}
          </p>
          {LEGAL_RELATION_WARNING_EFFECT_STATES.has(relation.effectEligibility) ? (
            <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              {t(LEGAL_RELATION_EFFECT_LABEL_KEYS[relation.effectEligibility])}
            </p>
          ) : null}
          {canReview && LEGAL_RELATION_REVIEWABLE_KINDS.has(relation.kind) ? (
            <LegalRelationReviewActions
              reviewState={relation.reviewState}
              pending={pendingRelationId === relation.id}
              onReview={(decision) => onReview(relation.id, decision)}
            />
          ) : null}
        </li>
      ))}
    </ul>
  );
}
