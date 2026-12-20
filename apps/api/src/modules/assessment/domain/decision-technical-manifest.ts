import {
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_RECORD_STATES,
  repositoryDocumentEvidencePayloadSchema,
  repositorySourceEvidenceRequestSchema,
  searchCoverageEvidenceRequestSchema,
  type AssessmentEvidenceType,
  type DecisionTechnicalManifest,
} from "@lcsp/contracts/assessment-domain";
import { canonicalJson, sha256Hex } from "./domain-ids.js";

/** One persisted evidence row as the manifest builder needs it. */
export interface TechnicalManifestEvidence {
  evidenceId: string;
  type: AssessmentEvidenceType;
  state: string;
  repositoryKey: string | null;
  repositoryCommit: string;
  contentSha256: string;
  payload: unknown;
}

export interface TechnicalManifestInput {
  assessmentRuleId: string;
  decisionId: string;
  /** Repository key to pinned commit of the assessment the decision belongs to. */
  pins: Record<string, string>;
  evidence: TechnicalManifestEvidence[];
  factIds: string[];
}

type PositiveEvidence = DecisionTechnicalManifest["positiveEvidence"][number];
type SearchCoverage = DecisionTechnicalManifest["searchCoverage"][number];

interface CoverageAccumulator {
  repositoryKey: string | null;
  scopes: Map<string, { kind: string; path: string }>;
  queries: Set<string>;
  matchedPaths: Set<string>;
  complete: boolean;
}

/**
 * Business purpose: Give manifest collections one deterministic order so equal footprints hash equally.
 * Business rules:
 * - Text is ordered by code unit, never by locale, so the order is identical on every host.
 * Execution flow:
 * 1. Compare two strings and return their relative order.
 * Failure cases:
 * - None: any two strings are comparable.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Business purpose: Order repository-scoped manifest entries, with single-repository assessments (no key) first.
 * Business rules:
 * - An absent repository key sorts as the empty key and never equals a real repository key.
 * Execution flow:
 * 1. Normalize both keys to text and compare them.
 * Failure cases:
 * - None: null keys are valid input.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function compareKey(a: string | null, b: string | null): number {
  return compareText(a ?? "", b ?? "");
}

/**
 * Business purpose: Rebuild the repository identity of a stored evidence row for contract-schema parsing.
 * Business rules:
 * - Request schemas treat an absent key as the only pinned repository; a stored null key must be omitted, never sent as null.
 * Execution flow:
 * 1. Return an empty object for a null key, otherwise the key.
 * Failure cases:
 * - None: null is the legitimate single-repository case.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
function withRepositoryKey(row: TechnicalManifestEvidence) {
  return row.repositoryKey === null ? {} : { repositoryKey: row.repositoryKey };
}

/**
 * Business purpose: Describe what an accepted decision technically relied on and searched, so a later code change can be
 * compared against that footprint without a stored per-decision manifest.
 * Business rules:
 * - Source and document evidence are positive evidence, keeping the original path and the recorded excerpt hash.
 * - Search coverage is merged per repository; it is complete only when no row recorded a known gap and no query was truncated.
 * - Human answers are ignored: a decision with fact dependencies is not reusable anyway.
 * - A payload that fails its contract schema, or evidence that is no longer ACCEPTED, makes the manifest incomplete; a missing
 *   field is never guessed.
 * - The digest covers the technical footprint only, so decision id, repository commits and evidence ids never change it.
 * Execution flow:
 * 1. Skip human answers; flag the manifest incomplete for any non-ACCEPTED evidence row and ignore its content.
 * 2. Parse each remaining payload with the contract schema of its type; a failure flags the manifest incomplete.
 * 3. Collect de-duplicated positive evidence and merge coverage rows per repository key.
 * 4. Sort every collection so the result is independent of row order, then hash the footprint.
 * Failure cases:
 * - Never throws for bad data: invalid or invalidated evidence yields manifestIncomplete=true for the caller to treat as UNKNOWN.
 * Side effects:
 * - Pure function: no persistence, auditing or external actions.
 */
