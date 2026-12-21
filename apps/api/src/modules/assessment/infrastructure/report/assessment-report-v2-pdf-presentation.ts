import {
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
} from "@lcsp/contracts/assessment-domain";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
} from "@lcsp/contracts/assessment";
import { legalDocumentDisplayName } from "@lcsp/contracts/legal-source";
import {
  DEFAULT_RESPONSE_LANGUAGE,
  RESPONSE_LANGUAGES,
  resolveResponseLanguage,
  type ResponseLanguage,
} from "@lcsp/contracts/shared/locale";
import {
  ASSESSMENT_REPORT_SOURCE_SCOPE_MODES,
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS,
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES,
  type AssessmentReportV2Presentation,
} from "@lcsp/contracts/assessment-report";
import { LEGAL_CONTEXT_RELATION_KINDS } from "@lcsp/contracts/compliance-rule-set";

type RulePresentation =
  AssessmentReportV2Presentation["obligationDetails"][number];

export type ReportTranslationCatalog = Readonly<Record<string, string>>;

type ReportTechnicalText = {
  reference: string;
  ruleReference: string;
  field: string;
  original: string;
};

type ReportSourceReference = {
  reference: string;
  documentName: string;
  locator: string;
  sourceLocator: string;
  documentId: string;
  sourceHash: string;
};

type ReportCriterionMapping = {
  reference: string;
  ruleReference: string;
  id: string;
};

export type ReportReferenceIndex = {
  ruleReference: (ruleId: string) => string;
  criterionReference: (ruleId: string, criterionId: string) => string;
  legalReference: (
    source: RulePresentation["legalReferences"][number],
  ) => string;
  factReference: (factId: string) => string;
  evidenceReference: (evidenceId: string) => string;
  textReference: (text: string) => string;
  sources: ReportSourceReference[];
  facts: Array<{ reference: string; id: string; authority: string }>;
  evidence: Array<{
    reference: string;
    id: string;
    locator: string | null;
    type: string;
    contentHash: string;
  }>;
  technicalTexts: ReportTechnicalText[];
  ruleMappings: Array<{ reference: string; id: string }>;
  criterionMappings: ReportCriterionMapping[];
};

// Why: PDF presentation chrome previously existed only as hardcoded Vietnamese constants, leaving English PDF downloads half-Vietnamese.
// How: Store canonical Vietnamese and English presentation dictionaries under ResponseLanguage so every helper selects the caller's language consistently.
// Invariant: Vietnamese strings remain unchanged when no locale is provided.
const VIETNAMESE_LABELS = {
  applicable: "Áp dụng",
  notApplicable: "Không áp dụng",
  compliant: "Đáp ứng",
  nonCompliant: "Chưa đáp ứng",
  notEvaluated: "Không đánh giá do nghĩa vụ không áp dụng",
  insufficient: "Chưa đủ thông tin",
  insufficientEvidence: "Chưa đủ chứng cứ",
  met: "Đạt",
  notMet: "Chưa đạt",
  notDetermined: "Chưa xác định",
  humanProvided: "Do người dùng cung cấp",
  repositoryDerived: "Quan sát từ mã nguồn",
  otherFact: "Dữ kiện đã được ghi nhận",
  repositoryEvidence: "Bằng chứng từ mã nguồn",
  documentEvidence: "Bằng chứng tài liệu gốc",
  humanEvidence: "Thông tin/bằng chứng do người dùng cung cấp",
  searchCoverageEvidence: "Phạm vi tìm kiếm đã ghi nhận",
  otherEvidence: "Bằng chứng đã được ghi nhận",
  articlePrefix: "Điều ",
  clausePrefix: "khoản ",
  pointPrefix: "điểm ",
  appendixLocatorFallback: "Vị trí được ghi trong phụ lục",
  legalDocumentFallback: "Tài liệu pháp lý",
  missingRuleTitle: "Chưa có tiêu đề nghĩa vụ tiếng Việt đã được xác minh.",
  missingCriterionText:
    "Mô tả tiêu chí chưa có bản tiếng Việt đã được xác minh; nguyên văn được giữ trong phụ lục.",
  fields: {
    requirementTitle: "Nội dung nghĩa vụ",
    requirementProposition: "Mô tả nghĩa vụ",
    conditions: "Điều kiện",
    qualifiers: "Điều kiện bổ sung",
    exceptions: "Ngoại lệ",
    applicabilityGuidance: "Hướng dẫn áp dụng",
    facts: "Dữ kiện",
    concept: "Khái niệm",
    legalIntent: "Ý định pháp lý",
    decisionRationale: "Lý do quyết định",
    criteria: "Tiêu chí",
    criterionRationale: "Lý do tiêu chí",
    recommendations: "Khuyến nghị",
    scopeLimitations: "Giới hạn phạm vi",
  },
} as const;

