import type { AssessmentReportV4Presentation } from "@lcsp/contracts/assessment-report";
import type { ResponseLanguage } from "@lcsp/contracts/shared/locale";

import {
  assessmentReportV3Html,
  type ReportMetadata,
} from "./assessment-report-v3-pdf-html.js";
import type { ReportTranslationCatalog } from "./assessment-report-v2-pdf-presentation.js";

/**
 * Business purpose: Render the printable multi-repository report: the V3 layout with a table of the pinned
 * repositories, repository labels on every evidence entry, and per-repository scope and commit in the traceability appendix.
 *
 * Business rules:
 * - All persisted text is escaped and the document keeps the strict no-script, no-remote-resource policy of the V3 report.
 * - A limited source scope of any one repository raises the report-wide scope warning.
 * - Forward requested output language and optional system metadata so cover, headers, badges, and scope labels match the active assessment and UI language.
 * Execution flow:
 * 1. Delegate to the shared report layout, which detects the pinned set in the presentation model and applies the requested locale.
 * Failure cases:
 * - Non-serializable models fail while rendering, exactly as for V3.
 * Side effects:
 * - Pure function: creates an in-memory HTML document string.
 */
// Why: Multi-repository V4 downloads omitted locale and system metadata in their HTML options type.
// How: Accept optional ResponseLanguage and ReportMetadata and pass options straight through to assessmentReportV3Html.
// Invariant: Pinned repository scope and escaping rules remain identical to V3.
export function assessmentReportV4Html(
  model: AssessmentReportV4Presentation,
  options: {
    preview?: boolean;
    translations?: ReportTranslationCatalog;
    locale?: ResponseLanguage;
    reportMeta?: ReportMetadata;
    tocPageNumbers?: Readonly<Record<string, number>>;
    fontFaceCss?: string;
  } = {},
): string {
  return assessmentReportV3Html(model, options);
}
