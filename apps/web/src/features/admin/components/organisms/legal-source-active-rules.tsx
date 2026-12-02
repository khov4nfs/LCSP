"use client";

import { useState } from "react";
import Link from "next/link";
import { ARTIFACT_LIFECYCLE_STATES, APPLICABILITY_CONDITION_LOGIC } from "@lcsp/contracts/assessment";
import type { ComplianceRuleSetReadModel } from "@lcsp/contracts/compliance-rule-set";
import type { LegalSourceDocumentView } from "@lcsp/contracts/legal-source";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useComplianceRuleSetHistoryQuery, useComplianceRuleSetResultQuery } from "@/lib/api/compliance-rule-set-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { formatLocator, isIdOrSha } from "../../utils/legal-rule-formatter";
import { AssessmentRuleDetails, projectAssessmentRuleDetails } from "../molecules/assessment-rule-details";

const PAGE_SIZE = 5;

/** Never expose canonical predicate serialization or technical fingerprints as business copy. */
function readableText(value: string, internalIds: readonly string[] = []): string {
  const text = value.trim();
  if (!text || isIdOrSha(text) ||
    /(?:sha256|sha1|md5)\s*:|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{32,}\b|(?:LegalRequirement|AssessmentRule|Applicability mode|Applicability logic|Operative proposition\s*\d+|Operative source|Source binding|Content hash)\s*[:{]/i.test(text) ||
    internalIds.some((id) => id && text.includes(id))) {
    return "";
  }
  return text;
}

/**
 * Business purpose: Present the legal obligation and its limits without exposing a serialized engineering rule.
 * Business rules:
 * - Only the explicitly mapped published requirement supplies the normative proposition.
 * - Preserve applicability conditions, source-authored connectors, qualifiers and exceptions; never infer a pass or a new duty.
 * Execution flow:
 * 1. Project the exact requirement proposition and contextual facts through the safe display filter.
 * 2. Render scope and exceptions with distinct labels and explicit connectors when provided.
 * Failure cases:
 * - Missing or technical-only text is unavailable; no goal or qualifier substitutes for the obligation.
 * Side effects:
 * - Read-only presentation; no changes to rule or legal authority.
 */
function ComplianceCriteria({ requirement }: { requirement: ComplianceRuleSetReadModel["legalRequirements"][number] }) {
  const ids = [requirement.legalRequirementId];
  const proposition = readableText(requirement.proposition, ids);
  const conditions = requirement.applicabilityConditions.map((value) => readableText(value, ids));
  const exceptions = requirement.exceptions.map((value) => readableText(value, ids));
  const qualifiers = requirement.qualifiers.map((value) => readableText(value, ids));
  const incomplete = !proposition || [...conditions, ...exceptions, ...qualifiers].some((value) => !value);
  const logic = requirement.applicabilityLogic;
  const required = new Set(logic?.materialConditionIndices ?? []);
  const conditionLabel = logic?.conditionLogic === APPLICABILITY_CONDITION_LOGIC.ALL
    ? t("conditionsAll")
    : logic?.conditionLogic === APPLICABILITY_CONDITION_LOGIC.ANY
      ? t("conditionsAny")
      : t("conditions");
  return (
    <div className="space-y-3 text-sm leading-relaxed" data-testid="compliance-criteria">
      <div className="space-y-1">
        <h4 className="font-semibold">{t("complianceCriteria")}</h4>
        {proposition ? <p className="whitespace-pre-wrap wrap-break-word">{proposition}</p> : null}
        {incomplete ? <p className="text-muted-foreground">{t("criteriaUnavailable")}</p> : null}
      </div>
      {conditions.some(Boolean) ? <div className="space-y-1">
        <h4 className="font-medium">{conditionLabel}</h4>
        <ul className="list-disc space-y-1 pl-5">
          {conditions.map((value, index) => value ? <li key={index}>{value}{required.has(index) ? <span className="text-muted-foreground"> ({t("requiredCondition")})</span> : null}</li> : null)}
        </ul>
      </div> : null}
      {exceptions.some(Boolean) ? <div className="space-y-1">
        <h4 className="font-medium">{t("exceptions")}</h4>
        <ul className="list-disc space-y-1 pl-5">{exceptions.filter(Boolean).map((value, index) => <li key={index}>{value}</li>)}</ul>
      </div> : null}
    </div>
  );
}

/** Join only immutable published requirements and rules through their explicit parent IDs. */
export function mapActiveDocumentRules(ruleSet: ComplianceRuleSetReadModel, versionId: string, documentId: string) {
  if (ruleSet.lifecycleState !== ARTIFACT_LIFECYCLE_STATES.ACTIVE || ruleSet.legalSourceVersionId !== versionId) return [];
  const rulesByRequirement = new Map<string, ComplianceRuleSetReadModel["assessmentRules"]>();
  for (const rule of ruleSet.assessmentRules) {
    for (const id of new Set(rule.legalRequirementIds)) {
      const list = rulesByRequirement.get(id) ?? [];
      list.push(rule);
      rulesByRequirement.set(id, list);
    }
  }
  return ruleSet.legalRequirements.flatMap((requirement) => {
    const sources = requirement.sources.filter((source) => source.documentId === documentId);
    const rules = rulesByRequirement.get(requirement.legalRequirementId) ?? [];
    return sources.length && rules.length ? [{ requirement, sources, rules }] : [];
  });
}

export function LegalSourceActiveRules({ versionId, documents }: {
  versionId: string;
  documents: LegalSourceDocumentView[];
}) {
  const history = useComplianceRuleSetHistoryQuery();
  const active = history.data?.ruleSets.filter((item) => item.legalSourceVersionId === versionId && item.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE) ?? [];
  return (
    <section className="min-w-0 space-y-3" data-testid="legal-source-active-rules">
      <h2 className="text-lg font-semibold">{resolveAppMessage("pages.legalSources.activeRulesTitle")}</h2>
      {history.isPending ? <p role="status" className="text-sm text-muted-foreground">{t("loading")}</p> : history.isError || active.length > 1 ? (
        <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-2">{resolveAppMessage("pages.legalSources.activeRulesUnavailable")}<Button size="sm" variant="outline" onClick={() => void history.refetch()}>{resolveAppMessage("pages.legalSources.tryAgain")}</Button></AlertDescription></Alert>
      ) : active.length === 1 ? (
        <PublishedRules key={active[0]!.ruleSetVersionId} ruleSetVersionId={active[0]!.ruleSetVersionId} versionId={versionId} documents={documents} />
      ) : (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground" role="status">{resolveAppMessage("pages.legalSources.activeRulesEmpty")}</p>
      )}
    </section>
  );
}

function PublishedRules({ ruleSetVersionId, versionId, documents }: {
  ruleSetVersionId: string;
  versionId: string;
  documents: LegalSourceDocumentView[];
}) {
  const result = useComplianceRuleSetResultQuery(ruleSetVersionId);
  if (result.isPending) return <p role="status" className="text-sm text-muted-foreground">{t("loading")}</p>;
  if (result.isError || result.data.ruleSet.lifecycleState !== ARTIFACT_LIFECYCLE_STATES.ACTIVE ||
    result.data.ruleSet.ruleSetVersionId !== ruleSetVersionId || result.data.ruleSet.legalSourceVersionId !== versionId ||
    result.data.legalSourceVersion.legalSourceVersionId !== versionId) {
    return <Alert variant="destructive"><AlertDescription className="flex flex-wrap items-center justify-between gap-2">{resolveAppMessage("pages.legalSources.activeRulesUnavailable")}<Button size="sm" variant="outline" onClick={() => void result.refetch()}>{resolveAppMessage("pages.legalSources.tryAgain")}</Button></AlertDescription></Alert>;
  }
  return <div className="space-y-4">{documents.map((document) => <DocumentRules key={document.id} document={document} versionId={versionId} ruleSet={result.data.ruleSet} />)}</div>;
}

function DocumentRules({ document, versionId, ruleSet }: {
  document: LegalSourceDocumentView;
  versionId: string;
  ruleSet: ComplianceRuleSetReadModel;
}) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const rows = mapActiveDocumentRules(ruleSet, versionId, document.documentId);
  const count = new Set(rows.flatMap((row) => row.rules.map((rule) => rule.assessmentRuleId))).size;
  const filtered = rows.filter(({ requirement, sources, rules }) => [
    requirement.title, requirement.proposition, ...requirement.applicabilityConditions, ...requirement.exceptions, ...sources.map((source) => formatLocator(source.locator)), ...rules.flatMap((rule) => { const details = projectAssessmentRuleDetails([requirement], rule); return [...details.qualifiers, ...details.investigationGoals]; }),
  ].join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  return (
    <section className="min-w-0 rounded-xl border bg-card" data-testid="active-document-rules">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0 space-y-1">
          <h3 className="font-semibold wrap-break-word">{document.title}</h3>
          <p className="text-sm text-muted-foreground">{resolveAppMessage("pages.legalSources.activeRulesCount")}: {count}</p>
        </div>
        {rows.length > 0 ? <Input className="w-full sm:max-w-56" type="search" aria-label={t("search")} placeholder={t("search")} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} /> : null}
      </div>
      {filtered.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{rows.length === 0 ? resolveAppMessage("pages.legalSources.activeRulesEmpty") : t("noResult")}</p> : (
        <div className="divide-y">
          {filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map(({ requirement, sources, rules }) => (
            <article key={requirement.legalRequirementId} className="min-w-0 space-y-3 p-4 sm:p-5" data-testid="active-rule-mapping">
              <div className="min-w-0 space-y-2">
                <Link className="block text-sm font-semibold text-primary underline-offset-4 hover:underline wrap-break-word" href={`/admin/legal-source-versions/${encodeURIComponent(versionId)}/documents/${encodeURIComponent(document.id)}`}>
                  {[...new Set(sources.map((source) => readableText(formatLocator(source.locator), [source.documentId, source.chunkId, source.contentSha256])).filter(Boolean))].join(" · ") || document.title}
                </Link>
                <h4 className="font-medium wrap-break-word">{readableText(requirement.title, [requirement.legalRequirementId])}</h4>
              </div>
              <div className="min-w-0 space-y-3" data-testid="active-assessment-details">
                <ComplianceCriteria requirement={requirement} />
                <AssessmentRuleDetails details={{
                  qualifiers: [...new Set(rules.flatMap((rule) => projectAssessmentRuleDetails([requirement], rule).qualifiers))],
                  investigationGoals: [...new Set(rules.flatMap((rule) => projectAssessmentRuleDetails([requirement], rule).investigationGoals))],
                }} />
              </div>
            </article>
          ))}
        </div>
      )}
      {totalPages > 1 ? <div className="flex items-center justify-end gap-2 border-t p-3">
        <Button size="sm" variant="outline" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>{t("previous")}</Button>
        <span className="text-sm text-muted-foreground">{currentPage} / {totalPages}</span>
        <Button size="sm" variant="outline" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>{t("next")}</Button>
      </div> : null}
    </section>
  );
}