const ENGLISH_LABELS = {
  applicable: "Applicable",
  notApplicable: "Not applicable",
  compliant: "Compliant",
  nonCompliant: "Non-compliant",
  notEvaluated: "Not evaluated (not applicable)",
  insufficient: "Insufficient information",
  insufficientEvidence: "Insufficient evidence",
  met: "Met",
  notMet: "Not met",
  notDetermined: "Not determined",
  humanProvided: "User-provided",
  repositoryDerived: "Observed from repository",
  otherFact: "Recorded fact",
  repositoryEvidence: "Repository source evidence",
  documentEvidence: "Original repository document evidence",
  humanEvidence: "User-provided information/evidence",
  searchCoverageEvidence: "Recorded search coverage",
  otherEvidence: "Recorded evidence",
  articlePrefix: "Article ",
  clausePrefix: "Clause ",
  pointPrefix: "Point ",
  appendixLocatorFallback: "Locator recorded in appendix",
  legalDocumentFallback: "Legal document",
  missingRuleTitle: "No verified obligation title available.",
  missingCriterionText:
    "Criterion description pending verification; raw text retained in appendix.",
  fields: {
    requirementTitle: "Obligation title",
    requirementProposition: "Obligation description",
    conditions: "Conditions",
    qualifiers: "Qualifiers",
    exceptions: "Exceptions",
    applicabilityGuidance: "Applicability guidance",
    facts: "Facts",
    concept: "Concept",
    legalIntent: "Legal intent",
    decisionRationale: "Decision rationale",
    criteria: "Criteria",
    criterionRationale: "Criterion rationale",
    recommendations: "Recommendations",
    scopeLimitations: "Scope limitations",
  },
} as const;

const LABELS_BY_LANGUAGE: Record<
  ResponseLanguage,
  typeof VIETNAMESE_LABELS | typeof ENGLISH_LABELS
> = {
  [RESPONSE_LANGUAGES.vi]: VIETNAMESE_LABELS,
  [RESPONSE_LANGUAGES.en]: ENGLISH_LABELS,
};

const KNOWN_TRANSLATIONS = new Map<string, string>([
  ["UNCONDITIONAL", "Áp dụng chung, không có điều kiện riêng"],
  ["CONDITIONAL", "Áp dụng khi đáp ứng điều kiện liên quan"],
  ["DUTY", "Nghĩa vụ phải thực hiện"],
  ["PROHIBITION", "Hành vi bị cấm"],
  ["Legal requirement", "Nghĩa vụ pháp lý"],
  ["LegalRequirement", "Nghĩa vụ pháp lý"],
  ["Rule", "Quy tắc đánh giá"],
  ["Criterion", "Tiêu chí đánh giá"],
  ["Evidence", "Bằng chứng"],
  ["Fact", "Dữ kiện"],
  ["Customer answer", "Thông tin do người dùng cung cấp"],
  ["Agent-authored question", "Câu hỏi làm rõ trong quá trình đánh giá"],
  [
    "Proactive malware prevention, detection and blocking duty",
    "Nghĩa vụ chủ động phòng ngừa, phát hiện và ngăn chặn phần mềm độc hại",
  ],
  [
    "Owners of nationally critical information systems",
    "Chủ quản hệ thống thông tin quan trọng quốc gia",
  ],
  [
    "Personal data disclosure only in permitted cases",
    "Chỉ công khai dữ liệu cá nhân trong các trường hợp được phép",
  ],
  [
    "Disclosure of personal data only in permitted cases",
    "Chỉ công khai dữ liệu cá nhân trong các trường hợp được phép",
  ],
  ["Ensure the legal intent is met.", "Bảo đảm yêu cầu pháp lý được đáp ứng."],
  [
    "Applies when the described condition holds.",
    "Áp dụng khi đáp ứng điều kiện đã nêu.",
  ],
  ["The control exists.", "Biện pháp kiểm soát này hiện hữu."],
  ["Based on the cited source.", "Dựa trên nguồn đã được trích dẫn."],
]);

const hasVietnameseDiacritics = (text: string) =>
  /[ăâđêôơưĂÂĐÊÔƠƯàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửựỳýỷỹỵ]/u.test(
    text,
  );

const containsInternalNarrativeLabels = (text: string) =>
  /\b(?:LegalRequirement|Applicability mode|Repository proof boundary|External fulfillment|Operative proposition|Source binding|Source binding|UNCONDITIONAL|CONDITIONAL|NOT_APPLICABLE|NON_COMPLIANT|COMPLIANT|NOT_MET|HUMAN_PROVIDED|REPOSITORY_SOURCE)\b/u.test(
    text,
  );

