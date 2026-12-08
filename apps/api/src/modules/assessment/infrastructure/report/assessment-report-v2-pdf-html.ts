import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
} from "@lcsp/contracts/assessment-domain";
import type { AssessmentReportV2Presentation } from "@lcsp/contracts/assessment-report";
import { legalDocumentDisplayName } from "@lcsp/contracts/legal-source";
import {
  DEFAULT_RESPONSE_LANGUAGE,
  RESPONSE_LANGUAGES,
  resolveResponseLanguage,
  type ResponseLanguage,
} from "@lcsp/contracts/shared/locale";
import {
  buildReportReferenceIndex,
  criterionPresentation,
  legalLocator,
  localizeReportText,
  localizedApplicability,
  localizedCompliance,
  localizedCriterionOutcome,
  localizedEvidenceType,
  localizedFactAuthority,
  ruleTitleInVietnamese,
  type ReportTranslationCatalog,
} from "./assessment-report-v2-pdf-presentation.js";
import {
  renderReportSourceLocator,
  type RepositoryReportSource,
} from "./assessment-report-source-link.js";
import {
  reportInline as inline,
  reportList as list,
} from "./assessment-report-pdf-html-common.js";

type RenderOptions = {
  preview?: boolean;
  translations?: ReportTranslationCatalog;
  repositorySource?: RepositoryReportSource | null;
  locale?: ResponseLanguage;
};
type RulePresentation =
  AssessmentReportV2Presentation["obligationDetails"][number];

