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
