import { z } from "zod";

/**
 * API <-> agent-runtime boundary for the Graphify code-impact analysis of one repository commit range.
 *
 * The API enqueues {@link CODE_IMPACT_GRAPH_COMMAND} through the transactional outbox; the Python worker downloads the
 * BASE and TARGET commit archives through the analysis-scoped worker archive endpoint
 * (`GET /internal/code-impact-analyses/:analysisId/archive/:side?ownerId=`, side in {@link CODE_IMPACT_ARCHIVE_SIDES}),
 * extracts one graph per side, runs the candidate-impact analysis and posts
 * {@link codeImpactGraphResultRequestSchema} back to `POST /internal/code-impact-analyses/:analysisId/result`.
 * The target commit of a reassessment preview has no repository snapshot yet, so the archives are read through the
 * owner's repository connection recorded on the analysis row instead of a snapshot/scan-job pair.
 */
export const CODE_IMPACT_GRAPH_COMMAND =
  "command.assessment.code-impact-graph.v1";

/**
 * Maximum changed files carried by one command. Equal to the provider Compare cap: a larger change set is already
 * incomplete (FILE_LIMIT_REACHED), so the API never asks the worker to analyse a truncated list.
 */
export const CODE_IMPACT_GRAPH_MAX_FILES = 300;

/** Persisted lifecycle of one analysis row. A worker failure is stored as UNRESOLVED (FAILED is reserved). */
export const CODE_IMPACT_ANALYSIS_STATUSES = {
  REQUESTED: "REQUESTED",
  RESOLVED: "RESOLVED",
  UNRESOLVED: "UNRESOLVED",
  FAILED: "FAILED",
} as const;
export type CodeImpactAnalysisStatus =
  (typeof CODE_IMPACT_ANALYSIS_STATUSES)[keyof typeof CODE_IMPACT_ANALYSIS_STATUSES];

/** What the graph analysis concluded: only RESOLVED may narrow the conservative policy. */
export const CODE_IMPACT_GRAPH_RESULT_STATUSES = {
  RESOLVED: "RESOLVED",
  UNRESOLVED: "UNRESOLVED",
} as const;
export type CodeImpactGraphResultStatus =
  (typeof CODE_IMPACT_GRAPH_RESULT_STATUSES)[keyof typeof CODE_IMPACT_GRAPH_RESULT_STATUSES];

/** How the worker run ended: a completed analysis carries a result, a failed one only a failure code. */
export const CODE_IMPACT_GRAPH_OUTCOMES = {
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
} as const;
export type CodeImpactGraphOutcome =
  (typeof CODE_IMPACT_GRAPH_OUTCOMES)[keyof typeof CODE_IMPACT_GRAPH_OUTCOMES];

/** Per-file change status in the command, matching the graph analysis' side selection. */
export const CODE_IMPACT_FILE_STATUSES = {
  ADDED: "ADDED",
  MODIFIED: "MODIFIED",
  REMOVED: "REMOVED",
  RENAMED: "RENAMED",
} as const;
export type CodeImpactFileStatus =
  (typeof CODE_IMPACT_FILE_STATUSES)[keyof typeof CODE_IMPACT_FILE_STATUSES];

/** Why an analysis could not produce a result; every one of them is stored as UNRESOLVED. */
export const CODE_IMPACT_GRAPH_FAILURE_CODES = {
  INVALID_COMMAND: "INVALID_COMMAND",
  HYDRATION_FAILED: "HYDRATION_FAILED",
  SOURCE_COVERAGE_LIMITED: "SOURCE_COVERAGE_LIMITED",
  GRAPH_EXTRACTION_FAILED: "GRAPH_EXTRACTION_FAILED",
  ANALYSIS_FAILED: "ANALYSIS_FAILED",
  CHANGE_SET_INCOMPLETE: "CHANGE_SET_INCOMPLETE",
  CHANGE_SET_TOO_LARGE: "CHANGE_SET_TOO_LARGE",
} as const;
export type CodeImpactGraphFailureCode =
  (typeof CODE_IMPACT_GRAPH_FAILURE_CODES)[keyof typeof CODE_IMPACT_GRAPH_FAILURE_CODES];

/** Which commit of the analysed range the worker archive endpoint streams. */
export const CODE_IMPACT_ARCHIVE_SIDES = {
  BASE: "BASE",
  TARGET: "TARGET",
} as const;
export type CodeImpactArchiveSide =
  (typeof CODE_IMPACT_ARCHIVE_SIDES)[keyof typeof CODE_IMPACT_ARCHIVE_SIDES];

