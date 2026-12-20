import {
  ASSESSMENT_REPORT_ACTION_PRIORITIES,
  COMPLIANCE_RISK_LEVELS,
  RISK_ASSESSMENT_STATUSES,
  RISK_DIMENSION_LEVELS,
  VN_AI_RISK_CLASSIFICATION_STATUSES,
  VN_HIGH_RISK_CATALOGUE,
  VN_RISK_PREDICATE_FINDINGS,
} from "@lcsp/contracts/assessment-report";
import type { RuleDecisionGapKind } from "@lcsp/contracts/assessment";
import {
  RESPONSE_LANGUAGES,
  type ResponseLanguage,
} from "@lcsp/contracts/shared/locale";
import { escapeReportHtml } from "./assessment-report-pdf-html-common.js";

/**
 * Approved LCSP Figma DS Brand Logo Lockup (`apps/web/public/brand/lcsp-lockup-light.svg`)
 * embedded directly as inline vector SVG for Chromium running header templates without external requests.
 */
export const LCSP_HEADER_LOCKUP_SVG = `<svg width="62" height="25" viewBox="0 0 78 32" fill="none" xmlns="http://www.w3.org/2000/svg" style="vertical-align:middle"><rect x="0.5" y="0.5" width="31" height="31" rx="6.5" fill="#F5F6F4" stroke="#293C36" stroke-opacity="0.2"/><path d="M12.5 8.5V22.5H20.5" stroke="#121414" stroke-width="2" stroke-linecap="square"/><rect x="17" y="13" width="6" height="6" fill="#293C36"/><text x="40" y="21" fill="#121414" font-family="Arial,sans-serif" font-size="14" font-weight="600" letter-spacing="-0.03em">LCSP</text></svg>`;

/**
 * Exact editorial stylesheet matching `LCSP_Dynamic_Legal_Report_Template/report.css`
 * and Chromium pagination margins (`22mm 20mm 21mm`).
 */
export const V3_REPORT_CSS = `
@page {
  size: A4;
  margin: 22mm 20mm 21mm;
}
* {
  box-sizing: border-box;
}
html {
  color: #222522;
  font: 10pt/1.52 'Noto Serif', 'Times New Roman', 'Liberation Serif', Georgia, serif;
}
body {
  margin: 0;
}
h1, h2, h3, h4 {
  color: #293c36;
  line-height: 1.28;
  break-after: avoid;
}
h1 {
  font-size: 26pt;
  letter-spacing: 0.1pt;
  margin: 10mm 0 4mm;
  font-weight: 700;
}
h2 {
  font-size: 18pt;
  margin: 0 0 5mm;
  padding-bottom: 2.5mm;
  border-bottom: 0.7pt solid #293c36;
}
h3 {
  font-size: 12.5pt;
  margin: 4.5mm 0 1.8mm;
}
h4 {
  font-size: 10.8pt;
  margin: 4mm 0 1.5mm;
}
p {
  margin: 0 0 2.5mm;
  orphans: 3;
  widows: 3;
  overflow-wrap: anywhere;
}
strong {
  font-weight: 700;
}
a {
  color: inherit;
  text-decoration: none;
}
ul {
  margin: 1mm 0 3mm 5mm;
  padding-left: 4mm;
}
li {
  margin: 0.8mm 0;
}
.new-page {
  break-before: page;
}
.cover {
  padding-top: 20mm;
}
.cover-kicker, .eyebrow, .label {
  font: 8.2pt/1.5 'Noto Sans', 'Segoe UI', Arial, sans-serif;
  letter-spacing: 1pt;
  font-weight: 600;
  color: #575b58;
  text-transform: uppercase;
}
.subtitle {
  font-size: 13pt;
  font-style: italic;
  color: #575b58;
}
.cover-subject {
  margin: 16mm 0 8mm;
  border-top: 0.7pt solid #293c36;
  padding-top: 6mm;
}
.subject {
  font-size: 16pt;
  font-weight: 600;
  margin: 1mm 0 6mm;
  color: #222522;
}
.small {
  font-size: 8.8pt;
  color: #575b58;
}
.sample {
  border-top: 0.7pt solid #8a928c;
  padding-top: 3mm;
  color: #7c2e2e;
  font-size: 8.5pt;
  font-family: 'Noto Sans', 'Segoe UI', Arial, sans-serif;
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 1.8mm 0 3.5mm;
  table-layout: fixed;
  font-size: 8.9pt;
  line-height: 1.42;
}
thead {
  display: table-header-group;
}
tr {
  break-inside: avoid;
}
th, td {
  text-align: left;
  vertical-align: top;
  padding: 1.8mm 2.2mm;
  border-bottom: 0.45pt solid #d3d8d4;
  overflow-wrap: anywhere;
}
thead th {
  background: #e9eeea;
  color: #293c36;
  font: 600 8.3pt/1.35 'Noto Sans', 'Segoe UI', Arial, sans-serif;
  border-bottom: 0.7pt solid #79877e;
}
td p {
  margin: 1mm 0 0;
}
.meta th {
  width: 34%;
  font-weight: 600;
  color: #394841;
  background: #f5f6f4;
  font-family: 'Noto Sans', 'Segoe UI', Arial, sans-serif;
  font-size: 8.5pt;
}
.meta td {
  width: 66%;
}
.refcol {
  width: 15%;
  white-space: nowrap;
}
.refcol a {
  white-space: nowrap;
}
.num {
  width: 28%;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.total th, .total td {
  border-top: 0.7pt solid #79877e;
  font-weight: 700;
}
.verdict {
  color: #293c36;
  font-weight: 700;
  font-size: 11.2pt;
}
.muted {
  color: #626862;
}
.risk {
  font-weight: 700;
  font-family: 'Noto Sans', 'Segoe UI', Arial, sans-serif;
}
.risk-critical {
  color: #851a23;
}
.risk-high {
  color: #a03819;
}
.risk-medium {
  color: #875800;
}
.risk-low {
  color: #236244;
}
.risk-info, .risk-neutral {
  color: #575b58;
}
.matrix td {
  text-align: center;
  font-weight: 600;
}
.matrix thead th {
  text-align: center;
}
.matrix thead th:first-child,
.matrix tbody th {
  text-align: left;
}
.matrix tbody th {
  font-family: 'Noto Sans', 'Segoe UI', Arial, sans-serif;
  color: #394841;
  background: #f5f6f4;
}
.matrix .risk-critical {
  background: #f5e4e4;
}
.matrix .risk-high {
  background: #fae9dd;
}
.matrix .risk-medium {
  background: #f6efd8;
}
.matrix .risk-low {
  background: #e6efe7;
}
blockquote {
  margin: 1mm 0 3mm;
  padding-left: 3mm;
  border-left: 1.2pt solid #83958a;
  color: #394841;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.evidence {
  margin: 2mm 0 4mm;
}
.evidence-head {
  font: 8.2pt/1.4 'Noto Sans', 'Segoe UI', Arial, sans-serif;
  color: #394841;
  font-weight: 600;
  background: #eef1ee;
  padding: 2mm;
  margin: 0;
  break-after: avoid;
}
.evidence-link {
  padding: 1.5mm 2mm;
  border: 0.5pt solid #d3d8d4;
  background: #f8f9f7;
  font-size: 8.5pt;
}
pre {
  font: 8pt/1.5 'Noto Sans Mono', 'DejaVu Sans Mono', Consolas, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 0 0 2mm;
  padding: 2mm;
  border: 0.5pt solid #d3d8d4;
  background: #f8f9f7;
  orphans: 2;
  widows: 2;
}
.toc-title {
  margin-top: 9mm;
}
.toc {
  list-style: none;
  padding: 0;
  margin: 0 0 5mm;
}
.toc li {
  margin: 0 0 2mm;
  border-bottom: 0.5pt dotted #b8beb9;
  padding-bottom: 1mm;
}
.toc a {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  width: 100%;
}
.toc-sec {
  font: 600 8.6pt/1.3 'Noto Sans', 'Segoe UI', Arial, sans-serif;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
  margin-left: 4mm;
  color: #575b58;
}
.finding {
  border-top: 0.7pt solid #83958a;
  padding-top: 4mm;
  margin-top: 7mm;
}
.finding-kicker {
  break-after: avoid;
}
.finding-meta {
  break-inside: avoid;
}
.end {
  margin-top: 10mm;
  text-align: center;
  font-size: 9pt;
  color: #575b58;
}
code {
  font-family: 'Noto Sans Mono', Consolas, "Courier New", monospace;
  font-size: 8.2pt;
  overflow-wrap: anywhere;
}
`;

