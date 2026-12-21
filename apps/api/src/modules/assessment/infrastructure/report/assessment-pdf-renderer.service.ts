import { Injectable } from "@nestjs/common";
import type { OnModuleDestroy } from "@nestjs/common";
import { chromium, type Browser, type Page } from "playwright";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_FINAL_REPORT_SCHEMA_VERSION,
  ASSESSMENT_FINAL_REPORT_V2_SCHEMA_VERSION,
  ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION,
  ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION,
  type AssessmentFinalReportArtifact,
} from "@lcsp/contracts/assessment-domain";
import {
  buildAssessmentReportPresentation,
  type AssessmentFinalReportV2,
  type AssessmentFinalReportV3,
  type AssessmentFinalReportV4,
} from "@lcsp/contracts/assessment-report";
import {
  DEFAULT_RESPONSE_LANGUAGE,
  RESPONSE_LANGUAGES,
  resolveResponseLanguage,
  type ResponseLanguage,
} from "@lcsp/contracts/shared/locale";
import { assessmentReportV2Html } from "./assessment-report-v2-pdf-html.js";
import {
  assessmentReportV3Html,
  type ReportMetadata,
} from "./assessment-report-v3-pdf-html.js";
import { assessmentReportV4Html } from "./assessment-report-v4-pdf-html.js";
import {
  extractPdfDestinationPageNumbers,
  loadPdfFontFaceCss,
  loadPdfHeaderFooterFontStyleTag,
  loadPdfLogoDataUri,
} from "./assessment-report-pdf-assets.js";
import type { ReportTranslationCatalog } from "./assessment-report-v2-pdf-presentation.js";
import type { RepositoryReportSource } from "./assessment-report-source-link.js";

/**
 * Business purpose: Normalize PDF resource settings while preserving their positive-integer safety guards.
 *
 * Business rules:
 * - Only positive safe integers may override time, size, or concurrency defaults.
 *
 * Execution flow:
 * 1. Parse the supplied configuration value.
 * 2. Return it when valid or use the caller's safe fallback.
 *
 * Failure cases:
 * - Missing, fractional, unsafe, or non-positive settings use the fallback rather than disabling the guard.
 *
 * Side effects:
 * - None: reads a configuration value and returns a normalized number.
 */
const positiveInt = (value: string | undefined, fallback: number) => {
  const parsed = Number(value ?? fallback);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
};
// Why: V3/V4 PDF generation runs two full Chromium passes (TOC page extraction + final print),
// which routinely takes 25–35s on production VPS for multi-rule reports and hit the 30s timeout.
// How: Raise the default render timeout to 90_000ms while preserving LCSP_PDF_RENDER_TIMEOUT_MS override.
const TIMEOUT = positiveInt(process.env.LCSP_PDF_RENDER_TIMEOUT_MS, 90_000);
const START_TIMEOUT = positiveInt(
  process.env.LCSP_PDF_BROWSER_START_TIMEOUT_MS,
  10_000,
);
const MAX_BYTES = positiveInt(process.env.LCSP_PDF_MAX_REPORT_BYTES, 8_000_000);
/**
 * Business purpose: Convert report values to safe textual input before HTML escaping.
 *
 * Business rules:
 * - Preserve strings, represent nullish values as empty text, and JSON-serialize other structured values.
 *
 * Execution flow:
 * 1. Return a string unchanged when already textual.
 * 2. Return empty text for null or undefined, otherwise serialize the value as JSON.
 *
 * Failure cases:
 * - Values that cannot be JSON-serialized propagate the serialization error instead of being rendered as misleading text.
 *
 * Side effects:
 * - None: normalizes an in-memory display value only.
 */
const printable = (v: unknown) =>
  typeof v === "string" ? v : v == null ? "" : JSON.stringify(v);

/**
 * Business purpose: Prevent report text from being interpreted as active HTML in the V1 PDF document.
 *
 * Business rules:
 * - Treat stored report text as data and escape all HTML-significant characters before rendering.
 *
 * Execution flow:
 * 1. Convert the value to safe display text.
 * 2. Escape ampersands and markup delimiters.
 *
 * Failure cases:
 * - Non-string values are safely stringified or represented as empty text by the renderer.
 *
 * Side effects:
 * - None: returns escaped text without changing the report artifact.
 */