/**
 * Business purpose: Select the appropriate localized text projection for report narrative strings without mutating or destroying substantive content.
 *
 * Business rules:
 * - Prefer explicit caller-supplied translations from the translation catalog.
 * - For Vietnamese output, apply known canonical translations and preserve substantive Vietnamese text with diacritics.
 * - For English output, preserve readable non-internal prose so English authored content is never replaced with missing-translation placeholders.
 * - Never strip parenthetical clauses, legal exceptions, or qualifications via heuristic regexes; substantive content must remain intact.
 *
 * Execution flow:
 * 1. Trim the input value and return undefined for empty strings.
 * 2. Look up the value in the translation catalog and return the non-empty translation if found.
 * 3. When targeting English, return readable non-internal prose directly.
 * 4. Otherwise check KNOWN_TRANSLATIONS or substantive Vietnamese text without internal labels.
 *
 * Failure cases:
 * - Empty text returns undefined; unrecognized internal narrative strings return undefined for truthful fallback rather than corrupted output.
 *
 * Side effects:
 * - Pure function; no external or persistent state changes.
 */
// Why: English localized reports already have English prose in the artifact, which failed the Vietnamese-diacritics guard and triggered Vietnamese fallback warnings.
// How: Resolve ResponseLanguage and allow non-internal prose directly when rendering English output while retaining strict Vietnamese validation for Vietnamese output.
// Invariant: Internal technical narrative markers are never exposed verbatim in customer-facing text.
export function localizeReportText(
  text: string,
  translations: ReportTranslationCatalog = {},
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string | undefined {
  const value = text.trim();
  if (!value) return undefined;
  const translated = translations[value];
  if (translated?.trim()) return translated.trim();
  const targetLocale = resolveResponseLanguage(locale);
  if (targetLocale === RESPONSE_LANGUAGES.en) {
    return containsInternalNarrativeLabels(value) ? undefined : value;
  }
  const exact = KNOWN_TRANSLATIONS.get(value);
  if (exact) return exact;
  if (
    hasVietnameseDiacritics(value) &&
    !containsInternalNarrativeLabels(value)
  ) {
    return value;
  }
  return undefined;
}

/**
 * Business purpose: Map canonical rule applicability outcomes to human-readable labels in the active report language.
 * Business rules: Recognized canonical outcomes map deterministically; unrecognized outcomes fall back to insufficient-information text without altering findings.
 * Execution flow: 1. Resolve the active label table. 2. Match canonical applicability constants.
 * Failure cases: Unknown strings return the localized insufficient-information label.
 * Side effects: Pure mapping; no persisted state is mutated.
 */
export function localizedApplicability(
  value: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const labels = LABELS_BY_LANGUAGE[resolveResponseLanguage(locale)];
  if (value === RULE_DECISION_APPLICABILITIES.APPLICABLE)
    return labels.applicable;
  if (value === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE)
    return labels.notApplicable;
  return labels.insufficient;
}

/**
 * Business purpose: Map canonical rule compliance outcomes to human-readable labels in the active report language.
 * Business rules: Non-applicable rules always render as not-evaluated regardless of stale compliance values; compliance verdicts never upgrade non-applicable scope; a rule the auditor could not settle renders as insufficient evidence, never as compliant or non-compliant.
 * Execution flow: 1. Check applicability scope. 2. Map compliance verdict using the active language dictionary.
 * Failure cases: Missing or unrecognized compliance codes render as insufficient information.
 * Side effects: Pure mapping; accepted compliance conclusions are unchanged.
 */
export function localizedCompliance(
  applicability: string,
  compliance: string | null,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const labels = LABELS_BY_LANGUAGE[resolveResponseLanguage(locale)];
  if (applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE)
    return labels.notEvaluated;
  if (compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT)
    return labels.compliant;
  if (compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT)
    return labels.nonCompliant;
  if (compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE)
    return labels.insufficientEvidence;
  return labels.insufficient;
}

/**
 * Business purpose: Map canonical criterion outcomes to human-readable labels in the active report language.
 * Business rules: Standard met/not-met/not-determined outcomes map to approved labels; custom text passes through report text localization before falling back.
 * Execution flow: 1. Resolve active language labels. 2. Match met/not-met outcomes or localize custom outcome text.
 * Failure cases: Empty or unlocalizable values return the insufficient-information label.
 * Side effects: Pure formatting.
 */
export function localizedCriterionOutcome(
  value: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  const labels = LABELS_BY_LANGUAGE[targetLocale];
  if (value === RULE_DECISION_CRITERION_OUTCOMES.MET) return labels.met;
  if (value === RULE_DECISION_CRITERION_OUTCOMES.NOT_MET) return labels.notMet;
  if (value === RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED)
    return labels.notDetermined;
  return localizeReportText(value, {}, targetLocale) ?? labels.insufficient;
}

/**
 * Business purpose: Map fact authority indicators to clear provenance labels in the active report language.
 * Business rules: Distinguish user-supplied answers from repository-derived evidence facts cleanly.
 * Execution flow: 1. Resolve language label set. 2. Map canonical authority constants or localize text fallback.
 * Failure cases: Unrecognized authorities display the generic recorded-fact label.
 * Side effects: Pure formatting.
 */
export function localizedFactAuthority(
  value: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  const labels = LABELS_BY_LANGUAGE[targetLocale];
  if (value === ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED)
    return labels.humanProvided;
  if (value === ASSESSMENT_FACT_AUTHORITIES.EVIDENCE_CITED)
    return labels.repositoryDerived;
  return localizeReportText(value, {}, targetLocale) ?? labels.otherFact;
}

/**
 * Business purpose: Map evidence source types to human-readable labels in the active report language.
 * Business rules: Repository code, user answers, and search coverage retain distinct provenance descriptions.
 * Execution flow: 1. Resolve active language labels. 2. Match canonical evidence type constants or localize fallback text.
 * Failure cases: Unknown types render with the localized generic evidence label.
 * Side effects: Pure formatting.
 */
export function localizedEvidenceType(
  value: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  const labels = LABELS_BY_LANGUAGE[targetLocale];
  if (value === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE)
    return labels.repositoryEvidence;
  if (value === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT)
    return labels.documentEvidence;
  if (value === ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER)
    return labels.humanEvidence;
  if (value === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE)
    return labels.searchCoverageEvidence;
  return localizeReportText(value, {}, targetLocale) ?? labels.otherEvidence;
}

/**
 * Business purpose: Format structured legal citation locators (`art-X::cl-Y::pt-z`) into readable references in the active language.
 * Business rules: Only extract standard article, clause, and point identifiers without inventing unparsed locators.
 * Execution flow: 1. Parse article, clause, and point segments. 2. Prefix each segment using the target language table or return the appendix fallback.
 * Failure cases: Non-standard locators return the localized appendix fallback while raw locators remain visible in traceability tables.
 * Side effects: Pure formatting.
 */
export function legalLocator(
  locator: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const labels = LABELS_BY_LANGUAGE[resolveResponseLanguage(locale)];
  const parts: string[] = [];
  const article = locator.match(/(?:^|::)art-(\d+)/u);
  const clause = locator.match(/(?:^|::)cl-(\d+)/u);
  const point = locator.match(/(?:^|::)pt-([a-z0-9đ]+)/iu);
  if (article) parts.push(`${labels.articlePrefix}${article[1]}`);
  if (clause) parts.push(`${labels.clausePrefix}${clause[1]}`);
  if (point) parts.push(`${labels.pointPrefix}${point[1]}`);
  return parts.join(", ") || labels.appendixLocatorFallback;
}

function sourceKey(
  source: RulePresentation["legalReferences"][number],
): string {
  return `${source.documentId}\u0000${source.locator}\u0000${source.contentSha256}`;
}

/**
 * Business purpose: Build deterministic technical reference codes and localized traceability appendix tables for a V2 report model.
 * Business rules: Every rule, legal reference, fact, evidence item, and raw unlocalized narrative preserves its canonical identifier in the appendix.
 * Execution flow: 1. Deduplicate canonical rules, facts, evidence, and legal sources. 2. Record unlocalized technical strings according to the target language. 3. Return reference lookups and localized appendix projections.
 * Failure cases: Empty or unlocalizable field values remain traced under technical IDs without altering source hashes or verdicts.
 * Side effects: Pure indexing and projection; does not mutate the presentation model.
 */
export function buildReportReferenceIndex(
  model: AssessmentReportV2Presentation,
  translations: ReportTranslationCatalog = {},
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): ReportReferenceIndex {
  const targetLocale = resolveResponseLanguage(locale);
  const labels = LABELS_BY_LANGUAGE[targetLocale];
  const ruleIds = [
    ...new Set(model.obligationDetails.map((item) => item.assessmentRuleId)),
  ];
  const factRecords = new Map<string, { id: string; authority: string }>();
  const evidenceRecords = new Map<
    string,
    { id: string; locator: string | null; type: string; contentHash: string }
  >();
  const sourceRecords = new Map<
    string,
    RulePresentation["legalReferences"][number]
  >();

  for (const rule of model.obligationDetails) {
    rule.legalReferences.forEach((source) => {
      const key = sourceKey(source);
      sourceRecords.set(key, source);
    });
    for (const fact of rule.observedFacts)
      factRecords.set(fact.factId, {
        id: fact.factId,
        authority: fact.authority,
      });
    for (const evidence of rule.evidence)
      evidenceRecords.set(evidence.evidenceId, {
        id: evidence.evidenceId,
        locator: evidence.safeLocator,
        type: evidence.type,
        contentHash: evidence.contentSha256,
      });
  }

  const sourceLabels = new Map(
    [...sourceRecords.keys()].map((key, index) => [
      key,
      `PL-${String(index + 1).padStart(2, "0")}`,
    ]),
  );
  const factLabels = new Map(
    [...factRecords.keys()].map((id, index) => [
      id,
      `DK-${String(index + 1).padStart(2, "0")}`,
    ]),
  );
  const evidenceLabels = new Map(
    [...evidenceRecords.keys()].map((id, index) => [
      id,
      `BC-${String(index + 1).padStart(2, "0")}`,
    ]),
  );
  const ruleLabels = new Map(
    ruleIds.map((id, index) => [
      id,
      `QT-${String(index + 1).padStart(2, "0")}`,
    ]),
  );
  const criterionKeys = model.obligationDetails.flatMap((rule) =>
    rule.criterionDecisions.map(
      (criterion) => `${rule.assessmentRuleId}\u0000${criterion.criterionId}`,
    ),
  );
  const criterionLabels = new Map(
    criterionKeys.map((key, index) => [
      key,
      `TC-${String(index + 1).padStart(2, "0")}`,
    ]),
  );
  const rawTextLabels = new Map<string, string>();
  const technicalTexts: ReportTechnicalText[] = [];

  const retainOriginal = (ruleId: string, field: string, text: string) => {
    const value = text.trim();
    // This field is a machine-readable rendering of legal source objects; the
    // appendix already retains their IDs, locators and source hashes in tables.
    if (value.startsWith("LegalRequirement:")) return;
    if (
      !value ||
      (localizeReportText(value, translations, targetLocale) &&
        (targetLocale === RESPONSE_LANGUAGES.en ||
          !translations[value] ||
          hasVietnameseDiacritics(value)))
    )
      return;
    let reference = rawTextLabels.get(value);
    if (!reference) {
      reference = `ND-${String(rawTextLabels.size + 1).padStart(2, "0")}`;
      rawTextLabels.set(value, reference);
      technicalTexts.push({
        reference,
        ruleReference: ruleLabels.get(ruleId) ?? "",
        field,
        original: value,
      });
    }
  };

  for (const rule of model.obligationDetails) {
    for (const requirement of rule.legalRequirements) {
      retainOriginal(
        rule.assessmentRuleId,
        labels.fields.requirementTitle,
        requirement.title,
      );
      retainOriginal(
        rule.assessmentRuleId,
        labels.fields.requirementProposition,
        requirement.proposition,
      );
    }
    for (const [field, values] of [
      [labels.fields.conditions, rule.conditions],
      [labels.fields.qualifiers, rule.qualifiers],
      [labels.fields.exceptions, rule.exceptions],
      [labels.fields.applicabilityGuidance, [rule.applicabilityGuidance]],
      [labels.fields.facts, rule.observedFacts.map((fact) => fact.statement)],
      [labels.fields.concept, [rule.concept]],
      [labels.fields.legalIntent, [rule.legalIntent]],
      [labels.fields.decisionRationale, [rule.rationale]],
      [
        labels.fields.criteria,
        rule.criterionDecisions.map((criterion) => criterion.statement),
      ],
      [
        labels.fields.criterionRationale,
        rule.criterionDecisions.map((criterion) => criterion.rationale),
      ],
      [labels.fields.recommendations, rule.recommendations],
    ] as Array<[string, string[]]>) {
      for (const value of values)
        retainOriginal(rule.assessmentRuleId, field, value);
    }
  }
  for (const limitation of model.scopeTraceability.scopeLimitations)
    retainOriginal("", labels.fields.scopeLimitations, limitation);

  return {
    ruleReference: (id) => ruleLabels.get(id) ?? "",
    criterionReference: (ruleId, criterionId) =>
      criterionLabels.get(`${ruleId}\u0000${criterionId}`) ?? "",
    legalReference: (source) => sourceLabels.get(sourceKey(source)) ?? "",
    factReference: (id) => factLabels.get(id) ?? "",
    evidenceReference: (id) => evidenceLabels.get(id) ?? "",
    textReference: (text) => rawTextLabels.get(text.trim()) ?? "",
    sources: [...sourceRecords.entries()].map(([key, source]) => {
      const displayName = legalDocumentDisplayName(
        source.documentId,
        source.documentTitle,
      );
      return {
        reference: sourceLabels.get(key) ?? "",
        documentName:
          targetLocale === RESPONSE_LANGUAGES.en &&
          !source.documentTitle &&
          displayName === VIETNAMESE_LABELS.legalDocumentFallback
            ? ENGLISH_LABELS.legalDocumentFallback
            : displayName,
        locator: legalLocator(source.locator, targetLocale),
        sourceLocator: source.locator,
        documentId: source.documentId,
        sourceHash: source.contentSha256,
      };
    }),
    facts: [...factRecords.entries()].map(([id, record]) => ({
      reference: factLabels.get(id) ?? "",
      id,
      authority: localizedFactAuthority(record.authority, targetLocale),
    })),
    evidence: [...evidenceRecords.entries()].map(([id, record]) => ({
      reference: evidenceLabels.get(id) ?? "",
      id,
      locator: record.locator,
      type: localizedEvidenceType(record.type, targetLocale),
      contentHash: record.contentHash,
    })),
    technicalTexts,
    ruleMappings: [...ruleIds].map((id) => ({
      reference: ruleLabels.get(id) ?? "",
      id,
    })),
    criterionMappings: model.obligationDetails.flatMap((rule) =>
      rule.criterionDecisions.map((criterion) => ({
        reference:
          criterionLabels.get(
            `${rule.assessmentRuleId}\u0000${criterion.criterionId}`,
          ) ?? "",
        ruleReference: ruleLabels.get(rule.assessmentRuleId) ?? "",
        id: criterion.criterionId,
      })),
    ),
  };
}

/**
 * Business purpose: Select the localized display title for a legal obligation rule card without omitting unverified titles.
 * Business rules: Prefer localized requirement titles, fall back to the opening sentence of localized propositions, and emit an explicit missing-title message when none is available.
 * Execution flow: 1. Resolve target language labels. 2. Localize requirement titles and strip legacy bilingual markers. 3. Fall back to proposition excerpt or missing-title notice.
 * Failure cases: Rules with only raw unlocalized technical strings render the localized missing-title placeholder.
 * Side effects: Pure projection.
 */
export function ruleTitleInVietnamese(
  rule: RulePresentation,
  translations: ReportTranslationCatalog = {},
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  const labels = LABELS_BY_LANGUAGE[targetLocale];
  const title = rule.legalRequirements
    .map((item) => localizeReportText(item.title, translations, targetLocale))
    .find((item): item is string => Boolean(item));
  if (title)
    return title.replace(
      / \(nguyên văn song ngữ được lưu trong phụ lục\)$/u,
      "",
    );
  const proposition = rule.legalRequirements
    .map((item) =>
      localizeReportText(item.proposition, translations, targetLocale),
    )
    .find((item): item is string => Boolean(item));
  if (proposition)
    return (
      proposition
        .replace(/ \(nguyên văn song ngữ được lưu trong phụ lục\)$/u, "")
        .split(/(?<=[.!?])\s/u, 1)[0] ?? proposition
    );
  return labels.missingRuleTitle;
}

/**
 * Business purpose: Extract the human-readable criterion description in the active report language while shielding internal technical directives.
 * Business rules: Prefer explicit translations; extract embedded Proposition clauses when safe in the active language; otherwise return a transparent placeholder.
 * Execution flow: 1. Attempt direct text localization. 2. Extract embedded Proposition clause if applicable. 3. Return localized proposition or placeholder text.
 * Failure cases: Unlocalizable raw criterion markup falls back to the localized missing-criterion notice.
 * Side effects: Pure projection.
 */
export function criterionPresentation(
  criterion: RulePresentation["criterionDecisions"][number],
  translations: ReportTranslationCatalog = {},
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  const labels = LABELS_BY_LANGUAGE[targetLocale];
  const statement = localizeReportText(
    criterion.statement,
    translations,
    targetLocale,
  );
  if (statement) return statement;
  const proposition = criterion.statement
    .match(
      /(?:^|\n)Proposition:\s*([\s\S]*?)(?=\nApplicability mode:|\nRepository proof boundary|\nExternal fulfillment|\nOperative proposition|$)/u,
    )?.[1]
    ?.trim()
    .replace(
      /\s*\([^()]*\b(?:must|agencies|organizations|individuals)\b[^()]*\)/giu,
      "",
    );
  if (
    proposition &&
    (targetLocale === RESPONSE_LANGUAGES.en ||
      hasVietnameseDiacritics(proposition))
  )
    return proposition;
  return labels.missingCriterionText;
}

/**
 * Business purpose: Convert raw LegalRequirement DSL criterion statements into readable business sections for customer PDF reports.
 *
 * Business rules:
 * - Preserve plain-language criterion statements untouched.
 * - Strip machine identifiers, JSON logic blocks, modalities, and raw source bindings while keeping the core obligation, applicability conditions, qualifiers, and exceptions.
 *
 * Execution flow:
 * 1. Detect whether the statement uses the structured LegalRequirement DSL markers.
 * 2. Extract Proposition (or Actor/Action fallback), Applicability conditions, Qualifiers, and Exceptions.
 * 3. Format extracted parts with localized headings for the active report language.
 *
 * Failure cases:
 * - Pure deterministic string parsing; falls back to stripped plain text if no structured proposition is found.
 *
 * Side effects:
 * - Pure read-only formatting without mutating persisted decision records.
 */
// Why: V3/V4 PDF Section 1 and Section 5 rendered `criterion.statement` verbatim, leaking raw `LegalRequirement:`, JSON `Applicability logic:`, `Modality:`, and `sha256:` bindings into customer PDFs.
// How: Parse structured LegalRequirement DSL blocks into localized requirement, condition, qualifier, and exception lines while stripping technical IDs.
// Invariant: Canonical persisted decision records and provenance hashes remain untouched.
export function formatStructuredLegalStatement(
  rawStatement: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const trimmed = rawStatement.trim();
  if (!trimmed) return "";
  const isDsl =
    /(?:^|\n)\s*(?:LegalRequirement:|Proposition:|Applicability mode:|Applicability logic:|Operative proposition\s*\d*:|Source binding:)/u.test(
      trimmed,
    );
  if (!isDsl) {
    return trimmed;
  }

  const targetLocale = resolveResponseLanguage(locale);
  const proposition = trimmed
    .match(
      /(?:^|\n)\s*Proposition:\s*([\s\S]*?)(?=\n\s*(?:Applicability mode:|Applicability logic:|Repository proof boundary|External fulfillment|Operative proposition|Applicability condition|Qualifier|Exception|Source binding|$))/u,
    )?.[1]
    ?.replace(/\s+/g, " ")
    .trim();

  const action = trimmed
    .match(
      /(?:^|\n)\s*Action:\s*([\s\S]*?)(?=\n\s*(?:Operative source:|Applicability condition|Qualifier|Exception|Source binding|$))/u,
    )?.[1]
    ?.replace(/\s+/g, " ")
    .trim();

  const conditions = Array.from(
    trimmed.matchAll(/(?:^|\n)\s*Applicability condition\s*\d+:\s*(.+)/gu),
  )
    .map((m) => m[1]?.trim())
    .filter((v): v is string => Boolean(v));

  const qualifiers = Array.from(
    trimmed.matchAll(/(?:^|\n)\s*Qualifier\s*\d+:\s*(.+)/gu),
  )
    .map((m) => m[1]?.trim())
    .filter((v): v is string => Boolean(v));

  const exceptions = Array.from(
    trimmed.matchAll(/(?:^|\n)\s*Exception\s*\d+:\s*(.+)/gu),
  )
    .map((m) => m[1]?.trim())
    .filter((v): v is string => Boolean(v));

  const parts: string[] = [];
  const core = proposition || action;
  if (core) parts.push(core);
  if (conditions.length > 0) {
    const label =
      targetLocale === RESPONSE_LANGUAGES.vi
        ? "Điều kiện áp dụng"
        : "Applicability conditions";
    parts.push(`${label}: ${conditions.join("; ")}`);
  }
  if (qualifiers.length > 0) {
    const label =
      targetLocale === RESPONSE_LANGUAGES.vi
        ? "Điều kiện kèm theo"
        : "Qualifiers";
    parts.push(`${label}: ${qualifiers.join("; ")}`);
  }
  if (exceptions.length > 0) {
    const label =
      targetLocale === RESPONSE_LANGUAGES.vi ? "Ngoại lệ" : "Exceptions";
    parts.push(`${label}: ${exceptions.join("; ")}`);
  }

  return parts.length > 0 ? parts.join("\n") : trimmed;
}

// Why: V3/V4 PDF reports previously printed raw canonical enums (WHOLE_REPOSITORY, KNOWN_FULL, EXCLUDED_PATHS, EXCEPTION) directly into both Vietnamese and English customer reports.
// How: Map canonical contract constants to localized business labels under ResponseLanguage and fall back safely to unknown/custom inputs.
// Invariant: Canonical persisted report enums remain unaltered; presentation formatting applies uniformly to both single-repo and multi-repo exports.
const SCOPE_MODE_LABELS: Record<
  ResponseLanguage,
  Readonly<Record<string, string>>
> = {
  [RESPONSE_LANGUAGES.vi]: {
    [ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.WHOLE_REPOSITORY]: "Toàn bộ kho mã",
    [ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE]: "Thư mục được chọn",
    [ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.UNKNOWN]: "Chưa xác định phạm vi",
  },
  [RESPONSE_LANGUAGES.en]: {
    [ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.WHOLE_REPOSITORY]: "Whole repository",
    [ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.SUBTREE]: "Selected directory",
    [ASSESSMENT_REPORT_SOURCE_SCOPE_MODES.UNKNOWN]: "Unspecified scope",
  },
};

const SOURCE_VISIBILITY_LABELS: Record<
  ResponseLanguage,
  Readonly<Record<string, string>>
> = {
  [RESPONSE_LANGUAGES.vi]: {
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL]: "Hiển thị đầy đủ",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_LIMITED]:
      "Phạm vi bị giới hạn",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.UNKNOWN]:
      "Chưa rõ mức độ hiển thị",
  },
  [RESPONSE_LANGUAGES.en]: {
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL]: "Full visibility",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_LIMITED]:
      "Limited visibility",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.UNKNOWN]: "Unknown visibility",
  },
};

