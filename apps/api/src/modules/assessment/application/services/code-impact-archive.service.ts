import { HttpStatus, Injectable } from "@nestjs/common";
import {
  CODE_IMPACT_ANALYSIS_STATUSES,
  CODE_IMPACT_ARCHIVE_SIDES,
  CODE_IMPACT_GRAPH_ERROR_CODES,
  type CodeImpactArchiveSide,
} from "@lcsp/contracts/assessment-domain";
import { CodeImpactAnalysisStatus as PrismaCodeImpactAnalysisStatus } from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import {
  CommitArchiveStreamService,
  type CommitArchiveStream,
} from "../../../github-integration/application/services/commit-archive-stream.service.js";
import { analysisNotFound } from "./code-impact-graph.service.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const SIDES: ReadonlySet<string> = new Set(
  Object.values(CODE_IMPACT_ARCHIVE_SIDES),
);

/** Streams the base or target commit of one requested graph impact analysis to the agent runtime. */
@Injectable()
export class CodeImpactArchiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly archives: CommitArchiveStreamService,
  ) {}

  /**
   * Business purpose: Let the agent runtime read the two revisions a code-impact analysis compares, including a target
   * commit that has no repository snapshot yet, without widening what a worker can read.
   *
   * Business rules:
   * - Only an existing analysis of the named owner is served; an unknown, malformed or foreign analysis id and an
   *   unknown side all answer 404, so a worker cannot probe another tenant's analyses.
   * - Only a REQUESTED analysis is served; a completed one needs no source any more (409).
   * - The commit is taken from the stored row (BASE = base commit, TARGET = target commit), never from the caller.
   * - The archive is read through the connection recorded on the row, which must still be an ACTIVE connection of
   *   the same owner to the same repository (checked again by the commit archive service with a fresh credential lease).
   *
   * Execution flow:
   * 1. Validate the id and side, load the row and check owner and status.
   * 2. Open the commit archive through the recorded connection.
   *
   * Failure cases:
   * - CODE_IMPACT_ANALYSIS_NOT_FOUND (404); CODE_IMPACT_ANALYSIS_ALREADY_COMPLETED (409);
   *   CODE_IMPACT_ARCHIVE_UNAVAILABLE (404) when the row has no usable connection; provider problems from the archive
   *   service (credential, rate limit, timeout, 502 retrieval failure).
   *
   * Side effects:
   * - Reads one analysis row; leases a credential and may download and cache one archive; writes nothing else.
   */
  async open(input: {
    analysisId: string;
    ownerId: string | undefined;
    side: string;
    correlationId: string;
  }): Promise<CommitArchiveStream & { side: CodeImpactArchiveSide }> {
    if (
      !UUID_PATTERN.test(input.analysisId) ||
      !input.ownerId ||
      !SIDES.has(input.side)
    ) {
      throw analysisNotFound(input.correlationId);
    }
    const side = input.side as CodeImpactArchiveSide;
    const row = await this.prisma.codeImpactAnalysis.findUnique({
      where: { id: input.analysisId },
      select: {
        ownerId: true,
        status: true,
        baseCommit: true,
        targetCommit: true,
        connectionId: true,
        repositoryFullName: true,
      },
    });
    if (!row || row.ownerId !== input.ownerId) {
      throw analysisNotFound(input.correlationId);
    }
    if (
      row.status !==
      PrismaCodeImpactAnalysisStatus[CODE_IMPACT_ANALYSIS_STATUSES.REQUESTED]
    ) {
      throw problemException(
        CODE_IMPACT_GRAPH_ERROR_CODES.ANALYSIS_ALREADY_COMPLETED,
        input.correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }
    if (!row.connectionId || !row.repositoryFullName) {
      throw problemException(
        CODE_IMPACT_GRAPH_ERROR_CODES.ARCHIVE_UNAVAILABLE,
        input.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }
    const archive = await this.archives.open({
      ownerId: row.ownerId,
      connectionId: row.connectionId,
      repositoryFullName: row.repositoryFullName,
      commitSha:
        side === CODE_IMPACT_ARCHIVE_SIDES.BASE
          ? row.baseCommit
          : row.targetCommit,
      correlationId: input.correlationId,
      unavailableCode: CODE_IMPACT_GRAPH_ERROR_CODES.ARCHIVE_UNAVAILABLE,
    });
    return { ...archive, side };
  }
}