export type TemplateCopy = {
  coverKicker: string;
  coverTitle: string;
  coverTitleAi: string;
  coverSubtitle: string;
  coverSubjectLabel: string;
  coverOrgLabel: string;
  defaultSystemSingle: string;
  defaultSystemMulti: string;
  defaultOrganization: string;
  coverMetaLabels: {
    reference: string;
    version: string;
    issuedAt: string;
    publicationStatus: string;
    jurisdiction: string;
  };
  jurisdictionValue: string;
  previewPublication: string;
  publishedPublication: string;
  previewNotice: string;
  coverDisclaimer: string;
  docControlHeading: string;
  docMetaLabels: {
    preparedBy: string;
    recipient: string;
    assessmentCutoff: string;
    legalCutoff: string;
    ruleSetVersion: string;
  };
  preparedByValue: string;
  defaultRecipientValue: string;
  revisionHeading: string;
  revisionHeaders: [string, string, string];
  revisionInitialNote: string;
  tocHeading: string;
  tocEntries: Array<{ id: string; label: string; secNum: string }>;
  tocRefNote: string;
  sections: {
    summary: string;
    scope: string;
    legal: string;
    aiRisk: string;
    rubric: string;
    obligations: string;
    actions: string;
    conclusion: string;
    appendix: string;
  };
  summary11Heading: string;
  conclusionNonCompliant: string;
  conclusionInsufficientEvidence: string;
  conclusionCompliant: string;
  summary12Heading: string;
  summary12Headers: [string, string];
  summary12Rows: {
    compliant: string;
    nonCompliant: string;
    insufficientEvidence: string;
    notApplicable: string;
    pending: string;
    total: string;
  };
  summary13Heading: string;
  summary13Headers: [string, string];
  findingComplianceRiskPrefix: string;
  // An obligation that passed has no finding severity to score.
  noNonCompliance: string;
  summary14Heading: string;
  summary14Empty: string;
  summary14Footnote: string;
  scope21Heading: string;
  defaultScopeDescriptionSingle: string;
  defaultScopeDescriptionMulti: (count: number) => string;
  scopeWarningPrefix: string;
  scopeWarningLead: string;
  scopeWarningReasonsPrefix: string;
  scope22Heading: string;
  scope22Headers: [string, string, string];
  scope23Heading: string;
  scope23Body: string;
  scope24Heading: string;
  entireRepository: string;
  entireRepositoryLower: string;
  entireRepositoryNull: string;
  emptyListText: string;
  legal31Heading: string;
  legal31Headers: [string, string, string];
  legal31Empty: string;
  legalDefaultAuthority: string;
  legalEffectiveStatus: string;
  legalRelevancePrefix: string;
  legal32Heading: string;
  legal32Body: string;
  aiRiskLead: string;
  aiRiskScaleHeaders: [string, string];
  aiRiskScaleRows: Array<{ level: string; label: string; description: string }>;
  aiRiskMetaLabels: {
    classification: string;
    purpose: string;
    legalRole: string;
  };
  aiRiskDefaultPurpose: string;
  aiRiskDefaultRole: string;
  aiRiskChecksHeading: string;
  aiRiskCheckHeaders: [string, string, string];
  aiRiskReasoningHeading: string;
  aiRiskLimitationsHeading: string;
  aiRiskUnassessedNote: string;
  aiRiskPredicates: {
    isAiSystem: string;
    mediumRiskCondition: string;
    mediumRiskExclusion: string;
    catalogueMembership: string;
  };
  statutorySourceRoles: Record<string, string>;
  verifiedEffective: string;
  unverifiedEffective: string;
  rubricIntroPrefix: string;
  rubricMethodBody: string;
  rubricLevelHeaders: [string, string, string];
  rubricLevelRows: Array<{
    code: string;
    label: string;
    definition: string;
    response: string;
  }>;
  rubricMatrixHeading: string;
  rubricMatrixCorner: string;
  rubricNote: string;
  obligations61Heading: string;
  obligations61Headers: [string, string, string, string, string];
  obligations61Empty: string;
  obligations62UnresolvedHeading: string;
  obligations62UnresolvedHeaders: [string, string, string, string];
  obligations62DetailsHeading: string;
  obligations63DetailsHeading: string;
  findingKickerSuffix: string;
  findingMetaLabels: {
    applicability: string;
    outcome: string;
    findingRisk: string;
  };
  findingSubheadings: {
    s1: string;
    s2: string;
    s3: string;
    s4: string;
    s5: string;
    s6: string;
    s7: string;
    s8: string;
  };
  criterionPrefix: string;
  relatedContextsPrefix: string;
  fullReferenceLabel: string;
  noLegalBasisText: string;
  conditionHeaders: [string, string, string];
  conditionMetLabel: string;
  noFactsOrEvidenceText: string;
  criteriaTableHeaders: [string, string, string];
  /** Labels for a criterion the auditor could not settle; keyed by every gap kind so none can render unlabeled. */
  criterionGap: {
    missingInformation: string;
    attempts: string;
    kinds: Record<RuleDecisionGapKind, string>;
  };
  riskMetaLabels: {
    statusOrLevel: string;
    exposure: string;
    impact: string;
    legalBasis: string;
  };
  uncertaintyPrefix: string;
  relatedActionsPrefix: string;
  noneLabel: string;
  noScopeLimitNote: string;
  limitedScopeFindingNote: string;
  actionHeaders: [string, string, string, string, string];
  actionDefaultOwner: string;
  actionDefaultDue: string;
  actionDefaultAcceptance: string;
  actionEmpty: string;
  conclusion81Heading: string;
  conclusion81Compliant: string;
  conclusion81InsufficientEvidence: string;
  conclusion81NonCompliant: string;
  conclusion82Heading: string;
  conclusion83Heading: string;
  conclusion83Triggers: string;
  appendixAHeading: string;
  appendixAHeaders: [string, string, string];
  appendixAEmpty: string;
  appendixBHeading: string;
  appendixBHeaders: [string, string, string, string];
  appendixBEmpty: string;
  appendixCHeading: string;
  appendixCNotes: string[];
  endOfReportLabel: string;
  entireSystemLabel: string;
  priorityLabels: Record<string, string>;
  riskLevelLabels: Record<string, string>;
  dimensionLevelLabels: Record<string, string>;
  riskStatusLabels: Record<string, string>;
  predicateFindingLabels: Record<string, string>;
  statutoryStatusLabels: Record<string, string>;
  statutoryLevelLabels: Record<string, string>;
  riskLimitationLabels: Record<string, string>;
  notApplicableLabel: string;
  aiRiskCountLabel: string;
};

