import { revealHiddenText } from "../../../../platform/text/safe-answer-text.js";
import { redactSensitiveText } from "../../../../platform/runtime-events/agent-stream-sanitizer.js";

// Why: V2 and V3 PDF reports must escape untrusted narrative text identically.
// How: Keep their existing small HTML formatting helpers in one report-local module.
// Invariant: This extraction preserves the exact rendered HTML and does not merge version-specific tables.

/**
 * Business purpose: Treat non-string report values as empty display text.
 * Business rules: Only strings become narrative content in PDF HTML.
 * Execution flow: 1. Check the value type. 2. Return the string or an empty string.
 * Failure cases: Non-string input produces empty text without throwing.
 * Side effects: Pure formatting.
 */
export const reportText = (value: unknown) =>
  typeof value === "string" ? value : "";

/**
 * Business purpose: Render untrusted report text safely inside HTML.
 * Business rules: Redact supported contacts/credentials, reveal controls and escape HTML before interpolation.
 * Execution flow: 1. Coerce text. 2. Redact values and reveal controls. 3. Escape HTML characters.
 * Failure cases: Non-string input becomes empty text.
 * Side effects: Pure formatting.
 */
export const escapeReportHtml = (value: unknown) =>
  // Reveal controls before escaping so source text cannot alter the report's text direction.
  revealHiddenText(redactSensitiveText(reportText(value)))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/**
 * Business purpose: Preserve report line breaks in safe inline HTML.
 * Business rules: Escape narrative content before inserting break tags.
 * Execution flow: 1. Escape HTML. 2. Replace newline characters with break tags.
 * Failure cases: Non-string input becomes empty text.
 * Side effects: Pure formatting.
 */
export const reportInline = (value: unknown) =>
  escapeReportHtml(value).replaceAll("\n", "<br>");

/**
 * Business purpose: Render a report list with a locale-appropriate empty-state text across all PDF versions.
 * Business rules: Escape each list item; never interpolate untrusted HTML directly; retain the default Vietnamese placeholder when no override is supplied.
 * Execution flow: 1. Render escaped list items when present. 2. Otherwise render the escaped placeholder text.
 * Failure cases: An empty list produces the placeholder instead of an empty list.
 * Side effects: Pure formatting.
 */
// Why: English PDF exports previously inherited the hardcoded Vietnamese empty-list fallback.
// How: Accept an optional escaped fallback string while keeping the default Vietnamese literal for legacy callers.
// Invariant: Customer list items continue to pass through reportInline HTML escaping.
export const reportList = (
  values: readonly string[],
  emptyText = "Chưa có thông tin được ghi nhận.",
) =>
  values.length
    ? `<ul>${values.map((value) => `<li>${reportInline(value)}</li>`).join("")}</ul>`
    : `<span class="muted">${escapeReportHtml(emptyText)}</span>`;
