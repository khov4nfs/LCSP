import {
  ASSESSMENT_EVIDENCE_TYPES,
  searchCoverageEvidenceRequestSchema,
  SOURCE_EXCERPT_LIMITS,
  type AssessmentSourceExcerpt,
  type AssessmentSourceExcerptQuery,
} from "@lcsp/contracts/assessment-domain";

import { sanitizeAgentStreamText } from "../../../../../platform/runtime-events/agent-stream-sanitizer.js";

export type EvidenceSourceLocation = {
  path: string;
  startLine?: number;
  endLine?: number;
  /** The literal search text, used when the search named a file but no line. */
  searchText?: string;
};

const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const PRIVATE_KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/;

/**
 * Business purpose: Pick the one place in the repository that a piece of evidence recorded.
 * Business rules:
 * - The path and lines come only from the stored payload; the caller supplies positions in its lists, never a path.
 * Execution flow:
 * 1. Source citations give their own range.
 * 2. Search records give the chosen match of the chosen query.
 * 3. Other evidence has no source location.
 * Failure cases:
 * - A malformed payload or a position that was not recorded returns null.
 * Side effects:
 * - Pure parsing of the stored payload.
 */
export function evidenceSourceLocation(
  type: string,
  payload: unknown,
  selection: AssessmentSourceExcerptQuery,
): EvidenceSourceLocation | null {
  const record = (payload ?? {}) as Record<string, unknown>;
  if (type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE) {
    const { path, startLine, endLine } = record;
    return typeof path === "string" &&
      typeof startLine === "number" &&
      typeof endLine === "number"
      ? { path, startLine, endLine }
      : null;
  }
  if (
    type !== ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE ||
    selection.query === undefined ||
    selection.match === undefined
  ) {
    return null;
  }
  const queries = searchCoverageEvidenceRequestSchema.shape.queries.safeParse(
    record.queries,
  );
  const query = queries.success ? queries.data[selection.query] : undefined;
  const match = query?.matches?.[selection.match];
  return query && match ? { ...match, searchText: query.query } : null;
}

/**
 * Business purpose: Show the lines a piece of evidence pointed at, with a little context and without credentials.
 * Business rules:
 * - At most the contract's line count and line length are returned; credential values and private key blocks are hidden.
 * - A location without a line is placed at the first line containing the search text, and left unhighlighted when none does.
 * Execution flow:
 * 1. Split the file and hide credentials.
 * 2. Place the highlight.
 * 3. Return the highlighted lines with surrounding context.
 * Failure cases:
 * - A binary file or a start line past the end of the file returns null.
 * Side effects:
 * - Pure; the file text is neither stored nor logged.
 */
export function sourceExcerptOf(
  content: string,
  location: EvidenceSourceLocation,
): Pick<AssessmentSourceExcerpt, "firstLine" | "highlight" | "lines"> | null {
  if (content.includes("\u0000")) return null;
  const all = content.split(/\r?\n/);
  if (all.length > 1 && all.at(-1) === "") all.pop();

  let start = location.startLine ?? null;
  if (start === null && location.searchText) {
    const found = all.findIndex((line) => line.includes(location.searchText!));
    start = found >= 0 ? found + 1 : null;
  }
  if (start !== null && start > all.length) return null;
  const end =
    start === null
      ? null
      : Math.min(Math.max(location.endLine ?? start, start), all.length);

  const context = SOURCE_EXCERPT_LIMITS.CONTEXT_LINES;
  const firstLine = Math.max(1, (start ?? 1) - context);
  const lastLine = Math.min(
    all.length,
    (end ?? SOURCE_EXCERPT_LIMITS.MAX_LINES / 3) + context,
    firstLine + SOURCE_EXCERPT_LIMITS.MAX_LINES - 1,
  );

  let inPrivateKey = false;
  const lines = all
    .map((line) => {
      if (PRIVATE_KEY_BEGIN.test(line)) inPrivateKey = true;
      const hidden = inPrivateKey;
      if (PRIVATE_KEY_END.test(line)) inPrivateKey = false;
      return hidden ? "[REDACTED]" : line;
    })
    .slice(firstLine - 1, lastLine)
    .map((line) =>
      (sanitizeAgentStreamText(line) ?? "").slice(
        0,
        SOURCE_EXCERPT_LIMITS.MAX_LINE_LENGTH,
      ),
    );

  return {
    firstLine,
    highlight:
      start === null || end === null
        ? null
        : { startLine: start, endLine: Math.min(end, lastLine) },
    lines,
  };
}