export const V3_TEMPLATE_COPY: Record<ResponseLanguage, TemplateCopy> = {
  [RESPONSE_LANGUAGES.vi]: {
    coverKicker: "LEGAL COMPLIANCE ASSESSMENT / VIET NAM",
    coverTitle: "BÁO CÁO ĐÁNH GIÁ TUÂN THỦ PHÁP LUẬT",
    coverTitleAi: "BÁO CÁO ĐÁNH GIÁ TUÂN THỦ PHÁP LUẬT VỀ TRÍ TUỆ NHÂN TẠO",
    coverSubtitle: "Trong phạm vi phát triển hệ thống phần mềm",
    coverSubjectLabel: "ĐỐI TƯỢNG ĐÁNH GIÁ",
    coverOrgLabel: "TỔ CHỨC ĐƯỢC ĐÁNH GIÁ",
    defaultSystemSingle: "Hệ thống phần mềm được đánh giá",
    defaultSystemMulti: "Tổ hợp hệ thống đa kho mã nguồn",
    defaultOrganization: "Doanh nghiệp sở hữu hệ thống",
    coverMetaLabels: {
      reference: "Mã hồ sơ",
      version: "Phiên bản",
      issuedAt: "Ngày phát hành",
      publicationStatus: "Tình trạng",
      jurisdiction: "Phạm vi pháp luật",
    },
    jurisdictionValue: "Việt Nam",
    previewPublication: "Bản xem trước",
    publishedPublication: "Đã phát hành",
    previewNotice:
      "DỮ LIỆU MINH HỌA — Không sử dụng để xác nhận tuân thủ pháp luật.",
    coverDisclaimer:
      "Báo cáo giới hạn trong phạm vi chứng cứ được khảo sát. Không phải chứng nhận hợp quy, quyết định của cơ quan nhà nước hoặc ý kiến pháp lý do luật sư ký.",
    docControlHeading: "Thông tin phát hành",
    docMetaLabels: {
      preparedBy: "Đơn vị lập báo cáo",
      recipient: "Người nhận",
      assessmentCutoff: "Thời điểm chốt đánh giá",
      legalCutoff: "Phiên bản nguồn luật",
      ruleSetVersion: "Phiên bản bộ quy tắc",
    },
    preparedByValue: "LCSP – hệ thống hỗ trợ đánh giá tuân thủ",
    defaultRecipientValue: "Bộ phận pháp chế và kỹ thuật",
    revisionHeading: "Lịch sử phiên bản",
    revisionHeaders: ["Phiên bản", "Ngày", "Nội dung thay đổi"],
    revisionInitialNote:
      "Khởi tạo và khóa cứng hồ sơ đánh giá từ dữ liệu đã được chấp nhận.",
    tocHeading: "Mục lục",
    tocEntries: [
      { id: "summary", label: "I. Kết luận và tóm tắt điều hành", secNum: "I" },
      {
        id: "scope",
        label: "II. Đối tượng, phạm vi và phương pháp",
        secNum: "II",
      },
      {
        id: "legal",
        label: "III. Căn cứ pháp lý và khả năng áp dụng",
        secNum: "III",
      },
      {
        id: "ai-risk",
        label: "IV. Phân loại rủi ro pháp lý hệ thống AI",
        secNum: "IV",
      },
      {
        id: "rubric",
        label: "V. Phương pháp đánh giá rủi ro nhận định",
        secNum: "V",
      },
      {
        id: "obligations",
        label: "VI. Danh mục và nhận định theo nghĩa vụ",
        secNum: "VI",
      },
      {
        id: "actions",
        label: "VII. Kiến nghị và kế hoạch khắc phục",
        secNum: "VII",
      },
      {
        id: "conclusion",
        label: "VIII. Kết luận và giới hạn đánh giá",
        secNum: "VIII",
      },
      {
        id: "appendix",
        label: "Phụ lục. Danh mục chứng cứ và truy xuất",
        secNum: "Phụ lục",
      },
    ],
    tocRefNote:
      "Các mã NV, PL, BC, KN là mã tham chiếu nghiệp vụ trong báo cáo, không phải ID nội bộ.",
    sections: {
      summary: "I. Kết luận và tóm tắt điều hành",
      scope: "II. Đối tượng, phạm vi và phương pháp",
      legal: "III. Căn cứ pháp lý và khả năng áp dụng",
      aiRisk: "IV. Phân loại rủi ro pháp lý của hệ thống AI",
      rubric: "V. Phương pháp đánh giá rủi ro của nhận định",
      obligations: "VI. Danh mục và nhận định theo nghĩa vụ pháp lý",
      actions: "VII. Kiến nghị và kế hoạch khắc phục",
      conclusion: "VIII. Kết luận và giới hạn đánh giá",
      appendix: "Phụ lục. Danh mục chứng cứ và truy xuất",
    },
    summary11Heading: "1.1. Kết luận đánh giá",
    conclusionNonCompliant:
      "Phát hiện các vấn đề cần khắc phục trong phạm vi khảo sát.",
    conclusionInsufficientEvidence:
      "Chưa ghi nhận nghĩa vụ áp dụng chưa đáp ứng trong phạm vi khảo sát; tuy nhiên một số nghĩa vụ chưa đủ chứng cứ để kết luận.",
    conclusionCompliant:
      "Chưa ghi nhận nghĩa vụ áp dụng chưa đáp ứng trong phạm vi khảo sát.",
    summary12Heading: "1.2. Kết quả theo nghĩa vụ",
    summary12Headers: ["Kết quả", "Số nghĩa vụ"],
    summary12Rows: {
      compliant: "Đáp ứng",
      nonCompliant: "Chưa đáp ứng",
      insufficientEvidence: "Chưa đủ chứng cứ",
      notApplicable: "Không áp dụng",
      pending: "Chưa có quyết định cuối",
      total: "Tổng số nghĩa vụ trong báo cáo",
    },
    summary13Heading: "1.3. Phân bố rủi ro nhận định đã đánh giá",
    summary13Headers: ["Mức độ / trạng thái", "Số nhận định"],
    findingComplianceRiskPrefix: "Rủi ro tuân thủ của các phát hiện",
    noNonCompliance: "Không ghi nhận vi phạm",
    summary14Heading: "1.4. Vấn đề ưu tiên",
    summary14Empty: "Không ghi nhận phát hiện ưu tiên cần khắc phục.",
    summary14Footnote:
      "Thống kê mô tả phạm vi hồ sơ, không phải điểm số tuân thủ pháp luật.",
    scope21Heading: "2.1. Đối tượng và mục đích sử dụng",
    defaultScopeDescriptionSingle:
      "Đánh giá tuân thủ mã nguồn phần mềm đối chiếu các nghĩa vụ pháp luật và quy tắc áp dụng.",
    defaultScopeDescriptionMulti: (count: number) =>
      `Hồ sơ đánh giá hợp nhất ${count} kho mã nguồn thành một hệ thống thống nhất trong phạm vi khảo sát bất biến.`,
    scopeWarningPrefix: "CẢNH BÁO PHẠM VI MÃ NGUỒN:",
    scopeWarningLead:
      "Báo cáo này được thực hiện trong phạm vi khảo sát giới hạn",
    scopeWarningReasonsPrefix: "Lý do giới hạn:",
    scope22Heading: "2.2. Phạm vi mã nguồn và tài liệu khảo sát",
    scope22Headers: ["Kho mã / tài liệu", "Phiên bản", "Phạm vi và giới hạn"],
    scope23Heading: "2.3. Phương pháp đánh giá",
    scope23Body:
      "Xác định nghĩa vụ, khả năng áp dụng, tình tiết và chứng cứ; đối chiếu và trình bày quyết định đã được chấp nhận.",
    scope24Heading: "2.4. Phạm vi loại trừ",
    entireRepository: "Toàn bộ kho mã",
    entireRepositoryLower: "toàn bộ kho mã",
    entireRepositoryNull: "Toàn bộ kho mã",
    emptyListText: "Không có nội dung được ghi nhận.",
    legal31Heading: "3.1. Danh mục nguồn pháp luật",
    legal31Headers: ["Mã", "Văn bản / tình trạng hiệu lực", "Căn cứ áp dụng"],
    legal31Empty: "Không có nguồn pháp luật được ghi nhận.",
    legalDefaultAuthority: "Văn bản quy phạm pháp luật",
    legalEffectiveStatus: "Đang có hiệu lực trong bộ quy tắc",
    legalRelevancePrefix: "Áp dụng cho:",
    legal32Heading: "3.2. Nguyên tắc xác định khả năng áp dụng",
    legal32Body:
      "Mỗi nghĩa vụ trong báo cáo được đối chiếu trực tiếp với điều khoản, điều kiện kích hoạt, tiêu chí ngoại lệ và chứng cứ thực tế tại kho mã.",
    aiRiskLead: "Phân loại này độc lập với mức rủi ro của từng nhận định.",
    aiRiskScaleHeaders: ["Mức phân loại pháp lý", "Diễn giải trong hồ sơ"],
    aiRiskScaleRows: [
      {
        level: COMPLIANCE_RISK_LEVELS.HIGH,
        label: "Rủi ro cao",
        description:
          "Phân loại theo căn cứ pháp lý và danh mục hệ thống AI rủi ro cao đã xác minh.",
      },
      {
        level: COMPLIANCE_RISK_LEVELS.MEDIUM,
        label: "Rủi ro trung bình",
        description:
          "Phân loại theo các điều kiện pháp lý về tương tác, tạo sinh hoặc khuyến nghị nội dung.",
      },
      {
        level: COMPLIANCE_RISK_LEVELS.LOW,
        label: "Rủi ro thấp",
        description:
          "Chỉ kết luận khi có đủ căn cứ loại trừ các nhóm rủi ro cao và trung bình.",
      },
    ],
    aiRiskMetaLabels: {
      classification: "Phân loại",
      purpose: "Mục đích sử dụng",
      legalRole: "Căn cứ & hiệu lực nguồn luật",
    },
    aiRiskDefaultPurpose:
      "Phân tích và xử lý dữ liệu tự động trong phạm vi hệ thống được đánh giá.",
    aiRiskDefaultRole: "Đối chiếu từ nguồn pháp luật hiệu lực đã kiểm chứng.",
    aiRiskChecksHeading: "Đối chiếu điều kiện phân loại",
    aiRiskCheckHeaders: ["Điều kiện / căn cứ", "Kết quả đối chiếu", "Chứng cứ"],
    aiRiskReasoningHeading: "Nhận định và hệ quả pháp lý",
    aiRiskLimitationsHeading: "Giới hạn phân loại",
    aiRiskUnassessedNote:
      "Chưa có hồ sơ phân loại rủi ro được cung cấp; không suy diễn thành rủi ro thấp.",
    aiRiskPredicates: {
      isAiSystem:
        "Hệ thống có phải là hệ thống Trí tuệ nhân tạo theo Luật 134/2025/QH15",
      mediumRiskCondition: "Điều kiện xác lập mức độ rủi ro trung bình",
      mediumRiskExclusion: "Tiêu chí loại trừ khỏi nhóm rủi ro trung bình",
      catalogueMembership:
        "Đối chiếu Danh mục hệ thống AI rủi ro cao (Quyết định 33/2026/QĐ-TTg)",
    },
    statutorySourceRoles: {
      LAW: "Luật gốc",
      DECREE: "Nghị định hướng dẫn",
      DECISION: "Quyết định ban hành Danh mục",
    },
    verifiedEffective: "Đã kiểm chứng hiệu lực",
    unverifiedEffective: "Chưa xác minh đầy đủ",
    rubricIntroPrefix: "Khung đánh giá LCSP",
    rubricMethodBody:
      "Kết hợp tác động và khả năng xảy ra cùng chứng cứ kỹ thuật đã kiểm chứng. Không tự tính hoặc suy diễn mức rủi ro khi thiếu dữ kiện.",
    rubricLevelHeaders: ["Mức rủi ro", "Tiêu chí", "Hướng xử lý"],
    rubricLevelRows: [
      {
        code: COMPLIANCE_RISK_LEVELS.CRITICAL,
        label: "Nghiêm trọng",
        definition:
          "Hậu quả đặc biệt nghiêm trọng, tác động cao và khả năng xảy ra trên diện rộng",
        response: "Xử lý khẩn cấp",
      },
      {
        code: COMPLIANCE_RISK_LEVELS.HIGH,
        label: "Cao",
        definition:
          "Tác động đáng kể hoặc khả năng xảy ra cao cần kiểm soát chặt",
        response: "Ưu tiên khắc phục",
      },
      {
        code: COMPLIANCE_RISK_LEVELS.MEDIUM,
        label: "Trung bình",
        definition: "Tác động có thể kiểm soát theo kế hoạch",
        response: "Lập kế hoạch",
      },
      {
        code: COMPLIANCE_RISK_LEVELS.LOW,
        label: "Thấp",
        definition: "Tác động và khả năng xảy ra hạn chế",
        response: "Cải thiện theo kế hoạch",
      },
    ],
    rubricMatrixHeading: "Ma trận khả năng xảy ra và tác động",
    rubricMatrixCorner: "Khả năng / Tác động",
    rubricNote:
      "Mức độ rủi ro do hệ thống tính toán xác định từ bằng chứng được chấp nhận theo rubric; không phải kết luận pháp lý của cơ quan nhà nước.",
    obligations61Heading: "6.1. Bảng tổng hợp",
    obligations61Headers: [
      "Mã",
      "Nghĩa vụ / căn cứ",
      "Khả năng áp dụng",
      "Kết luận",
      "Rủi ro",
    ],
    obligations61Empty: "Không có quyết định đã được chấp nhận.",
    obligations62UnresolvedHeading: "6.2. Nghĩa vụ chưa có quyết định cuối",
    obligations62UnresolvedHeaders: [
      "Mã",
      "Nghĩa vụ",
      "Lý do chưa thể kết luận",
      "Chứng cứ cần bổ sung",
    ],
    obligations62DetailsHeading: "6.2. Chi tiết nhận định",
    obligations63DetailsHeading: "6.3. Chi tiết nhận định",
    findingKickerSuffix: "NHẬN ĐỊNH PHÁP LÝ",
    findingMetaLabels: {
      applicability: "Khả năng áp dụng",
      outcome: "Kết luận",
      findingRisk: "Rủi ro của nhận định",
    },
    findingSubheadings: {
      s1: "1. Vấn đề pháp lý và nghĩa vụ",
      s2: "2. Căn cứ pháp lý",
      s3: "3. Xác định khả năng áp dụng",
      s4: "4. Tình tiết và chứng cứ kỹ thuật",
      s5: "5. Đối chiếu và nhận định",
      s6: "6. Kết luận đối với nghĩa vụ",
      s7: "7. Đánh giá mức độ rủi ro",
      s8: "8. Kiến nghị và giới hạn",
    },
    criterionPrefix: "Tiêu chí đánh giá:",
    relatedContextsPrefix: "Bối cảnh liên quan",
    fullReferenceLabel: "Dẫn chiếu đầy đủ:",
    noLegalBasisText: "Không có căn cứ pháp lý được cung cấp.",
    conditionHeaders: ["Điều kiện", "Kết quả", "Chứng cứ"],
    conditionMetLabel: "Đáp ứng tiêu chí",
    noFactsOrEvidenceText: "Không có chứng cứ kỹ thuật liên kết.",
    criteriaTableHeaders: ["Tiêu chí đánh giá", "Kết quả", "Giải trình"],
    criterionGap: {
      missingInformation: "Thông tin còn thiếu:",
      attempts: "Đã thử:",
      kinds: {
        NOT_OBSERVABLE: "Không thể quan sát được từ mã nguồn",
        NOT_FOUND: "Không tìm thấy trong phạm vi đã khảo sát",
      },
    },
    riskMetaLabels: {
      statusOrLevel: "Mức độ / trạng thái",
      exposure: "Khả năng xảy ra",
      impact: "Tác động",
      legalBasis: "Căn cứ pháp lý rủi ro",
    },
    uncertaintyPrefix: "Yếu tố bất định:",
    relatedActionsPrefix: "Kiến nghị liên quan:",
    noneLabel: "Không có",
    noScopeLimitNote:
      "Không mở rộng kết luận ngoài phạm vi chứng cứ đã khảo sát.",
    limitedScopeFindingNote:
      "Kết luận giới hạn trong thư mục/phạm vi khảo sát được cấp quyền (xem Mục II).",
    actionHeaders: [
      "Mã",
      "Kiến nghị / nghĩa vụ",
      "Ưu tiên",
      "Đơn vị / thời hạn",
      "Tiêu chí nghiệm thu",
    ],
    actionDefaultOwner: "Đội ngũ kỹ thuật",
    actionDefaultDue: "Chưa xác định",
    actionDefaultAcceptance:
      "Có bằng chứng kiểm thử xác nhận biện pháp khắc phục.",
    actionEmpty: "Không có kiến nghị được ghi nhận.",
    conclusion81Heading: "8.1. Kết luận cuối cùng",
    conclusion81Compliant:
      "Trong phạm vi mã nguồn và chứng cứ được khảo sát, các nghĩa vụ áp dụng đã ghi nhận đều đáp ứng; không tự suy diễn ra ngoài phạm vi.",
    conclusion81InsufficientEvidence:
      "Trong phạm vi mã nguồn và chứng cứ được khảo sát, chưa ghi nhận nghĩa vụ áp dụng chưa đáp ứng; tuy nhiên một số nghĩa vụ chưa đủ chứng cứ để kết luận đáp ứng hay chưa đáp ứng, nên chưa thể xác nhận toàn bộ nghĩa vụ đã được đáp ứng. Các nghĩa vụ này cần được bổ sung chứng cứ hoặc thông tin trước khi vận hành chính thức.",
    conclusion81NonCompliant:
      "Hệ thống tồn tại nghĩa vụ chưa đáp ứng cần được xử lý theo Mục VII trước khi vận hành chính thức.",
    conclusion82Heading: "8.2. Giới hạn của kết luận",
    conclusion83Heading: "8.3. Điều kiện đánh giá lại",
    conclusion83Triggers:
      "Thay đổi mã nguồn, mục đích sử dụng, quy định pháp luật hoặc bổ sung chứng cứ vận hành liên quan.",
    appendixAHeading: "A. Danh mục chứng cứ",
    appendixAHeaders: ["Mã", "Kho mã / vị trí", "Loại / mô tả"],
    appendixAEmpty: "Không có chứng cứ trong hồ sơ.",
    appendixBHeading: "B. Ma trận truy xuất",
    appendixBHeaders: ["Nghĩa vụ", "Pháp lý", "Chứng cứ", "Kiến nghị"],
    appendixBEmpty: "Không có dữ liệu truy xuất.",
    appendixCHeading: "C. Ghi chú bổ sung",
    appendixCNotes: [
      "Các mã tham chiếu ngắn (NV, PL, BC, KN) được tạo xác định tại tầng trình bày báo cáo; dữ liệu gốc bất biến được lưu giữ trong hệ thống.",
    ],
    endOfReportLabel: "— HẾT BÁO CÁO —",
    entireSystemLabel: "Hệ thống chính",
    priorityLabels: {
      [ASSESSMENT_REPORT_ACTION_PRIORITIES.HIGH]: "Ưu tiên cao",
      [ASSESSMENT_REPORT_ACTION_PRIORITIES.MEDIUM]: "Theo kế hoạch",
      [ASSESSMENT_REPORT_ACTION_PRIORITIES.LOW]: "Ưu tiên thấp",
    },
    riskLevelLabels: {
      [COMPLIANCE_RISK_LEVELS.LOW]: "Thấp",
      [COMPLIANCE_RISK_LEVELS.MEDIUM]: "Trung bình",
      [COMPLIANCE_RISK_LEVELS.HIGH]: "Cao",
      [COMPLIANCE_RISK_LEVELS.CRITICAL]: "Nghiêm trọng",
    },
    dimensionLevelLabels: {
      [RISK_DIMENSION_LEVELS.LOW]: "Thấp",
      [RISK_DIMENSION_LEVELS.MEDIUM]: "Trung bình",
      [RISK_DIMENSION_LEVELS.HIGH]: "Cao",
    },
    riskStatusLabels: {
      [RISK_ASSESSMENT_STATUSES.ASSESSED]: "Đã đánh giá",
      [RISK_ASSESSMENT_STATUSES.UNKNOWN]: "Chưa đủ chứng cứ",
      [RISK_ASSESSMENT_STATUSES.NOT_ASSESSED]: "Chưa đánh giá",
    },
    predicateFindingLabels: {
      [VN_RISK_PREDICATE_FINDINGS.ESTABLISHED]: "Đã xác lập",
      [VN_RISK_PREDICATE_FINDINGS.REFUTED]: "Đã bác bỏ",
      [VN_RISK_PREDICATE_FINDINGS.UNKNOWN]: "Chưa xác định",
    },
    statutoryStatusLabels: {
      [VN_AI_RISK_CLASSIFICATION_STATUSES.CLASSIFIED]: "Đã phân loại",
      [VN_AI_RISK_CLASSIFICATION_STATUSES.UNKNOWN]: "Chưa đủ căn cứ phân loại",
      [VN_AI_RISK_CLASSIFICATION_STATUSES.NOT_APPLICABLE]: "Không áp dụng",
    },
    statutoryLevelLabels: {
      LOW: "Rủi ro thấp",
      MEDIUM: "Rủi ro trung bình",
      HIGH: "Rủi ro cao",
    },
    riskLimitationLabels: {
      MISSING_FINDING_REVIEW:
        "Chưa có đánh giá rủi ro có căn cứ cho phát hiện này.",
      INVALID_FINDING_BASIS:
        "Chứng cứ rủi ro chưa khớp hoàn chỉnh với hồ sơ gốc.",
      LIMITED_SOURCE_SCOPE:
        "Phạm vi khảo sát giới hạn nên chưa kết luận rủi ro tổng hợp.",
      NO_CONFIRMED_FINDINGS:
        "Chưa ghi nhận phát hiện vi phạm đủ điều kiện xếp mức rủi ro.",
      NO_REVIEW: "Chưa thực hiện đánh giá rủi ro kỹ thuật cho hồ sơ.",
      INVALID_REVIEW:
        "Dữ liệu đánh giá rủi ro chưa khớp với phiên bản báo cáo.",
    },
    notApplicableLabel: "Không áp dụng",
    aiRiskCountLabel: "Tài liệu & mã nguồn trong hồ sơ",
  },
  [RESPONSE_LANGUAGES.en]: {
    coverKicker: "LEGAL COMPLIANCE ASSESSMENT / VIET NAM",
    coverTitle: "LEGAL COMPLIANCE ASSESSMENT REPORT",
    coverTitleAi: "ARTIFICIAL INTELLIGENCE LEGAL COMPLIANCE REPORT",
    coverSubtitle: "Within the scope of software system development",
    coverSubjectLabel: "ASSESSED SYSTEM",
    coverOrgLabel: "ASSESSED ORGANIZATION",
    defaultSystemSingle: "Assessed Software System",
    defaultSystemMulti: "Multi-Repository Software System",
    defaultOrganization: "System Owner Organization",
    coverMetaLabels: {
      reference: "Dossier Reference",
      version: "Version",
      issuedAt: "Issue Date",
      publicationStatus: "Status",
      jurisdiction: "Jurisdiction",
    },
    jurisdictionValue: "Viet Nam",
    previewPublication: "Preview Copy",
    publishedPublication: "Published",
    previewNotice:
      "PREVIEW DATA — Do not use to certify statutory legal compliance.",
    coverDisclaimer:
      "This report is limited to the inspected evidence scope. It does not constitute statutory conformity certification, a regulatory ruling, or legal counsel signed by a licensed attorney.",
    docControlHeading: "Document Release Information",
    docMetaLabels: {
      preparedBy: "Prepared By",
      recipient: "Recipient",
      assessmentCutoff: "Assessment Cutoff",
      legalCutoff: "Legal source version",
      ruleSetVersion: "Rule set version",
    },
    preparedByValue: "LCSP – Legal Compliance Support Platform",
    defaultRecipientValue: "Legal & Engineering Teams",
    revisionHeading: "Revision History",
    revisionHeaders: ["Version", "Date", "Summary of Changes"],
    revisionInitialNote:
      "Initial immutable release frozen from verified assessment evidence.",
    tocHeading: "Table of Contents",
    tocEntries: [
      {
        id: "summary",
        label: "I. Executive Summary & Conclusion",
        secNum: "I",
      },
      { id: "scope", label: "II. Subject, Scope & Methodology", secNum: "II" },
      { id: "legal", label: "III. Legal Basis & Applicability", secNum: "III" },
      {
        id: "ai-risk",
        label: "IV. Statutory AI Risk Classification",
        secNum: "IV",
      },
      {
        id: "rubric",
        label: "V. Finding Risk Assessment Methodology",
        secNum: "V",
      },
      {
        id: "obligations",
        label: "VI. Obligations Catalog & Legal Findings",
        secNum: "VI",
      },
      {
        id: "actions",
        label: "VII. Recommendations & Remediation Plan",
        secNum: "VII",
      },
      {
        id: "conclusion",
        label: "VIII. Overall Conclusion & Assessment Limitations",
        secNum: "VIII",
      },
      {
        id: "appendix",
        label: "Appendix. Evidence Directory & Traceability Matrix",
        secNum: "Appendix",
      },
    ],
    tocRefNote:
      "Codes NV, PL, BC, KN are presentation cross-reference identifiers, not internal technical IDs.",
    sections: {
      summary: "I. Executive Summary & Conclusion",
      scope: "II. Subject, Scope & Methodology",
      legal: "III. Legal Basis & Applicability",
      aiRisk: "IV. Statutory AI Risk Classification",
      rubric: "V. Finding Risk Assessment Methodology",
      obligations: "VI. Obligations Catalog & Legal Findings",
      actions: "VII. Recommendations & Remediation Plan",
      conclusion: "VIII. Overall Conclusion & Assessment Limitations",
      appendix: "Appendix. Evidence Directory & Traceability Matrix",
    },
    summary11Heading: "1.1. Evaluation Verdict",
    conclusionNonCompliant:
      "Compliance gaps requiring remediation were identified within inspected scope.",
    conclusionInsufficientEvidence:
      "No non-compliant applicable obligations were recorded within inspected scope, but some obligations could not be determined from the available evidence.",
    conclusionCompliant:
      "No non-compliant applicable obligations were recorded within inspected scope.",
    summary12Heading: "1.2. Outcome by Obligation",
    summary12Headers: ["Outcome", "Obligations"],
    summary12Rows: {
      compliant: "Compliant",
      nonCompliant: "Non-compliant",
      insufficientEvidence: "Insufficient evidence",
      notApplicable: "Not applicable",
      pending: "Pending final decision",
      total: "Total evaluated obligations",
    },
    summary13Heading: "1.3. Evaluated Finding Risk Distribution",
    summary13Headers: ["Severity / Status", "Findings"],
    findingComplianceRiskPrefix: "Finding compliance risk",
    noNonCompliance: "No non-compliance found",
    summary14Heading: "1.4. Priority Issues",
    summary14Empty: "No priority non-compliant gaps recorded.",
    summary14Footnote:
      "Descriptive summary within recorded inspection scope; not a legal compliance score.",
    scope21Heading: "2.1. Assessed System & Intended Purpose",
    defaultScopeDescriptionSingle:
      "Automated and human-reviewed legal compliance evaluation over pinned software repository artifacts.",
    defaultScopeDescriptionMulti: (count: number) =>
      `Consolidated compliance evaluation spanning ${count} pinned repositories under immutable inspection boundaries.`,
    scopeWarningPrefix: "SOURCE SCOPE WARNING:",
    scopeWarningLead:
      "This assessment was performed under a limited inspection scope",
    scopeWarningReasonsPrefix: "Limitation reasons:",
    scope22Heading: "2.2. Inspected Repositories & Source Scope",
    scope22Headers: [
      "Repository / Artifact",
      "Baseline",
      "Scope & Limitations",
    ],
    scope23Heading: "2.3. Assessment Methodology",
    scope23Body:
      "Identify statutory obligations, applicability triggers, confirmed facts, and technical evidence; reconcile against accepted criteria decisions.",
    scope24Heading: "2.4. Exclusions",
    entireRepository: "Entire repository",
    entireRepositoryLower: "entire repository",
    entireRepositoryNull: "Entire repository",
    emptyListText: "No recorded information.",
    legal31Heading: "3.1. Legal Source Catalog",
    legal31Headers: ["Ref", "Legal Instrument / Effective Status", "Relevance"],
    legal31Empty: "No legal sources recorded.",
    legalDefaultAuthority: "Statutory Legal Instrument",
    legalEffectiveStatus: "Active in pinned legal source version",
    legalRelevancePrefix: "Mapped obligations:",
    legal32Heading: "3.2. Applicability Principles",
    legal32Body:
      "Each obligation is evaluated directly against verified statutory clauses, triggering conditions, exceptions, and repository evidence.",
    aiRiskLead:
      "This statutory classification is independent of per-finding engineering risk severity.",
    aiRiskScaleHeaders: ["Statutory Classification Tier", "Interpretation"],
    aiRiskScaleRows: [
      {
        level: COMPLIANCE_RISK_LEVELS.HIGH,
        label: "High Risk",
        description:
          "Classified under verified statutory high-risk AI list or mandatory statutory triggers.",
      },
      {
        level: COMPLIANCE_RISK_LEVELS.MEDIUM,
        label: "Medium Risk",
        description:
          "Classified under statutory medium-risk interaction or transparency criteria.",
      },
      {
        level: COMPLIANCE_RISK_LEVELS.LOW,
        label: "Low Risk",
        description:
          "Concluded only when verified predicates refute high-risk and medium-risk classifications.",
      },
    ],
    aiRiskMetaLabels: {
      classification: "Classification",
      purpose: "Intended Purpose",
      legalRole: "Verified Legal Baseline",
    },
    aiRiskDefaultPurpose:
      "Automated system analysis within the inspected software repositories.",
    aiRiskDefaultRole:
      "Derived from verified official effective statutory baselines.",
    aiRiskChecksHeading: "Statutory Predicate Evaluation",
    aiRiskCheckHeaders: [
      "Predicate / Condition",
      "Evaluation Result",
      "Evidence",
    ],
    aiRiskReasoningHeading: "Classification Reasoning & Legal Implications",
    aiRiskLimitationsHeading: "Classification Limitations",
    aiRiskUnassessedNote:
      "No statutory AI risk classification profile was supplied; never infer Low risk.",
    aiRiskPredicates: {
      isAiSystem:
        "Qualifies as an Artificial Intelligence system under Law 134/2025/QH15",
      mediumRiskCondition: "Medium-risk statutory criteria satisfied",
      mediumRiskExclusion: "Medium-risk statutory exclusion applicable",
      catalogueMembership:
        "High-Risk AI Catalogue Evaluation (Decision 33/2026/QD-TTg)",
    },
    statutorySourceRoles: {
      LAW: "Primary Statute",
      DECREE: "Implementing Decree",
      DECISION: "High-Risk Catalogue Decision",
    },
    verifiedEffective: "Verified effective",
    unverifiedEffective: "Not fully verified",
    rubricIntroPrefix: "LCSP Engineering Risk Rubric",
    rubricMethodBody:
      "Combines impact and exposure anchored to accepted technical evidence. Missing evidence retains Unknown status without defaulting to Low.",
    rubricLevelHeaders: ["Risk Level", "Definition", "Response Posture"],
    rubricLevelRows: [
      {
        code: COMPLIANCE_RISK_LEVELS.CRITICAL,
        label: "Critical",
        definition:
          "Severe impact paired with high public or operational exposure",
        response: "Immediate remediation",
      },
      {
        code: COMPLIANCE_RISK_LEVELS.HIGH,
        label: "High",
        definition:
          "Significant impact or broad exposure requiring prioritized controls",
        response: "Prioritize remediation",
      },
      {
        code: COMPLIANCE_RISK_LEVELS.MEDIUM,
        label: "Medium",
        definition:
          "Moderate impact manageable through scheduled engineering controls",
        response: "Planned remediation",
      },
      {
        code: COMPLIANCE_RISK_LEVELS.LOW,
        label: "Low",
        definition: "Limited impact and bounded exposure",
        response: "Routine improvement",
      },
    ],
    rubricMatrixHeading: "Impact & Exposure Matrix",
    rubricMatrixCorner: "Exposure / Impact",
    rubricNote:
      "Engineering risk tiers reflect deterministic rubric scoring over accepted evidence and do not replace formal statutory rulings.",
    obligations61Heading: "6.1. Summary Table",
    obligations61Headers: [
      "Ref",
      "Obligation / Basis",
      "Applicability",
      "Outcome",
      "Risk",
    ],
    obligations61Empty: "No accepted decisions recorded.",
    obligations62UnresolvedHeading:
      "6.2. Obligations Pending Final Determination",
    obligations62UnresolvedHeaders: [
      "Ref",
      "Obligation",
      "Blocking Reason",
      "Required Evidence",
    ],
    obligations62DetailsHeading: "6.2. Detailed Findings",
    obligations63DetailsHeading: "6.3. Detailed Findings",
    findingKickerSuffix: "LEGAL FINDING",
    findingMetaLabels: {
      applicability: "Applicability",
      outcome: "Outcome",
      findingRisk: "Finding Risk",
    },
    findingSubheadings: {
      s1: "1. Legal Issue & Obligation",
      s2: "2. Applicable Legal Basis",
      s3: "3. Applicability Determination",
      s4: "4. Confirmed Facts & Technical Evidence",
      s5: "5. Criterion Comparison & Rationale",
      s6: "6. Obligation Conclusion",
      s7: "7. Finding Risk Evaluation",
      s8: "8. Recommendations & Limitations",
    },
    criterionPrefix: "Evaluated criteria:",
    relatedContextsPrefix: "Related context",
    fullReferenceLabel: "Full legal context:",
    noLegalBasisText: "No statutory citations recorded.",
    conditionHeaders: ["Condition", "Outcome", "Evidence"],
    conditionMetLabel: "Triggered / Applicable",
    noFactsOrEvidenceText: "No linked technical evidence recorded.",
    criteriaTableHeaders: ["Criterion", "Outcome", "Rationale"],
    criterionGap: {
      missingInformation: "Missing information:",
      attempts: "Attempted:",
      kinds: {
        NOT_OBSERVABLE: "Cannot be observed from the source code",
        NOT_FOUND: "Not found within the inspected scope",
      },
    },
    riskMetaLabels: {
      statusOrLevel: "Level / Status",
      exposure: "Exposure / Likelihood",
      impact: "Impact Severity",
      legalBasis: "Risk Legal Basis",
    },
    uncertaintyPrefix: "Uncertainty factor:",
    relatedActionsPrefix: "Related recommendations:",
    noneLabel: "None",
    noScopeLimitNote:
      "Findings apply strictly within inspected repository boundaries.",
    limitedScopeFindingNote:
      "Constrained by the limited inspection scope declared in Section II.",
    actionHeaders: [
      "Ref",
      "Recommendation / Obligation",
      "Priority",
      "Owner / Timeline",
      "Acceptance Criteria",
    ],
    actionDefaultOwner: "Engineering team",
    actionDefaultDue: "Undetermined",
    actionDefaultAcceptance:
      "Verified automated test or artifact demonstrating remediation.",
    actionEmpty: "No remediation actions recorded.",
    conclusion81Heading: "8.1. Final Conclusion",
    conclusion81Compliant:
      "All applicable obligations within the inspected repository scope were determined compliant; no claims extend beyond scope.",
    conclusion81InsufficientEvidence:
      "No applicable obligation within the inspected repository scope was recorded as non-compliant; however, some obligations could not be determined from the available evidence, so full compliance cannot be confirmed. Those obligations need additional evidence or information prior to general release.",
    conclusion81NonCompliant:
      "Applicable compliance gaps identified within inspected scope require remediation per Section VII prior to general release.",
    conclusion82Heading: "8.2. Scope Limitations",
    conclusion83Heading: "8.3. Reassessment Conditions",
    conclusion83Triggers:
      "Material changes to source code, intended AI purpose, effective regulations, or operational evidence.",
    appendixAHeading: "A. Evidence Directory",
    appendixAHeaders: ["Ref", "Repository / Location", "Type / Description"],
    appendixAEmpty: "No technical evidence recorded.",
    appendixBHeading: "B. Traceability Matrix",
    appendixBHeaders: ["Obligation", "Legal Basis", "Evidence", "Actions"],
    appendixBEmpty: "No traceability entries recorded.",
    appendixCHeading: "C. Additional Notes",
    appendixCNotes: [
      "Short reference codes (NV, PL, BC, KN) are generated deterministically at report presentation time; immutable cryptographic provenance remains stored in the platform.",
    ],
    endOfReportLabel: "— END OF REPORT —",
    entireSystemLabel: "Primary repository",
    priorityLabels: {
      [ASSESSMENT_REPORT_ACTION_PRIORITIES.HIGH]: "High priority",
      [ASSESSMENT_REPORT_ACTION_PRIORITIES.MEDIUM]: "Planned",
      [ASSESSMENT_REPORT_ACTION_PRIORITIES.LOW]: "Low priority",
    },
    riskLevelLabels: {
      [COMPLIANCE_RISK_LEVELS.LOW]: "Low",
      [COMPLIANCE_RISK_LEVELS.MEDIUM]: "Medium",
      [COMPLIANCE_RISK_LEVELS.HIGH]: "High",
      [COMPLIANCE_RISK_LEVELS.CRITICAL]: "Critical",
    },
    dimensionLevelLabels: {
      [RISK_DIMENSION_LEVELS.LOW]: "Low",
      [RISK_DIMENSION_LEVELS.MEDIUM]: "Medium",
      [RISK_DIMENSION_LEVELS.HIGH]: "High",
    },
    riskStatusLabels: {
      [RISK_ASSESSMENT_STATUSES.ASSESSED]: "Assessed",
      [RISK_ASSESSMENT_STATUSES.UNKNOWN]: "Insufficient evidence",
      [RISK_ASSESSMENT_STATUSES.NOT_ASSESSED]: "Not assessed",
    },
    predicateFindingLabels: {
      [VN_RISK_PREDICATE_FINDINGS.ESTABLISHED]: "Established",
      [VN_RISK_PREDICATE_FINDINGS.REFUTED]: "Refuted",
      [VN_RISK_PREDICATE_FINDINGS.UNKNOWN]: "Unknown",
    },
    statutoryStatusLabels: {
      [VN_AI_RISK_CLASSIFICATION_STATUSES.CLASSIFIED]: "Classified",
      [VN_AI_RISK_CLASSIFICATION_STATUSES.UNKNOWN]: "Insufficient evidence",
      [VN_AI_RISK_CLASSIFICATION_STATUSES.NOT_APPLICABLE]: "Not applicable",
    },
    statutoryLevelLabels: {
      LOW: "Low Risk",
      MEDIUM: "Medium Risk",
      HIGH: "High Risk",
    },
    riskLimitationLabels: {
      MISSING_FINDING_REVIEW:
        "Insufficient evidence-backed risk basis recorded for this finding.",
      INVALID_FINDING_BASIS:
        "Finding risk evidence could not be fully verified against baseline.",
      LIMITED_SOURCE_SCOPE:
        "Aggregate risk withheld due to limited repository inspection scope.",
      NO_CONFIRMED_FINDINGS: "No applicable non-compliant findings recorded.",
      NO_REVIEW: "No engineering risk assessment recorded.",
      INVALID_REVIEW:
        "Risk assessment could not reconcile cleanly against immutable pins.",
    },
    notApplicableLabel: "Not applicable",
    aiRiskCountLabel: "Verified repository scope",
  },
};

