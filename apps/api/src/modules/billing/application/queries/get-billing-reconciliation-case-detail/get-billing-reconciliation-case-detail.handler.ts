import { loadReconciliationOperationalContext } from "../../shared/reconciliation-operational-context.js";
import { findReconciliation } from "../../../infrastructure/persistence/admission-reconciliation.store.js";
/**
 * Rationale ("Why"): Enables Admin investigation of a disputed or unknown model invocation case.
 * Mechanism ("How"): Reads invocation-owned reconciliation metadata and any archived provider-log metadata from AuditEvent.
 * Invariants & Constraints: Read-only query; fails with 404 BILLING_NOT_FOUND if caseId does not exist.
 */

import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { HttpStatus, Injectable } from "@nestjs/common";
import {
  BILLING_ERROR_CODES,
  BILLING_ROLLOUT_MODES,
  CREDIT_LEDGER_SOURCES,
  MODEL_USAGE_DEBIT_MODES,
  type BillingReconciliationCaseDetailResponse,
} from "@lcsp/contracts/billing";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { GetBillingReconciliationCaseDetailQuery } from "./get-billing-reconciliation-case-detail.query.js";

@Injectable()
@QueryHandler(GetBillingReconciliationCaseDetailQuery)
export class GetBillingReconciliationCaseDetailHandler implements IQueryHandler<
  GetBillingReconciliationCaseDetailQuery,
  BillingReconciliationCaseDetailResponse
> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Retrieve invocation-owned case details, historical evidence metadata and a server-computed compensation preview.
   *
   * Business rules:
   * - Caller must be an authenticated administrator.
   * - Case must exist in PostgreSQL database.
   * - Must return linked admission, financial exposure, and verified provider log artifact if present.
   * - A compensation preview is available only for one verified debit belonging to this admission and wallet.
   *
   * Execution flow:
   * 1. Query admission by its unique reconciliationCaseId and restore the existing case view.
   * 2. If record is missing, throw 404 BILLING_NOT_FOUND.
   * 3. If a historical artifact is linked, read its archived metadata from AuditEvent without treating it as new release authority.
   * 4. Verify any original debit against its receipt and sum prior compensations.
   * 5. Map entities to canonical BillingReconciliationCaseDetailResponse contract.
   *
   * Failure cases:
   * - 404 BILLING_NOT_FOUND if caseId does not exist in database.
   *
   * Side effects:
   * - Pure read query; no database state mutations.
   */
  async execute(
    query: GetBillingReconciliationCaseDetailQuery,
  ): Promise<BillingReconciliationCaseDetailResponse> {
    const { caseId } = query;

    const r = await findReconciliation(this.prisma, { caseId });

    if (!r) {
      throw problemException(BILLING_ERROR_CODES.notFound, caseId, {
        status: HttpStatus.NOT_FOUND,
      });
    }

    let evidenceArtifact: BillingReconciliationCaseDetailResponse["evidenceArtifact"] =
      null;
    // Old signed evidence is archived during retirement, never required for a new manual decision.
    if (r.providerLogArtifactId) {
      const archive = await this.prisma.auditEvent.findUnique({
        where: { id: `legacy-provider-log:${r.providerLogArtifactId}` },
      });
      const artifact = (archive?.payload as Record<string, unknown> | undefined)
        ?.legacyProviderLogArtifact;
      if (
        artifact &&
        typeof artifact === "object" &&
        !Array.isArray(artifact)
      ) {
        const item = artifact as Record<string, unknown>;
        if (
          item.artifactId === r.providerLogArtifactId &&
          typeof item.provider === "string" &&
          typeof item.sha256 === "string" &&
          typeof item.coverageStart === "string" &&
          typeof item.coverageEnd === "string" &&
          typeof item.ingestedAt === "string"
        ) {
          evidenceArtifact = {
            artifactId: r.providerLogArtifactId,
            provider: item.provider,
            sha256: item.sha256,
            coverageStart: new Date(item.coverageStart).toISOString(),
            coverageEnd: new Date(item.coverageEnd).toISOString(),
            verified: item.verified === true,
            ingestedAt: new Date(item.ingestedAt).toISOString(),
          };
        }
      }
    }

    let compensationPreview: BillingReconciliationCaseDetailResponse["compensationPreview"] =
      null;
    if (
      r.admission.walletId &&
      r.admission.userId &&
      r.admission.debitMode === MODEL_USAGE_DEBIT_MODES.ON &&
      r.admission.rolloutMode === BILLING_ROLLOUT_MODES.DEBIT_ENABLED
    ) {
      // Why: A case may refer to unknown usage or platform funding and have no legitimate customer debit.
      // How: Read at most two debit rows bound to this admission and wallet; ambiguity suppresses the preview.
      // Invariant: UI never receives an arbitrary debit ID or an amount derived from request payload.
      const debits = await this.prisma.creditLedgerEntry.findMany({
        where: {
          admissionId: r.admissionId,
          walletId: r.admission.walletId,
          userId: r.admission.userId,
          source: CREDIT_LEDGER_SOURCES.MODEL_USAGE_DEBIT,
        },
        select: { id: true, deltaMicrocredits: true },
        take: 2,
      });
      const debit = debits.length === 1 ? debits[0] : undefined;
      if (
        debit &&
        debit.deltaMicrocredits !== null &&
        debit.deltaMicrocredits < 0n
      ) {
        const originalDebit = -debit.deltaMicrocredits;
        const receipt = await this.prisma.modelUsageReceipt.findUnique({
          where: { admissionId: r.admissionId },
          select: { debitedMicrocredits: true },
        });
        if (receipt?.debitedMicrocredits === originalDebit) {
          const prior = await this.prisma.creditLedgerEntry.findMany({
            where: {
              originalLedgerEntryId: debit.id,
              source: CREDIT_LEDGER_SOURCES.COMPENSATION,
            },
            select: { walletId: true, userId: true, deltaMicrocredits: true },
          });
          // Why: A malformed compensation row must not make the preview disagree with the mutation's ceiling.
          // How: Sum every compensation linked to the original debit, then suppress the preview on invalid ownership or amount.
          // Invariant: Displayed remaining credit is advisory; the mutation still recomputes it under the wallet lock.
          const priorIsValid = prior.every(
            (entry) =>
              entry.walletId === r.admission.walletId &&
              entry.userId === r.admission.userId &&
              entry.deltaMicrocredits !== null &&
              entry.deltaMicrocredits > 0n,
          );
          const totalCompensated = prior.reduce(
            (sum, entry) => sum + (entry.deltaMicrocredits ?? 0n),
            0n,
          );
          if (priorIsValid && totalCompensated <= originalDebit) {
            compensationPreview = {
              originalLedgerEntryId: debit.id,
              originalDebitMicrocredits: originalDebit.toString(),
              totalCompensatedMicrocredits: totalCompensated.toString(),
              remainingUncompensatedMicrocredits: (
                originalDebit - totalCompensated
              ).toString(),
            };
          }
        }
      }
    }

    const contexts = await loadReconciliationOperationalContext(this.prisma, [
      r.admissionId,
    ]);
    return {
      operational: contexts.get(r.admissionId),
      caseId: r.caseId,
      invocationId: r.invocationId,
      admissionId: r.admissionId,
      state: r.state,
      provider: r.provider,
      providerCorrelationId: r.providerCorrelationId,
      providerLogArtifactId: r.providerLogArtifactId,
      coverageStart: r.coverageStart?.toISOString() ?? null,
      coverageEnd: r.coverageEnd?.toISOString() ?? null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolvedBy: r.resolvedBy,
      auditRationale: r.auditRationale,
      conflictDetectedAt: r.conflictDetectedAt?.toISOString() ?? null,
      conflictingPayload:
        (r.conflictingPayload as Record<string, unknown>) ?? null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      admission: {
        id: r.admission.id,
        invocationId: r.admission.invocationId,
        walletId: r.admission.walletId,
        userId: r.admission.userId,
        maximumExposureMicrocredits:
          r.admission.maximumExposureMicrocredits.toString(),
        state: r.admission.state,
        rolloutMode: r.admission.rolloutMode,
        debitMode: r.admission.debitMode,
        requestedModel: r.admission.requestedModel,
        resolvedProvider: r.admission.resolvedProvider,
        resolvedModel: r.admission.resolvedModel,
        admittedAt: r.admission.admittedAt.toISOString(),
        consumedAt: r.admission.consumedAt?.toISOString() ?? null,
        expiresAt: r.admission.expiresAt.toISOString(),
      },
      evidenceArtifact,
      compensationPreview,
    };
  }
}
