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
                {t(`${LEGAL_RELATION_I18N_ROOT}.changedSinceRejection`)}
              </Badge>
            ) : null}
            {relation.effectiveDate ? (
              <span className="text-xs text-muted-foreground">
                {formatAppMessage(
                  `${LEGAL_RELATION_I18N_ROOT}.effectiveDateLabel` as MessageKey,
                  { date: relation.effectiveDate },
                )}
              </span>
            ) : null}
          </div>
          <dl className="grid gap-1 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">
                {t(`${LEGAL_RELATION_I18N_ROOT}.fromLabel`)}
              </dt>
              <dd className="font-mono text-xs break-all">
                {relation.fromDocumentId} {relation.fromLocator ?? ""}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">
                {t(`${LEGAL_RELATION_I18N_ROOT}.toLabel`)}
              </dt>
              <dd className="font-mono text-xs break-all">
                {relation.toDocumentId
                  ? `${relation.toDocumentId} ${relation.toLocator ?? ""}`
                  : `${t(`${LEGAL_RELATION_I18N_ROOT}.unresolvedTarget`)}: ${relation.targetText}`}
              </dd>
            </div>
          </dl>
          <p>
            <span className="text-xs text-muted-foreground">
              {t(`${LEGAL_RELATION_I18N_ROOT}.evidenceLabel`)}:{" "}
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