// Why: V2 PDF reports previously hardcoded Vietnamese labels across headers, detail tables, and appendixes regardless of the active locale.
// How: Centralize V2 copy in a ResponseLanguage-keyed map while keeping exact legacy Vietnamese text as the default fallback.
// Invariant: Canonical findings, keep-together condition rows, and strict HTML escaping behave identically in both languages.
const V2_COPY = {
  [RESPONSE_LANGUAGES.vi]: {
    eyebrow: "LCSP · Báo cáo đánh giá dựa trên nguồn và bằng chứng",
    title: "Báo cáo đánh giá nghĩa vụ pháp lý",
    lead: "Kết quả dưới đây giữ nguyên các quyết định đã được chấp nhận. Mỗi kết quả được nối với nghĩa vụ, tiêu chí và tham chiếu dữ kiện hoặc bằng chứng tương ứng.",
    ruleCardEyebrow: "Nghĩa vụ được đánh giá",
    articlePrefix: "Điều ",
    clausePrefix: "khoản ",
    pointPrefix: "điểm ",
    pointJoiner: " và ",
    wholeClauseIncluding: (base: string, points: string) =>
      `${base} (bao gồm ${points})`,
    partialClausePoints: (base: string, points: string) => `${base}, ${points}`,
    fallbackLocator: "Vị trí được ghi trong phụ lục",
    fallbackLegalDocumentName: "Tài liệu pháp lý",
    notApplicableRationaleMissing:
      "Không đánh giá do nghĩa vụ không áp dụng. Quyết định đã chấp nhận trạng thái này; lý do chi tiết chưa có bản giải thích tiếng Việt đã duyệt trong dữ liệu báo cáo.",
    acceptedRationaleMissing: (complianceText: string) =>
      `Kết quả đã chấp nhận: ${complianceText}. Lý do chi tiết chưa có bản giải thích tiếng Việt đã duyệt trong dữ liệu báo cáo.`,
    conditionTranslationMissing:
      "Điều kiện áp dụng đã được ghi nhận nhưng chưa có bản giải thích tiếng Việt đã duyệt; nguyên văn được lưu trong phụ lục.",
    factTranslationMissing:
      "Dữ kiện đã được chấp nhận nhưng chưa có bản tiếng Việt đã duyệt; nguyên văn được giữ trong phụ lục.",
    humanProvidedHintShort:
      "Thông tin do người dùng cung cấp; chưa phải bằng chứng xác minh độc lập.",
    humanProvidedHintLong:
      "Đây là thông tin do người dùng cung cấp, không phải bằng chứng độc lập từ mã nguồn.",
    notApplicableBasisPrefix: "Căn cứ không áp dụng:",
    noConditionsRecorded: "Không có điều kiện riêng được ghi nhận.",
    noFactsCited: "Chưa có dữ kiện được trích dẫn.",
    noEvidenceCited: "Chưa có bằng chứng được trích dẫn.",
    legalPropositionMissing:
      "Nội dung giải thích pháp lý đầy đủ chưa được xác minh từ dữ liệu báo cáo hiện có.",
    criterionOutcomePrefix: "Kết quả tiêu chí:",
    detailFactTranslationMissing:
      "Nội dung dữ kiện chưa có bản tiếng Việt đã duyệt; nguyên văn được giữ trong phụ lục.",
    unknownEvidenceLocator: "Vị trí nguồn không được ghi nhận.",
    detailConditionMissing:
      "Điều kiện pháp lý được ghi nhận nhưng chưa có bản tiếng Việt đã duyệt; nguyên văn ở phụ lục.",
    detailQualifierMissing:
      "Điều kiện bổ sung được ghi nhận nhưng chưa có bản tiếng Việt đã duyệt; nguyên văn ở phụ lục.",
    detailExceptionMissing:
      "Ngoại lệ được ghi nhận nhưng chưa có bản tiếng Việt đã duyệt; nguyên văn ở phụ lục.",
    rowLegalBasis: "Căn cứ pháp lý",
    noLegalBasis: "Chưa có căn cứ pháp lý trong dữ liệu báo cáo.",
    rowRequirement: "Quy định yêu cầu gì?",
    rowApplicabilityMode: "Quy định áp dụng như thế nào?",
    applicabilityNotApplicable:
      "Không áp dụng theo quyết định đã chấp nhận; lý do được nêu riêng bên dưới.",
    applicabilityApplicable:
      "Nghĩa vụ được xác định áp dụng theo quyết định đã chấp nhận; dữ kiện liên quan được trình bày bên dưới.",
    rowApplicabilityConditions: "Điều kiện áp dụng",
    noConditionsNotApplicable:
      "Không ghi nhận điều kiện bổ sung trong dữ liệu quy tắc; phạm vi chủ thể được trình bày trong phần nghĩa vụ pháp lý và lý do không áp dụng.",
    noConditionsApplicable:
      "Không có điều kiện riêng được ghi nhận trong dữ liệu quy tắc; trạng thái áp dụng thực tế vẫn theo quyết định đã chấp nhận.",
    rowQualifiers: "Điều kiện bổ sung",
    rowExceptions: "Ngoại lệ được nêu trong quy định",
    exceptionsNote:
      "Đây là các trường hợp được nêu trong căn cứ pháp lý; việc có được viện dẫn trong assessment hay không được trình bày riêng ở phần giải thích kết luận.",
    rowFactsForSubject: "Dữ kiện xác định chủ thể",
    noRelatedFacts: "Không có dữ kiện liên quan trong dữ liệu báo cáo.",
    rowWhyNotApplicable: "Vì sao không áp dụng?",
    rowNotApplicableOutcome: "Kết quả",
    notApplicableOutcomeNote:
      "Không đánh giá tuân thủ vì nghĩa vụ không áp dụng; đây không phải kết quả Đáp ứng hoặc Chưa đáp ứng.",
    rowReevaluateWhen: "Khi nào cần đánh giá lại?",
    reevaluateNote:
      "Đánh giá lại nếu thông tin về chủ thể hoặc phạm vi hoạt động thay đổi.",
    rowCriteria: "Tiêu chí đánh giá",
    noCriteriaRecorded:
      "Không có tiêu chí được ghi nhận; không suy diễn kết quả tiêu chí.",
    rowFactsUsed: "Dữ kiện được sử dụng",
    noFactsForRule: "Không có dữ kiện được trích dẫn cho quy tắc này.",
    rowSourcesExamined: "Nguồn đã kiểm tra",
    noEvidenceForRule: "Không có bằng chứng được trích dẫn cho quy tắc này.",
    rowObservations: "Nhận xét được ghi nhận",
    rowFinalConclusion: "Kết luận cuối cùng",
    rowConclusionRationale: "Giải thích kết luận",
    rowConclusionLimits: "Giới hạn của kết luận",
    conclusionLimitsRepo:
      "Kết luận về nguồn trong repository chỉ phản ánh nội dung và phạm vi đã kiểm tra; không xác nhận biện pháp vận hành bên ngoài repository.",
    conclusionLimitsRecord:
      "Kết luận chỉ phản ánh dữ kiện và bằng chứng được ghi nhận trong hồ sơ; nội dung ngoài phạm vi đó chưa được xác minh.",
    detailHeaders: ["Hạng mục", "Nội dung"],
    recommendationMissing:
      "Khuyến nghị đã ghi nhận nhưng chưa có bản tiếng Việt đã duyệt; nguyên văn được lưu trong phụ lục.",
    noRecommendationRecorded: "Chưa có kiến nghị được ghi nhận.",
    limitationMissing:
      "Giới hạn đã được ghi nhận nhưng chưa có bản tiếng Việt đã duyệt; nguyên văn được lưu trong phụ lục.",
    criterionHeading: "Tiêu chí",
    criterionHeaders: ["Mã hiển thị", "Quy tắc", "Mã tiêu chí gốc"],
    previewBanner: "BẢN XEM TRƯỚC — DỮ LIỆU MINH HỌA",
    previewPublication: "Bản xem trước; chưa phát hành",
    publishedPublication: "Đã phát hành",
    nonApplicableNote:
      "“Không áp dụng” là trạng thái về phạm vi; không được tính là “Đáp ứng”.",
    findingsHeaders: ["Nghĩa vụ", "Kết quả đã ghi nhận", "Kiến nghị"],
    findingsEmpty:
      "Trong các nghĩa vụ áp dụng được ghi trong báo cáo, chưa có kết quả “Chưa đáp ứng”.",
    appendixHeading: "Phụ lục — Bảng truy vết kỹ thuật",
    appendixIntro:
      "Phụ lục lưu các định danh kỹ thuật và tham chiếu nguồn đầy đủ để phục vụ kiểm tra, đối chiếu. Văn bản gốc được giữ nguyên trong dữ liệu đánh giá.",
    appendixPinsHeading: "Phiên bản và ghim dữ liệu",
    appendixPinsHeaders: ["Trường", "Giá trị"],
    pinAssessmentId: "Mã đánh giá:",
    pinArtifactId: "Mã artifact",
    pinSchemaVersion: "Phiên bản báo cáo",
    pinCaseRevision: "Lần hiệu chỉnh hồ sơ",
    pinLegalSourceVersion: "Phiên bản nguồn pháp lý",
    pinRuleSetVersion: "Phiên bản bộ quy tắc",
    pinRepositorySnapshotId: "Bản chụp kho mã nguồn",
    pinRepositoryCommit: "Commit kho mã",
    appendixRulesHeading: "Quy tắc",
    appendixRulesHeaders: ["Mã hiển thị", "Mã quy tắc gốc"],
    appendixSourcesHeading: "Nguồn pháp lý",
    appendixSourcesHeaders: ["Nguồn", "Mã tài liệu", "Dấu kiểm tra nguồn"],
    appendixFactsHeading: "Dữ kiện",
    appendixFactsHeaders: ["Mã hiển thị", "Mã dữ kiện gốc"],
    appendixEvidenceHeading: "Bằng chứng",
    appendixEvidenceHeaders: ["Mã hiển thị", "Mã bằng chứng gốc"],
    appendixOriginalHeading: "Nguyên văn cần đối chiếu",
    metaScopeLabel: "Phạm vi đánh giá",
    metaScopeValue: (count: number) => `${count} nghĩa vụ đã ghi nhận`,
    metaTraceabilityLabel: "Thông tin truy vết",
    metaTraceabilityValue: "Phiên bản và định danh đầy đủ trong phụ lục",
    metaSourceLabel: "Nguồn đánh giá",
    metaSourceValue: "Nguồn pháp lý, quy tắc và kho mã đã ghim",
    metaStatusLabel: "Trạng thái báo cáo",
    statusNonCompliant: "Đã ghi nhận nghĩa vụ áp dụng chưa đáp ứng.",
    statusCompliant: "Chưa ghi nhận nghĩa vụ áp dụng chưa đáp ứng.",
    statusDisclaimer:
      "Không áp dụng không đồng nghĩa với Đáp ứng. Báo cáo không suy diễn ngoài các quyết định đã lưu.",
    kpiTotal: "Tổng quy tắc",
    kpiCompliant: "Áp dụng · Đáp ứng",
    kpiNonCompliant: "Áp dụng · Chưa đáp ứng",
    kpiNotApplicable: "Không áp dụng",
    section01Heading: "01 — KẾT QUẢ ĐÁNH GIÁ",
    section01NonCompliantLead:
      "Các nghĩa vụ áp dụng nhưng chưa đáp ứng được nêu cùng căn cứ và kiến nghị đã ghi nhận.",
    section01CompliantLead:
      "CHƯA GHI NHẬN NGHĨA VỤ KHÔNG ĐÁP ỨNG trong phạm vi kết quả được đánh giá.",
    section02Heading: "02 — DỮ KIỆN LIÊN QUAN ĐIỀU KIỆN ÁP DỤNG",
    section02Headers: [
      "Nghĩa vụ",
      "Khả năng áp dụng",
      "Dữ kiện được ghi nhận",
      "Nguồn kiểm chứng",
    ],
    section03Heading: "03 — DANH MỤC NGHĨA VỤ ĐƯỢC ĐÁNH GIÁ",
    section03Headers: [
      "Nghĩa vụ và căn cứ pháp lý",
      "Phạm vi áp dụng",
      "Kết quả",
      "Giải thích kết quả",
    ],
    section04Heading: "04 — CHI TIẾT TỪNG NGHĨA VỤ",
    section05Heading: "05 — KẾ HOẠCH HÀNH ĐỘNG",
    section05Headers: ["Nghĩa vụ", "Việc cần thực hiện"],
    section05Empty: "Chưa có kiến nghị được ghi nhận trong dữ liệu quyết định.",
    section06Heading: "06 — PHẠM VI, GIỚI HẠN VÀ NGUỒN TRUY VẾT",
    section06Intro:
      "Kho mã nguồn được đánh giá cùng phiên bản nguồn pháp lý và bộ quy tắc đã ghim trong hồ sơ. Những nội dung không thể xác nhận từ dữ liệu này cần được hiểu theo giới hạn đã ghi nhận.",
    section06EmptyList: "Chưa có thông tin được ghi nhận.",
    section06Note:
      "Định danh đầy đủ, mã đối chiếu và dữ liệu nguồn được lưu trong phụ lục kỹ thuật. Phần chính trình bày ý nghĩa và kết quả đã chấp nhận bằng ngôn ngữ dành cho người đọc.",
  },
  [RESPONSE_LANGUAGES.en]: {
    eyebrow: "LCSP · Source- and evidence-backed evaluation report",
    title: "Legal obligation evaluation report",
    lead: "The outcomes below preserve all accepted decisions verbatim. Each verdict links directly to its obligation, criteria, facts, and supporting evidence references.",
    ruleCardEyebrow: "Evaluated obligation",
    articlePrefix: "Article ",
    clausePrefix: "Clause ",
    pointPrefix: "Point ",
    pointJoiner: " and ",
    wholeClauseIncluding: (base: string, points: string) =>
      `${base} (including ${points})`,
    partialClausePoints: (base: string, points: string) => `${base}, ${points}`,
    fallbackLocator: "Locator recorded in appendix",
    fallbackLegalDocumentName: "Legal document",
    notApplicableRationaleMissing:
      "Not evaluated because the obligation is not applicable. This accepted status is preserved; no further rationale text was supplied.",
    acceptedRationaleMissing: (complianceText: string) =>
      `Accepted outcome: ${complianceText}. No further detailed rationale was supplied in the report artifact.`,
    conditionTranslationMissing:
      "Applicability condition recorded; raw source text retained in appendix.",
    factTranslationMissing:
      "Accepted fact recorded; raw source text retained in appendix.",
    humanProvidedHintShort:
      "User-provided information; not independently verified repository evidence.",
    humanProvidedHintLong:
      "This information was provided by the user rather than verified independently from source code.",
    notApplicableBasisPrefix: "Non-applicability basis:",
    noConditionsRecorded: "No separate conditions recorded.",
    noFactsCited: "No facts cited.",
    noEvidenceCited: "No evidence cited.",
    legalPropositionMissing:
      "Full legal explanation could not be verified from the current report artifact.",
    criterionOutcomePrefix: "Criterion outcome:",
    detailFactTranslationMissing:
      "Fact text unverified for display; raw text retained in appendix.",
    unknownEvidenceLocator: "Source locator not recorded.",
    detailConditionMissing:
      "Legal condition recorded; raw text retained in appendix.",
    detailQualifierMissing:
      "Qualifier recorded; raw text retained in appendix.",
    detailExceptionMissing:
      "Exception recorded; raw text retained in appendix.",
    rowLegalBasis: "Legal basis",
    noLegalBasis: "No legal basis recorded in the report data.",
    rowRequirement: "What the obligation requires",
    rowApplicabilityMode: "How the obligation applies",
    applicabilityNotApplicable:
      "Not applicable under the accepted decision; the basis is stated below.",
    applicabilityApplicable:
      "Obligation determined applicable under the accepted decision; supporting facts are presented below.",
    rowApplicabilityConditions: "Applicability conditions",
    noConditionsNotApplicable:
      "No additional rule conditions recorded; subject scope is described in the legal obligation and non-applicability rationale.",
    noConditionsApplicable:
      "No separate rule condition recorded; applicability remains as established by the accepted decision.",
    rowQualifiers: "Qualifiers",
    rowExceptions: "Statutory exceptions",
    exceptionsNote:
      "These exceptions appear in the legal source; whether any applied during assessment is stated in the conclusion rationale.",
    rowFactsForSubject: "Facts establishing scope",
    noRelatedFacts: "No related facts in the report data.",
    rowWhyNotApplicable: "Why not applicable",
    rowNotApplicableOutcome: "Outcome",
    notApplicableOutcomeNote:
      "Compliance was not evaluated because the obligation is not applicable; this does not represent Compliant or Non-compliant.",
    rowReevaluateWhen: "When to re-evaluate",
    reevaluateNote:
      "Re-evaluate if subject scope or operational context changes.",
    rowCriteria: "Evaluation criteria",
    noCriteriaRecorded:
      "No criteria recorded; criterion outcomes are not inferred.",
    rowFactsUsed: "Facts used",
    noFactsForRule: "No facts cited for this rule.",
    rowSourcesExamined: "Sources examined",
    noEvidenceForRule: "No evidence cited for this rule.",
    rowObservations: "Recorded observations",
    rowFinalConclusion: "Final conclusion",
    rowConclusionRationale: "Conclusion rationale",
    rowConclusionLimits: "Scope of conclusion",
    conclusionLimitsRepo:
      "Repository-backed conclusions reflect only examined files and scope; external operational controls are not verified.",
    conclusionLimitsRecord:
      "Conclusions reflect only the facts and evidence recorded in this dossier; unexamined scope remains unverified.",
    detailHeaders: ["Item", "Details"],
    recommendationMissing:
      "Recommendation recorded; raw text retained in appendix.",
    noRecommendationRecorded: "No recommendation recorded.",
    limitationMissing: "Limitation recorded; raw text retained in appendix.",
    criterionHeading: "Criteria",
    criterionHeaders: ["Display ID", "Rule", "Original criterion ID"],
    previewBanner: "PREVIEW — SAMPLE DATA",
    previewPublication: "Preview; unpublished",
    publishedPublication: "Published",
    nonApplicableNote:
      "“Not applicable” indicates scope only and does not count as “Compliant”.",
    findingsHeaders: ["Obligation", "Recorded outcome", "Recommendations"],
    findingsEmpty:
      "Among applicable obligations in this report, no “Non-compliant” outcomes were recorded.",
    appendixHeading: "Appendix — Technical Traceability Tables",
    appendixIntro:
      "This appendix stores technical identifiers and full source citations for verification and cross-referencing. Original wording is preserved in assessment records.",
    appendixPinsHeading: "Versions and Data Pins",
    appendixPinsHeaders: ["Field", "Value"],
    pinAssessmentId: "Assessment ID:",
    pinArtifactId: "Artifact ID",
    pinSchemaVersion: "Report schema version",
    pinCaseRevision: "Case revision",
    pinLegalSourceVersion: "Legal source version",
    pinRuleSetVersion: "Rule set version",
    pinRepositorySnapshotId: "Repository snapshot ID",
    pinRepositoryCommit: "Repository commit",
    appendixRulesHeading: "Rules",
    appendixRulesHeaders: ["Display ID", "Original rule ID"],
    appendixSourcesHeading: "Legal sources",
    appendixSourcesHeaders: ["Source", "Document ID", "Source digest"],
    appendixFactsHeading: "Facts",
    appendixFactsHeaders: ["Display ID", "Original fact ID"],
    appendixEvidenceHeading: "Evidence",
    appendixEvidenceHeaders: ["Display ID", "Original evidence ID"],
    appendixOriginalHeading: "Original text reference",
    metaScopeLabel: "Evaluation scope",
    metaScopeValue: (count: number) => `${count} recorded obligations`,
    metaTraceabilityLabel: "Traceability",
    metaTraceabilityValue: "Full versions and identifiers in appendix",
    metaSourceLabel: "Assessment baseline",
    metaSourceValue: "Pinned legal sources, rules, and repository snapshot",
    metaStatusLabel: "Report status",
    statusNonCompliant: "Applicable non-compliant obligations were recorded.",
    statusCompliant: "No applicable non-compliant obligations were recorded.",
    statusDisclaimer:
      "Not applicable does not imply Compliant. The report does not infer outcomes beyond saved decisions.",
    kpiTotal: "Total rules",
    kpiCompliant: "Applicable · Compliant",
    kpiNonCompliant: "Applicable · Non-compliant",
    kpiNotApplicable: "Not applicable",
    section01Heading: "01 — EVALUATION RESULTS",
    section01NonCompliantLead:
      "Applicable non-compliant obligations are listed with recorded bases and recommendations.",
    section01CompliantLead:
      "NO NON-COMPLIANT OBLIGATIONS RECORDED within the evaluated results.",
    section02Heading: "02 — APPLICABILITY FACTS",
    section02Headers: [
      "Obligation",
      "Applicability",
      "Recorded facts",
      "Verified sources",
    ],
    section03Heading: "03 — EVALUATED OBLIGATIONS",
    section03Headers: [
      "Obligation and legal basis",
      "Applicability",
      "Outcome",
      "Conclusion rationale",
    ],
    section04Heading: "04 — OBLIGATION DETAILS",
    section05Heading: "05 — ACTION PLAN",
    section05Headers: ["Obligation", "Required action"],
    section05Empty: "No recommendations recorded in decision data.",
    section06Heading: "06 — SCOPE, LIMITATIONS & TRACEABILITY",
    section06Intro:
      "The source repository was evaluated against the pinned legal source and rule set versions in this dossier. Items beyond this evidence boundary must be interpreted according to recorded limitations.",
    section06EmptyList: "No recorded information.",
    section06Note:
      "Full identifiers, cross-reference codes, and source hashes are preserved in the technical appendix. The main body presents accepted outcomes in clear narrative form.",
  },
} as const;

