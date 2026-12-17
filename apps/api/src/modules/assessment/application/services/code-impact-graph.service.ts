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
  type CodeImpactSnapshotRef,
  type CodeImpactStoredResult,
  type GraphImpactStatus,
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
} from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import type { GraphImpactResult } from "../../domain/code-impact.js";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import { classifiableFiles } from "./reassessment-code-impact.service.js";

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

/** What a caller asks to analyse: one repository's stored change set and the snapshots of both commits. */
export interface CodeImpactGraphRequestInput {
  ownerId: string;
  /** The stored change set; its repositoryKey, commits and digest form the cache key. */
  changeSet: RepositoryChangeSet;
  sourcePathPrefix: string | null;
  /** Snapshot + scan job readable through the worker archive endpoint at the base commit. */
  base: CodeImpactSnapshotRef;
  /** Snapshot + scan job readable through the worker archive endpoint at the target commit. */
  target: CodeImpactSnapshotRef;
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
   * - The base and target snapshot pins must be at the change set's commits; the worker hydrates both through the
   *   existing archive endpoint, so each pin carries the scan job that endpoint requires.
   * - An incomplete change set, or one with more files than the Compare cap, cannot be narrowed by a graph: it is
   *   stored UNRESOLVED immediately and no command is sent.
   *
   * Execution flow:
   * 1. Validate that the pins and the change set describe the same commit range.
   * 2. Return the cached row when one exists for the key.
   * 3. In one transaction insert the row if absent (REQUESTED, or UNRESOLVED for an unanalysable change set) and
   *    re-read it; when it is REQUESTED, enqueue `command.assessment.code-impact-graph.v1` with the key as idempotency
   *    key.
   * 4. Return PENDING, or the stored RESOLVED/UNRESOLVED result.
   *
   * Failure cases:
   * - Pins that do not match the change set's commits raise an Error (a caller defect) before anything is written.
   * - Database or outbox failures roll back both the row and the command; the caller may retry.
   *
   * Side effects:
   * - May insert one CodeImpactAnalysis row and one outbox command in the same transaction; no network calls.
   */
  async requestOrGet(
    input: CodeImpactGraphRequestInput,
  ): Promise<CodeImpactGraphLookup> {
    const { changeSet } = input;
    if (
      input.base.commitSha.toLowerCase() !==
        changeSet.baseCommit.toLowerCase() ||
      input.target.commitSha.toLowerCase() !==
        changeSet.targetCommit.toLowerCase()
    ) {
      throw new Error(
        "Code impact snapshot pins do not match the change set commits",
      );
    }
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
    if (cached) return toLookup(cached);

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
          base: input.base,
          target: input.target,
          files,
        };
        await this.outbox.enqueue(
          buildOutboxMessageInput({
            aggregateType: OUTBOX_AGGREGATE_TYPES.repositorySnapshot,
            aggregateId: input.target.snapshotId,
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
      return toLookup(row);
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
    return toLookup(current);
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
function analysisNotFound(correlationId: string) {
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
function toLookup(row: CodeImpactAnalysis): CodeImpactGraphLookup {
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