const CATALOGUE_META_BY_ID = new Map(
  VN_HIGH_RISK_CATALOGUE.map((entry) => [entry.id, entry]),
);

const NAVIGATION_DOMAIN_LABELS: Record<
  string,
  Record<ResponseLanguage, string>
> = {
  "learning-content": {
    vi: "Nội dung học tập & Giáo dục",
    en: "Education & Learning Content",
  },
  "learner-assessment": {
    vi: "Đánh giá người học & Tuyển sinh",
    en: "Learner Assessment & Admissions",
  },
  "learner-monitoring": {
    vi: "Giám sát hành vi người học",
    en: "Learner Monitoring",
  },
  "bank-transaction": {
    vi: "Giao dịch ngân hàng & Tài chính",
    en: "Banking & Financial Transactions",
  },
  "credit-decision": {
    vi: "Chấm điểm & Quyết định tín dụng",
    en: "Credit Scoring & Lending Decisions",
  },
};

/**
 * Business purpose: Render inline risk text styled with `report.css` semantic colors (`<span class="risk risk-...">`).
 *
 * Business rules:
 * - Match `LCSP_Dynamic_Legal_Report_Template` visual specification: bold colored typography without pill bubbles.
 * - Unknown/unassessed labels render with muted styling to avoid false risk reassurance.
 *
 * Execution flow:
 * 1. Map normalized risk level string to CSS color class (`risk-critical`..`risk-info`).
 * 2. Return escaped HTML span.
 *
 * Failure cases:
 * - Null/missing levels return muted neutral text safely.
 *
 * Side effects:
 * - None: pure HTML string builder.
 */
