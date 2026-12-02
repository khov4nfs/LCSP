"use client";

import { useState } from "react";
import { LEGAL_RULE_PREPARATION_STATES as STATES } from "@lcsp/contracts/legal-rule-catalog";
import type { LegalSourceDocumentView } from "@lcsp/contracts/legal-source";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useLegalRuleCatalogs, useLegalRules } from "@/lib/api/legal-rule-catalog-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { formatLocator } from "../../utils/legal-rule-formatter";
import { ImportedRuleResultMapping } from "../molecules/legal-rule-catalog-result";

const PAGE_SIZE = 5;

/** Read every catalog belonging to this source version; display only current prepared revisions. */
export function LegalSourceResults({ versionId, documents }: {
  versionId: string;
  documents: LegalSourceDocumentView[];
}) {
  const catalogs = useLegalRuleCatalogs();
  const [search, setSearch] = useState("");
  const scoped = (catalogs.data ?? []).filter((catalog) => catalog.legalSourceVersionId === versionId);
  const documentTitles = Object.fromEntries(documents.map((document) => [document.documentId, document.title]));
  return (
    <section className="min-w-0 space-y-4" data-testid="legal-source-results">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{resolveAppMessage("pages.legalSources.resultsTab")}</h2>
          <p className="text-sm text-muted-foreground">{resolveAppMessage("pages.legalSources.resultsDescription")}</p>
        </div>
        <Input type="search" aria-label={t("search")} placeholder={t("search")} value={search} onChange={(event) => setSearch(event.target.value)} className="w-full sm:max-w-xs" />
      </div>
      {catalogs.isPending ? <p role="status">{t("loading")}</p> : null}
      {catalogs.isError ? <Alert variant="destructive"><AlertDescription>{t("error")} <Button variant="outline" size="sm" onClick={() => void catalogs.refetch()}>{resolveAppMessage("pages.legalSources.tryAgain")}</Button></AlertDescription></Alert> : null}
      {catalogs.isSuccess && scoped.length === 0 ? <p role="status" className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">{resolveAppMessage("pages.legalSources.resultsEmpty")}</p> : null}
      {scoped.map((catalog, index) => (
        <CatalogResults key={`${catalog.id}:${search}`} catalogId={catalog.id} catalogNumber={index + 1} versionId={versionId} search={search} documentTitles={documentTitles} multiple={scoped.length > 1} />
      ))}
    </section>
  );
}

function CatalogResults({ catalogId, catalogNumber, versionId, search, documentTitles, multiple }: {
  catalogId: string;
  catalogNumber: number;
  versionId: string;
  search: string;
  documentTitles: Readonly<Record<string, string>>;
  multiple: boolean;
}) {
  const [page, setPage] = useState(1);
  // Do not use withAssessmentRules: valid zero-rule outcomes also need to be visible.
  const rules = useLegalRules(catalogId, { search, state: STATES.PREPARED, page, limit: PAGE_SIZE });
  const data = rules.data;
  const scoped = data?.catalogVersionId === catalogId && data?.legalSourceVersionId === versionId;
  if (rules.isPending) return <p role="status">{t("loading")}</p>;
  if (rules.isError || !scoped) return <Alert variant="destructive"><AlertDescription>{t("error")} <Button size="sm" variant="outline" onClick={() => void rules.refetch()}>{resolveAppMessage("pages.legalSources.tryAgain")}</Button></AlertDescription></Alert>;
  if (!data) return null;
  return (
    <section className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{multiple ? `${resolveAppMessage("pages.legalSources.catalogLabel")} ${catalogNumber} · ` : ""}{resolveAppMessage("pages.legalSources.resultsCount")}: {data.total}</h3>
        <Button size="sm" variant="outline" disabled={rules.isFetching} onClick={() => void rules.refetch()}>{resolveAppMessage("pages.legalLifecycle.refresh")}</Button>
      </div>
      {data.items.length === 0 ? <p role="status" className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">{resolveAppMessage("pages.legalSources.resultsEmpty")}</p> : null}
      {data.items.map((rule) => (
        <div key={rule.id} className="min-w-0 space-y-2">
          <h4 className="text-base font-semibold wrap-break-word">{formatLocator(rule.title)}</h4>
          {rule.state === STATES.PREPARED && rule.lastResultId ? (
            <ImportedRuleResultMapping key={rule.lastResultId} ruleId={rule.id} resultId={rule.lastResultId} catalogId={catalogId} sourceVersionId={versionId} documentTitles={documentTitles} live={false} requireCurrent />
          ) : <p role="status">{t("noResult")}</p>}
        </div>
      ))}
      {data.total > PAGE_SIZE || page > 1 ? <div className="flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1 || rules.isFetching} onClick={() => setPage((p) => p - 1)}>{t("previous")}</Button>
        <span className="text-sm text-muted-foreground">{t("page")} {page} / {Math.max(1, Math.ceil(data.total / data.limit))}</span>
        <Button size="sm" variant="outline" disabled={page * data.limit >= data.total || rules.isFetching} onClick={() => setPage((p) => p + 1)}>{t("next")}</Button>
      </div> : null}
    </section>
  );
}
