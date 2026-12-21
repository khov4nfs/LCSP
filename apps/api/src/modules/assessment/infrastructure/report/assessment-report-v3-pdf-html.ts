import type {
  AssessmentReportSummaryStatement,
  AssessmentReportV3Presentation,
  AssessmentReportV4Presentation,
} from "@lcsp/contracts/assessment-report";
import {
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES,
  ASSESSMENT_REPORT_SUMMARY_STATEMENTS,
  COMPLIANCE_RISK_LEVELS,
  hasOnlyCompliantOrNotApplicableOutcomes,
  LCSP_AUTOMATIC_RISK_RUBRIC,
  RISK_ASSESSMENT_STATUSES,
  RISK_DIMENSION_LEVELS,
  reportApplicabilityNote,
  stripSerializedFindingReferences,
} from "@lcsp/contracts/assessment-report";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  type RuleDecisionGap,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_EVIDENCE_TYPES } from "@lcsp/contracts/assessment-domain";
import { legalDocumentDisplayName } from "@lcsp/contracts/legal-source";
import {
  RESPONSE_LANGUAGES,
  resolveResponseLanguage,
  type ResponseLanguage,
} from "@lcsp/contracts/shared/locale";
import {
  formatStructuredLegalStatement,
  localizedApplicability,
  localizedCompliance,
  localizedContextRelationKind,
  localizedCriterionOutcome,
  localizedEvidenceType,
  localizedScopeLimitationReason,
  localizedSourceScopeMode,
  localizedSourceVisibility,
  readableLegalLocator,
  type ReportTranslationCatalog,
} from "./assessment-report-v2-pdf-presentation.js";
import {
  renderReportSourceLocator,
  type RepositoryReportSource,
} from "./assessment-report-source-link.js";
import {
  escapeReportHtml,
  reportInline as inline,
  reportList as list,
  stripInternalReportIdentifiers,
} from "./assessment-report-pdf-html-common.js";
import {
  V3_REPORT_CSS,
  V3_TEMPLATE_COPY,
  formatCatalogueDomain,
  formatReportDate,
  riskSpan,
  type TemplateCopy,
} from "./assessment-report-v3-template-copy.js";

/** The V3 layout also renders the multi-repository (V4) model, which adds the pinned set to the same sections. */
export type ReportModel =
  AssessmentReportV3Presentation | AssessmentReportV4Presentation;

export type ReportMetadata = {
  systemName?: string | null;
  systemDescription?: string | null;
  issuedAt?: string | null;
};

type RenderOptions = {
  preview?: boolean;
  translations?: ReportTranslationCatalog;
  repositorySource?: RepositoryReportSource | null;
  locale?: ResponseLanguage;
  reportMeta?: ReportMetadata;
  tocPageNumbers?: Readonly<Record<string, number>>;
  fontFaceCss?: string;
};

type ReportFactEvidence =
  AssessmentReportV3Presentation["applicabilityFacts"][number]["evidence"][number] & {
    repositoryKey?: string | null;
  };
type ReportApplicabilityFact = Omit<
  AssessmentReportV3Presentation["applicabilityFacts"][number],
  "evidence"
> & { evidence: ReportFactEvidence[] };
type ReportObligationDetail = Omit<
  AssessmentReportV3Presentation["obligationDetails"][number],
  "evidence"
> & { evidence: ReportFactEvidence[] };
type LegalRefSource = ReportObligationDetail["legalReferences"][number];

type IndexedLegalRef = {
  code: string;
  documentName: string;
  locatorText: string;
  ruleCodes: string[];
};

type IndexedEvidence = {
  code: string;
  repositoryName: string | null;
  typeLabel: string;
  locatorHtml: string;
  locatorText: string;
};

const padCode = (prefix: string, index: number) =>
  `${prefix}-${String(index + 1).padStart(2, "0")}`;

const metaTable = (rows: Array<[string, string]>, className = "meta") =>
  `<table class="${className}"><tbody>${rows
    .map(
      ([label, val]) =>
        `<tr><th scope="row">${inline(label)}</th><td>${val}</td></tr>`,
    )
    .join("")}</tbody></table>`;

/**
 * Business purpose: Show, under an undetermined criterion, exactly what the auditor could not establish and what it
 * tried, so a reader can judge the abstention instead of trusting a bare "not determined".
 *
 * Business rules:
 * - Only a criterion carrying a recorded gap shows one; a determined criterion renders nothing extra.
 * - The gap kind, the missing information and every recorded attempt are shown as written, escaped.
 *
 * Execution flow:
 * 1. Return nothing when the criterion has no gap.
 * 2. Render the gap kind label, the missing information and the list of attempts.
 *
 * Failure cases:
 * - None; a criterion without a gap renders an empty string.
 *
 * Side effects:
 * - Pure formatting; nothing is persisted.
 */
const criterionGapHtml = (
  gap: RuleDecisionGap | undefined,
  labels: TemplateCopy["criterionGap"],
): string =>
  gap
    ? `<p class="small"><strong>${inline(labels.kinds[gap.kind])}</strong></p><p class="small">${inline(labels.missingInformation)} ${inline(gap.missingInformation)}</p><p class="small">${inline(labels.attempts)}</p>${list(gap.attempts)}`
    : "";

const dataTable = (
  headers: Array<{ label: string; className?: string }>,
  rows: string[][],
  className = "",
  footerRow = "",
) =>
  `<table class="${escapeReportHtml(className)}"><thead><tr>${headers
    .map(
      (h) =>
        `<th${h.className ? ` class="${escapeReportHtml(h.className)}"` : ""}>${inline(h.label)}</th>`,
    )
    .join("")}</tr></thead><tbody>${rows
    .map(
      (cols) =>
        `<tr>${cols
          .map(
            (cell, idx) =>
              `<td${headers[idx]?.className ? ` class="${escapeReportHtml(headers[idx].className)}"` : ""}>${cell}</td>`,
          )
          .join("")}</tr>`,
    )
    .join("")}${footerRow}</tbody></table>`;

const statutoryDocumentTitle = (
  documentId: string,
  role: string,
  locale: ResponseLanguage,
  copy: TemplateCopy,
): string => {
  if (documentId.includes("134")) {
    return locale === RESPONSE_LANGUAGES.vi
      ? "Luật Công nghiệp công nghệ số số 134/2025/QH15"
      : "Law on Digital Technology Industry No. 134/2025/QH15";
  }
  if (documentId.includes("142")) {
    return locale === RESPONSE_LANGUAGES.vi
      ? "Nghị định số 142/2026/NĐ-CP"
      : "Decree No. 142/2026/ND-CP";
  }
  if (documentId.includes("33")) {
    return locale === RESPONSE_LANGUAGES.vi
      ? "Quyết định số 33/2026/QĐ-TTg"
      : "Decision No. 33/2026/QD-TTg";
  }
  const mapped = legalDocumentDisplayName(documentId, undefined);
  if (mapped !== documentId) return mapped;
  return copy.statutorySourceRoles[role] ?? documentId;
};

/**
 * Business purpose: Normalize human-provided fact statements into clean localized HTML and extracted answer text.
 * Business rules: Strip internal English transport prefixes ("Customer answer:", "Agent-authored question (context only):")
 * and trailing snake_case option codes while preserving customer-provided substance in the active report language.
 * Execution flow: 1. Remove trailing `(snake_case)` option codes. 2. Split answer and optional clarifying question. 3. Render localized HTML.
 * Failure cases: Regular non-HITL statements are escaped and returned intact.
 * Side effects: Pure HTML formatting.
 */
