import { Injectable, HttpStatus } from "@nestjs/common";
import { AdmissionState, WorkerRecoveryArtifactKind } from "@prisma/client";
import {
  BILLING_ERROR_CODES,
  WORKER_RECOVERY_OPERATIONS,
  WORKER_RECOVERY_KINDS,
  type WorkerRecoveryOperation,
} from "@lcsp/contracts/billing";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";

type RecoveryRecord = {
  id: string;
  admissionId: string;
  invocationId: string;
  runId: string;
  stepId: string | null;
  kind: WorkerRecoveryArtifactKind;
  ciphertext: string;
  expiresAt: Date;
  terminalAck: boolean;
  version: number;
};

@Injectable()
export class WorkerRecoveryArtifactService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Keep worker recovery ciphertext in the server database so a replacement worker can resume.
   * Business rules:
   * - The worker key guards this route; every write must match its existing admission and no terminal answer may be overwritten.
   * - Response promotion requires a settled receipt or fingerprinted PRICING_PENDING completion; capability deletion cannot erase server-owned financial evidence.
   * Execution flow: 1. Validate admission identity. 2. Persist or retrieve bounded ciphertext. 3. Return only scoped records.
   * Failure cases:
   * - Missing admission, mismatched identity, expired material or conflicting terminal mutation fails closed.
   * Side effects:
   * - Reads/writes short-lived recovery ciphertext and durable invocation-owned tool IDs; never settles billing or decrypts content.
   */
  // Why: A local worker SQLite file is lost when its container is replaced.
  // How: Keep opaque AEAD ciphertext next to the authoritative admission, with exact identity checks.
  // Invariant: No plaintext capability token or customer response reaches this service.
  async operate(
    input: WorkerRecoveryOperation,
    correlationId: string,
  ): Promise<Record<string, unknown>> {
    /**
     * Business purpose: Reject invalid recovery operations with one canonical billing problem.
     * Business rules:
     * - Rejections carry the current correlation ID and matching HTTP status.
     * Execution flow:
     * 1. Construct and throw a standard problem exception.
     * Failure cases:
     * - The requested operation never continues after this exception.
     * Side effects:
     * - Pure exception creation; no database write.
     */
    const fail = (code: string, status: number): never => {
      throw problemException(code, correlationId, { status });
    };
    if (input.operation === WORKER_RECOVERY_OPERATIONS.putCausation) {
      // Keep one origin set on its invocation, independent of short-lived ciphertext cleanup.
      // PostgreSQL merges against the locked current array in one UPDATE, so concurrent batches and replay cannot lose or duplicate IDs.
      // Bind all identity fields in the write itself; a foreign run/invocation never mutates the admission.
      // This identifier-only update deliberately preserves the financial state/version and lease authority.
      const changed = await this.prisma.$executeRaw`
        UPDATE "BillableInvocationAdmission" AS a
        SET "emittedToolCallIds"=ARRAY(
          SELECT DISTINCT origin FROM unnest(a."emittedToolCallIds" || ARRAY(
            SELECT jsonb_array_elements_text(${JSON.stringify(input.toolCallIds!)}::jsonb)
          )) AS emitted(origin) ORDER BY origin
        )
        WHERE a.id=${input.admissionId!} AND a."invocationId"=${input.invocationId!} AND a."runId"=${input.runId!}
      `;
      if (changed !== 1)
        fail(BILLING_ERROR_CODES.ownershipMismatch, HttpStatus.FORBIDDEN);
      return { stored: true };
    }
    if (input.operation === WORKER_RECOVERY_OPERATIONS.findCausation) {
      // Reused IDs across physical invocations remain ambiguous; never pick a first origin.
      const rows = await this.prisma.billableInvocationAdmission.findMany({
        where: {
          runId: input.runId!,
          emittedToolCallIds: { has: input.toolCallId! },
        },
        select: { invocationId: true },
        take: 2,
      });
      return { invocationId: rows.length === 1 ? rows[0]?.invocationId : null };
    }
    if (input.kind === WORKER_RECOVERY_KINDS.toolCausation) {
      fail(BILLING_ERROR_CODES.validationFailed, HttpStatus.BAD_REQUEST);
    }
    const kind = input.kind as WorkerRecoveryArtifactKind;
    if (input.operation === WORKER_RECOVERY_OPERATIONS.put) {
      const admission =
        await this.prisma.billableInvocationAdmission.findUnique({
          where: { id: input.admissionId! },
          select: { invocationId: true, runId: true },
        });
      if (!admission)
        return fail(
          BILLING_ERROR_CODES.admissionNotFound,
          HttpStatus.NOT_FOUND,
        );
      if (
        admission.invocationId !== input.invocationId ||
        admission.runId !== input.runId
      ) {
        fail(BILLING_ERROR_CODES.ownershipMismatch, HttpStatus.FORBIDDEN);
      }
      const expiresAt = new Date(input.expiresAt!);
      if (expiresAt.getTime() <= Date.now())
        fail(
          BILLING_ERROR_CODES.validationFailed,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      // Why: A lost HTTP response may cause the same encrypted write to be retried.
      // How: Upsert by admission and kind, but retain immutable identity and terminal state.
      // Invariant: A terminal paid answer cannot be rewritten or pointed to another step.
      const prior = await this.prisma.workerRecoveryArtifact.findUnique({
        where: { admissionId_kind: { admissionId: input.admissionId!, kind } },
      });
      if (
        prior &&
        (prior.invocationId !== input.invocationId ||
          prior.runId !== input.runId ||
          prior.stepId !== (input.stepId ?? null) ||
          prior.terminalAck)
      ) {
        fail(BILLING_ERROR_CODES.concurrencyConflict, HttpStatus.CONFLICT);
      }
      if (prior) {
        if (kind === WorkerRecoveryArtifactKind.MODEL_RESPONSE) {
          // Why: Two physical outputs must never race to replace the original paid answer.
          // How: A replayed identical write is safe; any distinct ciphertext requires explicit CAS correction.
          // Invariant: Initial model response is insert-once until a server payment decision needs stamping.
          if (prior.ciphertext !== input.ciphertext) {
            fail(BILLING_ERROR_CODES.concurrencyConflict, HttpStatus.CONFLICT);
          }
          return { stored: true };
        }
        await this.prisma.workerRecoveryArtifact.update({
          where: { id: prior.id },
          data: {
            ciphertext: input.ciphertext!,
            expiresAt,
            version: { increment: 1 },
          },
        });
      } else {
        await this.prisma.workerRecoveryArtifact.create({
          data: {
            admissionId: input.admissionId!,
            invocationId: input.invocationId!,
            runId: input.runId!,
            stepId: input.stepId ?? null,
            kind,
            ciphertext: input.ciphertext!,
            expiresAt,
          },
        });
      }
      return { stored: true };
    }

    if (input.operation === WORKER_RECOVERY_OPERATIONS.replacePending) {
      // Why: The ON-mode payment decision is known only after settlement and must update the saved answer once.
      // How: Compare the exact physical identity and row version in one database update.
      // Invariant: A terminal or concurrently changed answer cannot be rewritten.
      const result = await this.prisma.workerRecoveryArtifact.updateMany({
        where: {
          admissionId: input.admissionId!,
          invocationId: input.invocationId!,
          runId: input.runId!,
          stepId: input.stepId!,
          kind: WorkerRecoveryArtifactKind.MODEL_RESPONSE,
          terminalAck: false,
          version: input.expectedVersion!,
        },
        data: { ciphertext: input.ciphertext!, version: { increment: 1 } },
      });
      if (result.count !== 1)
        fail(BILLING_ERROR_CODES.concurrencyConflict, HttpStatus.CONFLICT);
      return { stored: true };
    }

    if (input.operation === WORKER_RECOVERY_OPERATIONS.markTerminal) {
      // Why: Only settlement acknowledgement can promote a pending response for replay.
      // How: Require one matching response and atomically mark it terminal.
      // Invariant: The marker does not itself create or settle a financial receipt.
      const admission =
        await this.prisma.billableInvocationAdmission.findUnique({
          where: { id: input.admissionId! },
          select: {
            state: true,
            settlementFingerprint: true,
            usageReceipt: { select: { id: true } },
          },
        });
      // Completed unpriced usage is replayable only after the server durably pinned its evidence fingerprint.
      if (
        !admission ||
        !(
          (admission.state === AdmissionState.SETTLED &&
            admission.usageReceipt) ||
          ((admission.state === AdmissionState.PRICING_PENDING ||
            admission.state === AdmissionState.USAGE_PENDING) &&
            admission.settlementFingerprint)
        )
      ) {
        fail(BILLING_ERROR_CODES.admissionInvalidState, HttpStatus.CONFLICT);
      }
      const result = await this.prisma.workerRecoveryArtifact.updateMany({
        where: {
          admissionId: input.admissionId!,
          kind: WorkerRecoveryArtifactKind.MODEL_RESPONSE,
          terminalAck: false,
        },
        data: { terminalAck: true, version: { increment: 1 } },
      });
      if (result.count !== 1) {
        const alreadyTerminal =
          await this.prisma.workerRecoveryArtifact.findFirst({
            where: {
              admissionId: input.admissionId!,
              kind: WorkerRecoveryArtifactKind.MODEL_RESPONSE,
              terminalAck: true,
            },
            select: { id: true },
          });
        if (!alreadyTerminal)
          fail(BILLING_ERROR_CODES.admissionInvalidState, HttpStatus.CONFLICT);
      }
      return { marked: true };
    }

    if (input.operation === WORKER_RECOVERY_OPERATIONS.delete) {
      if (!input.admissionId)
        fail(BILLING_ERROR_CODES.validationFailed, HttpStatus.BAD_REQUEST);
      if (kind === WorkerRecoveryArtifactKind.CAPABILITY) {
        // Why: Deleting a capability during an unresolved provider call makes crash recovery impossible.
        // How: Let the server's admission state authorize deletion only after a terminal outcome.
        // Invariant: Worker callbacks cannot free recovery material for an IN_FLIGHT or unknown outcome.
        const admission =
          await this.prisma.billableInvocationAdmission.findUnique({
            where: { id: input.admissionId },
            select: { state: true },
          });
        const terminalStates: ReadonlySet<AdmissionState> = new Set([
          AdmissionState.SETTLED,
          // Capability recovery is complete once usage is durable, even while pricing review remains open.
          AdmissionState.PRICING_PENDING,
          AdmissionState.USAGE_PENDING,
          AdmissionState.CONFIRMED_NO_USAGE,
          AdmissionState.EXPIRED,
          AdmissionState.REVOKED,
          AdmissionState.REJECTED,
          AdmissionState.COMPENSATED,
        ]);
        if (!admission || !terminalStates.has(admission.state)) {
          fail(BILLING_ERROR_CODES.admissionInvalidState, HttpStatus.CONFLICT);
        }
      }
      await this.prisma.workerRecoveryArtifact.deleteMany({
        where: { admissionId: input.admissionId, kind },
      });
      return { deleted: true };
    }

    if (input.operation === WORKER_RECOVERY_OPERATIONS.purgeExpired) {
      if (kind !== WorkerRecoveryArtifactKind.MODEL_RESPONSE) {
        fail(BILLING_ERROR_CODES.validationFailed, HttpStatus.BAD_REQUEST);
      }
      const result = await this.prisma.workerRecoveryArtifact.deleteMany({
        where: { kind, expiresAt: { lte: new Date() } },
      });
      return { deletedCount: result.count };
    }

    if (input.operation === WORKER_RECOVERY_OPERATIONS.get) {
      if (
        !input.admissionId &&
        !(
          kind === WorkerRecoveryArtifactKind.MODEL_RESPONSE &&
          input.runId &&
          input.stepId
        )
      ) {
        fail(BILLING_ERROR_CODES.validationFailed, HttpStatus.BAD_REQUEST);
      }
      const record = await this.prisma.workerRecoveryArtifact.findFirst({
        where: {
          kind,
          ...(input.admissionId
            ? { admissionId: input.admissionId }
            : { runId: input.runId, stepId: input.stepId }),
          ...(input.invocationId ? { invocationId: input.invocationId } : {}),
          ...(input.runId ? { runId: input.runId } : {}),
          ...(input.stepId ? { stepId: input.stepId } : {}),
          expiresAt: { gt: new Date() },
        },
      });
      return { record: record ? this.publicRecord(record) : null };
    }

    if (input.operation === WORKER_RECOVERY_OPERATIONS.list) {
      // Why: Startup recovery must enumerate all unfinished capabilities even when a worker is replaced.
      // How: Page by immutable UUID instead of mutable offsets; return only unexpired ciphertext.
      // Invariant: A pending response is never made terminal by reading the recovery queue.
      const records = await this.prisma.workerRecoveryArtifact.findMany({
        where: {
          kind,
          id: input.afterId ? { gt: input.afterId } : undefined,
          expiresAt: { gt: new Date() },
          ...(input.runId ? { runId: input.runId } : {}),
          ...(input.stepId ? { stepId: input.stepId } : {}),
          ...(input.invocationId ? { invocationId: input.invocationId } : {}),
          ...(input.admissionId ? { admissionId: input.admissionId } : {}),
          ...(input.terminalAck !== undefined
            ? { terminalAck: input.terminalAck }
            : {}),
        },
        orderBy: { id: "asc" },
        take: 501,
      });
      const page = records.slice(0, 500);
      return {
        records: page.map((record) => this.publicRecord(record)),
        nextAfterId: records.length > 500 ? page.at(-1)?.id : null,
      };
    }
    return fail(BILLING_ERROR_CODES.validationFailed, HttpStatus.BAD_REQUEST);
  }

  /**
   * Business purpose: Return only the worker-encrypted recovery data and its binding identities.
   * Business rules:
   * - Never expose unrelated admission fields, pricing, wallet or user identifiers.
   * Execution flow: 1. Copy explicit fields. 2. Serialize expiry in UTC.
   * Failure cases:
   * - Malformed persisted timestamps fail serialization rather than fabricating content.
   * Side effects:
   * - Pure mapping; does not modify database state.
   */
  // Why: Prisma rows include internal bookkeeping that recovery callers do not need.
  // How: Return an explicit allowlist, preserving ciphertext opaquely.
  // Invariant: Plaintext output and capability never exist in this service.
  private publicRecord(record: RecoveryRecord): Record<string, unknown> {
    return {
      id: record.id,
      admissionId: record.admissionId,
      invocationId: record.invocationId,
      runId: record.runId,
      stepId: record.stepId,
      kind: record.kind,
      ciphertext: record.ciphertext,
      expiresAt: record.expiresAt.toISOString(),
      terminalAck: record.terminalAck,
      version: record.version,
    };
  }
}
