import { randomUUID } from "node:crypto";

import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  CODE_IMPACT_GRAPH_ERROR_CODES,
  codeImpactGraphResultRequestSchema,
  type CodeImpactGraphResultRequest,
} from "@lcsp/contracts/assessment-domain";

import { resultEnvelope } from "../../../../platform/http/filters/error.factory.js";
import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.js";
import { WorkerApiKeyGuard } from "../../../../platform/rbac/guards/worker-api-key.guard.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import { CodeImpactGraphService } from "../../application/services/code-impact-graph.service.js";

/** Worker-authenticated hand-off of Graphify impact results; nothing here changes a plan or an assessment. */
@Controller("internal/code-impact-analyses")
@UseGuards(WorkerApiKeyGuard)
export class InternalCodeImpactController {
  constructor(private readonly codeImpactGraph: CodeImpactGraphService) {}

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
