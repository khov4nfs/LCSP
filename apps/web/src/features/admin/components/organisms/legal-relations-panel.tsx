"use client";

import { useState } from "react";
import type { MessageKey } from "@lcsp/i18n";
import { LEGAL_RELATION_DIRECTIONS } from "@lcsp/contracts/legal-source";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  useLegalRelationsQuery,
  useReviewLegalRelationMutation,
} from "@/lib/api/legal-relation-queries";
import { resolveAppMessage } from "@/lib/i18n";
import {
  LEGAL_RELATION_I18N_ROOT,
  LEGAL_RELATION_TABS,
  LEGAL_RELATION_TAB_LABEL_KEYS,
  legalRelationTabFor,
} from "../../config/legal-relation-display.config";
import { legalSourceErrorMessageKey } from "../../lib/legal-source-errors";
import { LegalRelationList } from "../molecules/legal-relation-list";

const t = (key: string) => resolveAppMessage(key as MessageKey);

/**
 * Business purpose: Let an Administrator see how the documents of a Legal Source Version repeal, amend,
 * implement and cite each other, and reject any auto-confirmed repeal that is wrong and confirm the amendments that are right.
 * Business rules:
 * - Relations, review state and legal-effect consequences are server decisions; this panel never edits them
 *   locally and only offers decisions while the version is a draft.
 * - A document filter narrows the list to relations that start or end at that document.
 * - Implementation and legal basis each have a dedicated tab alongside ordinary citations.
 * - Informational form and annex citations are grouped separately; effect reviews remain in the tab for their kind.
 * Execution flow:
 * 1. Load the version's relations (optionally for one document) and show loading or error states.
 * 2. Show the matching relations or empty state in each tab using the same query result.
 * 3. Send the chosen decision and show the server's error text when it is rejected; the list refetches on success.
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
          {t(`${LEGAL_RELATION_I18N_ROOT}title`)}
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t(`${LEGAL_RELATION_I18N_ROOT}description`)}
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
            <span>{t(`${LEGAL_RELATION_I18N_ROOT}loadFailed`)}</span>
            <Button variant="outline" onClick={() => void query.refetch()}>
              {t("pages.legalSources.tryAgain")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {query.isSuccess ? (
        <Tabs defaultValue={LEGAL_RELATION_TABS[0]}>
          <TabsList aria-label={t(`${LEGAL_RELATION_I18N_ROOT}title`)}>
            {LEGAL_RELATION_TABS.map((tab) => (
              <TabsTrigger key={tab} value={tab}>
                {t(LEGAL_RELATION_TAB_LABEL_KEYS[tab])}
              </TabsTrigger>
            ))}
          </TabsList>
          {LEGAL_RELATION_TABS.map((tab) => {
            // All tabs share the same document filter, query cache and review mutation.
            const relations = query.data.filter(
              (relation) => legalRelationTabFor(relation) === tab,
            );
            return (
              <TabsContent key={tab} value={tab} keepMounted={false}>
                {relations.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {t(`${LEGAL_RELATION_I18N_ROOT}empty`)}
                  </p>
                ) : (
                  <LegalRelationList
                    relations={relations}
                    canReview={canReview}
                    pendingRelationId={pendingId}
                    onReview={(relationId, decision) => {
                      setErrorKey(null);
                      setPendingId(relationId);
                      review.mutate(
                        { relationId, decision },
                        {
                          onError: (error) =>
                            setErrorKey(legalSourceErrorMessageKey(error)),
                          onSettled: () => setPendingId(null),
                        },
                      );
                    }}
                  />
                )}
              </TabsContent>
            );
          })}
        </Tabs>
      ) : null}
    </section>
  );
}