export function riskSpan(
  level: string | null | undefined,
  label: string,
): string {
  const cls =
    level === COMPLIANCE_RISK_LEVELS.CRITICAL
      ? "risk-critical"
      : level === COMPLIANCE_RISK_LEVELS.HIGH
        ? "risk-high"
        : level === COMPLIANCE_RISK_LEVELS.MEDIUM
          ? "risk-medium"
          : level === COMPLIANCE_RISK_LEVELS.LOW
            ? "risk-low"
            : "muted";
  const prefix = cls === "muted" ? "" : "risk ";
  return `<span class="${prefix}${cls}">${escapeReportHtml(label)}</span>`;
}

/**
 * Business purpose: Format a High-Risk Catalogue row code into a localized domain label without dropping its official clause reference.
 *
 * Business rules:
 * - Look up navigation key & Article 13 point from the canonical `VN_HIGH_RISK_CATALOGUE` inventory.
 *
 * Execution flow:
 * 1. Find catalogue row by ID.
 * 2. Return localized title + statutory Article 13 clause indicator.
 *
 * Failure cases:
 * - Unknown row IDs safely return raw identifier text.
 *
 * Side effects:
 * - None: pure lookup.
 */
export function formatCatalogueDomain(
  rowId: string,
  locale: ResponseLanguage,
): string {
  const entry = CATALOGUE_META_BY_ID.get(rowId as never);
  if (!entry) return rowId;
  const localized = NAVIGATION_DOMAIN_LABELS[entry.navigationKey]?.[locale];
  const readable =
    localized ??
    entry.navigationKey
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ");
  return locale === RESPONSE_LANGUAGES.vi
    ? `Mục ${entry.id} — ${readable} (Điều 13 điểm ${entry.conformityArticle13Point})`
    : `Item ${entry.id} — ${readable} (Art. 13(1)(${entry.conformityArticle13Point}))`;
}

/**
 * Business purpose: Format an ISO timestamp or YYYY-MM-DD date string for bilingual report display.
 *
 * Business rules:
 * - Format using UTC components (`DD/MM/YYYY` for VI, `YYYY-MM-DD` for EN).
 *
 * Execution flow:
 * 1. Match YYYY-MM-DD or parse ISO datetime.
 * 2. Return localized display string.
 *
 * Failure cases:
 * - Unparseable/empty inputs safely fall back without throwing.
 *
 * Side effects:
 * - None: pure formatting.
 */
export function formatReportDate(
  iso: string | null | undefined,
  locale: ResponseLanguage,
  fallback = "—",
): string {
  if (!iso) return fallback;
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (dateOnlyMatch) {
    const [, year, month, day] = dateOnlyMatch;
    return locale === RESPONSE_LANGUAGES.vi
      ? `${day}/${month}/${year}`
      : `${year}-${month}-${day}`;
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const day = String(parsed.getUTCDate()).padStart(2, "0");
  const month = String(parsed.getUTCMonth() + 1).padStart(2, "0");
  const year = String(parsed.getUTCFullYear());
  return locale === RESPONSE_LANGUAGES.vi
    ? `${day}/${month}/${year}`
    : `${year}-${month}-${day}`;
}