export function buildDecisionTechnicalManifest(
  input: TechnicalManifestInput,
): DecisionTechnicalManifest {
  let manifestIncomplete = false;
  const positive = new Map<string, PositiveEvidence>();
  const coverage = new Map<string, CoverageAccumulator>();

  for (const row of input.evidence) {
    if (row.type === ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER) continue;
    if (row.state !== ASSESSMENT_RECORD_STATES.ACCEPTED) {
      manifestIncomplete = true;
      continue;
    }
    if (row.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE) {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      const parsed = repositorySourceEvidenceRequestSchema.safeParse({
        ...payload,
        type: row.type,
        ...withRepositoryKey(row),
        repositoryCommit: row.repositoryCommit,
        excerptSha256: row.contentSha256,
      });
      if (!parsed.success) {
        manifestIncomplete = true;
        continue;
      }
      const { path, startLine, endLine, excerptSha256 } = parsed.data;
      addPositive(positive, {
        repositoryKey: row.repositoryKey,
        path,
        startLine,
        endLine,
        excerptSha256,
      });
    } else if (row.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT) {
      const parsed = repositoryDocumentEvidencePayloadSchema.safeParse(
        row.payload,
      );
      if (!parsed.success) {
        manifestIncomplete = true;
        continue;
      }
      // A document has no source line range; zero marks "whole original document" rather than inventing lines.
      addPositive(positive, {
        repositoryKey: row.repositoryKey,
        path: parsed.data.path,
        startLine: 0,
        endLine: 0,
        excerptSha256: row.contentSha256,
      });
    } else if (row.type === ASSESSMENT_EVIDENCE_TYPES.OCI_ARTIFACT) {
      // Repository diffs cannot revalidate image contents across releases.
      manifestIncomplete = true;
    } else if (row.type === ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE) {
      const payload = (row.payload ?? {}) as Record<string, unknown>;
      const parsed = searchCoverageEvidenceRequestSchema.safeParse({
        ...payload,
        type: row.type,
        ...withRepositoryKey(row),
        repositoryCommit: row.repositoryCommit,
      });
      if (!parsed.success) {
        manifestIncomplete = true;
        continue;
      }
      mergeCoverage(coverage, row.repositoryKey, parsed.data);
    }
  }

  const positiveEvidence = [...positive.values()].sort(
    (a, b) =>
      compareKey(a.repositoryKey, b.repositoryKey) ||
      compareText(a.path, b.path) ||
      a.startLine - b.startLine ||
      a.endLine - b.endLine ||
      compareText(a.excerptSha256, b.excerptSha256),
  );
  const searchCoverage: SearchCoverage[] = [...coverage.values()]
    .sort((a, b) => compareKey(a.repositoryKey, b.repositoryKey))
    .map((entry) => ({
      repositoryKey: entry.repositoryKey,
      scopes: [...entry.scopes.values()].sort(
        (a, b) => compareText(a.kind, b.kind) || compareText(a.path, b.path),
      ),
      queries: [...entry.queries].sort(compareText),
      matchedPaths: [...entry.matchedPaths].sort(compareText),
      complete: entry.complete,
    }));
  const businessFactIds = [...new Set(input.factIds)].sort(compareText);
  const repositoryCommits = Object.fromEntries(
    Object.entries(input.pins).sort(([a], [b]) => compareText(a, b)),
  );

  const digest = sha256Hex(
    canonicalJson({
      assessmentRuleId: input.assessmentRuleId,
      positiveEvidence,
      searchCoverage,
      businessFactIds,
      manifestIncomplete,
    }),
  );

  return {
    assessmentRuleId: input.assessmentRuleId,
    decisionId: input.decisionId,
    repositoryCommits,
    positiveEvidence,
    searchCoverage,
    businessFactIds,
    manifestIncomplete,
    digest,
  };
}

/**
 * Business purpose: Record one positive evidence location once, however many evidence rows point at it.
 * Business rules:
 * - Two rows with identical repository, path, line range and excerpt hash are the same footprint.
 * Execution flow:
 * 1. Key the entry by its canonical JSON and store it.
 * Failure cases:
 * - None: re-adding an equal entry is a no-op.
 * Side effects:
 * - Mutates only the in-memory map passed by the caller; no persistence.
 */
function addPositive(
  target: Map<string, PositiveEvidence>,
  entry: PositiveEvidence,
): void {
  target.set(canonicalJson(entry), entry);
}

/**
 * Business purpose: Fold one parsed search-coverage record into the per-repository coverage a decision proved.
 * Business rules:
 * - Scopes, queries and matched paths are unions; direct source fallbacks count as matched paths; coverage stays complete only while every row has no known gap and no truncated query.
 * Execution flow:
 * 1. 1. Find or create the repository accumulator. 2. Union scopes, query texts and matched paths. 3. Clear completeness when a gap or truncation is present.
 * Failure cases:
 * - None: the payload is already contract-validated.
 * Side effects:
 * - Mutates only the in-memory accumulator map passed by the caller; no persistence.
 */
function mergeCoverage(
  target: Map<string, CoverageAccumulator>,
  repositoryKey: string | null,
  payload: {
    scopes: Array<{ kind: string; path: string }>;
    queries: Array<{
      query: string;
      truncated: boolean;
      matches?: Array<{ path: string }>;
    }>;
    knownGaps: string[];
    directSourceFallbacks: Array<{ path: string }>;
  },
): void {
  const key = repositoryKey ?? "";
  const entry = target.get(key) ?? {
    repositoryKey,
    scopes: new Map(),
    queries: new Set<string>(),
    matchedPaths: new Set<string>(),
    complete: true,
  };
  for (const scope of payload.scopes) {
    entry.scopes.set(canonicalJson(scope), {
      kind: scope.kind,
      path: scope.path,
    });
  }
  for (const query of payload.queries) {
    entry.queries.add(query.query);
    for (const match of query.matches ?? []) entry.matchedPaths.add(match.path);
  }
  for (const fallback of payload.directSourceFallbacks) {
    entry.matchedPaths.add(fallback.path);
  }
  // The same rule the agent applies to decide whether a search covered its scope.
  if (
    payload.knownGaps.length > 0 ||
    payload.queries.some((query) => query.truncated)
  ) {
    entry.complete = false;
  }
  target.set(key, entry);
}
