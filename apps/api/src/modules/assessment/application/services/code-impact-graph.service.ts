import { randomUUID } from "node:crypto";

import { HttpStatus, Injectable } from "@nestjs/common";
import {
  CODE_IMPACT_ANALYSIS_STATUSES,
  CODE_IMPACT_GRAPH_COMMAND,
  CODE_IMPACT_GRAPH_ERROR_CODES,
  CODE_IMPACT_GRAPH_FAILURE_CODES,
  CODE_IMPACT_GRAPH_MAX_FILES,
  CODE_IMPACT_GRAPH_OUTCOMES,
  CODE_IMPACT_GRAPH_RESULT_STATUSES,
  GRAPH_IMPACT_STATUSES,
  codeImpactStoredResultSchema,
  type CodeImpactAnalysisStatus,
  type CodeImpactChangedFile,
  type CodeImpactGraphCommand,
  type CodeImpactGraphFailureCode,
  type CodeImpactGraphResultRequest,
  type CodeImpactStoredResult,
  type GraphImpactStatus,
  type ReassessmentPlanPayload,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_REDACTION_STATUSES,
} from "@lcsp/contracts/audit";
import {
  OUTBOX_AGGREGATE_TYPES,
  buildOutboxMessageInput,
} from "@lcsp/contracts/outbox";
import {
  CodeImpactAnalysisStatus as PrismaCodeImpactAnalysisStatus,
  type CodeImpactAnalysis,
  type Prisma,
} from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import type { GraphImpactResult } from "../../domain/code-impact.js";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import { classifiableFiles } from "./reassessment-code-impact.service.js";
import { reassessmentCodeProjectionChanged } from "./reassessment-legal-problems.js";

/** Audit actor recorded on the outbox command: the platform asks, not a person. */
const CODE_IMPACT_GRAPH_ACTOR = {
  id: "code-impact-graph",
  type: AUDIT_ACTOR_TYPES.system,
} as const;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Contract status to Prisma enum, translated only at this persistence boundary. */
const TO_PRISMA_STATUS: Record<
  CodeImpactAnalysisStatus,
  PrismaCodeImpactAnalysisStatus
> = {
  [CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED]:
    PrismaCodeImpactAnalysisStatus.REQUESTED,
  [CODE_IMPACT_ANALYSIS_STATUSES.RESOLVED]:
    PrismaCodeImpactAnalysisStatus.RESOLVED,
  [CODE_IMPACT_ANALYSIS_STATUSES.UNRESOLVED]:
    PrismaCodeImpactAnalysisStatus.UNRESOLVED,
  [CODE_IMPACT_ANALYSIS_STATUSES.FAILED]: PrismaCodeImpactAnalysisStatus.FAILED,
};

const FROM_PRISMA_STATUS: Record<
  PrismaCodeImpactAnalysisStatus,
  CodeImpactAnalysisStatus
> = {
  [PrismaCodeImpactAnalysisStatus.REQUESTED]:
    CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED,
  [PrismaCodeImpactAnalysisStatus.RESOLVED]:
    CODE_IMPACT_ANALYSIS_STATUSES.RESOLVED,
  [PrismaCodeImpactAnalysisStatus.UNRESOLVED]:
    CODE_IMPACT_ANALYSIS_STATUSES.UNRESOLVED,
  [PrismaCodeImpactAnalysisStatus.FAILED]: CODE_IMPACT_ANALYSIS_STATUSES.FAILED,
};

/** What a caller asks to analyse: one repository's stored change set and the owner's connection to read both commits. */
export interface CodeImpactGraphRequestInput {
  ownerId: string;
  /** The base assessment the plan is computed for; the outbox command is attributed to it. */
  assessmentId: string;
  /** The stored change set; its repositoryKey, commits and digest form the cache key. */
  changeSet: RepositoryChangeSet;
  sourcePathPrefix: string | null;
  /** The owner's connection the worker archive endpoint leases to stream the base and target commits. */
  connectionId: string;
  repositoryFullName: string;
  correlationId: string;
}

/** Cached or pending graph impact for one repository. `graph` is null exactly while PENDING. */
export interface CodeImpactGraphLookup {
  analysisId: string;
  status: GraphImpactStatus;
  graph: GraphImpactResult | null;
  failureCode: CodeImpactGraphFailureCode | null;
}

