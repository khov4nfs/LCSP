import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import {
  CODE_IMPACT_GRAPH_ERROR_CODES,
  codeImpactGraphResultRequestSchema,
  type CodeImpactGraphResultRequest,
} from "@lcsp/contracts/assessment-domain";

import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { WorkerApiKeyGuard } from "../../../../platform/rbac/guards/worker-api-key.guard.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { CodeImpactArchiveService } from "../../application/services/code-impact-archive.service.js";
import { CodeImpactGraphService } from "../../application/services/code-impact-graph.service.js";

/** Worker-authenticated hand-off of Graphify impact sources and results; nothing here changes a plan or an assessment. */
@Controller("internal/code-impact-analyses")
@UseGuards(WorkerApiKeyGuard)
export class InternalCodeImpactController {
  constructor(
    private readonly codeImpactGraph: CodeImpactGraphService,
    private readonly archives: CodeImpactArchiveService,
  ) {}

  /**
   * Business purpose: Deliver the base or target commit archive of one requested analysis to the agent runtime.
   * Business rules:
   * - Only the worker key may call; the caller names the analysis owner, which the service re-checks against the row,
   *   and the commit comes from the row, never from the caller.
   * - Binary response: not JSON-wrapped, never cached by intermediaries, with the archive-root proof headers the
   *   worker hydration client verifies (same names as the snapshot archive endpoint).
   * Execution flow:
   * 1. Open the archive through the service, set the pin and root headers, pipe the bytes.
   * Failure cases:
   * - 401 without the worker key; 404 for an unknown/foreign analysis, an unknown side or no usable connection; 409
   *   for a completed analysis; provider problems with their own status. Failures before streaming use the shared
   *   problem envelope.
   * Side effects:
   * - Streams customer source to the worker; see the archive service for credential and cache effects.
   */
  @Get(":analysisId/archive/:side")
  async archive(
    @Param("analysisId") analysisId: string,
    @Param("side") side: string,
    @Query("ownerId") ownerId: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res() response: Response,
  ): Promise<void> {
    const archive = await this.archives.open({
      analysisId,
      ownerId,
      side,
      correlationId: req.correlationId || randomUUID(),
    });
    response.status(HttpStatus.OK);
    response.setHeader("content-type", archive.contentType);
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-code-impact-archive-side", archive.side);
    response.setHeader("x-commit-sha", archive.commitSha);
    response.setHeader(
      "x-repository-archive-root-status",
      archive.archiveRootStatus,
    );
    if (typeof archive.archiveRoot === "string") {
      response.setHeader("x-repository-archive-root", archive.archiveRoot);
    }
    if (archive.treeManifest) {
      response.setHeader(
        "x-repository-tree-manifest-version",
        String(archive.treeManifest.version),
      );
      response.setHeader(
        "x-repository-tree-commit-sha",
        archive.treeManifest.commitSha,
      );
      response.setHeader("x-repository-tree-id", archive.treeManifest.treeId);
      response.setHeader(
        "x-repository-tree-file-count",
        String(archive.treeManifest.fileCount),
      );
      response.setHeader(
        "x-repository-tree-path-sha256",
        archive.treeManifest.pathSha256,
      );
    }
    await pipeline(archive.stream, response);
  }

  /**
   * Business purpose: Accept the agent runtime's graph impact result (or failure) for one requested analysis.
   * Business rules:
   * - Only the worker key may call; the body must match the result contract (422 otherwise) and name the owner of
   *   the analysis, which the service re-checks against the stored row.
   * Execution flow:
   * 1. Validate the body, then record it through the service and return the stored status in the envelope.
   * Failure cases:
   * - 401 without the worker key, 422 for an invalid body, 404 for an unknown or foreign analysis, 409 when a
   *   different result was already stored.
   * Side effects:
   * - Completes at most one CodeImpactAnalysis row.
   */
  @Post(":analysisId/result")
  @HttpCode(HttpStatus.OK)
  async result(
    @Param("analysisId") analysisId: string,
    @Body(
      new ZodValidationPipe(
        codeImpactGraphResultRequestSchema,
        CODE_IMPACT_GRAPH_ERROR_CODES.REQUEST_INVALID,
        HttpStatus.UNPROCESSABLE_ENTITY,
      ),
    )
    body: CodeImpactGraphResultRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    const recorded = await this.codeImpactGraph.recordResult({
      analysisId,
      body,
      correlationId: req.correlationId || randomUUID(),
    });
    return resultEnvelope({
      analysisId: recorded.analysisId,
      status: recorded.status,
      failureCode: recorded.failureCode,
    });
  }
}