const LIMITATION_REASON_LABELS: Record<
  ResponseLanguage,
  Readonly<Record<string, string>>
> = {
  [RESPONSE_LANGUAGES.vi]: {
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.EXCLUDED_PATHS]:
      "Một số đường dẫn đã bị loại trừ khỏi phân tích",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.SEARCH_TRUNCATED]:
      "Kết quả tìm kiếm bị cắt bớt do giới hạn",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.UNREADABLE_OR_BINARY_FILES]:
      "Các tệp không đọc được hoặc tệp nhị phân đã bị bỏ qua",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.PARTIAL_COVERAGE_RECORDED]:
      "Chỉ ghi nhận phạm vi tìm kiếm một phần",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.VISIBILITY_UNKNOWN]:
      "Chưa thể xác minh đầy đủ phạm vi hiển thị của kho mã",
  },
  [RESPONSE_LANGUAGES.en]: {
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.EXCLUDED_PATHS]:
      "Some paths were excluded from analysis",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.SEARCH_TRUNCATED]:
      "Search results were truncated",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.UNREADABLE_OR_BINARY_FILES]:
      "Unreadable or binary files were skipped",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.PARTIAL_COVERAGE_RECORDED]:
      "Only partial search coverage was recorded",
    [ASSESSMENT_REPORT_SOURCE_VISIBILITY_LIMITATION_REASONS.VISIBILITY_UNKNOWN]:
      "Repository visibility could not be fully verified",
  },
};