/** Owns the graph impact analysis cache and its worker command; it never touches a plan (Task B3 wires it in). */
@Injectable()
export class CodeImpactGraphService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxRepository,
  ) {}

  /**
   * Business purpose: Give the reassessment plan the graph-narrowed impact of a code change when it is already known,
   * and otherwise ask the agent runtime to compute it exactly once, so a later preview gets the narrowed plan.
   *
   * Business rules:
   * - Results are owner-scoped and keyed by (owner, repository, base commit, target commit, change-set digest); one
   *   row and one outbox command exist per key, however often or concurrently it is requested.
   * - A RESOLVED or UNRESOLVED row is final and returned from the cache; a REQUESTED row is reported PENDING and not
   *   re-enqueued.
   * - The row records the owner's connection to the repository; the worker reads the base and target commits through
   *   the analysis-scoped archive endpoint, which re-checks that connection (the target commit has no snapshot yet).
   * - An incomplete change set, or one with more files than the Compare cap, cannot be narrowed by a graph: it is
   *   stored UNRESOLVED immediately and no command is sent.
   *
   * Execution flow:
   * 1. Return the cached row when one exists for the key.
   * 2. In one transaction insert the row if absent (REQUESTED, or UNRESOLVED for an unanalysable change set) and
   *    re-read it; when it is REQUESTED, enqueue `command.assessment.code-impact-graph.v1` with the key as idempotency
   *    key.
   * 3. Return PENDING, or the stored RESOLVED/UNRESOLVED result.
   *
   * Failure cases:
   * - Database or outbox failures roll back both the row and the command; the caller may retry.
   *
   * Side effects:
   * - May insert one CodeImpactAnalysis row and one outbox command in the same transaction; no network calls.
   */
  async requestOrGet(
    input: CodeImpactGraphRequestInput,
  ): Promise<CodeImpactGraphLookup> {
    const { changeSet } = input;
    const key = {
      ownerId: input.ownerId,
      repositoryKey: changeSet.repositoryKey,
      baseCommit: changeSet.baseCommit,
      targetCommit: changeSet.targetCommit,
      changeSetDigest: changeSet.digest,
    };
    const cached = await this.prisma.codeImpactAnalysis.findUnique({
      where: {
        ownerId_repositoryKey_baseCommit_targetCommit_changeSetDigest: key,
      },
    });
    if (cached) return codeImpactLookup(cached);

    const files = commandFiles(changeSet);
    const immediateFailure = !changeSet.complete
      ? CODE_IMPACT_GRAPH_FAILURE_CODES.CHANGE_SET_INCOMPLETE
      : files.length > CODE_IMPACT_GRAPH_MAX_FILES
        ? CODE_IMPACT_GRAPH_FAILURE_CODES.CHANGE_SET_TOO_LARGE
        : null;

    return this.prisma.$transaction(async (tx) => {
      const id = randomUUID();
      const now = new Date();
      const failed = immediateFailure
        ? failureResult(id, immediateFailure)
        : null;
      await tx.codeImpactAnalysis.createMany({
        data: [
          {
            id,
            ...key,
            sourcePathPrefix: input.sourcePathPrefix,
            connectionId: input.connectionId,
            repositoryFullName: input.repositoryFullName,
            status:
              TO_PRISMA_STATUS[
                failed
                  ? CODE_IMPACT_ANALYSIS_STATUSES.UNRESOLVED
                  : CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED
              ],
            ...(failed
              ? {
                  result: failed,
                  resultDigest: failed.digest,
                  completedAt: now,
                }
              : {}),
            requestedAt: now,
          },
        ],
        skipDuplicates: true,
      });
      const row = await tx.codeImpactAnalysis.findUniqueOrThrow({
        where: {
          ownerId_repositoryKey_baseCommit_targetCommit_changeSetDigest: key,
        },
      });
      if (
        FROM_PRISMA_STATUS[row.status] ===
        CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED
      ) {
        const command: CodeImpactGraphCommand = {
          analysisId: row.id,
          ownerId: input.ownerId,
          repositoryKey: changeSet.repositoryKey,
          changeSetDigest: changeSet.digest,
          sourcePathPrefix: input.sourcePathPrefix,
          base: { commitSha: changeSet.baseCommit },
          target: { commitSha: changeSet.targetCommit },
          files,
        };
        await this.outbox.enqueue(
          buildOutboxMessageInput({
            aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
            aggregateId: input.assessmentId,
            eventType: CODE_IMPACT_GRAPH_COMMAND,
            correlationId: input.correlationId,
            causationId: row.id,
            actor: CODE_IMPACT_GRAPH_ACTOR,
            result: CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED,
            redactionStatus: AUDIT_REDACTION_STATUSES.none,
            idempotencyKey: idempotencyKey(key),
            payload: command,
          }),
          tx,
        );
      }
      return codeImpactLookup(row);
    });
  }

  /**
   * Business purpose: Store what the agent runtime found for one analysis so every later preview of the same change
   * reuses it instead of re-running the graph.
   *
   * Business rules:
   * - The worker must name the owner of the analysis; an unknown id or another owner's row is indistinguishable
   *   (404), so one tenant cannot probe or overwrite another's results.
   * - A completed analysis stores the worker's RESOLVED/UNRESOLVED result as-is; a failed run is stored as UNRESOLVED
   *   with its failure code, because a missing analysis must never narrow impact.
   * - A row is written once: the first result wins. Replaying the same result is accepted; a different result for a
   *   completed row is rejected (409), so a plan that pinned the digest can trust it.
   *
   * Execution flow:
   * 1. Load the row by id and check the owner.
   * 2. Build the stored result and its digest from the worker outcome.
   * 3. Complete the row only while it is still REQUESTED.
   * 4. On a lost race, accept an identical replay or reject a different result.
   *
   * Failure cases:
   * - CODE_IMPACT_ANALYSIS_NOT_FOUND (404) for an unknown id, a malformed id or an owner mismatch.
   * - CODE_IMPACT_ANALYSIS_ALREADY_COMPLETED (409) when the row already holds a different result.
   *
   * Side effects:
   * - Updates at most one CodeImpactAnalysis row (status, result, digests, completion time); no outbox or audit write.
   */
  async recordResult(input: {
    analysisId: string;
    body: CodeImpactGraphResultRequest;
    correlationId: string;
  }): Promise<CodeImpactGraphLookup> {
    if (!UUID_PATTERN.test(input.analysisId))
      throw analysisNotFound(input.correlationId);
    const row = await this.prisma.codeImpactAnalysis.findUnique({
      where: { id: input.analysisId },
    });
    if (!row || row.ownerId !== input.body.ownerId)
      throw analysisNotFound(input.correlationId);

    const stored: CodeImpactStoredResult =
      input.body.outcome === CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED
        ? { ...input.body.result, failureCode: null }
        : failureResult(row.id, input.body.failureCode);
    const graphIdentity =
      input.body.outcome === CODE_IMPACT_GRAPH_OUTCOMES.COMPLETED
        ? input.body.graphIdentity
        : null;
    const status =
      stored.status === CODE_IMPACT_GRAPH_RESULT_STATUSES.RESOLVED
        ? CODE_IMPACT_ANALYSIS_STATUSES.RESOLVED
        : CODE_IMPACT_ANALYSIS_STATUSES.UNRESOLVED;
    const updated = await this.prisma.codeImpactAnalysis.updateMany({
      where: {
        id: row.id,
        ownerId: row.ownerId,
        status: TO_PRISMA_STATUS[CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED],
      },
      data: {
        status: TO_PRISMA_STATUS[status],
        result: stored,
        resultDigest: stored.digest,
        graphIdentity,
        completedAt: new Date(),
      },
    });
    const current = await this.prisma.codeImpactAnalysis.findUniqueOrThrow({
      where: { id: row.id },
    });
    if (updated.count === 0 && current.resultDigest !== stored.digest) {
      throw problemException(
        CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_ALREADY_COMPLETED,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }
    return codeImpactLookup(current);
  }
}

