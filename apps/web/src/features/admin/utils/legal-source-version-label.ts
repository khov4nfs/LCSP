/** Strip a duplicated source slug from the display label, not from the stored identity. */
export function shortVersionLabel(version: string, sourceSlug: string): string {
  const suffix = version.slice(sourceSlug.length);
  if (sourceSlug && version.toLowerCase().startsWith(sourceSlug.toLowerCase()) && /^[.\\-_]/.test(suffix)) {
    return suffix.replace(/^[.\\-_]+/, "") || version;
  }
  const numericSuffix = version.match(/(?:^|[.\\-_])(v\\d+(?:[.\\-_]\\d+)*)$/i);
  return numericSuffix?.[1] ?? version;
}
