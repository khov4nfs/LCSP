"use client";

import { useState } from "react";
import Link from "next/link";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import type { ComplianceRuleSetReadModel } from "@lcsp/contracts/compliance-rule-set";
import type { LegalSourceDocumentView } from "@lcsp/contracts/legal-source";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useComplianceRuleSetHistoryQuery, useComplianceRuleSetResultQuery } from "@/lib/api/compliance-rule-set-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { formatLocator, isIdOrSha } from "../../utils/legal-rule-formatter";

const PAGE_SIZE = 5;

type PublishedRequirement = ComplianceRuleSetReadModel["legalRequirements"][number];
type PublishedRule = ComplianceRuleSetReadModel["assessmentRules"][number];
type DisplayAction = { text: string; modality?: "DUTY" | "PROHIBITION" | "PERMISSION" };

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

/** Present only criterion-bound actions for the current parent; never alter the canonical rule. */
export function projectAssessmentActions(requirement: PublishedRequirement, rule: PublishedRule): DisplayAction[] {
  if (!rule.legalRequirementIds.includes(requirement.legalRequirementId)) return [];
  const criteria = rule.criteria.filter((criterion) =>
    criterion.legalRequirementIds
      ? criterion.legalRequirementIds.includes(requirement.legalRequirementId)
      : rule.legalRequirementIds.length === 1,
  );
  if (!criteria.length) return [];
  const internalIds = [
    requirement.legalRequirementId,
    rule.assessmentRuleId,
    ...rule.criteria.map((criterion) => criterion.criterionId),
    ...requirement.sources.flatMap((source) => [source.chunkId, source.documentId, source.contentSha256]),
  ];
  const actions: DisplayAction[] = requirement.operativePropositions?.length
    ? requirement.operativePropositions.flatMap(({ action, modality }) => {
        const text = readableText(action, internalIds);
        return text ? [{ text, modality }] : [];
      })
    : criteria.flatMap((criterion) => {
        // A historical combined criterion cannot be attributed to one parent.
        if ((criterion.legalRequirementIds?.length ?? 1) !== 1) return [];
        const text = readableText(criterion.statement, internalIds);
        return text ? [{ text }] : [];
      });
  return actions.filter((action, index) => actions.findIndex((other) =>
    other.text === action.text && other.modality === action.modality,
  ) === index);
}

const ACTION_LABELS = {
  DUTY: "pages.legalSources.activeActionDuty",
  PROHIBITION: "pages.legalSources.activeActionProhibition",
  PERMISSION: "pages.legalSources.activeActionPermission",
} as const;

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
    requirement.title, requirement.proposition, ...sources.map((source) => formatLocator(source.locator)), ...rules.flatMap((rule) => projectAssessmentActions(requirement, rule).map((action) => action.text)),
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
            <article key={requirement.legalRequirementId} className="grid min-w-0 gap-3 p-4 md:grid-cols-2" data-testid="active-rule-mapping">
              <div className="min-w-0 space-y-2">
                <Link className="block text-sm font-semibold text-primary underline-offset-4 hover:underline wrap-break-word" href={`/admin/legal-source-versions/${encodeURIComponent(versionId)}/documents/${encodeURIComponent(document.id)}`}>
                  {[...new Set(sources.map((source) => readableText(formatLocator(source.locator), [source.documentId, source.chunkId, source.contentSha256])).filter(Boolean))].join(" · ") || document.title}
                </Link>
                <h4 className="font-medium wrap-break-word">{readableText(requirement.title, [requirement.legalRequirementId])}</h4>
                <p className="whitespace-pre-wrap wrap-break-word text-sm leading-relaxed">{readableText(requirement.proposition, [requirement.legalRequirementId])}</p>
              </div>
              <div className="min-w-0 space-y-2" data-testid="active-assessment-actions">
                <p className="text-xs font-medium text-muted-foreground">{resolveAppMessage("pages.complianceRuleSets.assessmentRules")}</p>
                <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                  <h5 className="text-sm font-medium">{resolveAppMessage("pages.complianceRuleSets.result.criteria")}</h5>
                  {rules.map((rule) => {
                    const actions = projectAssessmentActions(requirement, rule);
                    return actions.length ? (
                      <ul key={rule.assessmentRuleId} className="list-disc space-y-1 pl-5 text-sm leading-relaxed">
                        {actions.map((action, index) => (
                          <li key={index} className="whitespace-pre-wrap wrap-break-word">
                            {action.modality ? <span className="font-medium">{resolveAppMessage(ACTION_LABELS[action.modality])}: </span> : null}
                            {action.text}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p key={rule.assessmentRuleId} className="text-sm text-muted-foreground">{resolveAppMessage("pages.legalSources.activeActionUnavailable")}</p>
                    );
                  })}
                </div>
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