// Why: Both Section 4 facts and HUMAN_ANSWER evidence boxes need the same localized human-fact parsing.
// How: Extract one shared helper used by both indexReportArtifacts and finding Section 4 rendering.
const formatHumanFactForReport = (
  rawStatement: string,
  locale: ResponseLanguage,
) => {
  const cleanedRaw = rawStatement
    .replace(/\s*\([a-z]+(?:_[a-z0-9]+)+\)/gu, "")
    .trim();
  const customerPrefix = "Customer answer:";
  const questionMarker = "Agent-authored question (context only):";
  if (
    !cleanedRaw.includes(customerPrefix) &&
    !cleanedRaw.includes(questionMarker)
  ) {
    return {
      answer: cleanedRaw,
      html: inline(cleanedRaw),
    };
  }
  const [beforeQuestion, afterQuestion] = cleanedRaw.split(questionMarker, 2);
  const answer = beforeQuestion.replace(customerPrefix, "").trim();
  const question = afterQuestion?.trim() || null;
  const answerLabel =
    locale === RESPONSE_LANGUAGES.en
      ? "Customer-provided information:"
      : "Thông tin khách hàng cung cấp:";
  const questionLabel =
    locale === RESPONSE_LANGUAGES.en
      ? "Clarifying question:"
      : "Câu hỏi làm rõ:";
  const html = `<strong>${inline(answerLabel)}</strong> ${inline(answer)}${
    question
      ? `<br><span class="small"><strong>${inline(questionLabel)}</strong> ${inline(question)}</span>`
      : ""
  }`;
  return { answer, html };
};

/**
 * Business purpose: Build a stable, business-readable cross-reference index mapping technical artifact items to `PL-xx`, `NV-xx`, `BC-xx`, and `KN-xx` codes.
 *
 * Business rules:
 * - Never expose internal UUIDs, hashes, commit SHAs, or raw `RULE-*`/`REQ-*`/`LAW-*` IDs in customer-facing cross-references.
 * - Preserve deterministic order from the canonical report artifact arrays.
 *
 * Execution flow:
 * 1. Assign `NV-01..n` to evaluated rules across `obligationDetails`.
 * 2. Deduplicate legal references into `PL-01..n` linked back to referencing `NV-xx` obligations.
 * 3. Deduplicate verified evidence entries into `BC-01..n` preserving repository binding and safe link rendering.
 * 4. Index `actionPlan` entries into `KN-01..n` mapped to matching `NV-xx` obligations.
 *
 * Failure cases:
 * - Missing or sparse arrays return empty index maps safely without throwing.
 *
 * Side effects:
 * - None: pure in-memory index construction.
 */
function buildBusinessReferenceIndex(
  model: ReportModel,
  locale: ResponseLanguage,
  repositoryDisplayNames: Map<string, string>,
  options: RenderOptions,
) {
  const obligationDetails: ReportObligationDetail[] = model.obligationDetails;
  const applicabilityFacts: ReportApplicabilityFact[] =
    model.applicabilityFacts;
  const nvByRuleId = new Map<string, string>();
  const ruleTitleByRuleId = new Map<string, string>();

  obligationDetails.forEach((rule, idx) => {
    const code = padCode("NV", idx);
    nvByRuleId.set(rule.assessmentRuleId, code);
    const title = rule.legalRequirements
      .map((r) => stripInternalReportIdentifiers(r.title))
      .filter(Boolean)
      .join("; ");
    ruleTitleByRuleId.set(rule.assessmentRuleId, title || code);
  });

  const plByKey = new Map<string, IndexedLegalRef>();
  const plList: IndexedLegalRef[] = [];
  const plCodesByRuleId = new Map<string, string[]>();

  const registerLegalRef = (
    ref: Pick<LegalRefSource, "documentId" | "documentTitle" | "locator">,
    nvCode: string | null,
    ruleId: string | null,
  ) => {
    let docName = legalDocumentDisplayName(ref.documentId, ref.documentTitle);
    if (locale === RESPONSE_LANGUAGES.en && docName === "Tài liệu pháp lý") {
      docName = "Legal Instrument";
    }
    const locatorText = ref.locator
      ? readableLegalLocator(ref.locator, locale)
      : "—";
    const key = `${docName}::${locatorText}`;
    let entry = plByKey.get(key);
    if (!entry) {
      entry = {
        code: padCode("PL", plList.length),
        documentName: docName,
        locatorText,
        ruleCodes: [],
      };
      plByKey.set(key, entry);
      plList.push(entry);
    }
    if (nvCode && !entry.ruleCodes.includes(nvCode)) {
      entry.ruleCodes.push(nvCode);
    }
    if (ruleId) {
      const rulePls = plCodesByRuleId.get(ruleId) ?? [];
      if (!rulePls.includes(entry.code)) {
        rulePls.push(entry.code);
        plCodesByRuleId.set(ruleId, rulePls);
      }
    }
    return entry.code;
  };

  for (const rule of obligationDetails) {
    const nvCode = nvByRuleId.get(rule.assessmentRuleId) ?? null;
    for (const ref of rule.legalReferences) {
      registerLegalRef(ref, nvCode, rule.assessmentRuleId);
    }
  }
  for (const cat of model.obligationCatalog) {
    const nvCode = nvByRuleId.get(cat.assessmentRuleId) ?? null;
    for (const ctx of cat.relatedLegalContexts) {
      for (const ref of ctx.sourceRefs) {
        registerLegalRef(ref, nvCode, cat.assessmentRuleId);
      }
    }
  }

  const humanAnswerByEvidenceId = new Map<string, string>();
  for (const fg of applicabilityFacts) {
    for (const fact of fg.facts) {
      const parsed = formatHumanFactForReport(fact.statement, locale);
      if (parsed.answer) {
        for (const evId of fact.evidenceIds ?? []) {
          humanAnswerByEvidenceId.set(evId, parsed.answer);
        }
      }
    }
  }

  const bcByKey = new Map<string, IndexedEvidence>();
  const bcByEvidenceId = new Map<string, IndexedEvidence>();
  const bcList: IndexedEvidence[] = [];
  const bcCodesByRuleId = new Map<string, string[]>();

  const registerEvidence = (ev: ReportFactEvidence, ruleId: string | null) => {
    const repoKey = ev.repositoryKey;
    const repositoryName = repoKey
      ? (repositoryDisplayNames.get(repoKey) ?? repoKey)
      : null;
    const humanAnswer =
      ev.type === ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER && !ev.safeLocator
        ? (humanAnswerByEvidenceId.get(ev.evidenceId) ?? null)
        : null;
    const dedupKey = `${repositoryName ?? ""}::${ev.type}::${ev.safeLocator ?? humanAnswer ?? ev.contentSha256 ?? ev.evidenceId}`;
    let entry = bcByKey.get(dedupKey);
    if (!entry) {
      const originalHash = ev.documentProvenance?.originalSha256;
      const originalHashLabel =
        locale === RESPONSE_LANGUAGES.en
          ? "Original SHA-256:"
          : "Mã băm SHA-256 gốc:";
      const locatorHtml = ev.safeLocator
        ? ev.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE
          ? renderReportSourceLocator(ev.safeLocator, options.repositorySource)
          : `<code>${inline(ev.safeLocator)}</code>`
        : humanAnswer
          ? inline(humanAnswer)
          : "—";
      const locatorText =
        ev.safeLocator ??
        (ev.type === ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER
          ? locale === RESPONSE_LANGUAGES.en
            ? "Customer response"
            : "Phản hồi từ người dùng"
          : "—");
      entry = {
        code: padCode("BC", bcList.length),
        repositoryName,
        typeLabel: localizedEvidenceType(ev.type, locale),
        locatorHtml: originalHash
          ? `${locatorHtml}<br><small>${inline(originalHashLabel)} ${inline(originalHash)}</small>`
          : locatorHtml,
        locatorText,
      };
      bcByKey.set(dedupKey, entry);
      bcList.push(entry);
    }
    if (ev.evidenceId) {
      bcByEvidenceId.set(ev.evidenceId, entry);
    }
    if (ruleId) {
      const listForRule = bcCodesByRuleId.get(ruleId) ?? [];
      if (!listForRule.includes(entry.code)) {
        listForRule.push(entry.code);
        bcCodesByRuleId.set(ruleId, listForRule);
      }
    }
    return entry;
  };

  for (const fg of applicabilityFacts) {
    for (const ev of fg.evidence) {
      registerEvidence(ev, fg.assessmentRuleId);
    }
  }
  for (const rule of obligationDetails) {
    for (const ev of rule.evidence ?? []) {
      registerEvidence(ev, rule.assessmentRuleId);
    }
  }

  const knList = model.actionPlan.map((actionItem, idx) => {
    const matchingRule = obligationDetails.find(
      (r) =>
        (ruleTitleByRuleId.get(r.assessmentRuleId) ?? "") ===
        actionItem.obligation,
    );
    return {
      code: padCode("KN", idx),
      nvCode: matchingRule
        ? (nvByRuleId.get(matchingRule.assessmentRuleId) ?? null)
        : null,
      item: actionItem,
    };
  });

  const knCodesByRuleId = new Map<string, string[]>();
  for (const rule of obligationDetails) {
    const nvCode = nvByRuleId.get(rule.assessmentRuleId);
    const matchingKns = knList
      .filter((k) => k.nvCode && k.nvCode === nvCode)
      .map((k) => k.code);
    knCodesByRuleId.set(rule.assessmentRuleId, matchingKns);
  }

  return {
    nvByRuleId,
    ruleTitleByRuleId,
    plList,
    plCodesByRuleId,
    bcList,
    bcByEvidenceId,
    bcCodesByRuleId,
    knList,
    knCodesByRuleId,
    registerLegalRef,
  };
}

