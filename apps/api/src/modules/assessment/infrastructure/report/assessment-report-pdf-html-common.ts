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
 * Business purpose: Strip internal hashed source/requirement identifiers (for example `src-<sha256>:<slug>:`) from customer-facing report text.
 * Business rules: Never leak internal source hash prefixes into rendered HTML/PDF while preserving surrounding Vietnamese/English prose.
 * Execution flow: 1. Remove `LegalRequirement:` + `src-?<hex16+>:` tokens. 2. Collapse redundant horizontal whitespace and trim leading punctuation/spaces.
 * Failure cases: Non-matching prose is returned unchanged.
 * Side effects: Pure string sanitization.
 */
// Why: Customer reports occasionally receive raw rule titles, rationales, or criterion labels prefixed with internal `src-<sha256>:<slug>:` IDs,
// English HITL transport prefixes ("Customer answer:", "Agent-authored question (context only):"), or snake_case option codes like `(commercial_customer_support)`.
// How: Strip those internal tokens globally before HTML escaping while keeping regular prose, legal citations, and NV/PL/BC/KN codes intact.
// Invariant: Never alters regular legal citations, file paths, or NV/PL/BC/KN display codes.
export const stripInternalReportIdentifiers = (text: string): string =>
  text
    .replace(
      /(?:\bLegalRequirement:\s*)?\bsrc-?[0-9a-f]{16,}(?::[a-z0-9._-]+)+:?\s*/giu,
      "",
    )
    .replace(
      /\b(?:Customer answer|Agent-authored question(?:\s*\(context only\))?):\s*/giu,
      "",
    )
    .replace(/\s*\([a-z]+(?:_[a-z0-9]+)+\)/gu, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

/**
 * Business purpose: Render untrusted report text safely inside HTML.
 * Business rules: Redact supported contacts/credentials, strip internal hashed IDs, reveal controls and escape HTML before interpolation.
 * Execution flow: 1. Coerce text. 2. Strip internal hashed identifiers, redact values and reveal controls. 3. Escape HTML characters.
 * Failure cases: Non-string input becomes empty text.
 * Side effects: Pure formatting.
 */
export const escapeReportHtml = (value: unknown) =>
  // Reveal controls before escaping so source text cannot alter the report's text direction.
  revealHiddenText(
    redactSensitiveText(stripInternalReportIdentifiers(reportText(value))),
  )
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