const esc = (v: unknown) =>
  printable(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
// Why: Every customer-facing report PDF page must carry an unambiguous disclaimer clarifying technical-reference scope alongside localized pagination.
// How: Embed both the localized disclaimer and page counters inside Chromium's shared footerTemplate for V1, V2, V3, and V4 PDF exports.
// Invariant: Chromium pageNumber/totalPages classes remain intact while footer typography stays aligned to horizontal page margins.
const FOOTER_DISCLAIMER = {
  [RESPONSE_LANGUAGES.en]:
    "Disclaimer: This report is provided for technical reference only based on the recorded inputs and inspection scope, and does not constitute or replace formal legal advice.",
  [RESPONSE_LANGUAGES.vi]:
    "Tuyên bố miễn trừ trách nhiệm: Báo cáo này chỉ mang tính tham khảo kỹ thuật dựa trên dữ liệu và phạm vi đã ghi nhận, không phải và không thay thế cho ý kiến tư vấn pháp lý chính thức.",
} as const;

/**
 * Business purpose: Build the localized Chromium footer with technical-reference disclaimer and pagination shared across V1, V2, V3, and V4 PDF exports.
 *
 * Business rules:
 * - Page footer language must match the rendered PDF body (`en` disclaimer + `Page X of Y`; `vi` disclaimer + `Trang X trên Y`).
 * - Every printed page must display the non-legal-advice disclaimer automatically so isolated excerpts remain contextualized.
 *
 * Execution flow:
 * 1. Normalize the requested language.
 * 2. Select the localized legal disclaimer copy and pagination label.
 * 3. Return a padded inline flex footer template aligned to report page margins with Chromium pageNumber and totalPages placeholders.
 *
 * Failure cases:
 * - Unsupported or omitted locales fall back to the default response language.
 *
 * Side effects:
 * - None: pure template string construction.
 */
const pdfFooterTemplate = (
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
  useBundledFont = false,
) => {
  const targetLocale = resolveResponseLanguage(locale);
  const pagination =
    targetLocale === RESPONSE_LANGUAGES.en
      ? 'LCSP · Page <span class="pageNumber"></span> of <span class="totalPages"></span>'
      : 'LCSP · Trang <span class="pageNumber"></span> trên <span class="totalPages"></span>';
  const fontStyle = useBundledFont ? loadPdfHeaderFooterFontStyleTag() : "";
  return `${fontStyle}<div style="width:100%;box-sizing:border-box;padding:0 20mm;font-family:'Noto Sans',Arial,sans-serif;font-size:7pt;line-height:1.3;color:#575b58"><div style="border-top:0.5pt solid #d3d8d4;padding-top:2.5mm;display:flex;justify-content:space-between;align-items:flex-start;gap:12px"><span style="flex:1">${FOOTER_DISCLAIMER[targetLocale]}</span><span style="white-space:nowrap">${pagination}</span></div></div>`;
};

/**
 * Business purpose: Build the localized Chromium running header matching `LCSP_Dynamic_Legal_Report_Template` (official LCSP logo lockup + confidentiality badge) for V3/V4 PDFs.
 *
 * Business rules:
 * - Header typography and padding align with `@page { margin: 22mm 20mm 21mm }` and `report.css` `.running`.
 * - Embeds the verified LCSP PNG logo lockup data URI (`report/lcsp-logo.png`) without external image network fetches.
 *
 * Execution flow:
 * 1. Normalize target locale.
 * 2. Construct inline flex header bar with the 25mm PNG logo lockup on left and localized classification text on right.
 *
 * Failure cases:
 * - Omitted or unsupported locales default to Vietnamese safely.
 *
 * Side effects:
 * - Reads cached PNG logo and Noto Sans font data URIs on first call; pure template string construction thereafter.
 */
// Why: Match the clean running header seen across every page of `preview.pdf` (`assets/lcsp-logo.png` at 25mm width + classification/preview status separated by a 0.6pt #8a928c hairline).
// How: Embed the verified PNG logo data URI and compact Noto Sans `@font-face` style inside Chromium's isolated header template with 20mm horizontal padding.
// Invariant: Zero external asset fetches occur in Chromium print mode and body CSP remains untouched.
const pdfV3HeaderTemplate = (
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
  preview = false,
) => {
  const targetLocale = resolveResponseLanguage(locale);
  const rightTag =
    targetLocale === RESPONSE_LANGUAGES.en
      ? preview
        ? "CONFIDENTIAL · PREVIEW"
        : "CONFIDENTIAL"
      : preview
        ? "BẢO MẬT · BẢN XEM TRƯỚC"
        : "BẢO MẬT";
  return `${loadPdfHeaderFooterFontStyleTag()}<div style="width:100%;box-sizing:border-box;padding:0 20mm;font-family:'Noto Sans',Arial,sans-serif;font-size:7.5pt;color:#575b58"><div style="border-bottom:0.6pt solid #8a928c;padding-bottom:2mm;display:flex;justify-content:space-between;align-items:center;gap:10px;width:100%"><span><img src="${loadPdfLogoDataUri()}" alt="LCSP" style="width:25mm;height:auto;display:block" /></span><span>${rightTag}</span></div></div>`;
};

const V1_COPY = {
  [RESPONSE_LANGUAGES.vi]: {
    title: "LCSP — Báo cáo đánh giá cuối cùng",
    assessmentId: "Mã đánh giá:",
    artifactId: "Mã báo cáo:",
    schemaVersion: "Phiên bản báo cáo:",
    repositoryCommit: "Mã commit của kho mã:",
    summary: "Tóm tắt",
    findings: "Phát hiện",
    applicabilityBasis: "Cơ sở áp dụng",
    facts: "Dữ kiện",
    evidence: "Bằng chứng",
    applicability: "Khả năng áp dụng:",
    compliance: "Kết quả tuân thủ:",
    rationale: "Cơ sở kết luận:",
    recommendations: "Khuyến nghị",
  },
  [RESPONSE_LANGUAGES.en]: {
    title: "LCSP — Final Assessment Report",
    assessmentId: "Assessment ID:",
    artifactId: "Artifact ID:",
    schemaVersion: "Schema version:",
    repositoryCommit: "Repository commit:",
    summary: "Summary",
    findings: "Findings",
    applicabilityBasis: "Applicability basis",
    facts: "Facts",
    evidence: "Evidence",
    applicability: "Applicability:",
    compliance: "Compliance outcome:",
    rationale: "Decision rationale:",
    recommendations: "Recommendations",
  },
} as const;

/**
 * Business purpose: Render supported V1 report terminology in the target language while preserving unrecognized source wording.
 *
 * Business rules:
 * - Apply only explicit presentation translations; do not alter stored decision, evidence, or legal meaning.
 *
 * Execution flow:
 * 1. Normalize the input to display text.
 * 2. Match canonical enum labels in the target language, or apply Vietnamese presentation phrases when targeting Vietnamese.
 * 3. Escape the resulting text for HTML output.
 *
 * Failure cases:
 * - Empty values use the supplied display fallback; unknown terminology remains visible in its original form.
 *
 * Side effects:
 * - None: performs locale presentation only and does not modify authoritative report data.
 */
const legacyV1Text = (
  value: unknown,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
  fallback = "—",
) => {
  const text = printable(value).trim();
  if (!text) return fallback;
  const targetLocale = resolveResponseLanguage(locale);
  if (targetLocale === RESPONSE_LANGUAGES.en) {
    const exactEnglish: Record<string, string> = {
      REPOSITORY_SOURCE: "Repository source",
      EVIDENCE_CITED: "Cited evidence",
      MET: "Met",
      NOT_MET: "Not met",
      [RULE_DECISION_APPLICABILITIES.APPLICABLE]: "Applicable",
      [RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE]: "Not applicable",
      [RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT]: "Compliant",
      [RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT]: "Non-compliant",
    };
    return esc(exactEnglish[text] ?? text).replaceAll("\n", "<br>");
  }
  const exact: Record<string, string> = {
    "The system stores notices with a receipt timestamp.":
      "Hệ thống lưu trữ thông báo kèm thời điểm tiếp nhận.",
    "Ensure the legal intent is met.": "Bảo đảm ý định pháp lý được đáp ứng.",
    "Applies when the described condition holds.":
      "Áp dụng khi điều kiện được mô tả xảy ra.",
    "The definition is context, not an assessable duty here.":
      "Định nghĩa này chỉ là bối cảnh, không phải nghĩa vụ cần đánh giá trong trường hợp này.",
    "The control exists.": "Biện pháp kiểm soát này tồn tại.",
    "Based on the cited source.": "Dựa trên nguồn đã được trích dẫn.",
    REPOSITORY_SOURCE: "Nguồn từ repository",
    EVIDENCE_CITED: "Bằng chứng đã trích dẫn",
    MET: "Đạt",
    NOT_MET: "Chưa đạt",
    [RULE_DECISION_APPLICABILITIES.APPLICABLE]: "Áp dụng",
    [RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE]: "Không áp dụng",
    [RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT]: "Đáp ứng",
    [RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT]: "Chưa đáp ứng",
  };
  const translated =
    exact[text] ??
    text
      .replace(/^Concept\s+(.+)$/u, "Khái niệm $1")
      .replace(/^Proposition\s+(.+)$/u, "Mệnh đề $1")
      .replace(/^Rule\s+(.+)$/u, "Quy tắc $1")
      .replace(
        /^([A-Z][A-Z0-9-]+) applies to the notice service\.$/u,
        "$1 áp dụng cho dịch vụ thông báo.",
      );
  return esc(translated).replaceAll("\n", "<br>");
};
/**
 * Business purpose: Preserve the existing customer-visible PDF layout for immutable V1 report artifacts in the requested language.
 *
 * Business rules:
 * - Render the artifact's accepted findings, applicability, compliance, rationale, facts, evidence, and recommendations without recalculation.
 * - Escape untrusted text before including it in the document.
 *
 * Execution flow:
 * 1. Resolve language-specific headings and project each stored finding with its optional provenance sections.
 * 2. Compose the V1 summary and findings into a self-contained HTML document.
 *
 * Failure cases:
 * - Missing optional fact/evidence sections are omitted; invalid V1 schema is rejected by the renderer entrypoint.
 *
 * Side effects:
 * - None: constructs an in-memory document and does not change the immutable artifact.
 */
function legacyV1Html(
  report: AssessmentFinalReportArtifact,
  locale: ResponseLanguage = DEFAULT_RESPONSE_LANGUAGE,
): string {
  const targetLocale = resolveResponseLanguage(locale);
  const copy = V1_COPY[targetLocale];
  const findings = report.findings
    .map((finding) => {
      const basis = finding.decision.applicabilityBasis ?? [];
      const facts = finding.facts ?? [];
      const evidence = finding.evidence ?? [];
      const basisHtml = basis.length
        ? `<h4>${esc(copy.applicabilityBasis)}</h4><ul>${basis
            .map(
              (entry) =>
                `<li><b>${legacyV1Text(entry.kind, targetLocale)} #${entry.index}</b>: ${legacyV1Text(entry.finding, targetLocale)} — ${esc(entry.rationale)}</li>`,
            )
            .join("")}</ul>`
        : "";
      const factsHtml = facts.length
        ? `<h4>${esc(copy.facts)}</h4><ul>${facts
            .map(
              (fact) =>
                `<li><b>${esc(fact.factId)}</b>: ${esc(fact.statement)}</li>`,
            )
            .join("")}</ul>`
        : "";
      const evidenceHtml = evidence.length
        ? `<h4>${esc(copy.evidence)}</h4><ul>${evidence
            .map(
              (item) =>
                `<li><b>${esc(item.evidenceId)}</b> — ${esc(item.path ?? "")}:${esc(item.startLine ?? "")}–${esc(item.endLine ?? "")}</li>`,
            )
            .join("")}</ul>`
        : "";
      return `<section class="finding"><h3>${esc(finding.assessmentRuleId)}</h3><p><b>${esc(copy.applicability)}</b> ${legacyV1Text(finding.decision.applicability, targetLocale)}</p><p><b>${esc(copy.compliance)}</b> ${legacyV1Text(finding.decision.compliance, targetLocale)}</p><p><b>${esc(copy.rationale)}</b> ${esc(finding.decision.rationale)}</p>${basisHtml}<h4>${esc(copy.summary)}</h4><p>${esc(finding.summary)}</p>${factsHtml}${evidenceHtml}${finding.recommendations.length ? `<h4>${esc(copy.recommendations)}</h4><ul>${finding.recommendations.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>` : ""}</section>`;
    })
    .join("");
  return `<!doctype html><html lang="${targetLocale}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline';font-src 'self' data:;img-src 'none';script-src 'none';connect-src 'none"><style>@page{size:A4;margin:16mm 18mm 18mm}body{font-family:"Noto Sans",Arial,sans-serif;color:#40586b;font-size:9.5pt;line-height:1.4}h1{color:#19364c;margin-bottom:5mm}h2{color:#187985;border-bottom:1px solid #cbd9e0;padding-bottom:3mm}.finding{border:1px solid #cbd9e0;border-radius:6px;padding:10px;margin:0 0 8mm;break-inside:avoid}h3{color:#fff;background:#19364c;padding:8px;margin:-10px -10px 8px}h4{color:#19364c;margin:8px 0 3px}li{margin:2px 0;overflow-wrap:anywhere}.meta{background:#edf3f6;padding:10px}</style></head><body><h1>${esc(copy.title)}</h1><div class="meta"><b>${esc(copy.assessmentId)}</b> ${esc(report.assessmentId)}<br><b>${esc(copy.artifactId)}</b> ${esc(report.artifactId)}<br><b>${esc(copy.schemaVersion)}</b> ${esc(report.schemaVersion)}<br><b>${esc(copy.repositoryCommit)}</b> ${esc(report.pins.repositoryCommit)}</div><h2>${esc(copy.summary)}</h2><p>${esc(report.summary)}</p><h2>${esc(copy.findings)}</h2>${findings}</body></html>`;
}

@Injectable()
export class AssessmentPdfRenderer implements OnModuleDestroy {
  private browserPromise: Promise<Browser> | undefined;
  private activeRenders = 0;
  private readonly maxConcurrent = positiveInt(
    process.env.LCSP_PDF_MAX_CONCURRENT,
    2,
  );
  /**
   * Business purpose: Produce a downloadable V2 PDF from the immutable report projection supplied by the authorized caller.
   *
   * Business rules:
   * - Require the V2 version discriminator, enforce input/output size and render concurrency limits, and block external page requests; callers validate the full artifact contract.
   * - Render the shared V2 presentation model without changing accepted decisions or source references.
   *
   * Execution flow:
   * 1. Validate the artifact version, projection, size, and available render capacity.
   * 2. Render the V2 HTML in an isolated JavaScript-disabled Chromium context.
   * 3. Return the complete PDF bytes after enforcing timeout and output-size bounds.
   *
   * Failure cases:
   * - A non-V2 version, invalid projection, exhausted concurrency, browser failure, timeout, empty output, or oversized input/output rejects the request.
   *
   * Side effects:
   * - Launches or reuses the local Chromium process and allocates a temporary browser context; no assessment or artifact records are written.
   */
  async render(
    report: AssessmentFinalReportV2,
    options: {
      preview?: boolean;
      translations?: ReportTranslationCatalog;
      repositorySource?: RepositoryReportSource | null;
      locale?: ResponseLanguage;
    } = {},
  ): Promise<Buffer> {
    if (report.schemaVersion !== ASSESSMENT_FINAL_REPORT_V2_SCHEMA_VERSION)
      throw new Error("PDF rendering requires an Assessment Final Report V2");
    const model = buildAssessmentReportPresentation(report);
    if (!("summary" in model)) throw new Error("Invalid V2 presentation model");
    return this.renderHtmlDocument(
      report,
      () => assessmentReportV2Html(model, options),
      options,
    );
  }

  /**
   * Business purpose: Produce a downloadable V3 PDF from the immutable report projection supplied by the authorized caller.
   *
   * Business rules:
   * - Require the V3 version discriminator, enforce input/output size and render concurrency limits, and block external page requests; callers validate the full artifact contract.
   * - Render the shared V3 presentation model without changing accepted decisions or source references.
   *
   * Execution flow:
   * 1. Validate the artifact version, projection, size, and available render capacity.
   * 2. Render the V3 HTML in an isolated JavaScript-disabled Chromium context.
   * 3. Return the complete PDF bytes after enforcing timeout and output-size bounds.
   *
   * Failure cases:
   * - A non-V3 version, invalid projection, exhausted concurrency, browser failure, timeout, empty output, or oversized input/output rejects the request.
   *
   * Side effects:
   * - Launches or reuses the local Chromium process and allocates a temporary browser context; no assessment or artifact records are written.
   */
  async renderV3(
    report: AssessmentFinalReportV3,
    options: {
      preview?: boolean;
      translations?: ReportTranslationCatalog;
      repositorySource?: RepositoryReportSource | null;
      locale?: ResponseLanguage;
      reportMeta?: ReportMetadata;
    } = {},
  ): Promise<Buffer> {
    if (report.schemaVersion !== ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION)
      throw new Error("PDF rendering requires an Assessment Final Report V3");
    const model = buildAssessmentReportPresentation(report);
    if (!("summary" in model)) throw new Error("Invalid V3 presentation model");
    const fontFaceCss = loadPdfFontFaceCss();
    return this.renderHtmlDocument(
      report,
      (tocPageNumbers) =>
        assessmentReportV3Html(model, {
          ...options,
          fontFaceCss,
          tocPageNumbers,
        }),
      {
        locale: options.locale,
        headerTemplate: pdfV3HeaderTemplate(options.locale, options.preview),
        resolveTocPages: true,
        useBundledFooterFont: true,
      },
    );
  }

  /**
   * Business purpose: Produce a downloadable PDF of a multi-repository report, showing the pinned repositories and the repository of every evidence entry.
   *
   * Business rules:
   * - Require the V4 version discriminator and apply the same size, concurrency and isolation limits as V3.
   * - Render the shared V4 presentation model without changing accepted decisions, evidence or scope declarations.
   *
   * Execution flow:
   * 1. Validate the artifact version and build its presentation model.
   * 2. Render the V4 HTML through the shared isolated Chromium step with localized footer pagination.
   * 3. Return the complete PDF bytes after enforcing timeout and output-size bounds.
   *
   * Failure cases:
   * - A non-V4 version, invalid projection, exhausted concurrency, browser failure, timeout, empty output, or oversized input/output rejects the request.
   *
   * Side effects:
   * - Launches or reuses the local Chromium process and allocates a temporary browser context; no assessment or artifact records are written.
   */
  async renderV4(
    report: AssessmentFinalReportV4,
    options: {
      preview?: boolean;
      translations?: ReportTranslationCatalog;
      locale?: ResponseLanguage;
      reportMeta?: ReportMetadata;
    } = {},
  ): Promise<Buffer> {
    if (report.schemaVersion !== ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION)
      throw new Error("PDF rendering requires an Assessment Final Report V4");
    const model = buildAssessmentReportPresentation(report);
    if (!("summary" in model)) throw new Error("Invalid V4 presentation model");
    const fontFaceCss = loadPdfFontFaceCss();
    return this.renderHtmlDocument(
      report,
      (tocPageNumbers) =>
        assessmentReportV4Html(model, {
          ...options,
          fontFaceCss,
          tocPageNumbers,
        }),
      {
        locale: options.locale,
        headerTemplate: pdfV3HeaderTemplate(options.locale, options.preview),
        resolveTocPages: true,
        useBundledFooterFont: true,
      },
    );
  }

  /**
   * Business purpose: Turn a prepared report HTML document into PDF bytes under one bounded, isolated rendering policy shared by V1, V2, V3, and V4 reports.
   *
   * Business rules:
   * - The stored report may not exceed the input limit; at most the configured number of renders run at once.
   * - The page runs without JavaScript and every request except about:blank and data: URLs is blocked.
   * - Rendering is bounded by a timeout and the output by a size limit, with footer pagination localized to match the requested locale.
   *
   * Execution flow:
   * 1. Check the input size and the render capacity.
   * 2. Build the document, load it into an isolated Chromium context and print it with the localized footer template.
   * 3. Enforce the timeout and output bounds and release the context and capacity.
   *
   * Failure cases:
   * - Oversized input or output, exhausted capacity, browser failure, timeout or an empty PDF rejects the request.
   *
   * Side effects:
   * - Launches or reuses the local Chromium process and allocates a temporary browser context; nothing is persisted.
   */
  private async renderHtmlDocument(
    report: unknown,
    buildDocument: (
      tocPageNumbers?: Readonly<Record<string, number>>,
    ) => string,
    options: {
      locale?: ResponseLanguage;
      headerTemplate?: string;
      resolveTocPages?: boolean;
      useBundledFooterFont?: boolean;
    } = {},
  ): Promise<Buffer> {
    if (Buffer.byteLength(JSON.stringify(report), "utf8") > MAX_BYTES)
      throw new Error("Assessment report exceeds PDF input limit");
    if (this.activeRenders >= this.maxConcurrent)
      throw new Error("PDF renderer concurrency limit reached");
    this.activeRenders += 1;
    let context: Awaited<ReturnType<Browser["newContext"]>> | undefined;
    try {
      const browser = await this.browser();
      context = await browser.newContext({ javaScriptEnabled: false });
      const page = await context.newPage();
      await page.route("**/*", (route) =>
        route.request().url() === "about:blank" ||
        route.request().url().startsWith("data:")
          ? route.continue()
          : route.abort("blockedbyclient"),
      );
      const pdfPrintOptions = {
        format: "A4" as const,
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: options.headerTemplate ?? "<span></span>",
        footerTemplate: pdfFooterTemplate(
          options.locale,
          options.useBundledFooterFont ?? false,
        ),
        margin: { top: "12mm", bottom: "14mm", left: "0mm", right: "0mm" },
      };

      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void context?.close().catch(() => undefined);
          reject(new Error("PDF rendering timed out"));
        }, TIMEOUT);
      });
      const pdf = await Promise.race([
        this.printDocumentWithToc(
          page,
          buildDocument,
          pdfPrintOptions,
          options.resolveTocPages ?? false,
        ),
        deadline,
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      if (!pdf.length) throw new Error("Chromium returned an empty PDF");
      if (pdf.length > MAX_BYTES)
        throw new Error("Rendered PDF exceeds output limit");
      return pdf;
    } finally {
      await context?.close().catch(() => undefined);
      this.activeRenders -= 1;
    }
  }

  /**
   * Business purpose: Execute single-pass or two-pass Chromium PDF generation so V3/V4 Table of Contents entries display true physical Arabic page numbers.
   *
   * Business rules:
   * - Single-pass renders return Pass 1 PDF bytes immediately without extra printing.
   * - Two-pass renders only reprint once when named destinations (`/Dests`) resolve to concrete page numbers.
   *
   * Execution flow:
   * 1. Load initial HTML into the prepared Chromium page and print Pass 1 PDF bytes.
   * 2. When `resolveTocPages` is false or no named destinations map to pages, return Pass 1 bytes.
   * 3. Otherwise rebuild the HTML with resolved Arabic TOC page numbers, reload content, and print Pass 2 PDF bytes.
   *
   * Failure cases:
   * - Chromium load or print failures reject to the bounded timeout wrapper in `renderHtmlDocument`.
   *
   * Side effects:
   * - Prints PDF bytes inside the caller's temporary browser page; no files or records are persisted.
   */
  private async printDocumentWithToc(
    page: Page,
    buildDocument: (
      tocPageNumbers?: Readonly<Record<string, number>>,
    ) => string,
    pdfPrintOptions: Parameters<Page["pdf"]>[0],
    resolveTocPages: boolean,
  ): Promise<Buffer> {
    const firstDocument = buildDocument();
    await page.setContent(firstDocument, {
      waitUntil: "domcontentloaded",
      timeout: TIMEOUT,
    });
    const firstPassPdf = await page.pdf(pdfPrintOptions);
    if (!resolveTocPages) {
      return firstPassPdf;
    }
    // Why: Chromium lays out pagination only inside `page.pdf(...)` without CSS `target-counter` support.
    // How: Read exact section destination page indices from Pass 1 PDF bytes, rebuild HTML once with Arabic TOC numbers, and reprint.
    // Invariant: Bounds stay enforced by the enclosing `Promise.race` timeout and `MAX_BYTES` limit.
    const resolvedPages = extractPdfDestinationPageNumbers(firstPassPdf);
    if (!Object.keys(resolvedPages).length) {
      return firstPassPdf;
    }
    const secondDocument = buildDocument(resolvedPages);
    await page.setContent(secondDocument, {
      waitUntil: "domcontentloaded",
      timeout: TIMEOUT,
    });
    return page.pdf(pdfPrintOptions);
  }

  /**
   * Business purpose: Keep authorized downloads of previously stored V1 report artifacts available as PDF.
   *
   * Business rules:
   * - Accept only the V1 schema and render stored conclusions and provenance without upgrading or reinterpreting the artifact.
   * - Enforce the same bounded, isolated Chromium rendering policy as V2.
   *
   * Execution flow:
   * 1. Validate the V1 version, serialized size, and render capacity.
   * 2. Render the V1 compatibility document in a restricted browser context.
   * 3. Return non-empty PDF bytes within the configured output bound.
   *
   * Failure cases:
   * - Invalid V1 artifacts, browser failures, timeouts, empty output, or exceeded limits reject the download.
   *
   * Side effects:
   * - Uses a local Chromium process and temporary page/context; no report or assessment data is changed.
   */
  async renderLegacyV1(
    report: AssessmentFinalReportArtifact,
    options: { locale?: ResponseLanguage } = {},
  ): Promise<Buffer> {
    if (report.schemaVersion !== ASSESSMENT_FINAL_REPORT_SCHEMA_VERSION)
      throw new Error("PDF rendering requires an Assessment Final Report V1");
    return this.renderHtmlDocument(
      report,
      () => legacyV1Html(report, options.locale),
      options,
    );
  }

  /**
   * Business purpose: Release the renderer's Chromium resource when the API module shuts down.
   *
   * Business rules:
   * - Close only the browser instance owned by this renderer and clear its cached handle.
   *
   * Execution flow:
   * 1. Await any pending browser launch safely.
   * 2. Close the launched browser when present and clear local state.
   *
   * Failure cases:
   * - A failed or already-closed browser is ignored during shutdown so application teardown can continue.
   *
   * Side effects:
   * - Closes this renderer's local Chromium process; no assessment data is changed.
   */
  async onModuleDestroy(): Promise<void> {
    const browser = await this.browserPromise?.catch(() => undefined);
    await browser?.close().catch(() => undefined);
    this.browserPromise = undefined;
  }
  /**
   * Business purpose: Reuse one controlled headless browser for bounded assessment PDF rendering.
   *
   * Business rules:
   * - Launch Chromium with the configured startup timeout and sandbox enabled by default. The root PM2 runtime may explicitly override the sandbox setting; the restricted rendering context still applies. Clear failed or disconnected instances for safe later recovery.
   *
   * Execution flow:
   * 1. Return the current browser launch promise when one exists.
   * 2. Otherwise launch Chromium and track disconnect/rejection to reset the cached promise.
   *
   * Failure cases:
   * - Missing browser binaries or launch errors reject the active render; no substitute renderer is silently selected.
   *
   * Side effects:
   * - Starts a local Chromium process when needed and registers lifecycle handlers.
   */
  private browser(): Promise<Browser> {
    if (!this.browserPromise) {
      const launch = chromium.launch({
        headless: true,
        // Root PM2 cannot launch sandboxed Chromium. Other deployments keep the sandbox by default.
        chromiumSandbox: process.env.LCSP_PDF_DISABLE_CHROMIUM_SANDBOX !== "1",
        ignoreDefaultArgs: ["--disable-dev-shm-usage"],
        timeout: START_TIMEOUT,
      });
      const tracked = launch.then(
        (browser) => {
          browser.once("disconnected", () => {
            if (this.browserPromise === tracked)
              this.browserPromise = undefined;
          });
          return browser;
        },
        (error: unknown) => {
          if (this.browserPromise === tracked) this.browserPromise = undefined;
          throw error;
        },
      );
      this.browserPromise = tracked;
      // The render caller observes the rejection; this handler prevents an
      // unhandled rejection when launch fails before a caller awaits it.
      void tracked.catch(() => undefined);
    }
    return this.browserPromise;
  }
}