const CONTEXT_RELATION_KIND_LABELS: Record<
  ResponseLanguage,
  Readonly<Record<string, string>>
> = {
  [RESPONSE_LANGUAGES.vi]: {
    [LEGAL_CONTEXT_RELATION_KINDS.DEFINITION]: "Định nghĩa",
    [LEGAL_CONTEXT_RELATION_KINDS.SCOPE]: "Phạm vi",
    [LEGAL_CONTEXT_RELATION_KINDS.QUALIFIER]: "Giới hạn áp dụng",
    [LEGAL_CONTEXT_RELATION_KINDS.EXCEPTION]: "Ngoại lệ",
    [LEGAL_CONTEXT_RELATION_KINDS.CROSS_REFERENCE]: "Tham chiếu chéo",
  },
  [RESPONSE_LANGUAGES.en]: {
    [LEGAL_CONTEXT_RELATION_KINDS.DEFINITION]: "Definition",
    [LEGAL_CONTEXT_RELATION_KINDS.SCOPE]: "Scope",
    [LEGAL_CONTEXT_RELATION_KINDS.QUALIFIER]: "Qualifier",
    [LEGAL_CONTEXT_RELATION_KINDS.EXCEPTION]: "Exception",
    [LEGAL_CONTEXT_RELATION_KINDS.CROSS_REFERENCE]: "Cross-reference",
  },
};

