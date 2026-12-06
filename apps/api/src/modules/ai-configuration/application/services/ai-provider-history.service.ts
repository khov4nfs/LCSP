import { Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import {
  AI_PROVIDER_ERROR_CODES,
  AI_PROVIDER_EVIDENCE_STATES,
  AI_PROVIDER_REQUEST_STATES,
  SHARED_ERROR_CODES,
  type AiProviderEvidenceRequest,
  type AiProviderHistoryRequest,
  type AiProviderRequestPage,
} from "@lcsp/contracts/shared";
import { AiConfigurationService } from "../../ai-configuration.service.js";
import { AiProviderAdapterRegistry } from "./ai-provider-adapter-registry.js";
import { AiProviderEvidenceRepository } from "../../infrastructure/persistence/ai-provider-evidence.repository.js";
import { AiProviderAdapterError } from "../ports/ai-provider-adapter.error.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { providerGeneration } from "./ai-provider-monitoring.service.js";

@Injectable()
export class AiProviderHistoryService {
  constructor(
    private readonly configuration: AiConfigurationService,
    private readonly registry: AiProviderAdapterRegistry,
    private readonly repository: AiProviderEvidenceRepository,
  ) {}
  /**
   * Business purpose: Inspect a bounded page of provider-key history while retaining the selected reconciliation context.
   * Business rules:
   * - Only saved enabled supported connections are queried; history is not automatically attributed to this case.
   * Execution flow:
   * 1. Validate the case and saved credential. 2. Fetch one provider page outside database transactions.
   * Failure cases:
   * - A missing case or saved connection returns 404; an unavailable history adapter or rejected provider request returns a masked problem.
   * Side effects:
   * - Read-only case lookup and one provider metadata request; no email or financial writes.
   */
  async history(
    id: string,
    input: AiProviderHistoryRequest,
    correlationId: string,
  ) {
    const loaded = await this.load(id, input, correlationId);
    return loaded.page;
  }
  /**
   * Business purpose: Preserve a selected provider request as evidence before Admin manually reviews recovered usage.
   * Business rules:
   * - Re-fetch the exact request id and reject missing/duplicate/failed/incomplete rows; only recorded request-id and credential provenance can verify attribution.
   * Execution flow:
   * 1. Fetch the page under saved authority. 2. Select one explicit request. 3. Classify attribution. 4. Persist its minimal projection.
   * Failure cases:
   * - Missing usage or changed configuration rejects; no absent history implies zero usage or a refund.
   * Side effects:
   * - One bounded provider read and immutable audit evidence insert; settlement remains a separate preview/confirm action.
   */
  async evidence(
    id: string,
    input: AiProviderEvidenceRequest,
    actorId: string | null,
    correlationId: string,
  ) {
    const loaded = await this.load(id, input, correlationId);
    const matches = loaded.page.requests.filter(
      (r) => r.requestId === input.requestId,
    );
    const request = matches.length === 1 ? matches[0] : undefined;
    if (
      !request ||
      request.state !== AI_PROVIDER_REQUEST_STATES.succeeded ||
      request.inputTokens === null ||
      request.outputTokens === null
    )
      throw problemException(
        SHARED_ERROR_CODES.validationFailed,
        correlationId,
        { status: 422 },
      );
    const generation = providerGeneration(loaded.context);
    const verification = providerEvidenceVerification(
      loaded.record.conflictingPayload,
      id,
      generation,
      request.requestId!,
    );
    const result = {
      evidenceId: randomUUID(),
      caseId: loaded.record.caseId,
      invocationId: loaded.record.invocationId,
      checkedAt: loaded.page.checkedAt,
      verification,
      request,
    };
    const saved = await this.repository.record({
      id: result.evidenceId,
      actorId,
      caseId: result.caseId,
      correlationId,
      configurationVersion: loaded.version,
      payload: {
        ...result,
        connectionId: id,
        credentialGeneration: generation,
      },
    });
    if (!saved)
      throw problemException(SHARED_ERROR_CODES.conflict, correlationId, {
        status: 409,
      });
    return result;
  }
  /**
   * Business purpose: Resolve provider history using a saved key without exposing it to Admin.
   * Business rules:
   * - A case must exist and an adapter must explicitly implement history; no vendor is inferred from model names.
   * Execution flow:
   * 1. Read case and refresh configuration. 2. Resolve enabled connection. 3. Fetch its bounded page.
   * Failure cases:
   * - Missing identities and adapter errors reject safely with standard problems.
   * Side effects:
   * - Database reads and one external metadata request; decrypted key remains server memory only.
   */
  private async load(
    id: string,
    input: AiProviderHistoryRequest,
    correlationId: string,
  ) {
    const record = await this.repository.readCase(input.caseId);
    if (!record)
      throw problemException(SHARED_ERROR_CODES.notFound, correlationId, {
        status: 404,
      });
    await this.configuration.refresh();
    const runtime = this.configuration.runtime(correlationId);
    const connection = runtime.connections.find((c) => c.id === id);
    if (!connection)
      throw problemException(SHARED_ERROR_CODES.notFound, correlationId, {
        status: 404,
      });
    const adapter = this.registry.resolve(connection.providerType);
    if (!adapter?.listRequests)
      throw problemException(
        AI_PROVIDER_ERROR_CODES.unsupported,
        correlationId,
        { status: 422 },
      );
    const context = { connection, correlationId };
    let page: AiProviderRequestPage;
    try {
      page = await adapter.listRequests(context, input.page);
    } catch (error) {
      if (error instanceof AiProviderAdapterError)
        throw problemException(error.code, correlationId, { status: 422 });
      throw error;
    }
    return { record, context, page, version: runtime.version };
  }
}
/**
 * Business purpose: Distinguish proven physical request identity from manually inspected provider history.
 * Business rules:
 * - Message/response ids, timestamps, model names and equal counts never prove request attribution; all three provenance fields must match.
 * Execution flow:
 * 1. Read explicit request-id, saved connection and credential generation evidence.
 * 2. Return verified only when every field matches the selected request.
 * Failure cases:
 * - Legacy, malformed or rotated evidence remains manual review; no mapping is fabricated.
 * Side effects:
 * - Pure evidence classification without persistence or financial authority.
 */
export function providerEvidenceVerification(
  known: unknown,
  connectionId: string,
  generation: string,
  requestId: string,
) {
  const source =
    known && typeof known === "object" && !Array.isArray(known)
      ? (known as Record<string, unknown>)
      : {};
  return source.providerRequestId === requestId &&
    source.providerConnectionId === connectionId &&
    source.providerCredentialGeneration === generation
    ? AI_PROVIDER_EVIDENCE_STATES.verified
    : AI_PROVIDER_EVIDENCE_STATES.manualReview;
}
