/** Separator rendered between breadcrumb segments in the shared shell header (Figma "Workspace / Overview"). */
export const SHELL_BREADCRUMB_SEPARATOR = " / ";

/**
 * Business purpose: Tell the customer where they are in the workspace by composing the single-line breadcrumb shown in the shared shell header.
 * Business rules:
 * - The root segment (the workspace label) is always shown.
 * - The current-page segment is shown only when it is non-empty and differs from the root, so the header never repeats "Workspace / Workspace".
 * - For an assessment page the current segment is the assessment name, otherwise the active navigation label.
 * Execution flow:
 * 1. Trim both labels.
 * 2. Drop the current segment when it is empty or identical to the root.
 * 3. Join the remaining segments with the shared separator.
 * Failure cases:
 * - Empty or duplicate current label degrades to the root label only; the function never throws.
 * Side effects:
 * - Pure function; no persistence, navigation or network access.
 */
export function buildShellBreadcrumb({
  rootLabel,
  currentLabel,
}: {
  rootLabel: string;
  currentLabel?: string;
}): string {
  const root = rootLabel.trim();
  const current = currentLabel?.trim() ?? "";
  if (!current || current === root) return root;
  return `${root}${SHELL_BREADCRUMB_SEPARATOR}${current}`;
}