export const CODE_IMPACT_GRAPH_ERROR_CODES = {
  REQUEST_INVALID: "CODE_IMPACT_GRAPH_REQUEST_INVALID",
  ANALYSIS_NOT_FOUND: "CODE_IMPACT_ANALYSIS_NOT_FOUND",
  ANALYSIS_ALREADY_COMPLETED: "CODE_IMPACT_ANALYSIS_ALREADY_COMPLETED",
  /** The analysis has no usable ACTIVE connection of its owner to the repository any more. */
  ARCHIVE_UNAVAILABLE: "CODE_IMPACT_ARCHIVE_UNAVAILABLE",
} as const;
export type CodeImpactGraphErrorCode =
  (typeof CODE_IMPACT_GRAPH_ERROR_CODES)[keyof typeof CODE_IMPACT_GRAPH_ERROR_CODES];

const MAX_PATH = 4096;
const MAX_REASON = 1000;
const MAX_RESULT_FILES = 200_000;
const DIGEST = /^sha256:[0-9a-f]{64}$/u;

/**
 * One side of the commit range. The worker reads its archive from the analysis-scoped archive endpoint, which resolves
 * the commit from the stored analysis row; the commit here lets the worker verify the delivered archive.
 */
export const codeImpactCommitRefSchema = z.strictObject({
  commitSha: z.string().regex(/^[0-9a-fA-F]{40,64}$/u),
});
export type CodeImpactCommitRef = z.infer<typeof codeImpactCommitRefSchema>;

/** `[start, count]` hunk; count 0 is a pure insertion/deletion point. */
const lineRangeSchema = z.tuple([
  z.number().int().min(0),
  z.number().int().min(0),
]);

export const codeImpactChangedFileSchema = z.strictObject({
  path: z.string().min(1).max(MAX_PATH),
  status: z.enum(CODE_IMPACT_FILE_STATUSES),
  oldPath: z.string().min(1).max(MAX_PATH).nullable(),
  /** New-side hunks; empty means the whole file. */
  ranges: z.array(lineRangeSchema),
  /** Old-side hunks; empty means the whole file. */
  oldRanges: z.array(lineRangeSchema),
});
export type CodeImpactChangedFile = z.infer<typeof codeImpactChangedFileSchema>;

/** Business fields of the outbox command (the outbox adds schemaVersion, correlationId, actor and idempotencyKey). */
export const codeImpactGraphCommandSchema = z.strictObject({
  analysisId: z.uuid(),
  ownerId: z.string().min(1),
  repositoryKey: z.string().min(1),
  changeSetDigest: z.string().min(1),
  sourcePathPrefix: z.string().min(1).nullable(),
  base: codeImpactCommitRefSchema,
  target: codeImpactCommitRefSchema,
  files: z.array(codeImpactChangedFileSchema).max(CODE_IMPACT_GRAPH_MAX_FILES),
});
export type CodeImpactGraphCommand = z.infer<
  typeof codeImpactGraphCommandSchema
>;

const impactFileSchema = z.strictObject({
  repositoryKey: z.string().min(1).optional(),
  path: z.string().min(1).max(MAX_PATH),
});

/** Mirrors the Python `analyze_impact` output exactly. */
export const codeImpactGraphResultSchema = z.strictObject({
  status: z.enum(CODE_IMPACT_GRAPH_RESULT_STATUSES),
  affectedFiles: z.array(impactFileSchema).max(MAX_RESULT_FILES),
  unresolvedFiles: z
    .array(
      impactFileSchema.extend({ reason: z.string().min(1).max(MAX_REASON) }),
    )
    .max(MAX_RESULT_FILES),
  truncated: z.boolean(),
  digest: z.string().regex(DIGEST),
});
export type CodeImpactGraphResult = z.infer<typeof codeImpactGraphResultSchema>;

/** Body the worker posts back. `ownerId` is re-checked against the stored analysis row. */
export const codeImpactGraphResultRequestSchema = z.discriminatedUnion(
  "outcome",
  [
    z.strictObject({
      ownerId: z.string().min(1),
      outcome: z.literal(CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED),
      result: codeImpactGraphResultSchema,
      graphIdentity: z.string().min(1).max(300).nullable(),
    }),
    z.strictObject({
      ownerId: z.string().min(1),
      outcome: z.literal(CODE_IMPACT_GRAPH_OUTCOMES.FAILED),
      failureCode: z.enum(CODE_IMPACT_GRAPH_FAILURE_CODES),
    }),
  ],
);
export type CodeImpactGraphResultRequest = z.infer<
  typeof codeImpactGraphResultRequestSchema
>;

/** Shape stored in `CodeImpactAnalysis.result`: the analysis result plus the failure that replaced it, if any. */
export const codeImpactStoredResultSchema = codeImpactGraphResultSchema.extend({
  failureCode: z.enum(CODE_IMPACT_GRAPH_FAILURE_CODES).nullable(),
});
export type CodeImpactStoredResult = z.infer<
  typeof codeImpactStoredResultSchema
>;