/**
 * Business purpose: Re-read the graph analyses a plan's code verdicts were narrowed with, so a reassessment executes
 * exactly the graph result the customer confirmed (D5 applied to the Stage B graph).
 *
 * Business rules:
 * - Only repositories pinned with a concluded graph (RESOLVED or UNRESOLVED) are checked; NOT_REQUESTED and PENDING
 *   repositories used the conservative policy, which no later graph result can make less safe.
 * - The owner's row is found by its range key (owner, repository, pinned commits, pinned change-set digest); its status
 *   and result digest must equal what the plan pinned. Rows are write-once, so a difference means the row is missing
 *   or was altered.
 * - A plan without code impact needs no check.
 *
 * Execution flow:
 * 1. For each concluded pinned repository, read the owner's row by range key.
 * 2. Compare the stored status and digest with the plan and collect the repositories that drifted.
 *
 * Failure cases:
 * - Never throws for data problems: drifted repository keys are returned so confirm can reject (409) and seed can
 *   fall back to Root.
 *
 * Side effects:
 * - Read-only queries of CodeImpactAnalysis.
 */
export async function readPinnedCodeImpactAnalyses(
  db: Pick<Prisma.TransactionClient, "codeImpactAnalysis">,
  input: { payload: ReassessmentPlanPayload; ownerId: string },
): Promise<{ intact: boolean; driftedRepositoryKeys: Set<string> }> {
  const drifted = new Set<string>();
  const codeImpact = input.payload.codeImpact;
  if (!codeImpact) return { intact: true, driftedRepositoryKeys: drifted };
  const repositories = new Map(
    input.payload.repositories.map((repository) => [
      repository.repositoryKey,
      repository,
    ]),
  );
  for (const pinned of codeImpact.repositories) {
    if (
      pinned.graphImpactStatus !== GRAPH_IMPACT_STATUSES.RESOLVED &&
      pinned.graphImpactStatus !== GRAPH_IMPACT_STATUSES.UNRESOLVED
    ) {
      continue;
    }
    const repository = repositories.get(pinned.repositoryKey);
    const row = repository
      ? await db.codeImpactAnalysis.findUnique({
          where: {
            ownerId_repositoryKey_baseCommit_targetCommit_changeSetDigest: {
              ownerId: input.ownerId,
              repositoryKey: pinned.repositoryKey,
              baseCommit: repository.previousCommit.toLowerCase(),
              targetCommit: repository.targetCommit.toLowerCase(),
              changeSetDigest: pinned.changeSetDigest,
            },
          },
        })
      : null;
    const lookup = row ? codeImpactLookup(row) : null;
    if (
      !lookup ||
      lookup.status !== pinned.graphImpactStatus ||
      (lookup.graph?.digest ?? null) !== pinned.graphImpactDigest
    ) {
      drifted.add(pinned.repositoryKey);
    }
  }
  return { intact: drifted.size === 0, driftedRepositoryKeys: drifted };
}

