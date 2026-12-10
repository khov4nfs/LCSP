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

/**
 * Business purpose: Choose the top-level section label in the workspace breadcrumb so nested assessment routes keep their parent section identity.
 * Business rules:
 * - On an assessment route (`assessmentId` present), prefer the workspace section label ("Assessments") because the assessment name itself renders as the inner breadcrumb segment.
 * - Never allow assessment-internal nav labels ("Overview") to replace the parent workspace section label on `/assessments/[id]`.
 * Execution flow:
 * 1. Check whether `assessmentId` is set; if so, prefer `activeWorkspaceLabel` over `fallbackTitle`.
 * 2. Otherwise use matched assessment/workspace navigation label or route fallback title.
 * Failure cases:
 * - Missing navigation matches gracefully fall back to `fallbackTitle`.
 * Side effects:
 * - Pure label resolution; performs no routing or network calls.
 */
export function resolveShellSectionTitle({
  assessmentId,
  activeWorkspaceLabel,
  activeAssessmentLabel,
  fallbackTitle,
}: {
  assessmentId?: string;
  activeWorkspaceLabel?: string;
  activeAssessmentLabel?: string;
  fallbackTitle: string;
}): string {
  if (assessmentId) {
    return activeWorkspaceLabel ?? fallbackTitle;
  }
  return activeAssessmentLabel ?? activeWorkspaceLabel ?? fallbackTitle;
}
