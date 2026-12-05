import { formatAppMessage } from "@/lib/i18n";

/**
 * Business purpose: Present readable legal source version labels without exposing repeated source slugs.
 * Business rules:
 * - Preserve the stored version identity and custom non-slug labels.
 * Execution flow:
 * 1. Remove a matching source prefix, or extract a terminal `v<N>` version after any other prefix (such as a legacy `<slug>.v<N>` label).
 * Failure cases:
 * - When neither pattern matches, retain the original label.
 * Side effects:
 * - Pure display formatting; does not mutate version records.
 */
export function shortVersionLabel(version: string, sourceSlug: string): string {
  const suffix = version.slice(sourceSlug.length);
  if (sourceSlug && version.toLowerCase().startsWith(sourceSlug.toLowerCase()) && /^[._-]/.test(suffix)) {
    return suffix.replace(/^[._-]+/, "") || version;
  }
  const numericSuffix = version.match(/(?:^|[._-])(v\d+(?:[._-]\d+)*)$/i);
  return numericSuffix?.[1] ?? version;
}
/**
 * Business purpose: Show a short localized version number in Admin views.
 *
 * Business rules:
 * - Use the server's global Rule Set ordinal when available. Older responses may carry only a source version and publication suffix.
 *
 * Execution flow:
 * 1. Format the supplied ordinal or abbreviate a recognized legacy publication label.
 *
 * Failure cases:
 * - Keep custom labels when they lack a recognizable numbering pattern.
 *
 * Side effects:
 * - Read-only formatting; identifiers and stored labels are unchanged.
 */
export function formatRuleSetVersionLabel(
  version: string,
  versionNumber?: number,
): string {
  // Keep source and publication numbers in the legacy fallback so different versions remain distinguishable.
  const legacy = version.match(/(?:^|[._-])v(\d+)\.p(\d+)$/i);
  const displayNumber =
    versionNumber ?? (legacy ? `${legacy[1]}.${legacy[2]}` : undefined);
  return displayNumber === undefined
    ? version
    : formatAppMessage("common.ui.numberedVersion", { version: displayNumber });
}
