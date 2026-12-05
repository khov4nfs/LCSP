import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "@lcsp/contracts/assessment";
import type {
  AssessmentReportV3Presentation,
  AssessmentReportV4Presentation,
} from "@lcsp/contracts/assessment-report";
import {
  ASSESSMENT_REPORT_ACTION_PRIORITIES,
  ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES,
  RISK_ASSESSMENT_STATUSES,
} from "@lcsp/contracts/assessment-report";
import { ASSESSMENT_EVIDENCE_TYPES } from "@lcsp/contracts/assessment-domain";
import {
  RESPONSE_LANGUAGES,
  resolveResponseLanguage,
  type ResponseLanguage,
} from "@lcsp/contracts/shared/locale";
import {
  localizedApplicability,
  localizedCompliance,
  localizedEvidenceType,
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

/** The V3 layout also renders the multi-repository (V4) model, which adds the pinned set to the same sections. */
export type ReportModel =
  AssessmentReportV3Presentation | AssessmentReportV4Presentation;

type RenderOptions = {
  preview?: boolean;
  translations?: ReportTranslationCatalog;
  repositorySource?: RepositoryReportSource | null;
  locale?: ResponseLanguage;
};

// Why: V3 and V4 PDF layout chrome previously used hardcoded Vietnamese strings, causing English PDF exports to display mixed Vietnamese headers and badges.
// How: Centralize all V3/V4 document copy into a ResponseLanguage-keyed dictionary while keeping Vietnamese strings unchanged as the default fallback.
// Invariant: Canonical findings, scope declarations, and HTML escaping semantics remain identical across languages.
const V3_COPY = {
  [RESPONSE_LANGUAGES.vi]: {
    eyebrowSingle: "LCSP · Báo cáo đánh giá nghĩa vụ pháp lý V3",
    eyebrowMulti: "LCSP · Báo cáo đánh giá nghĩa vụ pháp lý V3",
    title: "Báo cáo đánh giá nghĩa vụ pháp lý",
    leadSingle:
      "Kết quả đánh giá V3 tuân thủ chuẩn xác định danh và ràng buộc phạm vi khảo sát bất biến.",
    leadMulti:
      "Kết quả đánh giá V3 tuân thủ chuẩn xác định danh và ràng buộc phạm vi khảo sát bất biến.",
    highPriority: "Ưu tiên cao",
    mediumPriority: "Ưu tiên trung bình",
    lowPriority: "Ưu tiên thấp",
    scopeWarningPrefix: "CẢNH BÁO PHẠM VI MÃ NGUỒN:",
    scopeWarningLead:
      "Báo cáo này được thực hiện trong phạm vi khảo sát giới hạn",
    scopeWarningReasonsPrefix: "Lý do giới hạn:",
    emptyFacts: "Không có dữ kiện bổ sung.",
    emptyEvidence: "Không có bằng chứng kiểm chứng.",
    relatedContextsPrefix: "Bối cảnh liên quan:",
    legalRefsPrefix: "Căn cứ pháp lý:",
    rationalePrefix: "Giải thích kết quả:",
    recommendationsPrefix: "Kiến nghị khắc phục:",
    repositoriesHeading: "Kho mã nguồn được đánh giá",
    repositoriesLead: (count: number) =>
      `Hồ sơ này đánh giá đồng thời ${count} kho mã nguồn như một hệ thống thống nhất; mỗi bằng chứng ghi rõ kho mã mà nó thuộc về.`,
    repositoriesHeaders: [
      "Mã kho",
      "Kho mã",
      "Commit",
      "Thư mục con",
      "Phạm vi (Mode · Visibility)",
    ],
    entireRepository: "Toàn bộ kho mã",
    entireRepositoryLower: "toàn bộ kho mã",
    entireRepositoryNull: "Toàn bộ kho mã (null)",
    repositoryTracePrefix: "Kho mã",
    repositoryScopeTracePrefix: "Phạm vi kho",
    previewPublication: "Bản xem trước; chưa phát hành",
    publishedPublication: "Đã phát hành",
    previewBanner: "BẢN XEM TRƯỚC — DỮ LIỆU MINH HỌA",
    metaScopeLabel: "Phạm vi khảo sát",
    metaRepositoriesValue: (count: number) =>
      `${count} kho mã nguồn (xem bảng bên dưới)`,
    metaSubdirectoryPrefix: "Thư mục con:",
    metaTotalRulesLabel: "Tổng quy tắc",
    metaTotalRulesValue: (count: number) => `${count} nghĩa vụ đã ghi nhận`,
    metaSourceLabel: "Nguồn đánh giá",
    metaRuleSetPrefix: "Bộ quy tắc:",
    metaLegalSourcePrefix: "Nguồn:",
    metaStatusLabel: "Trạng thái báo cáo",
    statusNonCompliant: "Đã ghi nhận nghĩa vụ áp dụng chưa đáp ứng.",
    statusCompliant:
      "Chưa ghi nhận nghĩa vụ áp dụng chưa đáp ứng trong phạm vi khảo sát.",
    statusDisclaimer:
      "Trạng thái “Không áp dụng” chỉ phạm vi, không đồng nghĩa với “Đáp ứng”.",
    kpiTotal: "Tổng quy tắc",
    kpiCompliant: "Áp dụng · Đáp ứng",
    kpiNonCompliant: "Áp dụng · Chưa đáp ứng",
    kpiNotApplicable: "Không áp dụng",
    section01Heading: "01 — KẾT QUẢ ĐÁNH GIÁ",
    section01NonCompliantLead:
      "Danh sách các nghĩa vụ chưa đáp ứng được xếp theo độ ưu tiên giải quyết.",
    section01CompliantLead:
      "Chưa ghi nhận nghĩa vụ không đáp ứng trong phạm vi khảo sát.",
    section01Headers: ["Nghĩa vụ", "Kết quả đã ghi nhận", "Kiến nghị"],
    section01Empty: "Không có phát hiện chưa đáp ứng.",
    section02Heading: "02 — DỮ KIỆN LIÊN QUAN ĐIỀU KIỆN ÁP DỤNG",
    section02Headers: [
      "Nghĩa vụ",
      "Khả năng áp dụng",
      "Dữ kiện được ghi nhận",
      "Bằng chứng kiểm chứng",
    ],
    section03Heading: "03 — DANH MỤC NGHĨA VỤ ĐƯỢC ĐÁNH GIÁ",
    section03Headers: [
      "Nghĩa vụ và bối cảnh",
      "Khả năng áp dụng",
      "Kết quả",
      "Giải thích",
    ],
    section04Heading: "04 — CHI TIẾT TỪNG NGHĨA VỤ",
    section05Heading: "05 — KẾ HOẠCH HÀNH ĐỘNG",
    section05Headers: ["Mức độ", "Nghĩa vụ liên quan", "Hành động khắc phục"],
    section05Empty: "Chưa ghi nhận hành động khắc phục nào.",
    section06Heading: "06 — PHẠM VI, GIỚI HẠN VÀ NGUỒN TRUY VẾT",
    section06Lead:
      "Hồ sơ đánh giá được ghim với phiên bản nguồn và kho mã cụ thể.",
    emptyListText: "Chưa có thông tin được ghi nhận.",
    appendixPinsHeading: "Ghim dữ liệu và nguồn gốc",
    appendixPinsHeaders: ["Trường", "Giá trị"],
    pinFields: {
      assessmentId: "Mã đánh giá",
      artifactId: "Mã artifact",
      schemaVersion: "Phiên bản báo cáo",
      caseRevision: "Lần hiệu chỉnh",
      legalSourceVersion: "Phiên bản nguồn pháp lý",
      ruleSetVersion: "Phiên bản bộ quy tắc",
      repositorySetDigest: "Mã băm tập kho mã",
      repositorySnapshotId: "Bản chụp kho mã nguồn",
      repositoryCommit: "Commit kho mã",
      sourcePathPrefix: "Tiền tố thư mục con (sourcePathPrefix)",
      scopeMode: "Chế độ phạm vi (Mode)",
      scopeVisibility: "Độ khả kiến (Visibility)",
    },
    appendixSourcesHeading: "Nguồn pháp lý và vị trí căn cứ",
    appendixSourcesHeaders: [
      "Nghĩa vụ",
      "Văn bản nguồn",
      "Vị trí quy định",
      "Mã băm nội dung",
    ],
  },
  [RESPONSE_LANGUAGES.en]: {
    eyebrowSingle: "LCSP · Legal obligation evaluation report V3",
    eyebrowMulti:
      "LCSP · Multi-repository legal obligation evaluation report V4",
    title: "Legal obligation evaluation report",
    leadSingle:
      "Assessment results follow pinned provenance and immutable inspection scope boundaries.",
    leadMulti:
      "Multi-repository assessment results preserve pinned provenance and immutable inspection scope boundaries.",
    highPriority: "High priority",
    mediumPriority: "Medium priority",
    lowPriority: "Low priority",
    scopeWarningPrefix: "SOURCE SCOPE WARNING:",
    scopeWarningLead:
      "This report was produced under a limited inspection scope",
    scopeWarningReasonsPrefix: "Limitation reasons:",
    emptyFacts: "No additional facts recorded.",
    emptyEvidence: "No verified evidence recorded.",
    relatedContextsPrefix: "Related contexts:",
    legalRefsPrefix: "Legal basis:",
    rationalePrefix: "Decision rationale:",
    recommendationsPrefix: "Remediation guidance:",
    repositoriesHeading: "Evaluated repositories",
    repositoriesLead: (count: number) =>
      `This dossier evaluates ${count} repositories together as one unified system; every evidence entry identifies the repository it belongs to.`,
    repositoriesHeaders: [
      "Repository key",
      "Repository",
      "Commit",
      "Subdirectory",
      "Scope (Mode · Visibility)",
    ],
    entireRepository: "Entire repository",
    entireRepositoryLower: "entire repository",
    entireRepositoryNull: "Entire repository (null)",
    repositoryTracePrefix: "Repository",
    repositoryScopeTracePrefix: "Repository scope",
    previewPublication: "Preview; unpublished",
    publishedPublication: "Published",
    previewBanner: "PREVIEW — SAMPLE DATA",
    metaScopeLabel: "Inspection scope",
    metaRepositoriesValue: (count: number) =>
      `${count} repositories (see table below)`,
    metaSubdirectoryPrefix: "Subdirectory:",
    metaTotalRulesLabel: "Total rules",
    metaTotalRulesValue: (count: number) => `${count} recorded obligations`,
    metaSourceLabel: "Assessment baseline",
    metaRuleSetPrefix: "Rule set:",
    metaLegalSourcePrefix: "Legal source:",
    metaStatusLabel: "Report status",
    statusNonCompliant: "Applicable non-compliant obligations were recorded.",
    statusCompliant:
      "No applicable non-compliant obligations were recorded within the inspection scope.",
    statusDisclaimer:
      "“Not applicable” indicates scope only and does not imply “Compliant”.",
    kpiTotal: "Total rules",
    kpiCompliant: "Applicable · Compliant",
    kpiNonCompliant: "Applicable · Non-compliant",
    kpiNotApplicable: "Not applicable",
    section01Heading: "01 — EVALUATION RESULTS",
    section01NonCompliantLead:
      "Non-compliant obligations are listed in resolution priority order.",
    section01CompliantLead:
      "No non-compliant obligations were recorded within the inspection scope.",
    section01Headers: ["Obligation", "Recorded outcome", "Recommendations"],
    section01Empty: "No non-compliant findings recorded.",
    section02Heading: "02 — APPLICABILITY FACTS",
    section02Headers: [
      "Obligation",
      "Applicability",
      "Recorded facts",
      "Verified evidence",
    ],
    section03Heading: "03 — EVALUATED OBLIGATIONS",
    section03Headers: [
      "Obligation and context",
      "Applicability",
      "Outcome",
      "Rationale",
    ],
    section04Heading: "04 — OBLIGATION DETAILS",
    section05Heading: "05 — ACTION PLAN",
    section05Headers: ["Priority", "Related obligation", "Remediation action"],
    section05Empty: "No remediation actions recorded.",
    section06Heading: "06 — SCOPE, LIMITATIONS & TRACEABILITY",
    section06Lead:
      "This assessment dossier is pinned to the specified legal source versions and repositories.",
    emptyListText: "No recorded information.",
    appendixPinsHeading: "Data pins and provenance",
    appendixPinsHeaders: ["Field", "Value"],
    pinFields: {
      assessmentId: "Assessment ID",
      artifactId: "Artifact ID",
      schemaVersion: "Report schema version",
      caseRevision: "Case revision",
      legalSourceVersion: "Legal source version",
      ruleSetVersion: "Rule set version",
      repositorySetDigest: "Repository set digest",
      repositorySnapshotId: "Repository snapshot ID",
      repositoryCommit: "Repository commit",
      sourcePathPrefix: "Subdirectory prefix (sourcePathPrefix)",
      scopeMode: "Scope mode",
      scopeVisibility: "Scope visibility",
    },
    appendixSourcesHeading: "Legal sources and citation locators",
    appendixSourcesHeaders: [
      "Obligation",
      "Source document",
      "Citation locator",
      "Content hash",
    ],
  },
} as const;

// Why: Both PDF versions must escape customer narrative identically.
// How: Use the shared renderer helpers without changing V3-specific table and badge formatting.
// Invariant: Generated V3 HTML remains byte-for-byte equivalent for the same presentation.
const table = (headers: string[], rows: string[][], className = "") =>
  `<table class="${className}"><thead><tr>${headers.map((item) => `<th>${inline(item)}</th>`).join("")}</tr></thead><tbody>${rows
    .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;
const badge = (
  label: string,
  variant: "positive" | "negative" | "neutral" | "warning",
) => `<span class="badge ${variant}">${inline(label)}</span>`;

const priorityBadge = (priority: string, locale: ResponseLanguage) => {
  const copy = V3_COPY[locale];
  if (priority === ASSESSMENT_REPORT_ACTION_PRIORITIES.HIGH)
    return badge(copy.highPriority, "negative");
  if (priority === ASSESSMENT_REPORT_ACTION_PRIORITIES.MEDIUM)
    return badge(copy.mediumPriority, "warning");
  return badge(copy.lowPriority, "neutral");
};

// The V3 and V4 models expose different array types for these sections; reading each through one array of the
// union element keeps iteration callbacks typed instead of collapsing to `any`.
type ReportObligationDetail = ReportModel["obligationDetails"][number];
type ReportApplicabilityFact = ReportModel["applicabilityFacts"][number];
type ReportFactEvidence = ReportApplicabilityFact["evidence"][number];

function buildV3ReferenceIndex(model: ReportModel) {
  const obligationDetails: ReportObligationDetail[] = model.obligationDetails;
  const applicabilityFacts: ReportApplicabilityFact[] =
    model.applicabilityFacts;
  const ruleIds = [
    ...new Set(obligationDetails.map((item) => item.assessmentRuleId)),
  ];
  const factIds = [
    ...new Set(
      applicabilityFacts.flatMap((group) => group.facts.map((f) => f.factId)),
    ),
  ];
  const evidenceIds = [
    ...new Set(
      applicabilityFacts.flatMap((group) => {
        const evidence: ReportFactEvidence[] = group.evidence;
        return evidence.map((e) => e.evidenceId);
      }),
    ),
  ];
  const ruleLabels = new Map(
    ruleIds.map((id, index) => [
      id,
      `QT-${String(index + 1).padStart(2, "0")}`,
    ]),
  );
  const factLabels = new Map(
    factIds.map((id, index) => [
      id,
      `DK-${String(index + 1).padStart(2, "0")}`,
    ]),
  );
  const evidenceLabels = new Map(
    evidenceIds.map((id, index) => [
      id,
      `BC-${String(index + 1).padStart(2, "0")}`,
    ]),
  );
  return {
    ruleReference: (id: string) => ruleLabels.get(id) ?? "",
    factReference: (id: string) => factLabels.get(id) ?? "",
    evidenceReference: (id: string) => evidenceLabels.get(id) ?? "",
  };
}

/**
 * Business purpose: Produce valid, safe, and self-contained HTML for rendering Assessment Final Report V3 as PDF.
 *
 * Business rules:
 * - Render only accepted findings, canonical verdicts, authoritative source scope, and bounded action plans without recalculating compliance.
 * - Add repository citations only from validated pinned snapshot context; malformed or incomplete provenance remains an escaped locator.
 * - Treat all persisted narrative, facts, locators, and limitation text as untrusted data and strictly escape them for HTML output.
 * - Forbid script execution, active markup, or remote resource loading through strict CSP and isolated styling.
 *
 * Execution flow:
 * 1. Build canonical reference indexes for legal sources, criteria, facts, evidence, and technical texts.
 * 2. Format executive summary, source scope banners, obligations catalog, and rule details with localized terms.
 * 3. Render bounded action plan derived from verified recommendations.
 * 4. Render technical traceability appendix with snapshot pins, scope limitations, and reference mappings.
 * 5. Return complete HTML document with embedded styles and security headers.
 *
 * Failure cases:
 * - Non-serializable objects throw during serialization; invalid models are rejected before rendering.
 *
 * Side effects:
 * - Pure function: creates an in-memory HTML document string.
 */
export function assessmentReportV3Html(
  model: ReportModel,
  options: RenderOptions = {},
): string {
  const locale = resolveResponseLanguage(options.locale);
  const copy = V3_COPY[locale];
  const refs = buildV3ReferenceIndex(model);
  const obligationDetails: ReportObligationDetail[] = model.obligationDetails;
  const applicabilityFacts: ReportApplicabilityFact[] =
    model.applicabilityFacts;

  const repositories =
    "repositories" in model.header ? model.header.repositories : null;
  const scope = model.header.sourceScope;
  // Each repository declares its own scope; a limited one limits the whole report and is named in the warning.
  const declaredScopes = repositories
    ? repositories.map((repository) => ({
        label: repository.repositoryKey,
        declared: repository.sourceScope,
      }))
    : [{ label: null as string | null, declared: scope }];
  const limitedScopes = declaredScopes.filter(
    ({ declared }) =>
      declared.visibility !==
        ASSESSMENT_REPORT_SOURCE_VISIBILITY_STATES.KNOWN_FULL ||
      declared.limitationReasons.length > 0,
  );
  const limitationReasons = [
    ...new Set(
      limitedScopes.flatMap(({ declared }) => declared.limitationReasons),
    ),
  ];

  const scopeBanner = limitedScopes.length
    ? `<div class="scope-warning-banner"><strong>${inline(copy.scopeWarningPrefix)}</strong> ${inline(copy.scopeWarningLead)} (${limitedScopes
        .map(
          ({ label, declared }) =>
            `${label ? `<code>${inline(label)}</code>: ` : ""}${inline(declared.mode)} · ${inline(declared.visibility)}`,
        )
        .join("; ")}). ${
        limitationReasons.length
          ? `<br><span class="muted">${inline(copy.scopeWarningReasonsPrefix)} ${inline(
              limitationReasons.join("; "),
            )}</span>`
          : ""
      }</div>`
    : "";

  const issueRows = model.summary.priorityIssues.map((item) => [
    inline(item.obligation),
    inline(item.issue),
    inline(item.action),
  ]);

  const factsRows = applicabilityFacts.map((factGroup) => {
    const detail = obligationDetails.find(
      (d) => d.assessmentRuleId === factGroup.assessmentRuleId,
    );
    const ruleRef = refs.ruleReference(factGroup.assessmentRuleId);
    const ruleHeader = ruleRef ? `<strong>[${inline(ruleRef)}]</strong> ` : "";
    const obligationTitle =
      detail?.legalRequirements.map((r) => r.title).join("; ") ??
      factGroup.assessmentRuleId;
    const applicabilityText = detail
      ? localizedApplicability(detail.applicability, locale)
      : "";
    const factsList = factGroup.facts.length
      ? factGroup.facts
          .map((f) => {
            const factRef = refs.factReference(f.factId);
            const refLabel = factRef ? `[${inline(factRef)}] ` : "";
            return `<div>${refLabel}${inline(f.statement)}</div>`;
          })
          .join("")
      : `<span class="muted">${inline(copy.emptyFacts)}</span>`;
    const groupEvidence: ReportFactEvidence[] = factGroup.evidence;
    const evidenceList = groupEvidence.length
      ? groupEvidence
          .map((e) => {
            const evRef = refs.evidenceReference(e.evidenceId);
            const refLabel = evRef ? `[${inline(evRef)}] ` : "";
            const repositoryKey = (e as { repositoryKey?: string | null })
              .repositoryKey;
            const repositoryLabel = repositoryKey
              ? `<code>${inline(repositoryKey)}</code> `
              : "";
            const locator = e.safeLocator
              ? `<br>${e.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE ? renderReportSourceLocator(e.safeLocator, options.repositorySource) : `<code>${inline(e.safeLocator)}</code>`}`
              : "";
            return `<div>${refLabel}${repositoryLabel}${inline(localizedEvidenceType(e.type, locale))}${locator}</div>`;
          })
          .join("")
      : `<span class="muted">${inline(copy.emptyEvidence)}</span>`;
    return [
      `${ruleHeader}${inline(obligationTitle)}`,
      applicabilityText,
      factsList,
      evidenceList,
    ];
  });

  const catalogRows = model.obligationCatalog.map((catalogItem) => {
    const detail = obligationDetails.find(
      (d) => d.assessmentRuleId === catalogItem.assessmentRuleId,
    );
    const ruleRef = refs.ruleReference(catalogItem.assessmentRuleId);
    const ruleHeader = ruleRef ? `<strong>[${inline(ruleRef)}]</strong> ` : "";
    const title =
      catalogItem.legalRequirements.map((r) => r.title).join("; ") ||
      catalogItem.assessmentRuleId;
    const related = catalogItem.relatedLegalContexts.length
      ? `<br><small class="muted">${inline(copy.relatedContextsPrefix)} ${catalogItem.relatedLegalContexts
          .map(
            (ctx) =>
              `${inline(ctx.kind)}: ${inline(ctx.toLegalRequirementId)}${
                ctx.sourceRefs.length
                  ? ` (${ctx.sourceRefs
                      .map((s) =>
                        s.documentTitle && s.documentTitle !== s.documentId
                          ? `${inline(s.documentTitle)} [${inline(s.documentId)}]`
                          : inline(s.documentId),
                      )
                      .join(", ")})`
                  : ""
              }`,
          )
          .join("; ")}</small>`
      : "";
    const appBadge = badge(
      localizedApplicability(catalogItem.applicability, locale),
      catalogItem.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE
        ? "positive"
        : "neutral",
    );
    const compBadge = catalogItem.compliance
      ? badge(
          localizedCompliance(
            catalogItem.applicability,
            catalogItem.compliance,
            locale,
          ),
          catalogItem.compliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT
            ? "positive"
            : "negative",
        )
      : '<span class="muted">—</span>';
    const rationale = detail ? inline(detail.rationale) : "";
    return [
      `${ruleHeader}${inline(title)}${related}`,
      appBadge,
      compBadge,
      rationale,
    ];
  });

  const actionPlanRows = model.actionPlan.map((actionItem) => [
    priorityBadge(actionItem.priority, locale),
    inline(actionItem.obligation),
    inline(actionItem.action),
  ]);

  const detailBlocks = obligationDetails
    .map((rule) => {
      const ruleRef = refs.ruleReference(rule.assessmentRuleId);
      const ruleHeader = ruleRef ? `[${inline(ruleRef)}] ` : "";
      const title =
        rule.legalRequirements.map((r) => r.title).join("; ") ||
        rule.assessmentRuleId;
      const reqs = rule.legalRequirements
        .map(
          (r) =>
            `<div style="margin-top:2mm"><strong>${inline(r.id)}:</strong> ${inline(r.title)} — ${inline(r.proposition)}</div>`,
        )
        .join("");
      const legalRefs = rule.legalReferences.length
        ? `<div style="margin-top:1mm"><small class="muted">${inline(copy.legalRefsPrefix)} ${rule.legalReferences
            .map(
              (s) =>
                `${inline(s.documentTitle ?? s.documentId)}${s.documentTitle && s.documentTitle !== s.documentId ? ` [${inline(s.documentId)}]` : ""}${s.locator ? ` (${inline(s.locator)})` : ""}`,
            )
            .join("; ")}</small></div>`
        : "";
      const rationale = rule.rationale
        ? `<div style="margin-top:2mm"><strong>${inline(copy.rationalePrefix)}</strong> ${inline(rule.rationale)}</div>`
        : "";
      const recs = rule.recommendations.length
        ? `<div style="margin-top:2mm"><strong>${inline(copy.recommendationsPrefix)}</strong> ${rule.recommendations
            .map((rec) => inline(rec))
            .join("; ")}</div>`
        : "";
      const risk = model.riskAssessment?.findings.find(
        (finding) => finding.assessmentRuleId === rule.assessmentRuleId,
      );
      const riskDetail = risk
        ? `<div><strong>Rủi ro của phát hiện:</strong> ${inline(risk.riskLevel ?? (risk.status === "UNKNOWN" ? "Chưa xác định" : "Chưa đánh giá"))}${risk.reviewedBasis ? `<div>Tác động: ${inline(risk.reviewedBasis.impact.level)} — ${inline(risk.reviewedBasis.impact.rationale)}</div><div>Mức độ phơi nhiễm: ${inline(risk.reviewedBasis.exposure.level)} — ${inline(risk.reviewedBasis.exposure.rationale)}</div>` : ""}</div>`
        : "";
      return `<div class="obligation-detail-card" style="margin-bottom:4mm;border-bottom:1px solid #cbd9e0;padding-bottom:3mm"><h3>${ruleHeader}${inline(rule.assessmentRuleId)} · ${inline(title)}</h3>${reqs}${legalRefs}${rationale}${riskDetail}${recs}</div>`;
    })
    .join("");

  const legalSourceRows = obligationDetails.flatMap((rule) =>
    rule.legalReferences.map((source) => [
      inline(rule.assessmentRuleId),
      source.documentTitle && source.documentTitle !== source.documentId
        ? `${inline(source.documentTitle)}<br><small><code>${inline(source.documentId)}</code></small>`
        : `<code>${inline(source.documentId)}</code>`,
      inline(source.locator),
      `<code>${inline(source.contentSha256)}</code>`,
    ]),
  );

  const repositorySection = repositories
    ? `<h2>${inline(copy.repositoriesHeading)}</h2><p>${inline(copy.repositoriesLead(repositories.length))}</p>${table(
        [...copy.repositoriesHeaders],
        repositories.map((repository) => [
          inline(repository.repositoryKey),
          inline(repository.repositoryFullName),
          `<code>${inline(repository.repositoryCommit)}</code>`,
          inline(repository.sourcePathPrefix ?? copy.entireRepository),
          inline(
            `${repository.sourceScope.mode} · ${repository.sourceScope.visibility}`,
          ),
        ]),
        "compact",
      )}`
    : "";
  const repositoryTraceRows = repositories
    ? repositories.flatMap((repository) => [
        [
          `${inline(copy.repositoryTracePrefix)} ${inline(repository.repositoryKey)}`,
          `${inline(repository.repositoryFullName)} · ${inline(repository.repositorySnapshotId)} · <code>${inline(repository.repositoryCommit)}</code>`,
        ],
        [
          `${inline(copy.repositoryScopeTracePrefix)} ${inline(repository.repositoryKey)}`,
          `${inline(repository.sourceScope.mode)} · ${inline(repository.sourceScope.visibility)} · ${inline(repository.sourcePathPrefix ?? copy.entireRepositoryLower)}${
            repository.sourceScope.limitationReasons.length
              ? ` · ${inline(repository.sourceScope.limitationReasons.join("; "))}`
              : ""
          }`,
        ],
      ])
    : [];
  // The web and PDF consume the same projection; legacy models never imply low risk.
  const riskStatus =
    model.riskAssessment?.aggregateFindingRisk.status ??
    RISK_ASSESSMENT_STATUSES.NOT_ASSESSED;
  const riskText =
    riskStatus === RISK_ASSESSMENT_STATUSES.ASSESSED
      ? "Đã đánh giá"
      : riskStatus === RISK_ASSESSMENT_STATUSES.UNKNOWN
        ? "Chưa xác định"
        : "Chưa đánh giá";
  const riskAggregate = model.riskAssessment?.aggregateFindingRisk;
  const knownRisk =
    !riskAggregate?.riskLevel && riskAggregate?.highestKnownRiskLevel
      ? `<br>Rủi ro cao nhất đã xác định: ${inline(riskAggregate.highestKnownRiskLevel)}`
      : "";
  const riskExplanation = model.riskAssessment?.rubricVersion
    ? "Rủi ro do agent ước tính từ bằng chứng đã chấp nhận theo rubric kỹ thuật LCSP; không phải phân loại pháp lý hay chứng nhận độc lập."
    : "Chưa có đánh giá rủi ro có căn cứ bằng chứng. Kết quả tuân thủ không tự xác lập mức rủi ro.";
  const statutory = model.statutoryRiskClassification;
  const statutoryLabel =
    statutory?.riskLevel ??
    (statutory?.status === "NOT_APPLICABLE"
      ? "Không áp dụng"
      : statutory
        ? "Chưa xác định"
        : "Chưa đánh giá");
  const riskSection = `<div class="note"><strong>Đánh giá rủi ro</strong><br>Phân loại rủi ro hệ thống AI: ${inline(statutoryLabel)}<br>Rủi ro tuân thủ của các phát hiện: ${inline(riskAggregate?.riskLevel ?? riskText)}${knownRisk}<br>${inline(riskExplanation)}</div>`;

  const publicationText = options.preview
    ? copy.previewPublication
    : copy.publishedPublication;

  const previewBanner = options.preview
    ? `<div class="preview-banner">${inline(copy.previewBanner)}</div>`
    : "";

  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';font-src 'self' data:;img-src 'none';script-src 'none';connect-src 'none'"><style>
@page{size:A4;margin:15mm 16mm 17mm}*{box-sizing:border-box}body{font-family:"Noto Sans",Arial,sans-serif;color:#40586b;font-size:9.5pt;line-height:1.42;margin:0}h1{font-size:24pt;line-height:1.08;color:#19364c;margin:4mm 0}h2{font-size:14pt;color:#19364c;border-left:4px solid #187985;padding-left:9px;margin:8mm 0 3mm;break-after:avoid}h3{font-size:11pt;color:#19364c;margin:4mm 0 2mm;break-after:avoid}p{margin:2mm 0 3mm}small,.muted{font-size:8pt;color:#607989}.eyebrow{color:#187985;font-size:8pt;text-transform:uppercase;letter-spacing:.04em}.preview-banner{border:1px solid #cf8a24;background:#fff5df;color:#744e10;padding:8px 10px;font-weight:700;margin:0 0 5mm}.scope-warning-banner{border:1px solid #d99a9a;background:#fff0ee;color:#9a2c2c;padding:8px 10px;border-radius:4px;margin:4mm 0}.lead{font-size:10pt;color:#354f63}.meta{display:grid;grid-template-columns:1fr 1fr;gap:6px}.meta-card{border:1px solid #cbd9e0;border-radius:4px;background:#edf3f6;padding:8px;min-width:0}.meta-card strong{display:block;color:#187985;font-size:7.5pt;text-transform:uppercase;margin-bottom:2px}.status-summary{border:1px solid #9dcac5;background:#edf8f6;border-radius:4px;padding:10px;margin:4mm 0;color:#19364c}.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;margin:4mm 0}.kpi{border:1px solid #cbd9e0;background:#f5f8fa;text-align:center;padding:7px 3px;border-radius:4px}.kpi strong{display:block;font-size:17pt;color:#19364c}.kpi span{font-size:7.3pt}.note{border-left:3px solid #187985;padding:6px 9px;background:#f2f7f9}.badge{display:inline-block;border:1px solid;border-radius:12px;padding:3px 8px;font-size:8pt;font-weight:700;white-space:normal}.badge.positive{color:#17665f;border-color:#88c5b7;background:#eaf7f3}.badge.negative{color:#9a2c2c;border-color:#d99a9a;background:#fff0ee}.badge.warning{color:#8a5600;border-color:#e0be82;background:#fff8eb}.badge.neutral{color:#5b6570;border-color:#b8c3ca;background:#f4f6f7}table{width:100%;border-collapse:collapse;margin:3mm 0 5mm;table-layout:fixed;break-inside:auto}thead{display:table-header-group}tr{break-inside:avoid;page-break-inside:avoid}th{background:#187985;color:#fff;font-size:8pt;text-align:left;padding:6px}td{border:1px solid #cbd9e0;padding:6px;vertical-align:top;overflow-wrap:anywhere}tbody tr:nth-child(even){background:#f6f9fa}ul{margin:1mm 0 2mm 5mm;padding-left:4mm}li{margin:1mm 0}.appendix{break-before:auto}.appendix h2{margin-top:0}.appendix h3{font-size:9.5pt;background:#edf3f6;padding:5px 7px}.compact{font-size:7.5pt;margin:2mm 0 4mm}.compact th,.compact td{padding:4px}code{font-family:Consolas,"Courier New",monospace;font-size:8pt;overflow-wrap:anywhere}
</style></head><body>${previewBanner}<div class="eyebrow">${inline(repositories ? copy.eyebrowMulti : copy.eyebrowSingle)}</div><h1>${inline(copy.title)}</h1><p class="lead">${inline(repositories ? copy.leadMulti : copy.leadSingle)}</p>${scopeBanner}<div class="meta"><div class="meta-card"><strong>${inline(copy.metaScopeLabel)}</strong>${
    repositories
      ? inline(copy.metaRepositoriesValue(repositories.length))
      : `${inline(scope.mode)} (${inline(scope.visibility)})${
          model.header.sourcePathPrefix
            ? ` · ${inline(copy.metaSubdirectoryPrefix)} ${inline(model.header.sourcePathPrefix)}`
            : ""
        }`
  }</div><div class="meta-card"><strong>${inline(copy.metaTotalRulesLabel)}</strong>${inline(copy.metaTotalRulesValue(model.summary.totalRules))}</div><div class="meta-card"><strong>${inline(copy.metaSourceLabel)}</strong>${inline(copy.metaRuleSetPrefix)} ${inline(
    model.header.ruleSetVersion,
  )} · ${inline(copy.metaLegalSourcePrefix)} ${inline(model.header.legalSourceVersion)}</div><div class="meta-card"><strong>${inline(copy.metaStatusLabel)}</strong>${inline(
    publicationText,
  )}</div></div><div class="status-summary">${
    model.summary.applicableNonCompliant > 0
      ? inline(copy.statusNonCompliant)
      : inline(copy.statusCompliant)
  }<br><span class="muted">${inline(copy.statusDisclaimer)}</span></div><div class="kpis"><div class="kpi"><strong>${
    model.summary.totalRules
  }</strong><span>${inline(copy.kpiTotal)}</span></div><div class="kpi"><strong>${
    model.summary.applicableCompliant
  }</strong><span>${inline(copy.kpiCompliant)}</span></div><div class="kpi"><strong>${
    model.summary.applicableNonCompliant
  }</strong><span>${inline(copy.kpiNonCompliant)}</span></div><div class="kpi"><strong>${
    model.summary.notApplicable
  }</strong><span>${inline(copy.kpiNotApplicable)}</span></div></div>${riskSection}${repositorySection}<h2>${inline(copy.section01Heading)}</h2><p>${inline(
    model.summary.applicableNonCompliant
      ? copy.section01NonCompliantLead
      : copy.section01CompliantLead,
  )}</p>${
    issueRows.length
      ? table([...copy.section01Headers], issueRows)
      : `<p class="note">${inline(copy.section01Empty)}</p>`
  }<h2>${inline(copy.section02Heading)}</h2>${table(
    [...copy.section02Headers],
    factsRows,
  )}<h2>${inline(copy.section03Heading)}</h2>${table(
    [...copy.section03Headers],
    catalogRows,
  )}<h2>${inline(copy.section04Heading)}</h2>${detailBlocks}<h2>${inline(copy.section05Heading)}</h2>${
    actionPlanRows.length
      ? table([...copy.section05Headers], actionPlanRows)
      : `<p class="note">${inline(copy.section05Empty)}</p>`
  }<h2>${inline(copy.section06Heading)}</h2><p>${inline(copy.section06Lead)}</p>${list(
    model.scopeTraceability.scopeLimitations,
    copy.emptyListText,
  )}<section class="appendix"><h3>${inline(copy.appendixPinsHeading)}</h3>${table(
    [...copy.appendixPinsHeaders],
    [
      [
        copy.pinFields.assessmentId,
        inline(model.scopeTraceability.assessmentId),
      ],
      [copy.pinFields.artifactId, inline(model.scopeTraceability.artifactId)],
      [
        copy.pinFields.schemaVersion,
        inline(model.scopeTraceability.schemaVersion),
      ],
      [
        copy.pinFields.caseRevision,
        inline(String(model.scopeTraceability.caseRevision)),
      ],
      [
        copy.pinFields.legalSourceVersion,
        `${inline(model.scopeTraceability.legalSourceVersion)} (${inline(model.scopeTraceability.legalSourceVersionId)})`,
      ],
      [
        copy.pinFields.ruleSetVersion,
        `${inline(model.scopeTraceability.ruleSetVersion)} (${inline(model.scopeTraceability.ruleSetVersionId)})`,
      ],
      ...(repositories
        ? [
            [
              copy.pinFields.repositorySetDigest,
              inline(
                "repositorySetDigest" in model.scopeTraceability
                  ? model.scopeTraceability.repositorySetDigest
                  : "",
              ),
            ],
            ...repositoryTraceRows,
          ]
        : [
            [
              copy.pinFields.repositorySnapshotId,
              inline(model.scopeTraceability.repositorySnapshotId),
            ],
            [
              copy.pinFields.repositoryCommit,
              inline(model.scopeTraceability.repositoryCommit),
            ],
            [
              copy.pinFields.sourcePathPrefix,
              inline(
                model.scopeTraceability.sourcePathPrefix ??
                  copy.entireRepositoryNull,
              ),
            ],
            [
              copy.pinFields.scopeMode,
              inline(model.scopeTraceability.sourceScope.mode),
            ],
            [
              copy.pinFields.scopeVisibility,
              inline(model.scopeTraceability.sourceScope.visibility),
            ],
          ]),
    ],
    "compact",
  )}${
    legalSourceRows.length
      ? `<h3>${inline(copy.appendixSourcesHeading)}</h3>${table(
          [...copy.appendixSourcesHeaders],
          legalSourceRows,
          "compact",
        )}`
      : ""
  }</section></body></html>`;
}