/**
 * Business purpose: Render Section IV (`IV. Phân loại rủi ro pháp lý của hệ thống AI`) and Section V (`V. Phương pháp đánh giá rủi ro của nhận định`) matching `report.html.j2`.
 *
 * Business rules:
 * - State explicitly that statutory AI tiering is independent of per-finding engineering severity.
 * - Never infer Low risk when statutory classification is absent or undetermined.
 *
 * Execution flow:
 * 1. Render statutory classification scale table and subject breakdown (classification, baseline laws, predicate checks, catalogue rows).
 * 2. Render LCSP finding risk rubric definitions table and 3x3 Impact x Exposure matrix.
 *
 * Failure cases:
 * - Unassessed statutory dossiers emit an explicit conservative placeholder without throwing.
 *
 * Side effects:
 * - None: pure HTML formatting.
 */
function renderRiskSections(
  model: ReportModel,
  systemName: string,
  systemDescription: string | null,
  locale: ResponseLanguage,
  copy: TemplateCopy,
  bcByEvidenceId: Map<string, IndexedEvidence>,
): string {
  const statutory = model.statutoryRiskClassification;
  const scaleHtml = dataTable(
    [
      { label: copy.aiRiskScaleHeaders[0] },
      { label: copy.aiRiskScaleHeaders[1] },
    ],
    copy.aiRiskScaleRows.map((row) => [
      riskSpan(row.level, row.label),
      inline(row.description),
    ]),
  );

  const mapEvRefs = (evidenceIds: readonly string[]) => {
    const codes = [
      ...new Set(
        evidenceIds
          .map((id) => bcByEvidenceId.get(id)?.code)
          .filter((c): c is string => Boolean(c)),
      ),
    ];
    return codes.length
      ? codes
          .map(
            (c) =>
              `<a href="#evidence-${escapeReportHtml(c)}">${inline(c)}</a>`,
          )
          .join(", ")
      : `<span class="muted">${inline(copy.noneLabel)}</span>`;
  };

  let aiSubjectHtml: string;
  if (!statutory) {
    aiSubjectHtml = `<p class="muted">${inline(copy.aiRiskUnassessedNote)}</p>`;
  } else {
    const levelLabel = statutory.riskLevel
      ? (copy.statutoryLevelLabels[statutory.riskLevel] ??
        copy.riskLevelLabels[statutory.riskLevel] ??
        statutory.riskLevel)
      : (copy.statutoryStatusLabels[statutory.status] ??
        copy.riskStatusLabels.UNKNOWN);
    const sourcesSummary = statutory.sources.length
      ? statutory.sources
          .map(
            (s) =>
              `${statutoryDocumentTitle(s.documentId, s.role, locale, copy)} (${formatReportDate(s.effectiveDate, locale)})`,
          )
          .join(" · ")
      : copy.aiRiskDefaultRole;
    const verificationBadge = statutory.effectiveSourcesVerified
      ? copy.verifiedEffective
      : copy.unverifiedEffective;

    const aiMetaHtml = metaTable([
      [
        copy.aiRiskMetaLabels.classification,
        riskSpan(statutory.riskLevel, levelLabel),
      ],
      [
        copy.aiRiskMetaLabels.purpose,
        inline(systemDescription ?? copy.aiRiskDefaultPurpose),
      ],
      [
        copy.aiRiskMetaLabels.legalRole,
        `${inline(sourcesSummary)} · <span class="small">${inline(verificationBadge)}</span>`,
      ],
    ]);

    const checkRows: string[][] = [
      [
        inline(copy.aiRiskPredicates.isAiSystem),
        `<strong>${inline(copy.predicateFindingLabels[statutory.predicates.isAiSystem.finding] ?? statutory.predicates.isAiSystem.finding)}</strong><p>${inline(statutory.predicates.isAiSystem.rationale)}</p>`,
        mapEvRefs(statutory.predicates.isAiSystem.evidenceIds),
      ],
      [
        inline(copy.aiRiskPredicates.mediumRiskCondition),
        `<strong>${inline(copy.predicateFindingLabels[statutory.predicates.mediumRiskCondition.finding] ?? statutory.predicates.mediumRiskCondition.finding)}</strong><p>${inline(statutory.predicates.mediumRiskCondition.rationale)}</p>`,
        mapEvRefs(statutory.predicates.mediumRiskCondition.evidenceIds),
      ],
      [
        inline(copy.aiRiskPredicates.mediumRiskExclusion),
        `<strong>${inline(copy.predicateFindingLabels[statutory.predicates.mediumRiskExclusion.finding] ?? statutory.predicates.mediumRiskExclusion.finding)}</strong><p>${inline(statutory.predicates.mediumRiskExclusion.rationale)}</p>`,
        mapEvRefs(statutory.predicates.mediumRiskExclusion.evidenceIds),
      ],
      ...statutory.predicates.catalogueRows.map((entry) => [
        `${inline(copy.aiRiskPredicates.catalogueMembership)}<p class="small">${inline(formatCatalogueDomain(entry.rowId, locale))}</p>`,
        `<strong>${inline(copy.predicateFindingLabels[entry.predicate.finding] ?? entry.predicate.finding)}</strong><p>${inline(entry.predicate.rationale)}</p>`,
        mapEvRefs(entry.predicate.evidenceIds),
      ]),
    ];

    aiSubjectHtml = `<article class="ai-item"><h3>4.1. ${inline(systemName)}</h3>${aiMetaHtml}<h4>${inline(copy.aiRiskChecksHeading)}</h4>${dataTable(
      [
        { label: copy.aiRiskCheckHeaders[0] },
        { label: copy.aiRiskCheckHeaders[1] },
        { label: copy.aiRiskCheckHeaders[2], className: "refcol" },
      ],
      checkRows,
    )}<h4>${inline(copy.aiRiskReasoningHeading)}</h4><p>${inline(copy.aiRiskLead)}</p></article>`;
  }

  // Section V: Finding Risk Assessment Methodology
  const rubricLevelsHtml = dataTable(
    [
      { label: copy.rubricLevelHeaders[0] },
      { label: copy.rubricLevelHeaders[1] },
      { label: copy.rubricLevelHeaders[2] },
    ],
    copy.rubricLevelRows.map((lvl) => [
      riskSpan(lvl.code, lvl.label),
      inline(lvl.definition),
      inline(lvl.response),
    ]),
  );

  const exposures = [
    RISK_DIMENSION_LEVELS.HIGH,
    RISK_DIMENSION_LEVELS.MEDIUM,
    RISK_DIMENSION_LEVELS.LOW,
  ] as const;
  const impacts = [
    RISK_DIMENSION_LEVELS.LOW,
    RISK_DIMENSION_LEVELS.MEDIUM,
    RISK_DIMENSION_LEVELS.HIGH,
  ] as const;
  const matrixHtml = `<table class="matrix"><thead><tr><th>${inline(copy.rubricMatrixCorner)}</th>${impacts
    .map((imp) => `<th>${inline(copy.dimensionLevelLabels[imp] ?? imp)}</th>`)
    .join("")}</tr></thead><tbody>${exposures
    .map(
      (exp) =>
        `<tr><th scope="row">${inline(copy.dimensionLevelLabels[exp] ?? exp)}</th>${impacts
          .map((imp) => {
            const cellLevel = LCSP_AUTOMATIC_RISK_RUBRIC.matrix[imp][exp];
            const cellCls =
              cellLevel === COMPLIANCE_RISK_LEVELS.CRITICAL
                ? "risk-critical"
                : cellLevel === COMPLIANCE_RISK_LEVELS.HIGH
                  ? "risk-high"
                  : cellLevel === COMPLIANCE_RISK_LEVELS.MEDIUM
                    ? "risk-medium"
                    : "risk-low";
            return `<td class="${cellCls}">${inline(copy.riskLevelLabels[cellLevel] ?? cellLevel)}</td>`;
          })
          .join("")}</tr>`,
    )
    .join("")}</tbody></table>`;

  const rubricStatusText = model.riskAssessment?.rubricVersion
    ? `${copy.rubricIntroPrefix} · ${model.riskAssessment.rubricVersion} · ${copy.riskStatusLabels.ASSESSED}`
    : `${copy.rubricIntroPrefix} · ${LCSP_AUTOMATIC_RISK_RUBRIC.version} · ${copy.riskStatusLabels.NOT_ASSESSED}`;

  return `<section class="new-page" id="ai-risk"><h2>${inline(copy.sections.aiRisk)}</h2><p>${inline(copy.aiRiskLead)}</p>${scaleHtml}${aiSubjectHtml}</section><section class="new-page" id="rubric"><h2>${inline(copy.sections.rubric)}</h2><p>${inline(rubricStatusText)}</p><p>${inline(copy.rubricMethodBody)}</p>${rubricLevelsHtml}<h3>${inline(copy.rubricMatrixHeading)}</h3>${matrixHtml}<p class="small">${inline(copy.rubricNote)}</p></section>`;
}