/**
 * Business purpose: Format repository source scope modes into business-readable labels in the active report language.
 * Business rules: Canonical contract modes map to localized customer wording; unknown values remain visible verbatim for traceability.
 * Execution flow: 1. Resolve target locale. 2. Look up canonical scope mode label or fall back to raw text.
 * Failure cases: Unrecognized values are returned unchanged without throwing.
 * Side effects: None; pure formatting helper.
 */
export function localizedSourceScopeMode(
  value: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  return SCOPE_MODE_LABELS[targetLocale][value] ?? value;
}

/**
 * Business purpose: Format repository source visibility states into business-readable labels in the active report language.
 * Business rules: Full, limited, and unknown visibility states preserve conservative meaning without leaking enum codes.
 * Execution flow: 1. Resolve target locale. 2. Return mapped visibility label or raw fallback.
 * Failure cases: Unrecognized states fall back verbatim without masking visibility restrictions.
 * Side effects: None; pure formatting helper.
 */
export function localizedSourceVisibility(
  value: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  return SOURCE_VISIBILITY_LABELS[targetLocale][value] ?? value;
}

/**
 * Business purpose: Translate canonical scope limitation reason codes into plain customer explanations.
 * Business rules: Known limitation reasons map to localized wording aligned with @lcsp/i18n; custom descriptions pass through intact.
 * Execution flow: 1. Resolve target locale. 2. Look up reason code label or return input text.
 * Failure cases: Unmapped custom phrases are returned verbatim rather than dropped.
 * Side effects: None; pure formatting helper.
 */
