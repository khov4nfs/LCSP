import { HttpStatus, Injectable } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import {
  ADMISSION_STATES,
  BILLING_ERROR_CODES,
  PROVIDER_COMPLETION_STATES,
  RECONCILIATION_SETTLEMENT_TOKEN_FIELDS,
  type BillableInvocationSettlementRequest,
} from "@lcsp/contracts/billing";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { findReconciliation } from "../../../infrastructure/persistence/admission-reconciliation.store.js";
import { assertAdminSettlement } from "../../shared/admin-reconciliation-settlement.context.js";
import { SettleBillableInvocationUsageCommand } from "../settle-billable-invocation-usage/settle-billable-invocation-usage.command.js";
import { SettleBillableInvocationUsageHandler } from "../settle-billable-invocation-usage/settle-billable-invocation-usage.handler.js";
import { AdminReconciliationSettlementCommand } from "./admin-reconciliation-settlement.command.js";

@Injectable()
@CommandHandler(AdminReconciliationSettlementCommand)
export class AdminReconciliationSettlementHandler implements ICommandHandler<AdminReconciliationSettlementCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settlement: SettleBillableInvocationUsageHandler,
  ) {}
  /**
   * Business purpose: Preview or settle recovered provider usage against the exact original invocation and pinned price.
   * Business rules:
   * - Require Admin permission; never alter known priced evidence or choose a new wallet/model/price; delegate financial writes to the existing atomic settlement engine.
   * Execution flow: 1. Authorize Admin. 2. Load the case-bound admission. 3. Preserve recorded evidence. 4. Delegate preview or confirm with server-only authority.
   * Failure cases:
   * - Missing cases return 404; changed known evidence or missing preview returns 409; no provider is called.
   * Side effects:
   * - Preview is read-only; confirmation may atomically create one receipt/debit and close the case.
   */
  async execute(command: AdminReconciliationSettlementCommand) {
    const { caseId, payload, preview, rbacContext, correlationId } = command;
    assertAdminSettlement(rbacContext, correlationId);
    const record = await findReconciliation(this.prisma, { caseId });
    if (!record)
      throw problemException(BILLING_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    const admission = record.admission;
    const known =
      record.conflictingPayload &&
      typeof record.conflictingPayload === "object" &&
      !Array.isArray(record.conflictingPayload)
        ? (record.conflictingPayload as Record<string, unknown>)
        : {};
    const usage: Record<string, number> = {};
    // Verified priced buckets cannot be edited away to reduce a charge; previously absent buckets may be supplemented.
    for (const field of RECONCILIATION_SETTLEMENT_TOKEN_FIELDS) {
      const saved = known[field];
      const supplied = payload[field];
      if (
        admission.state === ADMISSION_STATES.PRICING_PENDING &&
        typeof saved === "number" &&
        Number.isSafeInteger(saved) &&
        saved >= 0
      ) {
        if (supplied !== undefined && supplied !== saved)
          throw problemException(
            BILLING_ERROR_CODES.idempotencyConflict,
            correlationId,
            { status: HttpStatus.CONFLICT },
          );
        usage[field] = saved;
      } else if (supplied !== undefined) usage[field] = supplied;
    }
    if (
      typeof known.providerResponseId === "string" &&
      known.providerResponseId &&
      known.providerResponseId !== payload.providerResponseId
    )
      throw problemException(
        BILLING_ERROR_CODES.idempotencyConflict,
        correlationId,
        { status: HttpStatus.CONFLICT },
      );
    const request: BillableInvocationSettlementRequest = {
      admissionId: admission.id,
      invocationId: admission.invocationId,
      // Internal Admin authority is checked explicitly by the engine; this marker is never a worker capability or returned to the browser.
      capabilityToken: "ADMIN_RECONCILIATION_SERVER_AUTHORITY_ONLY",
      attemptOrdinal: admission.attemptOrdinal,
      providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
      inputTokens: payload.inputTokens,
      outputTokens: payload.outputTokens,
      ...usage,
      providerResponseId: payload.providerResponseId,
      toolCallIds: admission.emittedToolCallIds,
      ...(typeof known.finishReason === "string"
        ? { finishReason: known.finishReason }
        : {}),
    };
    const result = await this.settlement.execute(
      new SettleBillableInvocationUsageCommand(request, correlationId, {
        caseId,
        rbacContext,
        preview,
        previewToken: payload.previewToken,
        auditRationale: payload.auditRationale,
      }),
    );
    if (preview) {
      if (!result.preview)
        throw problemException(
          BILLING_ERROR_CODES.admissionInvalidState,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      return result.preview;
    }
    return result;
  }
}