/**
 * Business purpose: Refuse to create a reassessment whose code verdicts were narrowed by a graph result that is no
 * longer the stored one.
 * Business rules:
 * - Same comparison as readPinnedCodeImpactAnalyses; any drift rejects the whole confirmation.
 * Execution flow:
 * 1. Re-read the pinned analyses and throw on drift.
 * Failure cases:
 * - REASSESSMENT_CODE_PROJECTION_CHANGED (409) when a pinned analysis is missing or differs.
 * Side effects:
 * - Read-only queries of CodeImpactAnalysis.
 */
export async function assertPinnedCodeImpactAnalyses(
  db: Pick<Prisma.TransactionClient, "codeImpactAnalysis">,
  input: {
    payload: ReassessmentPlanPayload;
    ownerId: string;
    correlationId: string;
  },
): Promise<void> {
  if (!(await readPinnedCodeImpactAnalyses(db, input)).intact) {
    throw reassessmentCodeProjectionChanged(input.correlationId);
  }
}

/**
 * Business purpose: Hand the worker exactly the changed files of the stored change set with the line ranges the graph
 * needs to pick the touched functions.
 * Business rules:
 * - Statuses come from the same mapping the classifier uses (copy = added, type change = modified).
 * - New-side hunks select new-graph nodes and old-side hunks old-graph nodes; a file without hunks (binary,
 *   unpatched, type change, identical rename) is sent without ranges, which the graph treats as the whole file.
 * Execution flow:
 * 1. Group the change set's hunks by path.
 * 2. Map every classifiable file to the command shape, in path order.
 * Failure cases:
 * - None: an empty change set yields an empty list.
 * Side effects:
 * - Pure function.
 */
export function commandFiles(
  changeSet: RepositoryChangeSet,
): CodeImpactChangedFile[] {
  const hunks = new Map<
    string,
    Array<{ old: [number, number]; new: [number, number] }>
  >();
  for (const range of changeSet.changedRanges) {
    const list = hunks.get(range.path) ?? [];
    list.push({
      old: [range.oldStart, range.oldLines],
      new: [range.newStart, range.newLines],
    });
    hunks.set(range.path, list);
  }
  return classifiableFiles(changeSet).map((file) => {
    const fileHunks = file.patchAvailable ? (hunks.get(file.path) ?? []) : [];
    return {
      path: file.path,
      status: file.status,
      oldPath: file.oldPath ?? null,
      ranges: fileHunks.map((hunk) => hunk.new),
      oldRanges: fileHunks.map((hunk) => hunk.old),
    };
  });
}

/**
 * Business purpose: Answer an unknown, malformed or foreign analysis id the same way, so a worker cannot learn whether
 * another owner's analysis exists.
 * Business rules:
 * - Always 404 with CODE_IMPACT_ANALYSIS_NOT_FOUND; the HTTP status equals problem.status.
 * Execution flow:
 * 1. Build the problem exception for the request's correlation id.
 * Failure cases:
 * - Cannot fail; it only constructs the exception the caller throws.
 * Side effects:
 * - Pure function.
 */
