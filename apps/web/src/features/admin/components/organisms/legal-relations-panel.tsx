"use client";

import { useState } from "react";
import type { MessageKey } from "@lcsp/i18n";
import { LEGAL_RELATION_DIRECTIONS } from "@lcsp/contracts/legal-source";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useLegalRelationsQuery,
  useReviewLegalRelationMutation,
} from "@/lib/api/legal-relation-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { LEGAL_RELATION_I18N_ROOT } from "../../config/legal-relation-display.config";
import { legalSourceErrorMessageKey } from "../../lib/legal-source-errors";
import { LegalRelationList } from "../molecules/legal-relation-list";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an Administrator see how the documents of a Legal Source Version repeal, amend,
 * implement and cite each other, and confirm or reject the suggested repeals and amendments.
 * Business rules:
 * - Relations, review state and legal-effect consequences are server decisions; this panel never edits them
 *   locally and only offers decisions while the version is a draft.
 * - A document filter narrows the list to relations that start or end at that document.
 * Execution flow:
 * 1. Load the version's relations (optionally for one document) and show loading, error or empty states.
 * 2. Send the chosen decision and show the server's error text when it is rejected; the list refetches on success.
 * Failure cases:
 * - Load failures show an alert with retry; rejected decisions show the mapped error message and change nothing.
 * Side effects:
 * - Reads relations and may send one review request at a time; the server audits and applies it.
 */
export function LegalRelationsPanel({
  versionId,
  documentId,
  canReview,
}: {
  versionId: string;
  documentId?: string;
  canReview: boolean;
}) {
  const query = useLegalRelationsQuery(versionId, {
    direction: LEGAL_RELATION_DIRECTIONS.BOTH,
    ...(documentId ? { documentId } : {}),
  });
  const review = useReviewLegalRelationMutation(versionId);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4">
      <div>
        <h2 className="text-lg font-semibold">
          {t(`${LEGAL_RELATION_I18N_ROOT}.title`)}
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(`${LEGAL_RELATION_I18N_ROOT}.description`)}
        </p>
      </div>
      {errorKey ? (
        <Alert variant="destructive">
          <AlertDescription>{t(errorKey)}</AlertDescription>
        </Alert>
      ) : null}
      {query.isPending ? <Skeleton className="h-24 w-full" /> : null}
      {query.isError ? (
        <Alert variant="destructive">
          <AlertDescription className="flex items-center justify-between gap-3">
            <span>{t(`${LEGAL_RELATION_I18N_ROOT}.loadFailed`)}</span>
            <Button variant="outline" onClick={() => void query.refetch()}>
              {t("pages.legalSources.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {query.isSuccess && query.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t(`${LEGAL_RELATION_I18N_ROOT}.empty`)}
        </p>
      ) : null}
      {query.isSuccess && query.data.length > 0 ? (
        <LegalRelationList
          relations={query.data}
          canReview={canReview}
          pendingRelationId={pendingId}
          onReview={(relationId, decision) => {
            setErrorKey(null);
            setPendingId(relationId);
            review.mutate(
              { relationId, decision },
              {
                onError: (error) => setErrorKey(legalSourceErrorMessageKey(error)),
                onSettled: () => setPendingId(null),
              },
            );
          }}
        />
      ) : null}
    </section>
  );
}