const acceptedFactStatement = (statement: string) =>
  statement.split("\nAgent-authored question (context only):", 1)[0]?.trim() ??
  "";

// Why: Both PDF versions must use the same safe text rendering while retaining their distinct table layouts.
// How: Keep-together matches the active language's applicability-conditions row label without altering escaping.
// Invariant: Version-specific table and badge behavior remains in this renderer.
const table = (
  headers: string[],
  rows: string[][],
  className = "",
  applicabilityConditionLabel = "\u0110i\u1ec1u ki\u1ec7n \u00e1p d\u1ee5ng",
) =>
  `<table class="${className}"><thead><tr>${headers.map((item) => `<th>${inline(item)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => {
      const keepApplicabilityCondition =
        className === "detail-table" && row[0] === applicabilityConditionLabel;
      return `<tr${keepApplicabilityCondition ? ` class="keep-together"` : ""}>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`;
    })
    .join("")}</tbody></table>`;
const badge = (label: string, variant: "positive" | "negative" | "neutral") =>
  `<span class="badge ${variant}">${inline(label)}</span>`;
const ruleTitle = (
  rule: RulePresentation,
  translations: ReportTranslationCatalog,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
) => inline(ruleTitleInVietnamese(rule, translations, locale));

/**
 * Business purpose: Group legal citations per document into human-readable article, clause, and point references in the target language.
 * Business rules: Never fabricate locators; fall back cleanly to raw unparsed locators when non-standard.
 * Execution flow: 1. Group citations by document and parsed article/clause. 2. Format each locator in the target language.
 * Failure cases: Unparseable locators retain raw appendix citations.
 * Side effects: Pure HTML text formatting.
 */
function legalBases(
  rule: RulePresentation,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
) {
  const targetLocale = resolveResponseLanguage(locale);
  const copy = V2_COPY[targetLocale];
  type LocatorGroup = {
    article?: string;
    clause?: string;
    points: Set<string>;
    hasWholeClause: boolean;
    unparsedLocators: Set<string>;
  };
  type DocumentGroup = {
    documentId: string;
    documentTitle?: string;
    locators: Map<string, LocatorGroup>;
  };
  const documents = new Map<string, DocumentGroup>();
  for (const source of rule.legalReferences) {
    const documentKey = [
      source.legalSourceVersionId,
      source.legalSourceVersion,
      source.documentId,
    ].join("\u0000");
    let document = documents.get(documentKey);
    if (!document) {
      document = {
        documentId: source.documentId,
        ...(source.documentTitle
          ? { documentTitle: source.documentTitle }
          : {}),
        locators: new Map(),
      };
      documents.set(documentKey, document);
    } else if (!document.documentTitle && source.documentTitle) {
      document.documentTitle = source.documentTitle;
    }
    const article = source.locator.match(/(?:^|::)art-(\d+)/u)?.[1];
    const clause = source.locator.match(/(?:^|::)cl-(\d+)/u)?.[1];
    const point = source.locator.match(/(?:^|::)pt-([a-z0-9đ]+)/iu)?.[1];
    const parsed = Boolean(article || clause);
    const locatorKey = parsed
      ? `parsed:${article ?? ""}:${clause ?? ""}`
      : `raw:${source.locator}`;
    let locator = document.locators.get(locatorKey);
    if (!locator) {
      locator = {
        ...(article ? { article } : {}),
        ...(clause ? { clause } : {}),
        points: new Set(),
        hasWholeClause: false,
        unparsedLocators: new Set(),
      };
      document.locators.set(locatorKey, locator);
    }
    if (point) locator.points.add(point);
    else if (parsed) locator.hasWholeClause = true;
    else locator.unparsedLocators.add(source.locator);
  }
  const joinPoints = (points: string[]) =>
    points.length < 2
      ? points.join("")
      : `${points.slice(0, -1).join(", ")}${copy.pointJoiner}${points.at(-1)}`;
  return [...documents.values()].map((document) => {
    const locators = [...document.locators.values()].map((locator) => {
      if (locator.unparsedLocators.size)
        return [...locator.unparsedLocators]
          .map((item) => legalLocator(item, targetLocale))
          .join("; ");
      const base = [
        ...(locator.article ? [`${copy.articlePrefix}${locator.article}`] : []),
        ...(locator.clause ? [`${copy.clausePrefix}${locator.clause}`] : []),
      ].join(", ");
      const points = [...locator.points].sort((left, right) =>
        left.localeCompare(right, targetLocale),
      );
      if (!points.length) return base || copy.fallbackLocator;
      const pointText = `${copy.pointPrefix}${joinPoints(points)}`;
      return locator.hasWholeClause
        ? copy.wholeClauseIncluding(base, pointText)
        : copy.partialClausePoints(base, pointText);
    });
    const documentName = legalDocumentDisplayName(
      document.documentId,
      document.documentTitle,
    );
    const localizedDocumentName =
      targetLocale === RESPONSE_LANGUAGES.en &&
      !document.documentTitle &&
      documentName === "Tài liệu pháp lý"
        ? copy.fallbackLegalDocumentName
        : documentName;
    return `${localizedDocumentName} — ${locators.join("; ")}.`;
  });
}

/**
 * Business purpose: Render the accepted decision rationale for a rule or display an explicit localized explanation when omitted.
 * Business rules: Preserve accepted compliance verdict labels and never synthesize unaccepted legal reasoning.
 * Execution flow: 1. Attempt to localize accepted rationale text. 2. Fall back to the localized applicability or compliance status summary.
 * Failure cases: Empty or unlocalizable rationale strings emit the transparent localized fallback.
 * Side effects: Pure string formatting.
 */
function decisionSummary(
  rule: RulePresentation,
  translations: ReportTranslationCatalog,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
) {
  const targetLocale = resolveResponseLanguage(locale);
  const copy = V2_COPY[targetLocale];
  const explanation = localizeReportText(
    rule.rationale,
    translations,
    targetLocale,
  );
  if (explanation) return explanation;
  return rule.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
    ? copy.notApplicableRationaleMissing
    : copy.acceptedRationaleMissing(
        localizedCompliance(rule.applicability, rule.compliance, targetLocale),
      );
}

/**
 * Business purpose: Render the accepted rule facts and evidence citations in the V2 applicability appendix.
 * Business rules: Report findings are not recalculated; repository source links are added only from trusted snapshot context and validated persisted locators.
 * Execution flow: 1. Localize the accepted text in the requested language. 2. Escape all narrative fields. 3. Render repository evidence through the shared pinned-link builder and keep other citations textual.
 * Failure cases: Invalid or incomplete source provenance renders as escaped text without an external link.
 * Side effects: Pure HTML projection; the report artifact and evidence records remain unchanged.
 */
function applicabilityRow(
  rule: RulePresentation,
  translations: ReportTranslationCatalog,
  repositorySource?: RepositoryReportSource | null,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
) {
  const targetLocale = resolveResponseLanguage(locale);
  const copy = V2_COPY[targetLocale];
  const conditions = rule.conditions.map(
    (item) =>
      localizeReportText(item, translations, targetLocale) ??
      copy.conditionTranslationMissing,
  );
  const facts = rule.observedFacts.map((fact) => {
    const statement = localizeReportText(
      acceptedFactStatement(fact.statement),
      translations,
      targetLocale,
    );
    return `<div class="reference-item"><strong>${inline(localizedFactAuthority(fact.authority, targetLocale))}:</strong> ${inline(statement ?? copy.factTranslationMissing)}${fact.authority === ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED ? `<br><small>${inline(copy.humanProvidedHintShort)}</small>` : ""}</div>`;
  });
  const evidence = rule.evidence.map(
    (item) =>
      `<div class="reference-item">${inline(localizedEvidenceType(item.type, targetLocale))}${item.safeLocator ? ` · ${item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE ? renderReportSourceLocator(item.safeLocator, repositorySource) : inline(item.safeLocator)}` : ""}</div>`,
  );
  const acceptedApplicabilityRationale = localizeReportText(
    rule.rationale,
    translations,
    targetLocale,
  );
  const applicabilityBasis =
    rule.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE &&
    acceptedApplicabilityRationale
      ? `<p><strong>${inline(copy.notApplicableBasisPrefix)}</strong> ${inline(acceptedApplicabilityRationale)}</p>`
      : conditions.length
        ? list(conditions, copy.section06EmptyList)
        : `<span class="muted">${inline(copy.noConditionsRecorded)}</span>`;
  return [
    `${ruleTitle(rule, translations, targetLocale)}`,
    `${badge(localizedApplicability(rule.applicability, targetLocale), rule.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE ? "positive" : "neutral")}<div>${applicabilityBasis}</div>`,
    facts.join("") || `<span class="muted">${inline(copy.noFactsCited)}</span>`,
    evidence.join("") ||
      `<span class="muted">${inline(copy.noEvidenceCited)}</span>`,
  ];
}

/**
 * Business purpose: Render the full obligation detail card with legal basis, conditions, criteria, facts, evidence, and final conclusion in the requested language.
 * Business rules: Preserve all accepted verdicts verbatim, escape untrusted text, and keep applicability conditions unbroken across pages when possible.
 * Execution flow: 1. Localize legal requirement titles, propositions, conditions, facts, criteria, and conclusions. 2. Assemble structured detail tables with language-specific headers.
 * Failure cases: Unlocalizable raw technical text falls back to clear placeholders while the original text remains traced in the appendix.
 * Side effects: Pure HTML formatting.
 */
function ruleDetail(
  rule: RulePresentation,
  translations: ReportTranslationCatalog,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
) {
  const targetLocale = resolveResponseLanguage(locale);
  const copy = V2_COPY[targetLocale];
  const title = ruleTitleInVietnamese(rule, translations, targetLocale);
  const titleKey = title.normalize("NFC").replace(/\s+/gu, " ").trim();
  const legalRows = rule.legalRequirements.map((requirement) => {
    const requirementTitle = localizeReportText(
      requirement.title,
      translations,
      targetLocale,
    )?.replace(/ \(nguyên văn song ngữ được lưu trong phụ lục\)$/u, "");
    const proposition = localizeReportText(
      requirement.proposition,
      translations,
      targetLocale,
    )?.replace(/ \(nguyên văn song ngữ được lưu trong phụ lục\)$/u, "");
    const propositionKey = proposition
      ?.normalize("NFC")
      .replace(/\s+/gu, " ")
      .trim();
    const requirementTitleKey = requirementTitle
      ?.normalize("NFC")
      .replace(/\s+/gu, " ")
      .trim();
    const beginsWithTitle = Boolean(
      propositionKey &&
      requirementTitleKey &&
      propositionKey.startsWith(requirementTitleKey),
    );
    const explanation = beginsWithTitle
      ? proposition
          ?.slice(requirementTitle?.length ?? 0)
          .replace(/^[\s,.;:–-]+/u, "")
      : proposition;
    const titleOverlaps = Boolean(
      requirementTitleKey &&
      (titleKey.startsWith(requirementTitleKey) ||
        requirementTitleKey.startsWith(titleKey)),
    );
    const distinctTitle =
      requirementTitle && !titleOverlaps
        ? `<strong>${inline(requirementTitle)}</strong>`
        : "";
    return `<div class="legal-requirement">${distinctTitle}${explanation ? `<p>${inline(explanation)}</p>` : !distinctTitle ? `<p>${inline(requirementTitle ?? copy.legalPropositionMissing)}</p>` : ""}${!proposition ? `<p>${inline(copy.legalPropositionMissing)}</p>` : ""}</div>`;
  });
  const applicabilityText = localizedApplicability(
    rule.applicability,
    targetLocale,
  );
  const complianceText = localizedCompliance(
    rule.applicability,
    rule.compliance,
    targetLocale,
  );
  const rationale = decisionSummary(rule, translations, targetLocale);
  const criteriaRows = rule.criterionDecisions.map((criterion) => {
    const criterionText = criterionPresentation(
      criterion,
      translations,
      targetLocale,
    );
    const outcome = localizedCriterionOutcome(criterion.outcome, targetLocale);
    const variant =
      criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.MET
        ? "positive"
        : criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_MET
          ? "negative"
          : "neutral";
    return (
      '<div class="criterion-detail"><strong>' +
      inline(criterionText) +
      `</strong><p>${inline(copy.criterionOutcomePrefix)} ` +
      badge(outcome, variant) +
      "</p></div>"
    );
  });
  const factRows = rule.observedFacts.map((fact) => {
    const statement = localizeReportText(
      acceptedFactStatement(fact.statement),
      translations,
      targetLocale,
    );
    return `<div><strong>${inline(localizedFactAuthority(fact.authority, targetLocale))}</strong><p>${inline(statement ?? copy.detailFactTranslationMissing)}</p>${fact.authority === ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED ? `<small>${inline(copy.humanProvidedHintLong)}</small>` : ""}</div>`;
  });
  const evidenceGroups = new Map<string, string[]>();
  for (const item of rule.evidence) {
    const label = localizedEvidenceType(item.type, targetLocale);
    const locations = evidenceGroups.get(label) ?? [];
    locations.push(item.safeLocator ?? copy.unknownEvidenceLocator);
    evidenceGroups.set(label, locations);
  }
  const evidenceRows = [...evidenceGroups].map(
    ([label, locations]) =>
      `<div><strong>${inline(label)}</strong><ul>${locations
        .map((location) => `<li><code>${inline(location)}</code></li>`)
        .join("")}</ul></div>`,
  );
  const conditions = rule.conditions.map(
    (item) =>
      localizeReportText(item, translations, targetLocale) ??
      copy.detailConditionMissing,
  );
  const qualifiers = rule.qualifiers.map(
    (item) =>
      localizeReportText(item, translations, targetLocale) ??
      copy.detailQualifierMissing,
  );
  const exceptions = rule.exceptions.map(
    (item) =>
      localizeReportText(item, translations, targetLocale) ??
      copy.detailExceptionMissing,
  );
  const criterionObservations = [
    ...new Set(
      rule.criterionDecisions
        .map((criterion) =>
          localizeReportText(criterion.rationale, translations, targetLocale),
        )
        .filter((item): item is string => Boolean(item)),
    ),
  ].filter(
    (item) =>
      item !== localizeReportText(rule.rationale, translations, targetLocale),
  );
  const rows: string[][] = [
    [
      copy.rowLegalBasis,
      inline(legalBases(rule, targetLocale).join("; ") || copy.noLegalBasis),
    ],
    [
      copy.rowRequirement,
      legalRows.map((item) => item).join("") || copy.legalPropositionMissing,
    ],
    [
      copy.rowApplicabilityMode,
      rule.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
        ? copy.applicabilityNotApplicable
        : copy.applicabilityApplicable,
    ],
    [
      copy.rowApplicabilityConditions,
      conditions.length
        ? list(conditions, copy.section06EmptyList)
        : rule.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
          ? copy.noConditionsNotApplicable
          : copy.noConditionsApplicable,
    ],
  ];
  if (rule.qualifiers.length)
    rows.push([copy.rowQualifiers, list(qualifiers, copy.section06EmptyList)]);
  if (rule.exceptions.length)
    rows.push([
      copy.rowExceptions,
      `${list(exceptions, copy.section06EmptyList)}<small>${inline(copy.exceptionsNote)}</small>`,
    ]);
  if (rule.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE) {
    rows.push([
      copy.rowFactsForSubject,
      factRows.join("") || copy.noRelatedFacts,
    ]);
    rows.push([copy.rowWhyNotApplicable, inline(rationale)]);
    rows.push([copy.rowNotApplicableOutcome, copy.notApplicableOutcomeNote]);
    rows.push([copy.rowReevaluateWhen, copy.reevaluateNote]);
  } else {
    rows.push([
      copy.rowCriteria,
      criteriaRows.join("") || copy.noCriteriaRecorded,
    ]);
    rows.push([copy.rowFactsUsed, factRows.join("") || copy.noFactsForRule]);
    rows.push([
      copy.rowSourcesExamined,
      evidenceRows.join("") || copy.noEvidenceForRule,
    ]);
    if (criterionObservations.length)
      rows.push([
        copy.rowObservations,
        list(criterionObservations, copy.section06EmptyList),
      ]);
    rows.push([
      copy.rowFinalConclusion,
      badge(
        complianceText,
        rule.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT
          ? "positive"
          : rule.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
            ? "negative"
            : "neutral",
      ),
    ]);
    rows.push([copy.rowConclusionRationale, inline(rationale)]);
    rows.push([
      copy.rowConclusionLimits,
      rule.evidence.some((item) => item.safeLocator)
        ? copy.conclusionLimitsRepo
        : copy.conclusionLimitsRecord,
    ]);
  }
  const continuationLabel =
    rule.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE
      ? copy.rowWhyNotApplicable
      : copy.rowFinalConclusion;
  const continuationIndex = rows.findIndex(
    ([label]) => label === continuationLabel,
  );
  const detailTable = (items: string[][]) =>
    table(
      [...copy.detailHeaders],
      items.map(([label, value]) => [inline(label), value]),
      "detail-table",
      copy.rowApplicabilityConditions,
    );
  const detailContent =
    continuationIndex < 0
      ? detailTable(rows)
      : `${detailTable(rows.slice(0, continuationIndex))}<div class="decision-continuation" style="break-inside:avoid;page-break-inside:avoid">${detailTable(rows.slice(continuationIndex))}</div>`;
  return `<article class="rule-card"><header class="rule-heading"><div><p class="eyebrow">${inline(copy.ruleCardEyebrow)}</p><h3>${inline(title)}</h3></div><div class="status-badges">${badge(applicabilityText, rule.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE ? "positive" : "neutral")}${badge(complianceText, rule.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT ? "positive" : rule.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT ? "negative" : "neutral")}</div></header><div class="rule-content">${detailContent}</div></article>`;
}

/**
 * Business purpose: Produce safe, self-contained HTML for the accepted V2 assessment report PDF.
 * Business rules: Preserve stored legal and compliance decisions, escape untrusted report text, and derive any repository citation only from caller-supplied pinned provenance.
 * Execution flow: 1. Build canonical presentation indexes. 2. Render summary, rule details and evidence references. 3. Return a document protected by the renderer's isolated browser boundary.
 * Failure cases: Invalid model values or serialization failures reject rendering; invalid source links fall back to escaped locators.
 * Side effects: Pure HTML construction with no persistence or provider access.
 */
export function assessmentReportV2Html(
  model: AssessmentReportV2Presentation,
  options: RenderOptions = {},
): string {
  const locale = resolveResponseLanguage(options.locale);
  const copy = V2_COPY[locale];
  const translations = options.translations ?? {};
  const refs = buildReportReferenceIndex(model, translations, locale);
  const detailByRule = new Map(
    model.obligationDetails.map((rule) => [rule.assessmentRuleId, rule]),
  );
  const applicabilityRows = model.obligationDetails.map((rule) =>
    applicabilityRow(rule, translations, options.repositorySource, locale),
  );
  const factsRows = applicabilityRows;
  const catalogRows = model.obligationCatalog.map((item) => {
    const rule = detailByRule.get(item.assessmentRuleId);
    if (!rule) return ["", "", "", ""];
    const legalCitations = legalBases(rule, locale);
    return [
      `<strong>${ruleTitle(rule, translations, locale)}</strong><br><small>${inline(legalCitations.join("; ") || copy.noLegalBasis)}</small>`,
      badge(
        localizedApplicability(item.applicability, locale),
        item.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE
          ? "positive"
          : "neutral",
      ),
      badge(
        localizedCompliance(item.applicability, item.compliance, locale),
        item.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT
          ? "positive"
          : item.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
            ? "negative"
            : "neutral",
      ),
      inline(decisionSummary(rule, translations, locale)),
    ];
  });
  const issueRows = model.obligationDetails
    .filter(
      (rule) =>
        rule.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
        rule.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
    )
    .map((rule) => [
      inline(ruleTitleInVietnamese(rule, translations, locale)),
      inline(decisionSummary(rule, translations, locale)),
      rule.recommendations.length
        ? inline(
            rule.recommendations
              .map(
                (item) =>
                  localizeReportText(item, translations, locale) ??
                  copy.recommendationMissing,
              )
              .join("; "),
          )
        : copy.noRecommendationRecorded,
    ]);
  const actionsRows = model.actionPlan.flatMap((action) => {
    const rule = detailByRule.get(action.assessmentRuleId);
    if (!rule) return [];
    return action.actions.map((item) => [
      `<strong>${ruleTitle(rule, translations, locale)}</strong>`,
      inline(
        localizeReportText(item, translations, locale) ??
          copy.recommendationMissing,
      ),
    ]);
  });
  const scopeLimitations = model.scopeTraceability.scopeLimitations.map(
    (item) =>
      localizeReportText(item, translations, locale) ?? copy.limitationMissing,
  );
  const sourceRows = refs.sources.map((source) => [
    `<strong>[${inline(source.reference)}]</strong> ${inline(source.documentName)}<br>${inline(source.locator)}`,
    `${inline(source.documentId)}<br><small>${inline(source.sourceLocator)}</small>`,
    inline(source.sourceHash),
  ]);
  const ruleMappingRows = refs.ruleMappings.map((item) => [
    `<strong>${inline(item.reference)}</strong>`,
    inline(item.id),
  ]);
  const criterionMappingRows = refs.criterionMappings.map((item) => [
    `<strong>${inline(item.reference)}</strong>`,
    inline(item.ruleReference),
    inline(item.id),
  ]);
  const criterionMappingTable = refs.criterionMappings.length
    ? `<h3>${inline(copy.criterionHeading)}</h3>${table([...copy.criterionHeaders], criterionMappingRows, "compact")}`
    : "";
  const factRows = refs.facts.map((fact) => [
    `<strong>[${inline(fact.reference)}]</strong> ${inline(fact.authority)}`,
    inline(fact.id),
  ]);
  const evidenceRows = refs.evidence.map((evidence) => [
    `<strong>[${inline(evidence.reference)}]</strong> ${inline(evidence.type)}${evidence.locator ? `<br><code>${inline(evidence.locator)}</code>` : ""}`,
    `${inline(evidence.id)}<br><small>${inline(evidence.contentHash)}</small>`,
  ]);
  const originalRows = refs.technicalTexts.map(
    (item) =>
      `<div class="original-record"><strong>[${inline(item.reference)}]</strong> · ${inline(item.ruleReference)} · ${inline(item.field)}<div class="original-text">${inline(item.original)}</div></div>`,
  );
  const previewBanner = options.preview
    ? `<div class="preview-banner">${inline(copy.previewBanner)}</div>`
    : "";
  const publication = options.preview
    ? copy.previewPublication
    : copy.publishedPublication;
  const nonApplicableNote = `<p class="note">${inline(copy.nonApplicableNote)}</p>`;
  const mainFindings = issueRows.length
    ? table([...copy.findingsHeaders], issueRows)
    : `<p class="note">${inline(copy.findingsEmpty)}</p>`;
  const technicalAppendix = `<section class="appendix"><h2>${inline(copy.appendixHeading)}</h2><p>${inline(copy.appendixIntro)}</p><h3>${inline(copy.appendixPinsHeading)}</h3>${table(
    [...copy.appendixPinsHeaders],
    [
      [copy.pinAssessmentId, inline(model.scopeTraceability.assessmentId)],
      [copy.pinArtifactId, inline(model.scopeTraceability.artifactId)],
      [copy.pinSchemaVersion, inline(model.scopeTraceability.schemaVersion)],
      ...(Number.isSafeInteger(model.scopeTraceability.caseRevision)
        ? [
            [
              copy.pinCaseRevision,
              inline(String(model.scopeTraceability.caseRevision)),
            ],
          ]
        : []),
      [
        copy.pinLegalSourceVersion,
        `${inline(model.scopeTraceability.legalSourceVersion)} · ${inline(model.scopeTraceability.legalSourceVersionId)}`,
      ],
      [
        copy.pinRuleSetVersion,
        `${inline(model.scopeTraceability.ruleSetVersion)} · ${inline(model.scopeTraceability.ruleSetVersionId)}`,
      ],
      [
        copy.pinRepositorySnapshotId,
        inline(model.scopeTraceability.repositorySnapshotId),
      ],
      [
        copy.pinRepositoryCommit,
        inline(model.scopeTraceability.repositoryCommit),
      ],
    ],
    "compact",
  )}${criterionMappingTable}<h3>${inline(copy.appendixRulesHeading)}</h3>${table([...copy.appendixRulesHeaders], ruleMappingRows, "compact")}${refs.sources.length ? `<h3>${inline(copy.appendixSourcesHeading)}</h3>${table([...copy.appendixSourcesHeaders], sourceRows, "compact")}` : ""}${refs.facts.length ? `<h3>${inline(copy.appendixFactsHeading)}</h3>${table([...copy.appendixFactsHeaders], factRows, "compact")}` : ""}${refs.evidence.length ? `<h3>${inline(copy.appendixEvidenceHeading)}</h3>${table([...copy.appendixEvidenceHeaders], evidenceRows, "compact")}` : ""}${originalRows.length ? `<h3>${inline(copy.appendixOriginalHeading)}</h3>${originalRows.join("")}` : ""}</section>`;
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';font-src 'self' data:;img-src 'none';script-src 'none';connect-src 'none'"><style>
@page{size:A4;margin:15mm 16mm 17mm}*{box-sizing:border-box}body{font-family:"Noto Sans",Arial,sans-serif;color:#40586b;font-size:9.5pt;line-height:1.42;margin:0}h1{font-size:24pt;line-height:1.08;color:#19364c;margin:4mm 0}h2{font-size:14pt;color:#19364c;border-left:4px solid #187985;padding-left:9px;margin:8mm 0 3mm;break-after:avoid}h3{font-size:11pt;color:#19364c;margin:4mm 0 2mm;break-after:avoid}h4{font-size:10pt;color:#19364c;margin:0 0 2mm;break-after:avoid}p{margin:2mm 0 3mm}small,.muted{font-size:8pt;color:#607989}.eyebrow{color:#187985;font-size:8pt;text-transform:uppercase;letter-spacing:.04em}.preview-banner{border:1px solid #cf8a24;background:#fff5df;color:#744e10;padding:8px 10px;font-weight:700;margin:0 0 5mm}.lead{font-size:10pt;color:#354f63}.meta{display:grid;grid-template-columns:1fr 1fr;gap:6px}.meta-card{border:1px solid #cbd9e0;border-radius:4px;background:#edf3f6;padding:8px;min-width:0}.meta-card strong{display:block;color:#187985;font-size:7.5pt;text-transform:uppercase;margin-bottom:2px}.status-summary{border:1px solid #9dcac5;background:#edf8f6;border-radius:4px;padding:10px;margin:4mm 0;color:#19364c}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin:4mm 0}.kpi{border:1px solid #cbd9e0;background:#f5f8fa;text-align:center;padding:7px 3px;border-radius:4px}.kpi strong{display:block;font-size:17pt;color:#19364c}.kpi span{font-size:7.3pt}.note{border-left:3px solid #187985;padding:6px 9px;background:#f2f7f9}.badge{display:inline-block;border:1px solid;border-radius:12px;padding:3px 8px;font-size:8pt;font-weight:700;white-space:normal}.badge.positive{color:#17665f;border-color:#88c5b7;background:#eaf7f3}.badge.negative{color:#9a2c2c;border-color:#d99a9a;background:#fff0ee}.badge.neutral{color:#5b6570;border-color:#b8c3ca;background:#f4f6f7}.status-badges{display:flex;flex-direction:column;gap:5px;align-items:flex-start;max-width:145px}.ref{font-weight:700;color:#14747d;white-space:nowrap}.reference-item{margin:1mm 0;overflow-wrap:anywhere}.rule-card{border:1px solid #cbd9e0;border-radius:5px;margin:4mm 0 6mm;break-inside:auto}h2:has(+article.rule-card){break-before:page}.detail-table tr{break-inside:auto;page-break-inside:auto}.detail-table tr.keep-together{break-inside:avoid;page-break-inside:avoid}.rule-card+.rule-card{break-before:auto}.rule-heading{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;background:#f3f7f8;padding:9px;border-bottom:1px solid #cbd9e0;break-after:avoid}.rule-heading h3{margin:0}.rule-heading .eyebrow{margin:0 0 2px}.rule-content{padding:9px}.rule-content section{margin:0 0 5mm;break-inside:auto}.rule-content section+section{border-top:1px solid #e1e8eb;padding-top:4mm}.obligation{border-left:2px solid #187985;padding-left:8px;margin:2mm 0}.obligation p{margin-bottom:0}.fact-card,.evidence-card{border:1px solid #d7e1e5;border-radius:4px;padding:7px;margin:2mm 0;break-inside:avoid}.fact-card p{margin:1mm 0}.conclusion{background:#f4f8f9;padding:8px;border-radius:4px}.mapping{font-size:8pt;color:#456172}.criteria-table{font-size:8.5pt}.criteria-table td:nth-child(2){width:22%}.criteria-table td:nth-child(3){width:38%}table{width:100%;border-collapse:collapse;margin:3mm 0 5mm;table-layout:fixed;break-inside:auto}thead{display:table-header-group}tr{break-inside:avoid;page-break-inside:avoid}th{background:#187985;color:#fff;font-size:8pt;text-align:left;padding:6px}td{border:1px solid #cbd9e0;padding:6px;vertical-align:top;overflow-wrap:anywhere}tbody tr:nth-child(even){background:#f6f9fa}ul{margin:1mm 0 2mm 5mm;padding-left:4mm}li{margin:1mm 0}.appendix{break-before:auto}.appendix h2{margin-top:0}.appendix h3{font-size:9.5pt;background:#edf3f6;padding:5px 7px}.compact{font-size:7.5pt;margin:2mm 0 4mm}.compact th,.compact td{padding:4px}.original-record{border-top:1px solid #cbd9e0;padding:2mm 1mm;margin:0;break-inside:auto;page-break-inside:auto}.original-record:first-of-type{border-top:0}.original-text{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;margin-top:1mm}.muted{font-style:italic}code{font-family:Consolas,"Courier New",monospace;font-size:8pt;overflow-wrap:anywhere}
</style></head><body>${previewBanner}<div class="eyebrow">${inline(copy.eyebrow)}</div><h1>${inline(copy.title)}</h1><p class="lead">${inline(copy.lead)}</p><div class="meta"><div class="meta-card"><strong>${inline(copy.metaScopeLabel)}</strong>${inline(copy.metaScopeValue(model.summary.totalRules))}</div><div class="meta-card"><strong>${inline(copy.metaTraceabilityLabel)}</strong>${inline(copy.metaTraceabilityValue)}</div><div class="meta-card"><strong>${inline(copy.metaSourceLabel)}</strong>${inline(copy.metaSourceValue)}</div><div class="meta-card"><strong>${inline(copy.metaStatusLabel)}</strong>${inline(publication)}</div></div><div class="status-summary">${model.summary.applicableNonCompliant > 0 ? inline(copy.statusNonCompliant) : inline(copy.statusCompliant)}<br><span class="muted">${inline(copy.statusDisclaimer)}</span></div><div class="kpis"><div class="kpi"><strong>${model.summary.totalRules}</strong><span>${inline(copy.kpiTotal)}</span></div><div class="kpi"><strong>${model.summary.applicableCompliant}</strong><span>${inline(copy.kpiCompliant)}</span></div><div class="kpi"><strong>${model.summary.applicableNonCompliant}</strong><span>${inline(copy.kpiNonCompliant)}</span></div><div class="kpi"><strong>${model.summary.notApplicable}</strong><span>${inline(copy.kpiNotApplicable)}</span></div></div><h2>${inline(copy.section01Heading)}</h2><p>${inline(model.summary.applicableNonCompliant ? copy.section01NonCompliantLead : copy.section01CompliantLead)}</p>${mainFindings}${nonApplicableNote}<h2>${inline(copy.section02Heading)}</h2>${table([...copy.section02Headers], factsRows)}<h2>${inline(copy.section03Heading)}</h2>${table([...copy.section03Headers], catalogRows)}<h2>${inline(copy.section04Heading)}</h2>${model.obligationDetails.map((rule) => ruleDetail(rule, translations, locale)).join("")}<h2>${inline(copy.section05Heading)}</h2>${actionsRows.length ? table([...copy.section05Headers], actionsRows) : `<p class="note">${inline(copy.section05Empty)}</p>`}<h2>${inline(copy.section06Heading)}</h2><p>${inline(copy.section06Intro)}</p>${list(scopeLimitations, copy.section06EmptyList)}<p class="note">${inline(copy.section06Note)}</p>${technicalAppendix}</body></html>`;
}
