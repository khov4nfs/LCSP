import { assessmentActivityToolCategoryOf } from "@lcsp/contracts/assessment";
import { copy } from "./conversation-copy";

/** One recorded match, addressed by its position in the stored record. */
export type SearchEvidenceLocation = {
  query: number;
  match: number;
  path: string;
  startLine?: number;
  endLine?: number;
};

export type SearchEvidenceSummary = {
  scopes: string[];
  found: Array<{
    label: string;
    resultCount: number;
    /** Only when the record kept where the search matched. */
    locations?: SearchEvidenceLocation[];
  }>;
  empty: string[];
};

const WHOLE_REPOSITORY_SCOPES: ReadonlySet<string> = new Set([
  "",
  ".",
  "./",
  "/",
]);

type QueryEntry = {
  tool: string;
  query: string;
  resultCount?: unknown;
  matches?: unknown;
};

/**
 * Business purpose: Decide whether a recorded search-coverage entry is well-formed enough to be shown to the customer.
 *
 * Business rules:
 * - Only objects that carry a text tool and a text query describe a real search; anything else (legacy strings, nulls) is not shown.
 *
 * Execution flow:
 * 1. Reject non-objects and null.
 * 2. Accept the entry only when both the tool and the query are text.
 *
 * Failure cases:
 * - A malformed entry returns false so the caller skips it; nothing throws.
 *
 * Side effects:
 * - Pure and read-only; nothing is stored or sent.
 */
function isQueryEntry(value: unknown): value is QueryEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.tool === "string" && typeof entry.query === "string";
}

/**
 * Business purpose:
 * List the places in code a recorded search pointed at, so the customer can open each one.
 *
 * Business rules:
 * - Only entries with a text path are shown.
 * - Positions refer to the stored list, so the server reads the same location the customer opened.
 *
 * Execution flow:
 * 1. Walk the stored matches in order.
 * 2. Keep the readable ones with their original index and line range.
 *
 * Failure cases:
 * - A missing or malformed list yields no location.
 *
 * Side effects:
 * - Pure and read-only.
 */
function recordedLocations(
  matches: unknown,
  query: number,
): SearchEvidenceLocation[] {
  if (!Array.isArray(matches)) return [];
  return matches.flatMap((value: unknown, match) => {
    const entry = (value ?? {}) as Record<string, unknown>;
    if (typeof entry.path !== "string") return [];
    return [
      {
        query,
        match,
        path: entry.path,
        ...(typeof entry.startLine === "number"
          ? { startLine: entry.startLine }
          : {}),
        ...(typeof entry.endLine === "number"
          ? { endLine: entry.endLine }
          : {}),
      },
    ];
  });
}

/**
 * Business purpose: Turn the raw search coverage recorded for a finding into a short, customer-readable summary of what was searched and what was found.
 *
 * Business rules:
 * - A repository-root scope ("." or empty text) is shown as the whole repository; other scopes are shown as recorded and duplicates are removed. A scope that is missing or not text is dropped, never presented as the whole repository.
 * - The raw tool name is never shown: each query is described by its customer-safe category phrase and its search text; when the recorded search text is just the tool name, only the category phrase is used.
 * - Queries with results are listed with their counts; queries with no results are collected separately so they can be collapsed.
 *
 * Execution flow:
 * 1. Normalize and de-duplicate the scopes, keeping only text values.
 * 2. Keep only well-formed query entries, resolve each tool to its category phrase and build its label.
 * 3. Split the labels into queries that found something and queries that found nothing, preserving order.
 *
 * Failure cases:
 * - Missing input, malformed entries, unknown tools or missing/negative result counts never throw: a malformed entry is skipped, an unknown tool uses the generic phrase and an unusable count counts as no results.
 *
 * Side effects:
 * - Pure and read-only: it reads the active locale for copy and returns a new object; nothing is stored or sent.
 */
export function summarizeSearchEvidence(input: {
  scopes: readonly unknown[] | null;
  queries: readonly unknown[] | null;
}): SearchEvidenceSummary {
  const scopes: string[] = [];
  for (const scope of input.scopes ?? []) {
    if (typeof scope !== "string") continue;
    const text = WHOLE_REPOSITORY_SCOPES.has(scope.trim())
      ? copy("decision.searchScopeWholeRepository")
      : scope;
    if (!scopes.includes(text)) scopes.push(text);
  }
  const found: SearchEvidenceSummary["found"] = [];
  const empty: string[] = [];
  for (const [queryIndex, entry] of (input.queries ?? []).entries()) {
    if (!isQueryEntry(entry)) continue;
    const toolPhrase = copy(
      `work.technicalToolCategories.${assessmentActivityToolCategoryOf(entry.tool)}`,
    );
    // A query that only repeats the tool name would print an internal identifier, so use the phrase alone.
    const label =
      entry.query.trim() === entry.tool.trim()
        ? toolPhrase
        : copy("decision.searchQueryLabel", {
            tool: toolPhrase,
            query: entry.query,
          });
    const resultCount =
      typeof entry.resultCount === "number" &&
      Number.isFinite(entry.resultCount)
        ? Math.max(0, Math.trunc(entry.resultCount))
        : 0;
    const locations = recordedLocations(entry.matches, queryIndex);
    if (resultCount > 0)
      found.push({
        label,
        resultCount,
        ...(locations.length ? { locations } : {}),
      });
    else empty.push(label);
  }
  return { scopes, found, empty };
}