/**
 * Business purpose: Format the customer-facing V3 and V4 printable legal compliance reports in exact visual and structural alignment with `LCSP_Dynamic_Legal_Report_Template`.
 *
 * Business rules:
 * - Adopt the editorial legal-dossier typography (`Noto Serif` body, `Noto Sans` labels, `#293c36` / `#e9eeea` / `#f5f6f4` / `#d3d8d4`, horizontal table rules, `.new-page` per major section, and `PL`/`NV`/`BC`/`KN` anchor links).
 * - Output language matches `options.locale` (`vi` default or `en`) cleanly with zero mixed-language template chrome.
 * - Never leak internal UUIDs, hashes, commit SHAs, or `RULE-*`/`REQ-*`/`LAW-*` codes; never fabricate unassessed risk ratings or synthetic code snippets.
 *
 * Execution flow:
 * 1. Build deterministic `PL-xx`, `NV-xx`, `BC-xx`, `KN-xx` index maps over accepted artifacts.
 * 2. Build Cover page, Frontmatter (`Thông tin phát hành`, `Lịch sử phiên bản`, `Mục lục`), and Sections I–VIII + Appendix A–C.
 *
 * Failure cases:
 * - Missing optional fields (statutory classification, finding risk basis, narrative summary, metadata) render conservative localized placeholders cleanly.
 *
 * Side effects:
 * - Pure function: creates a strict-CSP HTML document string.
 */