export function analysisNotFound(correlationId: string) {
  return problemException(
    CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_NOT_FOUND,
    correlationId,
    { status: HttpStatus.NOT_FOUND },
  );
}

/**
 * Business purpose: Attribute a result file to its repository, since a single-repository analysis omits the key.
 * Business rules:
 * - A key reported by the worker wins; otherwise the analysis row's repository applies.
 * Execution flow:
 * 1. Return the path with the resolved repository key.
 * Failure cases:
 * - Cannot fail: a missing worker key always falls back to the row's repository.
 * Side effects:
 * - Pure function.
 */
function keyedFile(
  file: { repositoryKey?: string; path: string },
  repositoryKey: string,
) {
  return {
    repositoryKey: file.repositoryKey ?? repositoryKey,
    path: file.path,
  };
}

/**
 * Business purpose: Record a run that produced no analysis as an explicit unresolved result, so the plan falls back
 * to the conservative policy and the reason stays visible.
 * Business rules:
 * - Nothing is affected or resolved; the digest binds the analysis id and the failure code.
 * Execution flow:
 * 1. Build the empty UNRESOLVED result and digest it.
 * Failure cases:
 * - Cannot fail: every failure code maps to the same empty UNRESOLVED shape.
 * Side effects:
 * - Pure function.
 */
function failureResult(
  analysisId: string,
  failureCode: CodeImpactGraphFailureCode,
): CodeImpactStoredResult {
  return {
    status: CODE_IMPACT_GRAPH_RESULT_STATUSES.UNRESOLVED,
    affectedFiles: [],
    unresolvedFiles: [],
    truncated: false,
    digest: `sha256:${sha256Hex(canonicalJson({ analysisId, failureCode }))}`,
    failureCode,
  };
}

/**
 * Business purpose: Make the worker command for one analysis unique, so retries and concurrent previews never ask the
 * agent runtime twice.
 * Business rules:
 * - The key is derived from the cache key alone (owner, repository, commits, change-set digest), never from the
 *   request's correlation id.
 * Execution flow:
 * 1. Hash the canonical cache key and prefix it with the command name.
 * Failure cases:
 * - Cannot fail for string inputs.
 * Side effects:
 * - Pure function.
 */
function idempotencyKey(key: {
  ownerId: string;
  repositoryKey: string;
  baseCommit: string;
  targetCommit: string;
  changeSetDigest: string;
}): string {
  return `${CODE_IMPACT_GRAPH_COMMAND}:${sha256Hex(canonicalJson(key))}`;
}

/**
 * Business purpose: Present a stored analysis row as the graph impact the code-impact policy consumes.
 * Business rules:
 * - REQUESTED is PENDING (no graph yet). RESOLVED keeps its files; anything else (UNRESOLVED, the reserved FAILED, or
 *   a stored result that no longer parses) is UNRESOLVED, which can never narrow impact.
 * - Files without a repository key belong to the row's repository.
 * Execution flow:
 * 1. Map the status, parse the stored result, and fill repository keys.
 * Failure cases:
 * - An unparsable stored result degrades to an empty UNRESOLVED graph instead of throwing.
 * Side effects:
 * - Pure function.
 */
export function codeImpactLookup(
  row: CodeImpactAnalysis,
): CodeImpactGraphLookup {
  const status = FROM_PRISMA_STATUS[row.status];
  if (status === CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED) {
    return {
      analysisId: row.id,
      status: GRAPH_IMPACT_STATUSES.PENDING,
      graph: null,
      failureCode: null,
    };
  }
  const parsed = codeImpactStoredResultSchema.safeParse(row.result);
  const resolved =
    parsed.success &&
    status === CODE_IMPACT_ANALYSIS_STATUSES.RESOLVED &&
    parsed.data.status === CODE_IMPACT_GRAPH_RESULT_STATUSES.RESOLVED;
  const graphStatus = resolved
    ? GRAPH_IMPACT_STATUSES.RESOLVED
    : GRAPH_IMPACT_STATUSES.UNRESOLVED;
  return {
    analysisId: row.id,
    status: graphStatus,
    graph: {
      status: graphStatus,
      affectedFiles: parsed.success
        ? parsed.data.affectedFiles.map((file) =>
            keyedFile(file, row.repositoryKey),
          )
        : [],
      unresolvedFiles: parsed.success
        ? parsed.data.unresolvedFiles.map((file) =>
            keyedFile(file, row.repositoryKey),
          )
        : [],
      digest: row.resultDigest ?? `sha256:${sha256Hex(row.id)}`,
    },
    failureCode: parsed.success ? parsed.data.failureCode : null,
  };
}