export function localizedScopeLimitationReason(
  value: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  return LIMITATION_REASON_LABELS[targetLocale][value] ?? value;
}

/**
 * Business purpose: Present legal context relation types (such as exceptions or definitions) in plain language instead of raw enum tokens.
 * Business rules: Match canonical LEGAL_CONTEXT_RELATION_KINDS values per active language; fall back to input text if unrecognized.
 * Execution flow: 1. Resolve target locale. 2. Return localized relation kind label.
 * Failure cases: Unrecognized relation kinds fall back verbatim without dropping context links.
 * Side effects: None; pure formatting helper.
 */
export function localizedContextRelationKind(
  value: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  return CONTEXT_RELATION_KIND_LABELS[targetLocale][value] ?? value;
}

/**
 * Business purpose: Format structured legal locators (`art-X::cl-Y::pt-z`) into readable citations while preserving already human-readable locators.
 * Business rules: Convert canonical `art-`/`cl-`/`pt-` segments to localized Article/Clause/Point wording; leave non-structural citation text untouched.
 * Execution flow: 1. Detect canonical structural citation segments. 2. Delegate to `legalLocator` when matched or return trimmed original locator.
 * Failure cases: Blank locators return empty text; arbitrary locators avoid the generic V2 appendix placeholder.
 * Side effects: None; pure formatting helper.
 */
export function readableLegalLocator(
  locator: string,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const trimmed = locator.trim();
  if (!trimmed) return "";
  if (/(?:^|::)(?:art-\d+|cl-\d+|pt-[a-z0-9đ]+)/iu.test(trimmed)) {
    return legalLocator(trimmed, locale);
  }
  return trimmed;
}