// Why: Redesign printable V3/V4 HTML to faithfully match LCSP_Dynamic_Legal_Report_Template (report.css + report.html.j2 + preview.pdf) across typography, tables, section numbering, per-section pagination, and 8-part finding anatomy.
// How: Replace card/pill/gradient styling with exact hairline tables, Noto Serif copy, per-section .new-page containers, deterministic PL/NV/BC/KN internal anchor cross-links, and bilingual ResponseLanguage dictionaries.
// Invariant: Accepted verdicts, repository bindings, file/line evidence links, HTML escaping, and conservative unassessed risk handling remain intact.
export function assessmentReportV3Html(
  model: ReportModel,
  options: RenderOptions = {},
): string {
  const locale = resolveResponseLanguage(options.locale);
  const copy = V3_TEMPLATE_COPY[locale];
  const obligationDetails: ReportObligationDetail[] = model.obligationDetails;
  const applicabilityFacts: ReportApplicabilityFact[] =
    model.applicabilityFacts;
  const repositories =
    "repositories" in model.header ? model.header.repositories : null;

  const repositoryDisplayNames = new Map(
    (repositories ?? []).map((repo) => [
      repo.repositoryKey,
      repo.repositoryFullName,
    ]),
  );
  const index = buildBusinessReferenceIndex(
    model,
    locale,
    repositoryDisplayNames,
    options,
  );

  const scope = model.header.sourceScope;
  const declaredScopes = repositories
    ? repositories.map((repository) => ({
        label: repository.repositoryFullName,
        declared: repository.sourceScope,
      }))
    : [{ label: null as string | null, declared: scope }];
  const limitedScopes = declaredScopes.filter(
    ({ declared }) =>
      declared.visibility !==
        ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL ||
      declared.limitationReasons.length > 0,
  );

  const riskAggregate = model.riskAssessment?.aggregateFindingRisk;
  const riskStatus =
    riskAggregate?.status ?? RISK_ASSESSMENT_STATUSES.NOT_ASSESSED;
  // Settled outcomes can describe the inspected scope even before risk scoring.
  const findingRiskDisplayLabel = hasOnlyCompliantOrNotApplicableOutcomes(
    model.summary,
  )
    ? copy.conclusionCompliant
    : riskAggregate?.riskLevel
      ? (copy.riskLevelLabels[riskAggregate.riskLevel] ??
        riskAggregate.riskLevel)
      : (copy.riskStatusLabels[riskStatus] ??
        copy.riskStatusLabels.NOT_ASSESSED);

  const statutory = model.statutoryRiskClassification;
  const systemName =
    options.reportMeta?.systemName?.trim() ||
    (repositories ? copy.defaultSystemMulti : copy.defaultSystemSingle);
  const systemDescription =
    options.reportMeta?.systemDescription?.trim() || null;
  const issuedAtDisplay = formatReportDate(
    options.reportMeta?.issuedAt ?? model.header.publishedAt ?? null,
    locale,
  );
  const publicationText = options.preview
    ? copy.previewPublication
    : copy.publishedPublication;
  const caseRevision = model.scopeTraceability.caseRevision ?? 1;
  const dossierRef = `LCSP-RPT-v${caseRevision}`;

  // Cover page
  const coverTitle = statutory ? copy.coverTitleAi : copy.coverTitle;
  const coverHtml = `<section class="cover"><div class="cover-kicker">${inline(copy.coverKicker)}</div><h1>${inline(coverTitle)}</h1><p class="subtitle">${inline(copy.coverSubtitle)}</p><div class="cover-subject"><div class="label">${inline(copy.coverSubjectLabel)}</div><div class="subject">${inline(systemName)}</div><div class="label">${inline(copy.coverOrgLabel)}</div><div class="subject">${inline(copy.defaultOrganization)}</div></div>${metaTable(
    [
      [copy.coverMetaLabels.reference, inline(dossierRef)],
      [copy.coverMetaLabels.version, `${inline(String(caseRevision))}.0`],
      [copy.coverMetaLabels.issuedAt, inline(issuedAtDisplay)],
      [copy.coverMetaLabels.publicationStatus, inline(publicationText)],
      [copy.coverMetaLabels.jurisdiction, inline(copy.jurisdictionValue)],
    ],
  )}<p class="small">${inline(copy.coverDisclaimer)}</p>${
    options.preview ? `<p class="sample">${inline(copy.previewNotice)}</p>` : ""
  }</section>`;

  // Frontmatter & Table of Contents
  const docControlHtml = `<section class="frontmatter new-page" id="document-control"><h2>${inline(copy.docControlHeading)}</h2>${metaTable(
    [
      [copy.docMetaLabels.preparedBy, inline(copy.preparedByValue)],
      [copy.docMetaLabels.recipient, inline(copy.defaultRecipientValue)],
      [copy.docMetaLabels.assessmentCutoff, inline(issuedAtDisplay)],
      [copy.docMetaLabels.legalCutoff, inline(model.header.legalSourceVersion)],
      [copy.docMetaLabels.ruleSetVersion, inline(model.header.ruleSetVersion)],
    ],
  )}<h3>${inline(copy.revisionHeading)}</h3>${dataTable(
    [
      { label: copy.revisionHeaders[0] },
      { label: copy.revisionHeaders[1] },
      { label: copy.revisionHeaders[2] },
    ],
    [
      [
        `${inline(String(caseRevision))}.0`,
        inline(issuedAtDisplay),
        inline(copy.revisionInitialNote),
      ],
    ],
  )}<h2 class="toc-title">${inline(copy.tocHeading)}</h2><ol class="toc">${copy.tocEntries
    .map((entry) => {
      // Why: Chromium lacks CSS `target-counter`, so two-pass rendering resolves true Arabic PDF pages via `tocPageNumbers`.
      // How: Render the resolved Arabic page number when present; fall back cleanly to `entry.secNum` for standalone HTML previews.
      // Invariant: TOC href anchors remain unchanged so PDF internal links still navigate to the exact section.
      const resolvedPage = options.tocPageNumbers?.[entry.id];
      const pageLabel =
        resolvedPage !== undefined ? String(resolvedPage) : entry.secNum;
      return `<li><a href="#${escapeReportHtml(entry.id)}"><span>${inline(entry.label)}</span><span class="toc-sec">${inline(pageLabel)}</span></a></li>`;
    })
    .join("")}</ol><p class="small">${inline(copy.tocRefNote)}</p></section>`;

  // Section I: Executive Summary & Conclusion
  const riskCounts = {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
    NOT_ASSESSED: 0,
    UNKNOWN: 0,
  };
  const findingByRuleId = new Map(
    (model.riskAssessment?.findings ?? []).map((f) => [f.assessmentRuleId, f]),
  );
  for (const rule of obligationDetails) {
    const f = findingByRuleId.get(rule.assessmentRuleId);
    if (!f) {
      riskCounts.NOT_ASSESSED += 1;
    } else if (f.riskLevel && f.riskLevel in riskCounts) {
      riskCounts[f.riskLevel] += 1;
    } else {
      riskCounts.UNKNOWN += 1;
    }
  }

  // Total over the statements: an unsettled rule can never read as a clean "no findings" conclusion.
  const conclusionByStatement: Record<
    AssessmentReportSummaryStatement,
    string
  > = {
    [ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NON_COMPLIANT_FINDINGS_PRESENT]:
      copy.conclusionNonCompliant,
    [ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS_WITH_UNDETERMINED_RULES]:
      copy.conclusionInsufficientEvidence,
    [ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS]:
      copy.conclusionCompliant,
  };
  const conclusionText = conclusionByStatement[model.summary.statement];
  const narrativeHtml = model.summary.narrativeSummary
    ? `<p>${inline(model.summary.narrativeSummary)}</p>`
    : "";

  const outcomeRows: string[][] = [
    [
      inline(copy.summary12Rows.compliant),
      inline(String(model.summary.applicableCompliant)),
    ],
    [
      inline(copy.summary12Rows.nonCompliant),
      inline(String(model.summary.applicableNonCompliant)),
    ],
    [
      inline(copy.summary12Rows.insufficientEvidence),
      inline(String(model.summary.insufficientEvidence)),
    ],
    [
      inline(copy.summary12Rows.notApplicable),
      inline(String(model.summary.notApplicable)),
    ],
    [inline(copy.summary12Rows.pending), "0"],
  ];
  const outcomeFooter = `<tr class="total"><th>${inline(copy.summary12Rows.total)}</th><td class="num">${inline(String(model.summary.totalRules))}</td></tr>`;

  const riskDistRows: string[][] = [
    [
      riskSpan(COMPLIANCE_RISK_LEVELS.CRITICAL, copy.riskLevelLabels.CRITICAL),
      inline(String(riskCounts.CRITICAL)),
    ],
    [
      riskSpan(COMPLIANCE_RISK_LEVELS.HIGH, copy.riskLevelLabels.HIGH),
      inline(String(riskCounts.HIGH)),
    ],
    [
      riskSpan(COMPLIANCE_RISK_LEVELS.MEDIUM, copy.riskLevelLabels.MEDIUM),
      inline(String(riskCounts.MEDIUM)),
    ],
    [
      riskSpan(COMPLIANCE_RISK_LEVELS.LOW, copy.riskLevelLabels.LOW),
      inline(String(riskCounts.LOW)),
    ],
    [
      riskSpan(null, copy.riskStatusLabels.NOT_ASSESSED),
      inline(String(riskCounts.NOT_ASSESSED)),
    ],
    [
      riskSpan(null, copy.riskStatusLabels.UNKNOWN),
      inline(String(riskCounts.UNKNOWN)),
    ],
  ];

  const priorityHtml = model.summary.priorityIssues.length
    ? model.summary.priorityIssues
        .map(
          (item) =>
            `<p><strong>${inline(item.obligation)}:</strong> ${inline(item.issue)} — ${inline(item.action)}</p>`,
        )
        .join("")
    : `<p class="muted">${inline(copy.summary14Empty)}</p>`;

  const summaryHtml = `<section class="new-page" id="summary"><h2>${inline(copy.sections.summary)}</h2><h3>${inline(copy.summary11Heading)}</h3><p class="verdict">${inline(conclusionText)}</p>${narrativeHtml}<h3>${inline(copy.summary12Heading)}</h3>${dataTable(
    [
      { label: copy.summary12Headers[0] },
      { label: copy.summary12Headers[1], className: "num" },
    ],
    outcomeRows,
    "",
    outcomeFooter,
  )}<h3>${inline(copy.summary13Heading)}</h3>${dataTable(
    [
      { label: copy.summary13Headers[0] },
      { label: copy.summary13Headers[1], className: "num" },
    ],
    riskDistRows,
  )}<p class="small">${inline(copy.findingComplianceRiskPrefix)}: ${inline(findingRiskDisplayLabel)}</p><h3>${inline(copy.summary14Heading)}</h3>${priorityHtml}<p class="small">${inline(copy.summary14Footnote)}</p></section>`;

  // Section II: Subject, Scope & Methodology
  const scopeDesc =
    systemDescription ??
    (repositories
      ? copy.defaultScopeDescriptionMulti(repositories.length)
      : copy.defaultScopeDescriptionSingle);
  // Why: Omit the inline "CẢNH BÁO PHẠM VI MÃ NGUỒN" banner from Section 2.1 so the
  // report stays readable; per-repository scope and limitations remain in Section 2.2/2.4.

  const repoTableRows: string[][] = repositories
    ? repositories.map((repo) => [
        inline(repo.repositoryFullName),
        inline(`v${caseRevision}.0`),
        `${inline(localizedSourceScopeMode(repo.sourceScope.mode, locale))} · ${inline(localizedSourceVisibility(repo.sourceScope.visibility, locale))}<p class="small">${inline(repo.sourcePathPrefix ?? copy.entireRepository)}${
          repo.sourceScope.limitationReasons.length
            ? ` · ${inline(
                repo.sourceScope.limitationReasons
                  .map((r) => localizedScopeLimitationReason(r, locale))
                  .join("; "),
              )}`
            : ""
        }</p>`,
      ])
    : [
        [
          inline(systemName),
          inline(`v${caseRevision}.0`),
          `${inline(localizedSourceScopeMode(scope.mode, locale))} · ${inline(localizedSourceVisibility(scope.visibility, locale))}<p class="small">${inline(
            model.scopeTraceability.sourcePathPrefix ??
              copy.entireRepositoryNull,
          )}</p>`,
        ],
      ];

  const limitationsListHtml = list(
    model.scopeTraceability.scopeLimitations.map((reason) =>
      localizedScopeLimitationReason(reason, locale),
    ),
    copy.emptyListText,
  );

  const scopeHtml = `<section class="new-page" id="scope"><h2>${inline(copy.sections.scope)}</h2><h3>${inline(copy.scope21Heading)}</h3><p>${inline(scopeDesc)}</p><h3>${inline(copy.scope22Heading)}</h3>${dataTable(
    [
      { label: copy.scope22Headers[0] },
      { label: copy.scope22Headers[1] },
      { label: copy.scope22Headers[2] },
    ],
    repoTableRows,
  )}<h3>${inline(copy.scope23Heading)}</h3><p>${inline(copy.scope23Body)}</p><h3>${inline(copy.scope24Heading)}</h3>${limitationsListHtml}</section>`;

  // Section III: Legal Basis & Applicability
  const legalRows = index.plList.map((pl) => [
    `<span id="source-${escapeReportHtml(pl.code)}">${inline(pl.code)}</span>`,
    `<strong>${inline(pl.documentName)}</strong><p>${inline(pl.locatorText)} · ${inline(copy.legalDefaultAuthority)}</p><p class="small">${inline(copy.legalEffectiveStatus)}</p>`,
    pl.ruleCodes.length
      ? `${inline(copy.legalRelevancePrefix)} ${pl.ruleCodes
          .map(
            (nv) =>
              `<a href="#finding-${escapeReportHtml(nv)}">${inline(nv)}</a>`,
          )
          .join(", ")}`
      : `<span class="muted">${inline(copy.noneLabel)}</span>`,
  ]);
  const legalHtml = `<section class="new-page" id="legal"><h2>${inline(copy.sections.legal)}</h2><h3>${inline(copy.legal31Heading)}</h3>${
    legalRows.length
      ? dataTable(
          [
            { label: copy.legal31Headers[0], className: "refcol" },
            { label: copy.legal31Headers[1] },
            { label: copy.legal31Headers[2] },
          ],
          legalRows,
        )
      : `<p class="muted">${inline(copy.legal31Empty)}</p>`
  }<h3>${inline(copy.legal32Heading)}</h3><p>${inline(copy.legal32Body)}</p></section>`;

  // Sections IV & V
  const riskAndStatutoryHtml = renderRiskSections(
    model,
    systemName,
    systemDescription,
    locale,
    copy,
    index.bcByEvidenceId,
  );

  // Section VI: Obligations Catalog & Detailed Findings
  const factsByRuleId = new Map<string, ReportApplicabilityFact>(
    applicabilityFacts.map((fg) => [fg.assessmentRuleId, fg] as const),
  );
  const formatLimitation = (reason: string | null | undefined) =>
    reason ? (copy.riskLimitationLabels[reason] ?? reason) : null;

  /**
   * Business purpose: Show risk severity only when the obligation's outcome warrants scoring.
   * Business rules:
   * - Inapplicable and compliant obligations have explicit outcome labels without severity.
   * Execution flow:
   * 1. Resolve an inapplicable or compliant outcome.
   * 2. Otherwise render the recorded level or status for the finding.
   * Failure cases:
   * - A missing finding retains the unassessed label.
   * Side effects:
   * - Pure HTML presentation; no report data changes.
   */
  const renderObligationRisk = (obligation: {
    assessmentRuleId: string;
    applicability: string;
    compliance: string | null;
  }) => {
    // The catalog and detail sections must agree even when no risk phase ran.
    if (
      obligation.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
    ) {
      return riskSpan(
        null,
        localizedApplicability(obligation.applicability, locale),
      );
    }
    if (
      obligation.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
      obligation.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT
    ) {
      return riskSpan(null, copy.noNonCompliance);
    }
    const finding = findingByRuleId.get(obligation.assessmentRuleId);
    return finding
      ? riskSpan(
          finding.riskLevel,
          finding.riskLevel
            ? (copy.riskLevelLabels[finding.riskLevel] ?? finding.riskLevel)
            : (copy.riskStatusLabels[finding.status] ??
                copy.riskStatusLabels.UNKNOWN),
        )
      : riskSpan(null, copy.riskStatusLabels.NOT_ASSESSED);
  };

  const summaryRows = model.obligationCatalog.map((cat) => {
    const nvCode = index.nvByRuleId.get(cat.assessmentRuleId) ?? "NV-—";
    const plCodes = index.plCodesByRuleId.get(cat.assessmentRuleId) ?? [];
    const title =
      cat.legalRequirements
        .map((r) => r.title)
        .filter(Boolean)
        .join("; ") || nvCode;
    const plLinks = plCodes.length
      ? `<p class="small">${plCodes
          .map(
            (pl) =>
              `<a href="#source-${escapeReportHtml(pl)}">${inline(pl)}</a>`,
          )
          .join(", ")}</p>`
      : "";
    return [
      `<a href="#finding-${escapeReportHtml(nvCode)}">${inline(nvCode)}</a>`,
      `${inline(title)}${plLinks}`,
      inline(localizedApplicability(cat.applicability, locale)),
      cat.compliance
        ? inline(localizedCompliance(cat.applicability, cat.compliance, locale))
        : `<span class="muted">—</span>`,
      renderObligationRisk(cat),
    ];
  });

  const unresolvedRows = obligationDetails
    .filter(
      (rule) =>
        findingByRuleId.get(rule.assessmentRuleId)?.status ===
        RISK_ASSESSMENT_STATUSES.UNKNOWN,
    )
    .map((rule) => {
      const nvCode = index.nvByRuleId.get(rule.assessmentRuleId) ?? "NV-—";
      const title =
        index.ruleTitleByRuleId.get(rule.assessmentRuleId) ?? nvCode;
      const finding = findingByRuleId.get(rule.assessmentRuleId);
      return [
        inline(nvCode),
        inline(title),
        inline(
          formatLimitation(finding?.limitation) ??
            (stripSerializedFindingReferences(rule.rationale) ||
              copy.riskStatusLabels.UNKNOWN),
        ),
        inline(copy.actionDefaultAcceptance),
      ];
    });

  const findingCardsHtml = obligationDetails
    .map((rule) => {
      const nvCode = index.nvByRuleId.get(rule.assessmentRuleId) ?? "NV-—";
      const title =
        index.ruleTitleByRuleId.get(rule.assessmentRuleId) ?? nvCode;
      const finding = findingByRuleId.get(rule.assessmentRuleId);
      const catEntry = model.obligationCatalog.find(
        (c) => c.assessmentRuleId === rule.assessmentRuleId,
      );
      const knCodes = index.knCodesByRuleId.get(rule.assessmentRuleId) ?? [];
      const factGroup = factsByRuleId.get(rule.assessmentRuleId);
      const allFacts = factGroup?.facts ?? rule.observedFacts ?? [];
      const allEvidence = [
        ...(factGroup?.evidence ?? []),
        ...(rule.evidence ?? []),
      ];
      const seenEv = new Set<string>();
      const uniqueEvidence: IndexedEvidence[] = [];
      for (const ev of allEvidence) {
        const mapped = index.bcByEvidenceId.get(ev.evidenceId);
        if (mapped && !seenEv.has(mapped.code)) {
          seenEv.add(mapped.code);
          uniqueEvidence.push(mapped);
        }
      }

      const appLabel = localizedApplicability(rule.applicability, locale);
      const outLabel = rule.compliance
        ? localizedCompliance(rule.applicability, rule.compliance, locale)
        : "—";
      const fRiskHtml = renderObligationRisk(rule);

      // 1. Legal Issue & Obligation
      const criteriaStatements = (rule.criterionDecisions ?? [])
        .map((c) =>
          formatStructuredLegalStatement(
            ((c as { statement?: string }).statement ?? "").trim(),
            locale,
          ),
        )
        .filter(Boolean);
      const s1Html = `<p>${inline(rule.legalIntent || title)}</p>${
        criteriaStatements.length
          ? `<p><strong>${inline(copy.criterionPrefix)}</strong> ${inline(criteriaStatements.join("; "))}</p>`
          : ""
      }`;

      // 2. Legal Basis
      const relatedCtxs = catEntry?.relatedLegalContexts ?? [];
      const basisBlocks = rule.legalReferences.map((ref) => {
        const plCode = index.registerLegalRef(
          ref,
          nvCode,
          rule.assessmentRuleId,
        );
        const docName = legalDocumentDisplayName(
          ref.documentId,
          ref.documentTitle,
        );
        const loc = ref.locator
          ? readableLegalLocator(ref.locator, locale)
          : docName;
        const matchedReq = rule.legalRequirements[0];
        return `<div class="basis"><p><strong>${inline(loc)}</strong> · <a href="#source-${escapeReportHtml(plCode)}">${inline(plCode)}</a></p><blockquote>${inline(docName)}${
          matchedReq?.proposition ? ` — ${inline(matchedReq.proposition)}` : ""
        }</blockquote></div>`;
      });
      const relatedCtxHtml = relatedCtxs.length
        ? `<div class="small">${inline(copy.fullReferenceLabel)}</div>${relatedCtxs
            .map((ctx) => {
              const kLabel = localizedContextRelationKind(ctx.kind, locale);
              const refsHtml = ctx.sourceRefs
                .map((s) => {
                  const plCode = index.registerLegalRef(
                    s,
                    nvCode,
                    rule.assessmentRuleId,
                  );
                  const dName = legalDocumentDisplayName(
                    s.documentId,
                    s.documentTitle,
                  );
                  const loc = s.locator
                    ? readableLegalLocator(s.locator, locale)
                    : "";
                  return `<p class="small"><strong>${inline(kLabel)}${loc ? ` · ${inline(loc)}` : ""}</strong> · <a href="#source-${escapeReportHtml(plCode)}">${inline(plCode)}</a></p><blockquote>${inline(dName)}${loc ? ` (${inline(loc)})` : ""}</blockquote>`;
                })
                .join("");
              return refsHtml;
            })
            .join("")}`
        : "";
      const s2Html = basisBlocks.length
        ? `${basisBlocks.join("")}${relatedCtxHtml}`
        : `<p class="muted">${inline(copy.noLegalBasisText)}</p>`;

      // 3. Applicability Determination
      const conds = [
        ...(rule.conditions ?? []),
        ...(rule.qualifiers ?? []),
        ...(rule.exceptions ?? []),
      ]
        .map((c) => formatStructuredLegalStatement(c, locale))
        .filter(Boolean);
      const evRefsInline = uniqueEvidence.length
        ? uniqueEvidence
            .map(
              (ev) =>
                `<a href="#evidence-${escapeReportHtml(ev.code)}">${inline(ev.code)}</a>`,
            )
            .join(", ")
        : `<span class="muted">${inline(copy.noneLabel)}</span>`;
      const condTableHtml = conds.length
        ? dataTable(
            [
              { label: copy.conditionHeaders[0] },
              { label: copy.conditionHeaders[1] },
              { label: copy.conditionHeaders[2], className: "refcol" },
            ],
            conds.map((c) => [inline(c), inline(appLabel), evRefsInline]),
          )
        : "";
      // The structured condition table already carries the customer-facing scope.
      const applicabilityNote = reportApplicabilityNote(
        rule.applicabilityGuidance,
      );
      const s3Html = `${applicabilityNote ? `<p>${inline(applicabilityNote)}</p>` : ""}${condTableHtml}`;

      // 4. Confirmed Facts & Technical Evidence
      const factsHtml = allFacts.length
        ? allFacts
            .map(
              (f) =>
                `<p>${formatHumanFactForReport(f.statement, locale).html}</p>`,
            )
            .join("")
        : "";
      const evidenceBlocksHtml = uniqueEvidence.length
        ? uniqueEvidence
            .map(
              (ev) =>
                `<div class="evidence"><p class="evidence-head"><a href="#evidence-${escapeReportHtml(ev.code)}">${inline(ev.code)}</a> · ${
                  ev.repositoryName ? `${inline(ev.repositoryName)} / ` : ""
                }${inline(ev.locatorText)}</p><div class="evidence-link">${ev.locatorHtml}</div><p class="small">${inline(ev.typeLabel)}</p></div>`,
            )
            .join("")
        : !factsHtml
          ? `<p class="muted">${inline(copy.noFactsOrEvidenceText)}</p>`
          : "";
      const s4Html = `${factsHtml}${evidenceBlocksHtml}`;

      // 5. Criterion Comparison & Rationale
      const criteriaTableHtml = rule.criterionDecisions?.length
        ? dataTable(
            [
              { label: copy.criteriaTableHeaders[0] },
              { label: copy.criteriaTableHeaders[1] },
              { label: copy.criteriaTableHeaders[2] },
            ],
            rule.criterionDecisions.map((c) => [
              inline(
                formatStructuredLegalStatement(
                  (c as { statement?: string }).statement || "",
                  locale,
                ) || copy.criterionPrefix,
              ),
              inline(localizedCriterionOutcome(c.outcome, locale)),
              `${inline(c.rationale)}${criterionGapHtml(c.gap, copy.criterionGap)}`,
            ]),
          )
        : "";
      // Source links are built from structured evidence; strip only copied prose metadata.
      const rationale = stripSerializedFindingReferences(rule.rationale);
      const s5Html = `<p>${inline(rationale)}</p>${criteriaTableHtml}`;

      // 6. Obligation Conclusion
      const s6Html = `<p class="verdict">${inline(outLabel)}</p><p>${inline(rationale)}</p>`;

      // 7. Finding Risk Evaluation
      const formatReviewedLegalBasis = (basis: unknown): string => {
        if (typeof basis === "string") return inline(basis);
        if (Array.isArray(basis) && basis.length > 0) {
          return basis
            .map((entry) => {
              if (!entry || typeof entry !== "object") return "";
              const rec = entry as {
                documentId?: string;
                documentTitle?: string;
                locator?: string;
              };
              const docId = rec.documentId ?? "";
              if (!docId && !rec.locator) return "";
              const matchedSource = rule.legalReferences.find(
                (r) =>
                  r.documentId === docId &&
                  (!rec.locator || r.locator === rec.locator),
              );
              let dName = legalDocumentDisplayName(
                docId,
                rec.documentTitle ?? matchedSource?.documentTitle,
              );
              if (
                locale === RESPONSE_LANGUAGES.en &&
                dName === "Tài liệu pháp lý"
              ) {
                dName = "Legal Instrument";
              }
              const loc = rec.locator
                ? readableLegalLocator(rec.locator, locale)
                : "";
              return `${inline(dName)}${loc ? ` (${inline(loc)})` : ""}`;
            })
            .filter(Boolean)
            .join("; ");
        }
        return `<span class="muted">—</span>`;
      };

      const s7Html = finding
        ? `${metaTable([
            [copy.riskMetaLabels.statusOrLevel, fRiskHtml],
            [
              copy.riskMetaLabels.exposure,
              finding.reviewedBasis
                ? `${inline(copy.dimensionLevelLabels[finding.reviewedBasis.exposure.level] ?? finding.reviewedBasis.exposure.level)} — ${inline(finding.reviewedBasis.exposure.rationale)}`
                : `<span class="muted">${inline(copy.riskStatusLabels.NOT_ASSESSED)}</span>`,
            ],
            [
              copy.riskMetaLabels.impact,
              finding.reviewedBasis
                ? `${inline(copy.dimensionLevelLabels[finding.reviewedBasis.impact.level] ?? finding.reviewedBasis.impact.level)} — ${inline(finding.reviewedBasis.impact.rationale)}`
                : `<span class="muted">${inline(copy.riskStatusLabels.NOT_ASSESSED)}</span>`,
            ],
            [
              copy.riskMetaLabels.legalBasis,
              finding.reviewedBasis
                ? formatReviewedLegalBasis(finding.reviewedBasis.legalBasis)
                : `<span class="muted">${inline(copy.noneLabel)}</span>`,
            ],
          ])}${
            finding.limitation
              ? `<p><strong>${inline(copy.uncertaintyPrefix)}</strong> ${inline(formatLimitation(finding.limitation))}</p>`
              : ""
          }`
        : `${metaTable([
            [copy.riskMetaLabels.statusOrLevel, fRiskHtml],
          ])}<p class="muted">${inline(copy.riskLimitationLabels.NO_REVIEW)}</p>`;

      // 8. Recommendations & Limitations
      const knLinksHtml = knCodes.length
        ? knCodes
            .map(
              (k) =>
                `<a href="#action-${escapeReportHtml(k)}">${inline(k)}</a>`,
            )
            .join(", ")
        : `<span class="muted">${inline(copy.noneLabel)}</span>`;
      const s8Html = `<p>${inline(copy.relatedActionsPrefix)} ${knLinksHtml}</p>${
        rule.recommendations.length
          ? list(rule.recommendations, copy.noneLabel)
          : ""
      }<p class="small">${inline(
        limitedScopes.length
          ? copy.limitedScopeFindingNote
          : copy.noScopeLimitNote,
      )}</p>`;

      return `<article class="finding" id="finding-${escapeReportHtml(nvCode)}"><div class="eyebrow finding-kicker">${inline(nvCode)} · ${inline(copy.findingKickerSuffix)}</div><h3>${inline(title)}</h3>${metaTable(
        [
          [copy.findingMetaLabels.applicability, inline(appLabel)],
          [copy.findingMetaLabels.outcome, inline(outLabel)],
          [copy.findingMetaLabels.findingRisk, fRiskHtml],
        ],
        "meta finding-meta",
      )}<h4>${inline(copy.findingSubheadings.s1)}</h4>${s1Html}<h4>${inline(copy.findingSubheadings.s2)}</h4>${s2Html}<h4>${inline(copy.findingSubheadings.s3)}</h4>${s3Html}<h4>${inline(copy.findingSubheadings.s4)}</h4>${s4Html}<h4>${inline(copy.findingSubheadings.s5)}</h4>${s5Html}<h4>${inline(copy.findingSubheadings.s6)}</h4>${s6Html}<h4>${inline(copy.findingSubheadings.s7)}</h4>${s7Html}<h4>${inline(copy.findingSubheadings.s8)}</h4>${s8Html}</article>`;
    })
    .join("");

  const obligationsHtml = `<section class="new-page" id="obligations"><h2>${inline(copy.sections.obligations)}</h2><h3>${inline(copy.obligations61Heading)}</h3>${
    summaryRows.length
      ? dataTable(
          [
            { label: copy.obligations61Headers[0], className: "refcol" },
            { label: copy.obligations61Headers[1] },
            { label: copy.obligations61Headers[2] },
            { label: copy.obligations61Headers[3] },
            { label: copy.obligations61Headers[4] },
          ],
          summaryRows,
        )
      : `<p class="muted">${inline(copy.obligations61Empty)}</p>`
  }${
    unresolvedRows.length
      ? `<h3>${inline(copy.obligations62UnresolvedHeading)}</h3>${dataTable(
          [
            {
              label: copy.obligations62UnresolvedHeaders[0],
              className: "refcol",
            },
            { label: copy.obligations62UnresolvedHeaders[1] },
            { label: copy.obligations62UnresolvedHeaders[2] },
            { label: copy.obligations62UnresolvedHeaders[3] },
          ],
          unresolvedRows,
        )}`
      : ""
  }${
    findingCardsHtml
      ? `<h3>${inline(
          unresolvedRows.length
            ? copy.obligations63DetailsHeading
            : copy.obligations62DetailsHeading,
        )}</h3>${findingCardsHtml}`
      : ""
  }</section>`;

  // Section VII: Recommendations & Remediation Plan
  const actionRows = index.knList.map(({ code, nvCode, item }) => [
    `<span id="action-${escapeReportHtml(code)}">${inline(code)}</span>`,
    `<strong>${inline(item.obligation)}</strong><p>${inline(item.action)}</p>${
      nvCode
        ? `<p class="small"><a href="#finding-${escapeReportHtml(nvCode)}">${inline(nvCode)}</a></p>`
        : ""
    }`,
    inline(copy.priorityLabels[item.priority] ?? item.priority),
    `${inline(copy.actionDefaultOwner)}<p class="small">${inline(copy.actionDefaultDue)}</p>`,
    inline(copy.actionDefaultAcceptance),
  ]);
  const actionsHtml = `<section class="new-page" id="actions"><h2>${inline(copy.sections.actions)}</h2>${
    actionRows.length
      ? dataTable(
          [
            { label: copy.actionHeaders[0], className: "refcol" },
            { label: copy.actionHeaders[1] },
            { label: copy.actionHeaders[2] },
            { label: copy.actionHeaders[3] },
            { label: copy.actionHeaders[4] },
          ],
          actionRows,
        )
      : `<p class="muted">${inline(copy.actionEmpty)}</p>`
  }</section>`;

  // Section VIII: Overall Conclusion & Assessment Limitations
  const finalVerdictByStatement: Record<
    AssessmentReportSummaryStatement,
    string
  > = {
    [ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NON_COMPLIANT_FINDINGS_PRESENT]:
      copy.conclusion81NonCompliant,
    [ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS_WITH_UNDETERMINED_RULES]:
      copy.conclusion81InsufficientEvidence,
    [ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS]:
      copy.conclusion81Compliant,
  };
  const finalVerdict = finalVerdictByStatement[model.summary.statement];
  const conclusionHtml = `<section class="new-page" id="conclusion"><h2>${inline(copy.sections.conclusion)}</h2><h3>${inline(copy.conclusion81Heading)}</h3><p>${inline(finalVerdict)}</p><h3>${inline(copy.conclusion82Heading)}</h3>${limitationsListHtml}<h3>${inline(copy.conclusion83Heading)}</h3><p>${inline(copy.conclusion83Triggers)}</p><p class="small">${inline(copy.coverDisclaimer)}</p></section>`;

  // Appendix: Evidence Directory & Traceability Matrix
  const appendixARows = index.bcList.map((bc) => [
    `<span id="evidence-${escapeReportHtml(bc.code)}">${inline(bc.code)}</span>`,
    `${inline(bc.repositoryName ?? copy.entireSystemLabel)}<p>${bc.locatorHtml}</p>`,
    inline(bc.typeLabel),
  ]);
  const appendixBRows = obligationDetails.map((rule) => {
    const nvCode = index.nvByRuleId.get(rule.assessmentRuleId) ?? "NV-—";
    const plCodes = index.plCodesByRuleId.get(rule.assessmentRuleId) ?? [];
    const bcCodes = index.bcCodesByRuleId.get(rule.assessmentRuleId) ?? [];
    const knCodes = index.knCodesByRuleId.get(rule.assessmentRuleId) ?? [];
    return [
      `<a href="#finding-${escapeReportHtml(nvCode)}">${inline(nvCode)}</a>`,
      plCodes.length
        ? plCodes
            .map(
              (pl) =>
                `<a href="#source-${escapeReportHtml(pl)}">${inline(pl)}</a>`,
            )
            .join(", ")
        : `<span class="muted">${inline(copy.noneLabel)}</span>`,
      bcCodes.length
        ? bcCodes
            .map(
              (bc) =>
                `<a href="#evidence-${escapeReportHtml(bc)}">${inline(bc)}</a>`,
            )
            .join(", ")
        : `<span class="muted">${inline(copy.noneLabel)}</span>`,
      knCodes.length
        ? knCodes
            .map(
              (kn) =>
                `<a href="#action-${escapeReportHtml(kn)}">${inline(kn)}</a>`,
            )
            .join(", ")
        : `<span class="muted">${inline(copy.noneLabel)}</span>`,
    ];
  });

  const appendixHtml = `<section class="new-page" id="appendix"><h2>${inline(copy.sections.appendix)}</h2><h3>${inline(copy.appendixAHeading)}</h3>${
    appendixARows.length
      ? dataTable(
          [
            { label: copy.appendixAHeaders[0], className: "refcol" },
            { label: copy.appendixAHeaders[1] },
            { label: copy.appendixAHeaders[2] },
          ],
          appendixARows,
        )
      : `<p class="muted">${inline(copy.appendixAEmpty)}</p>`
  }<h3>${inline(copy.appendixBHeading)}</h3>${
    appendixBRows.length
      ? dataTable(
          [
            { label: copy.appendixBHeaders[0] },
            { label: copy.appendixBHeaders[1] },
            { label: copy.appendixBHeaders[2] },
            { label: copy.appendixBHeaders[3] },
          ],
          appendixBRows,
        )
      : `<p class="muted">${inline(copy.appendixBEmpty)}</p>`
  }<h3>${inline(copy.appendixCHeading)}</h3>${copy.appendixCNotes
    .map((n) => `<p>${inline(n)}</p>`)
    .join("")}<p class="end">${inline(copy.endOfReportLabel)}</p></section>`;

  const styleContent = options.fontFaceCss
    ? `${options.fontFaceCss}\n${V3_REPORT_CSS}`
    : V3_REPORT_CSS;

  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';font-src 'self' data:;img-src 'none';script-src 'none';connect-src 'none'"><style>${styleContent}</style></head><body><main>${coverHtml}${docControlHtml}${summaryHtml}${scopeHtml}${legalHtml}${riskAndStatutoryHtml}${obligationsHtml}${actionsHtml}${conclusionHtml}${appendixHtml}</main></body></html>`;
}
