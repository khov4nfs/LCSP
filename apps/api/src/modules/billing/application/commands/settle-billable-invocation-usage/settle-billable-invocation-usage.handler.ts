import {
  findReconciliation,
  upsertReconciliation,
  updateReconciliations,
} from "../../../infrastructure/persistence/admission-reconciliation.store.js";
import { legacySponsorshipRates } from "../../shared/legacy-sponsorship-rates.js";
import * as crypto from "node:crypto";
import { HttpStatus, Injectable } from "@nestjs/common";
import type { BillableInvocationAdmission } from "@prisma/client";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { AUDIT_DECISIONS, AUDIT_RESOURCE_TYPES } from "@lcsp/contracts/audit";
import {
  ADMISSION_FUNDING_PRINCIPALS,
  ADMISSION_STATES,
  BILLING_AUDIT_EVENT_TYPES,
  BILLING_ERROR_CODES,
  BILLING_INTEGRITY_REASONS,
  BILLING_ROLLOUT_MODES,
  CREDIT_LEDGER_SOURCES,
  MODEL_USAGE_DEBIT_MODES,
  PROVIDER_COMPLETION_STATES,
  PROVIDER_REJECTION_REASONS,
  RECONCILIATION_CASE_STATES,
  RECONCILIATION_SETTLEMENT_TOKEN_FIELDS,
  modelUsageOperationalWarnings,
  type AdmissionState,
  type ReconciliationSettlementPreview,
  type BillableInvocationSettlementRequest,
  type MicrocreditTariffRates,
  type MicrocreditUsageBuckets,
} from "@lcsp/contracts/billing";
// Capability hashing and signing run only in the Node billing path.
import { deriveAdmissionCapabilityDigest } from "@lcsp/contracts/billing/server";
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_STATUSES,
} from "@lcsp/contracts/outbox";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  toPrismaAdmissionState,
  toPrismaAuditResourceType,
  toPrismaAuthDecision,
  toPrismaBillingReconciliationState,
  toPrismaCreditLedgerSource,
  toPrismaOutboxAggregateType,
} from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { walletHasSpendableBalance } from "../../../../../platform/billing/spendable-balance.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { ModelPricingIncompleteRatesError } from "../../../domain/billing.errors.js";
import { ModelPricingCalculatorService } from "../../shared/model-pricing-calculator.service.js";
import { BillingRolloutAuthorityService } from "../../shared/billing-rollout-authority.service.js";
import { assertAdminSettlement } from "../../shared/admin-reconciliation-settlement.context.js";
import { SettleBillableInvocationUsageCommand } from "./settle-billable-invocation-usage.command.js";

export type SettleUsageExecutionResult = {
  preview?: ReconciliationSettlementPreview;
  settled: boolean;
  state: string;
  rolloutMode: string;
  debitMode: string;
  // Metered admin usage may be confirmed before an applicable price exists.
  calculatedMicrocredits: string | null;
  debitedMicrocredits: string;
  shadowMicrocredits: string | null;
  chargedMicrocredits: string;
  slotReleased: boolean;
  paymentRequired: boolean;
  settledAt: string | null;
};

/**
 * Business purpose: Acknowledge a durable completed response whose usage or monetary price is unresolved.
 * Business rules:
 * - Physical concurrency is released; no settlement, zero-price claim or wallet debit is implied.
 * Execution flow: 1. Preserve issuance authority. 2. Return unknown cost and the released physical slot.
 * Failure cases:
 * - This projection grants no authority to record usage; the transactional caller must persist it first.
 * Side effects:
 * - Pure response projection without database or provider writes.
 */
function pricingPendingResult(
  admission: {
    rolloutMode: string;
    debitMode: string;
  },
  state: AdmissionState = ADMISSION_STATES.PRICING_PENDING,
): SettleUsageExecutionResult {
  // A nullable cost is distinct from a free call; the open case retains the original token evidence.
  return {
    settled: false,
    state,
    rolloutMode: admission.rolloutMode,
    debitMode: admission.debitMode,
    calculatedMicrocredits: null,
    debitedMicrocredits: "0",
    shadowMicrocredits: null,
    chargedMicrocredits: "0",
    slotReleased: true,
    paymentRequired: false,
    settledAt: null,
  };
}

/**
 * Business purpose: Recognize the narrow provider refusals that cannot have consumed model usage.
 * Business rules:
 * - Credential rejection is FAILED with HTTP 401/403; unavailable model is FAILED with HTTP 404.
 * - Quota and rate-limit refusals require the matching normalized HTTP 402/429 pair.
 * - Silent first-output timeout requires FAILED with no HTTP status; HTTP 200 stream errors remain ambiguous.
 * - Any usage, tool call, or worker pre-socket claim prevents no-usage confirmation.
 * Execution flow: 1. Match a status/reason pair. 2. Reject token/tool evidence and generic worker claims.
 * Failure cases:
 * - Other HTTP statuses, error codes, partial responses and generic timeouts return false.
 * Side effects:
 * - Pure classification; authentication and admission state are checked by the caller.
 */
function isConfirmedNoUsageRejection(
  payload: BillableInvocationSettlementRequest,
): boolean {
  // Only normalized pre-generation provider responses release a failed attempt; HTTP 200 stream failures stay ambiguous.
  const isQuota =
    payload.responseStatus === "402" &&
    payload.finishReason === PROVIDER_REJECTION_REASONS.quotaExceeded;
  const isCredentialRejection =
    ["401", "403"].includes(payload.responseStatus ?? "") &&
    payload.finishReason === PROVIDER_REJECTION_REASONS.credentialRejected;
  const isModelUnavailable =
    payload.responseStatus === "404" &&
    payload.finishReason === PROVIDER_REJECTION_REASONS.modelUnavailable;
  const isRateLimited =
    payload.responseStatus === "429" &&
    payload.finishReason === PROVIDER_REJECTION_REASONS.rateLimited;
  const isSilentTimeout =
    payload.responseStatus === undefined &&
    payload.finishReason === PROVIDER_REJECTION_REASONS.firstOutputTimeout;
  return (
    payload.providerCompletionState === PROVIDER_COMPLETION_STATES.FAILED &&
    (isQuota ||
      isCredentialRejection ||
      isModelUnavailable ||
      isRateLimited ||
      isSilentTimeout) &&
    !payload.workerClaimedPreSocketError &&
    payload.workerClaimFailureCategory === undefined &&
    payload.workerClaimTimestamp === undefined &&
    payload.workerClaimSignature === undefined &&
    !payload.toolCallIds?.length &&
    [
      payload.inputTokens,
      payload.outputTokens,
      payload.totalTokens,
      payload.cachedInputTokens,
      payload.cacheWriteTokens,
      payload.cacheWrite5mTokens,
      payload.cacheWrite1hTokens,
      payload.reasoningTokens,
    ].every((value) => value === undefined)
  );
}

/**
 * Business purpose: Return the stable nonbillable terminal result for an accepted pre-generation refusal.
 * Business rules:
 * - No usage receipt or wallet debit exists; only the invocation slot is released.
 * Execution flow: 1. Preserve pinned rollout/debit authority. 2. Return zero charge and the original closure instant.
 * Failure cases:
 * - This projection cannot authorize closure; callers must verify fingerprint and state first.
 * Side effects:
 * - Pure response projection.
 */
function confirmedNoUsageResult(admission: {
  rolloutMode: string;
  debitMode: string;
  settledAt: Date | null;
}): SettleUsageExecutionResult {
  // A closed rejection is distinct from a paid SETTLED receipt and never requests customer payment.
  return {
    settled: false,
    state: ADMISSION_STATES.CONFIRMED_NO_USAGE,
    rolloutMode: admission.rolloutMode,
    debitMode: admission.debitMode,
    calculatedMicrocredits: "0",
    debitedMicrocredits: "0",
    shadowMicrocredits: null,
    chargedMicrocredits: "0",
    slotReleased: true,
    paymentRequired: false,
    settledAt: admission.settledAt?.toISOString() ?? null,
  };
}

/**
 * Business purpose: Compute deterministic settlement fingerprint for idempotent replay detection and conflict rejection.
 *
 * Business rules:
 * - Includes canonical token counts (including split cache-write counts), attempt ordinal, completion state, response ID, finish reason, and status.
 * - Format is deterministic SHA-256 digest.
 *
 * Execution flow:
 * 1. Assemble colon-delimited string of canonical settlement fields.
 * 2. Hash with SHA-256 and return hex string.
 *
 * Failure cases:
 * - Pure function; no failure.
 *
 * Side effects:
 * - Pure computation with zero external or stateful side effects.
 */
// Rationale ("Why"): ADR-028 Line 138 requires matching settlement replay to return previous result and conflicting payload to be rejected.
// Mechanism ("How"): Computes SHA-256 digest over normalized settlement parameters stored in ModelUsageReceipt.settlementIdempotencyKey.
// Invariants & Constraints: Identical payload yields identical fingerprint; any changed token or outcome alters fingerprint.
function computeSettlementFingerprint(
  payload: BillableInvocationSettlementRequest,
): string {
  const canonical = [
    payload.invocationId,
    payload.attemptOrdinal ?? 1,
    payload.providerCompletionState,
    payload.inputTokens !== undefined && payload.inputTokens !== null
      ? payload.inputTokens
      : "",
    payload.outputTokens !== undefined && payload.outputTokens !== null
      ? payload.outputTokens
      : "",
    payload.totalTokens !== undefined && payload.totalTokens !== null
      ? payload.totalTokens
      : "",
    payload.cachedInputTokens !== undefined &&
    payload.cachedInputTokens !== null
      ? payload.cachedInputTokens
      : "",
    payload.cacheWriteTokens !== undefined && payload.cacheWriteTokens !== null
      ? payload.cacheWriteTokens
      : "",
    // Why: Two cache-write TTL buckets can have different prices even when their aggregate is unchanged.
    // How: Bind both split counts to the settlement replay fingerprint.
    // Invariant: A changed 5m/1h distribution cannot replay an earlier receipt under the same invocation.
    payload.cacheWrite5mTokens !== undefined &&
    payload.cacheWrite5mTokens !== null
      ? payload.cacheWrite5mTokens
      : "",
    payload.cacheWrite1hTokens !== undefined &&
    payload.cacheWrite1hTokens !== null
      ? payload.cacheWrite1hTokens
      : "",
    payload.reasoningTokens !== undefined && payload.reasoningTokens !== null
      ? payload.reasoningTokens
      : "",
    payload.durationMs !== undefined && payload.durationMs !== null
      ? payload.durationMs
      : "",
    payload.providerResponseId ?? "",
    payload.finishReason ?? "",
    payload.responseStatus ?? "",
    // Why: A changed tool-call list must never replay against the original immutable receipt.
    // How: Include the canonical sorted IDs in the settlement fingerprint.
    // Invariant: An absent list and an explicit empty list carry the same lack of causation evidence.
    // Why: Legacy settled receipts were fingerprinted before tool-call evidence existed.
    // How: Add a versioned suffix only when the new immutable evidence is nonempty.
    // Invariant: Identical pre-upgrade settlement replays still match their stored fingerprint.
    ...(payload.toolCallIds?.length
      ? [`TOOL_CALL_IDS_V1:${JSON.stringify(payload.toolCallIds)}`]
      : []),
  ].join(":");
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

@Injectable()
@CommandHandler(SettleBillableInvocationUsageCommand)
export class SettleBillableInvocationUsageHandler implements ICommandHandler<
  SettleBillableInvocationUsageCommand,
  SettleUsageExecutionResult
> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly modelPricingCalculator: ModelPricingCalculatorService,
    private readonly rolloutAuthority: BillingRolloutAuthorityService,
  ) {}

  /**
   * Business purpose: Settle completed physical LLM usage under pinned debit authority with idempotent replay, canonical pricing and nonblocking operational warnings.
   *
   * Business rules:
   * - Admission must be in a dispatch/unknown state, SETTLED for receipt replay, or USAGE_PENDING/PRICING_PENDING for exact completed-evidence acknowledgement.
   * - Capability token digest must match stored digest.
   * - Uses row lock FOR UPDATE on BillableInvocationAdmission:
   *   1. If state is already CONFIRMED_NO_USAGE (closed by reconciliation):
   *      ADR-028 Line 157 terminal precedence prevents late settlement from rewriting decision or debiting.
   *      Conflicting evidence is permanently committed into BillingReconciliationCase under INTEGRITY_REVIEW.
   *   2. If state is already SETTLED (ADR-028 Line 138):
   *      If incoming payload matches original settlement fingerprint, return existing result idempotently without duplicate receipt.
   *      If payload conflicts with original settlement, reject with 409 Conflict.
   *   3. If COMPLETED but token usage evidence is missing/invalid:
   *      Must NOT transition to SETTLED or debit. USAGE_PENDING releases physical concurrency while EVIDENCE_PENDING retains the unresolved financial evidence; stronger integrity holds remain held.
   *   4. Missing usage persists USAGE_PENDING; missing tariff snapshots persist PRICING_PENDING. Unpriced secondary buckets intentionally charge zero while retaining verified usage.
   *      For metered admin work, preserve verified usage and leave the calculated cost unknown when pricing is unavailable.
   *   5. For customer or sponsored work, if COMPLETED and calculated usage exceeds admitted maximumExposureMicrocredits (ADR-028 Line 138):
   *      Settles actual priced usage and records an informational cost warning; no reconciliation case or concurrency hold is created for the estimate alone.
   *   6. If COMPLETED or explicit MAX_TOKENS with valid usage:
   *      Calculates microcredits using canonical ModelPricingCalculatorService (handling cache, reasoning, and rounding consistently with Admin preview).
   *      Persists ModelUsageReceipt with field isolation and settlementIdempotencyKey.
   *      Settles strictly under pinned issuance debit authority (OFF stays OFF, SHADOW stays SHADOW, ON debits only when active authority is ON).
   *      ON settlement pins the post-debit payment-required decision on its immutable receipt for final-call checkpointing and replay.
   *      Transitions admission to SETTLED, releases slot, updates reconciliation case to SETTLED_WITH_USAGE, and records AuditEvent.
   *   7. A fresh structured HTTP 402 quota refusal closes without charge; all other failure, timeout, or worker pre-socket error claims release physical capacity and transition to DISPATCH_UNKNOWN or OUTCOME_UNKNOWN,
   *      retaining maximum exposure, keeping slot held, and opening a BillingReconciliationCase.
   *
   * Execution flow:
   * 1. Look up admission by invocationId and admissionId.
   * 2. Verify the worker capability or explicit server-owned Admin permission.
   * 3. Compute incoming settlement fingerprint.
   * 4. Begin database transaction with row lock FOR UPDATE.
   * 5. Handle CONFIRMED_NO_USAGE terminal race, SETTLED replay idempotency, or new settlement.
   * 6. Validate token usage evidence; if invalid, transition to OUTCOME_UNKNOWN.
   * 7. Resolve pinned tariff rates; if missing or unresolvable, route to BILLING_INTEGRITY_REVIEW.
   * 8. Calculate pinned pricing and operational warnings; an Admin preview returns without writes, while confirmation must match the reviewed token.
   * 9. Persist ModelUsageReceipt, mark admission SETTLED, release slot, and emit AuditEvent. Administrator receipts always retain verified tokens and never charge a wallet; missing cost is recorded as null.
   * 10. Return the pinned payment-required decision from the locked post-debit balance for the wallet accounting version; OFF/SHADOW remain false.
   * 11. Commit transaction and return execution result.
   *
   * Failure cases:
   * - Throws 404 NOT_FOUND if admission does not exist.
   * - Throws 409 CONFLICT if admission was already resolved to CONFIRMED_NO_USAGE (conflicting evidence recorded).
   * - Throws 409 CONFLICT if admission was SETTLED and incoming replay has conflicting payload.
   * - Throws 422 UNPROCESSABLE_ENTITY if capability token does not match.
   * - Throws 422 UNPROCESSABLE_ENTITY if admission is in a non-settlable state.
   *
   * Side effects:
   * - Updates BillableInvocationAdmission state to SETTLED, DISPATCH_UNKNOWN, or OUTCOME_UNKNOWN.
   * - Updates or creates BillingReconciliationCase; transitions to INTEGRITY_REVIEW upon excessive usage, missing tariff, or late conflicting evidence.
   * - Creates one ModelUsageReceipt for verified completion or explicit Admin reconciliation; preserves the original worker callback fingerprint in audit evidence.
   * - Emits AuditEvent record for settled invocation usage.
   */
  // Rationale ("Why"): Implements Phase C shadow settlement accounting while preserving customer wallet balances, enforcing replay idempotency, and canonical tariff math.
  // Mechanism ("How"): Delegates pricing strictly to ModelPricingCalculatorService, enforces ADR-028 Line 138 fingerprint idempotency, and persists AuditEvent.
  // Invariants & Constraints: In SHADOW mode, debitedMicrocredits and chargedMicrocredits are strictly 0; missing token evidence never releases slot.
  async execute(
    command: SettleBillableInvocationUsageCommand,
  ): Promise<SettleUsageExecutionResult> {
    const { payload, correlationId = "usage-settle" } = command;

    const admin = command.adminReconciliation;
    if (admin) assertAdminSettlement(admin.rbacContext, correlationId);

    const admission = await this.prisma.billableInvocationAdmission.findUnique({
      where: { invocationId: payload.invocationId },
    });

    if (!admission || admission.id !== payload.admissionId) {
      throw problemException(
        BILLING_ERROR_CODES.admissionNotFound,
        correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }

    // Preview must never enter worker late-evidence or missing-wallet mutation paths.
    if (
      admin &&
      (![
        ADMISSION_STATES.USAGE_PENDING,
        ADMISSION_STATES.PRICING_PENDING,
        ADMISSION_STATES.OUTCOME_UNKNOWN,
        ADMISSION_STATES.DISPATCH_UNKNOWN,
        ADMISSION_STATES.SETTLED,
      ].some((state) => state === admission.state) ||
        (admin.preview && admission.state === ADMISSION_STATES.SETTLED) ||
        (admission.fundingPrincipal ===
          ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET &&
          !admission.walletId))
    )
      throw problemException(
        BILLING_ERROR_CODES.admissionInvalidState,
        correlationId,
        { status: HttpStatus.CONFLICT },
      );

    const expectedDigest = deriveAdmissionCapabilityDigest(
      payload.capabilityToken,
    );
    if (!admin && admission.capabilityDigest !== expectedDigest) {
      throw problemException(
        BILLING_ERROR_CODES.admissionCapabilityMismatch,
        correlationId,
        { status: HttpStatus.UNPROCESSABLE_ENTITY },
      );
    }

    const now = new Date();
    const usageFingerprint = computeSettlementFingerprint(payload);
    const settlementFingerprint =
      admin && !admin.preview
        ? crypto
            .createHash("sha256")
            .update(
              JSON.stringify({
                usageFingerprint,
                caseId: admin.caseId,
                actorId: admin.rbacContext.userId,
                previewToken: admin.previewToken,
                auditRationale: admin.auditRationale,
              }),
            )
            .digest("hex")
        : usageFingerprint;

    // Exact lost-response replay of this narrow refusal is terminal; conflicting late evidence still follows review.
    if (
      admission.state === ADMISSION_STATES.CONFIRMED_NO_USAGE &&
      isConfirmedNoUsageRejection(payload) &&
      admission.settlementFingerprint === settlementFingerprint
    ) {
      return confirmedNoUsageResult(admission);
    }
    // Check terminal precedence: if already CONFIRMED_NO_USAGE, route to BILLING_INTEGRITY_REVIEW
    if (admission.state === ADMISSION_STATES.CONFIRMED_NO_USAGE) {
      // ADR-028 Line 157: Terminal precedence prevents an unaudited late callback from rewriting a reviewed no-usage outcome.
      // Late conflicting evidence is appended to BILLING_INTEGRITY_REVIEW; it cannot debit until an explicit versioned audited reopen.
      // The original no-usage decision remains immutable history.
      await this.prisma.$transaction((tx) =>
        updateReconciliations(tx, {
          where: { invocationId: admission.invocationId },
          data: {
            state: RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
            conflictingPayload: {
              reportedAttemptOrdinal: payload.attemptOrdinal,
              providerCompletionState: payload.providerCompletionState,
              inputTokens: payload.inputTokens ?? 0,
              outputTokens: payload.outputTokens ?? 0,
              totalTokens: payload.totalTokens ?? 0,
              durationMs: payload.durationMs ?? null,
              providerResponseId: payload.providerResponseId ?? null,
              finishReason: payload.finishReason ?? null,
              reportedAt: now.toISOString(),
            },
            conflictDetectedAt: now,
            version: { increment: 1 },
          },
        }),
      );

      throw problemException(
        BILLING_ERROR_CODES.reconciliationAlreadyResolved,
        correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }

    if (
      admission.state !== ADMISSION_STATES.IN_FLIGHT &&
      admission.state !== ADMISSION_STATES.DISPATCH_UNKNOWN &&
      admission.state !== ADMISSION_STATES.OUTCOME_UNKNOWN &&
      admission.state !== ADMISSION_STATES.SETTLED &&
      admission.state !== ADMISSION_STATES.PRICING_PENDING &&
      admission.state !== ADMISSION_STATES.USAGE_PENDING
    ) {
      throw problemException(
        BILLING_ERROR_CODES.admissionInvalidState,
        correlationId,
        { status: HttpStatus.UNPROCESSABLE_ENTITY },
      );
    }

    // Rationale ("Why"): ADR-028 Line 216 mandates that an admission pins its rollout mode and authority at issuance.
    // Settlement may debit only an admission issued under eligible DEBIT_ENABLED authority;
    // a later process observing a newer mode (e.g. server switching OFF -> SHADOW, or SHADOW -> ON)
    // cannot upgrade an older admission retroactively.
    // Mechanism ("How"): An admission pinned with debitMode: OFF settles strictly under OFF (zero shadow, zero debit).
    // An admission pinned with debitMode: SHADOW settles strictly under SHADOW (shadow usage recorded, zero debit).
    // An admission pinned with debitMode: ON settles under ON only if active server authority is also DEBIT_ENABLED/ON.
    // Invariants: Retroactive authority upgrades are strictly impossible; pinned issuance authority governs settlement.
    const activeAuthority = this.rolloutAuthority.getActiveRolloutAuthority();
    const debitMode =
      admission.debitMode === MODEL_USAGE_DEBIT_MODES.OFF
        ? MODEL_USAGE_DEBIT_MODES.OFF
        : admission.debitMode === MODEL_USAGE_DEBIT_MODES.SHADOW
          ? MODEL_USAGE_DEBIT_MODES.SHADOW
          : admission.rolloutMode === BILLING_ROLLOUT_MODES.DEBIT_ENABLED &&
              admission.debitMode === MODEL_USAGE_DEBIT_MODES.ON &&
              activeAuthority.debitMode === MODEL_USAGE_DEBIT_MODES.ON
            ? MODEL_USAGE_DEBIT_MODES.ON
            : MODEL_USAGE_DEBIT_MODES.SHADOW;

    const result = await this.prisma.$transaction(async (tx) => {
      // ADR-028 Line 145: To prevent cross-command deadlocks, financial mutations acquire authoritative locks
      // in this order: wallet or platform-sponsorship aggregate, admission, original debit/reconciliation case, then projection/outbox writes.
      let lockedWallet: {
        id: string;
        balanceMicrocredits: bigint;
        availableCredits: bigint;
        accountingUnitVersion: number;
        version: number;
      } | null = null;

      if (
        admission.fundingPrincipal ===
        ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET
      ) {
        if (!admission.walletId) {
          // Fail closed: customer admission lacking walletId cannot settle; route to integrity review
          // Rationale: We commit the transition to BILLING_INTEGRITY_REVIEW and reconciliation case,
          // then return a failure flag so the outer handler throws HTTP 422 with the state safely persisted.
          // A corrupt wallet FK must not be revalidated by a second update of the same tuple.
          // Commit the integrity state and its case metadata in one admission UPDATE before returning 422.
          await upsertReconciliation(tx, {
            admissionTransition: {
              state: toPrismaAdmissionState(
                ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
              ),
              version: { increment: 1 },
            },
            where: { invocationId: admission.invocationId },
            create: {
              id: crypto.randomUUID(),
              caseId: `recon-${admission.invocationId}`,
              invocationId: admission.invocationId,
              admissionId: admission.id,
              state: toPrismaBillingReconciliationState(
                RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
              ),
              provider: admission.resolvedProvider,
              providerCorrelationId: admission.invocationId,
              auditRationale:
                "Customer admission lacking walletId during settlement; routed to integrity review",
            },
            update: {
              state: toPrismaBillingReconciliationState(
                RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
              ),
              auditRationale:
                "Customer admission lacking walletId during settlement; routed to integrity review",
            },
          });
          return {
            failClosedIntegrityReview: true,
            reason:
              "Customer admission lacking walletId during settlement; routed to integrity review",
          };
        }

        const [foundWallet] = await tx.$queryRaw<
          Array<{
            id: string;
            balanceMicrocredits: bigint;
            availableCredits: bigint;
            accountingUnitVersion: number;
            version: number;
          }>
        >`
          SELECT id, "balanceMicrocredits", "availableCredits", "accountingUnitVersion", version
          FROM "BillingWallet"
          WHERE id = ${admission.walletId}
          FOR UPDATE
        `;

        if (!foundWallet && admin)
          throw problemException(BILLING_ERROR_CODES.notFound, correlationId, {
            status: HttpStatus.NOT_FOUND,
          });
        if (!foundWallet) {
          // Fail closed: wallet row not found under row lock; route to integrity review
          // Rationale: Commits BILLING_INTEGRITY_REVIEW and BillingReconciliationCase before HTTP 422 rejection.
          // A corrupt wallet FK must not be revalidated by a second update of the same tuple.
          // Commit the integrity state and its case metadata in one admission UPDATE before returning 422.
          await upsertReconciliation(tx, {
            admissionTransition: {
              state: toPrismaAdmissionState(
                ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
              ),
              version: { increment: 1 },
            },
            where: { invocationId: admission.invocationId },
            create: {
              id: crypto.randomUUID(),
              caseId: `recon-${admission.invocationId}`,
              invocationId: admission.invocationId,
              admissionId: admission.id,
              state: toPrismaBillingReconciliationState(
                RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
              ),
              provider: admission.resolvedProvider,
              providerCorrelationId: admission.invocationId,
              auditRationale:
                "Customer wallet not found under FOR UPDATE lock during settlement; routed to integrity review",
            },
            update: {
              state: toPrismaBillingReconciliationState(
                RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
              ),
              auditRationale:
                "Customer wallet not found under FOR UPDATE lock during settlement; routed to integrity review",
            },
          });
          return {
            failClosedIntegrityReview: true,
            reason:
              "Customer wallet not found under FOR UPDATE lock during settlement; routed to integrity review",
          };
        }

        lockedWallet = foundWallet;
      } else {
        // Wallet-free settlement and case decisions share an operation-scoped funding lock.
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(hashtext('lcsp:platform-sponsorship'), hashtext(${admission.logicalOperationId}));
        `;
      }

      // Lock admission row FOR UPDATE second (strictly following ADR-028 lock ordering)
      const [lockedAdmission] = await tx.$queryRaw<
        Array<
          Pick<
            BillableInvocationAdmission,
            | "id"
            | "state"
            | "version"
            | "settlementFingerprint"
            | "reconciliationCaseId"
            | "reconciliationState"
            | "rolloutMode"
            | "debitMode"
            | "settledAt"
          >
        >
      >`
        SELECT id, state, version, "settlementFingerprint", "reconciliationCaseId", "reconciliationState", "rolloutMode", "debitMode", "settledAt"
        FROM "BillableInvocationAdmission"
        WHERE id = ${admission.id}
        FOR UPDATE
      `;

      if (!lockedAdmission) {
        throw problemException(
          BILLING_ERROR_CODES.admissionNotFound,
          correlationId,
          { status: HttpStatus.NOT_FOUND },
        );
      }

      if (lockedAdmission.state === ADMISSION_STATES.CONFIRMED_NO_USAGE) {
        // Concurrent identical callbacks must return the closure committed by their winner.
        if (
          isConfirmedNoUsageRejection(payload) &&
          lockedAdmission.settlementFingerprint === settlementFingerprint
        ) {
          return confirmedNoUsageResult(lockedAdmission);
        }
        // Late race conflict: reconciliation committed while we were waiting for row lock.
        // Return conflict sentinel so we can commit update to BillingReconciliationCase outside tx
        // without transaction rollback.
        return { raceConflict: true } as const;
      }

      // ADR-028 Line 138: Under row lock, handle replay idempotency vs payload conflict on SETTLED
      if (lockedAdmission.state === ADMISSION_STATES.SETTLED) {
        const existingReceipt = await tx.modelUsageReceipt.findUnique({
          where: { invocationId: admission.invocationId },
        });

        if (existingReceipt) {
          // Idempotent retry: matching settlement fingerprint returns previous result
          if (
            existingReceipt.settlementIdempotencyKey === settlementFingerprint
          ) {
            return {
              settled: true,
              state: ADMISSION_STATES.SETTLED,
              rolloutMode: admission.rolloutMode,
              debitMode,
              calculatedMicrocredits:
                existingReceipt.calculatedMicrocredits?.toString() ?? null,
              debitedMicrocredits:
                existingReceipt.debitedMicrocredits.toString(),
              shadowMicrocredits: existingReceipt.shadowMicrocredits
                ? existingReceipt.shadowMicrocredits.toString()
                : null,
              chargedMicrocredits: existingReceipt.chargedMicrocredits
                ? existingReceipt.chargedMicrocredits.toString()
                : "0",
              slotReleased: true,
              // Why: Replay must return the original post-debit decision even after a later top-up.
              // How: Read the immutable usage receipt snapshot rather than the current wallet balance.
              // Invariant: One invocation cannot change its payment pause decision on retry.
              paymentRequired: existingReceipt.paymentRequired,
              settledAt: existingReceipt.settledAt
                ? existingReceipt.settledAt.toISOString()
                : now.toISOString(),
            };
          }

          // Conflicting payload on already settled invocation is explicitly rejected
          throw problemException(
            BILLING_ERROR_CODES.admissionAlreadySettled,
            correlationId,
            { status: HttpStatus.CONFLICT },
          );
        }
      }

      if (admin) {
        // Lock order is unchanged. Manual correction is allowed only for case-bound, nonexecuting, unresolved work.
        const record = await findReconciliation(tx, { caseId: admin.caseId });
        if (
          !record ||
          record.admissionId !== admission.id ||
          ![
            ADMISSION_STATES.USAGE_PENDING,
            ADMISSION_STATES.PRICING_PENDING,
            ADMISSION_STATES.OUTCOME_UNKNOWN,
            ADMISSION_STATES.DISPATCH_UNKNOWN,
          ].some((state) => state === lockedAdmission.state) ||
          [
            RECONCILIATION_CASE_STATES.CLOSED,
            RECONCILIATION_CASE_STATES.CONFIRMED_NO_USAGE,
            RECONCILIATION_CASE_STATES.SETTLED_WITH_USAGE,
          ].some((state) => state === record.state)
        )
          throw problemException(
            BILLING_ERROR_CODES.admissionInvalidState,
            correlationId,
            { status: HttpStatus.CONFLICT },
          );
        const evidence =
          record.conflictingPayload &&
          typeof record.conflictingPayload === "object" &&
          !Array.isArray(record.conflictingPayload)
            ? (record.conflictingPayload as Record<string, unknown>)
            : {};
        if (lockedAdmission.state === ADMISSION_STATES.PRICING_PENDING)
          for (const field of RECONCILIATION_SETTLEMENT_TOKEN_FIELDS) {
            const saved = evidence[field];
            if (
              typeof saved === "number" &&
              Number.isSafeInteger(saved) &&
              saved >= 0 &&
              payload[field] !== saved
            )
              throw problemException(
                BILLING_ERROR_CODES.idempotencyConflict,
                correlationId,
                { status: HttpStatus.CONFLICT },
              );
          }
        if (
          typeof evidence.providerResponseId === "string" &&
          evidence.providerResponseId &&
          evidence.providerResponseId !== payload.providerResponseId
        )
          throw problemException(
            BILLING_ERROR_CODES.idempotencyConflict,
            correlationId,
            { status: HttpStatus.CONFLICT },
          );
      }

      // An identical completed callback replays its durable evidence; late conflicting callbacks cannot price or replace it.
      if (
        !admin &&
        (lockedAdmission.state === ADMISSION_STATES.PRICING_PENDING ||
          lockedAdmission.state === ADMISSION_STATES.USAGE_PENDING)
      ) {
        if (lockedAdmission.settlementFingerprint !== settlementFingerprint) {
          throw problemException(
            BILLING_ERROR_CODES.admissionAlreadySettled,
            correlationId,
            { status: HttpStatus.CONFLICT },
          );
        }
        return pricingPendingResult(admission, lockedAdmission.state);
      }

      // Branch A: COMPLETED -> Confirmed usage settlement
      if (
        payload.providerCompletionState ===
          PROVIDER_COMPLETION_STATES.COMPLETED ||
        payload.providerCompletionState ===
          PROVIDER_COMPLETION_STATES.MAX_TOKENS
      ) {
        // Invariant: Mandatory usage evidence check.
        // A COMPLETED claim without explicit inputTokens and outputTokens cannot be accepted as confirmed usage.
        // Physical completion releases a slot without claiming usage, a price, or monetary settlement.
        const hasValidTokens =
          typeof payload.inputTokens === "number" &&
          typeof payload.outputTokens === "number" &&
          payload.inputTokens >= 0 &&
          payload.outputTokens >= 0;

        if (admin && !hasValidTokens)
          throw problemException(
            BILLING_ERROR_CODES.validationFailed,
            correlationId,
            { status: HttpStatus.BAD_REQUEST },
          );
        if (
          !hasValidTokens &&
          lockedAdmission.reconciliationState !==
            RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW
        ) {
          // A completed response is different from a timeout: freeze its identity and keep financial evidence open.
          // Never weaken a prior exposure-integrity hold or fabricate a zero-token receipt.
          const evidence = {
            providerCompletionState: PROVIDER_COMPLETION_STATES.COMPLETED,
            providerResponseId: payload.providerResponseId,
            reportedAttemptOrdinal: payload.attemptOrdinal,
            toolCallIds: payload.toolCallIds ?? [],
            reportedAt: now.toISOString(),
          };
          await tx.billableInvocationAdmission.update({
            where: { id: admission.id },
            data: {
              state: ADMISSION_STATES.USAGE_PENDING,
              settlementFingerprint,
              inFlightLeaseExpiresAt: null,
              emittedToolCallIds: payload.toolCallIds ?? [],
              version: { increment: 1 },
            },
          });
          await upsertReconciliation(tx, {
            where: { invocationId: admission.invocationId },
            create: {
              caseId: `case-${admission.invocationId}`,
              invocationId: admission.invocationId,
              admissionId: admission.id,
              state: RECONCILIATION_CASE_STATES.EVIDENCE_PENDING,
              provider: admission.resolvedProvider,
              providerCorrelationId: admission.correlationId,
              conflictingPayload: evidence,
              version: 1,
            },
            update: {
              state: RECONCILIATION_CASE_STATES.EVIDENCE_PENDING,
              conflictingPayload: evidence,
              version: { increment: 1 },
            },
          });
          return pricingPendingResult(
            admission,
            ADMISSION_STATES.USAGE_PENDING,
          );
        }

        if (!hasValidTokens) {
          // Missing token usage: transition to OUTCOME_UNKNOWN, retain exposure, open reconciliation case, keep slot blocked
          await tx.billableInvocationAdmission.update({
            where: { id: admission.id },
            data: {
              state: ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
              version: { increment: 1 },
            },
          });

          await upsertReconciliation(tx, {
            where: { invocationId: admission.invocationId },
            create: {
              caseId: `case-${admission.invocationId}`,
              invocationId: admission.invocationId,
              admissionId: admission.id,
              state: RECONCILIATION_CASE_STATES.OPEN,
              provider: admission.resolvedProvider,
              providerCorrelationId: admission.correlationId,
              version: 1,
            },
            update: {
              // Why: Weaker missing-usage evidence cannot erase an existing Admin or pricing integrity decision.
              // How: Keep the case's current state on replay; only a newly created case starts OPEN.
              // Invariant: Prior INTEGRITY_REVIEW and its conflicting evidence remain visible for audit.
              version: { increment: 1 },
            },
          });

          return {
            settled: false,
            state: ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
            rolloutMode: admission.rolloutMode,
            debitMode,
            calculatedMicrocredits: "0",
            debitedMicrocredits: "0",
            shadowMicrocredits: null,
            chargedMicrocredits: "0",
            slotReleased: false,
            paymentRequired: false,
            settledAt: null,
          };
        }

        // Canonical Pricing Calculation using ModelPricingCalculatorService
        let rates: MicrocreditTariffRates | null = null;
        if (admission.tariffSnapshotId) {
          const tariff = await tx.customerModelTariffSnapshot.findUnique({
            where: { id: admission.tariffSnapshotId },
          });
          if (tariff) {
            rates = {
              input: tariff.inputMicrocreditsPerMillion,
              output: tariff.outputMicrocreditsPerMillion,
              reasoningPolicy: tariff.reasoningPolicy,
              reasoning: tariff.reasoningMicrocreditsPerMillion ?? undefined,
              cachedInputPolicy: tariff.cachedInputPolicy,
              cachedInput:
                tariff.cachedInputMicrocreditsPerMillion ?? undefined,
              cacheWritePolicy: tariff.cacheWritePolicy,
              cacheWrite: tariff.cacheWriteMicrocreditsPerMillion ?? undefined,
              cacheWrite5m:
                tariff.cacheWrite5mMicrocreditsPerMillion ?? undefined,
              cacheWrite1h:
                tariff.cacheWrite1hMicrocreditsPerMillion ?? undefined,
            };
          }
        } else if (admission.sponsorshipPolicySnapshotId) {
          // Historical calls retain their original platform rates; new sponsored calls use the pinned tariff above.
          rates = legacySponsorshipRates(admission.sponsorshipPolicy, {
            id: admission.sponsorshipPolicySnapshotId,
            provider: admission.resolvedProvider,
            model: admission.resolvedModel,
          });
        }

        /**
         * Business purpose: Retain completed usage for pricing review without blocking the customer's next physical call.
         * Business rules:
         * - Only COMPLETED with explicit valid token evidence enters this branch; unknown outcomes remain held.
         * - Preserve the original tariff pins, exposure and fingerprint; never debit, invent a price or permit redispatch.
         * Execution flow:
         * 1. Record physical completion and immutable callback identity.
         * 2. Store secret-free usage in the case.
         * 3. Acknowledge a released slot and unknown cost after the transaction commits.
         * Failure cases:
         * - Persistence failure rolls back completion and evidence together; retries cannot overwrite the original evidence.
         * Side effects:
         * - Updates admission and its reconciliation metadata atomically; creates no monetary receipt or ledger entry.
         */
        const recordPricingPending = async (
          reason: string,
        ): Promise<SettleUsageExecutionResult> => {
          if (admin)
            throw problemException(
              BILLING_ERROR_CODES.modelPricingIncompleteRates,
              correlationId,
              { status: HttpStatus.CONFLICT },
            );
          // Financial review remains open, but no provider request is still executing after verified completion.
          // Explicit evidence allowlist keeps the capability token and unrelated worker claims out of Admin case data.
          const evidence = {
            reason,
            reportedAttemptOrdinal: payload.attemptOrdinal,
            providerCompletionState: payload.providerCompletionState,
            inputTokens: payload.inputTokens,
            outputTokens: payload.outputTokens,
            totalTokens: payload.totalTokens,
            cachedInputTokens: payload.cachedInputTokens,
            cacheWriteTokens: payload.cacheWriteTokens,
            cacheWrite5mTokens: payload.cacheWrite5mTokens,
            cacheWrite1hTokens: payload.cacheWrite1hTokens,
            reasoningTokens: payload.reasoningTokens,
            providerResponseId: payload.providerResponseId,
            durationMs: payload.durationMs,
            finishReason: payload.finishReason,
            responseStatus: payload.responseStatus,
            toolCallIds: payload.toolCallIds ?? [],
            reportedAt: now.toISOString(),
          };
          await tx.billableInvocationAdmission.update({
            where: { id: admission.id },
            data: {
              state: ADMISSION_STATES.PRICING_PENDING,
              settlementFingerprint,
              inFlightLeaseExpiresAt: null,
              emittedToolCallIds: payload.toolCallIds ?? [],
              version: { increment: 1 },
            },
          });
          await upsertReconciliation(tx, {
            where: { invocationId: admission.invocationId },
            create: {
              caseId: `case-${admission.invocationId}`,
              invocationId: admission.invocationId,
              admissionId: admission.id,
              state: RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
              provider: admission.resolvedProvider,
              providerCorrelationId: admission.correlationId,
              conflictingPayload: evidence,
              conflictDetectedAt: now,
              version: 1,
            },
            update: {
              state: RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
              conflictingPayload: evidence,
              conflictDetectedAt: now,
              version: { increment: 1 },
            },
          });
          return pricingPendingResult(admission);
        };
        // Missing pricing holds monetary settlement. Admin metering can store confirmed usage without a price.
        const adminMetered =
          admission.fundingPrincipal ===
          ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED;
        if (!rates && !adminMetered) {
          return recordPricingPending(
            BILLING_INTEGRITY_REASONS.missingPinnedTariffSnapshot,
          );
        }

        // Unpriced secondary buckets are intentionally free; valid usage still produces a receipt.
        // A missing model tariff remains a separate coverage problem and is handled above.

        const usage: MicrocreditUsageBuckets = {
          inputTokens: BigInt(payload.inputTokens!),
          outputTokens: BigInt(payload.outputTokens!),
          cachedInputTokens:
            payload.cachedInputTokens !== undefined &&
            payload.cachedInputTokens !== null
              ? BigInt(payload.cachedInputTokens)
              : undefined,
          cacheWriteTokens:
            payload.cacheWriteTokens !== undefined &&
            payload.cacheWriteTokens !== null
              ? BigInt(payload.cacheWriteTokens)
              : undefined,
          // Why: Pinned tariffs may charge the two cache-write TTL buckets at different rates.
          // How: Pass both validated split counts into the canonical calculator.
          // Invariant: Aggregate writes and split writes must reconcile; neither is silently dropped.
          cacheWrite5mTokens:
            payload.cacheWrite5mTokens !== undefined
              ? BigInt(payload.cacheWrite5mTokens)
              : undefined,
          cacheWrite1hTokens:
            payload.cacheWrite1hTokens !== undefined
              ? BigInt(payload.cacheWrite1hTokens)
              : undefined,
          reasoningTokens:
            payload.reasoningTokens !== undefined &&
            payload.reasoningTokens !== null
              ? BigInt(payload.reasoningTokens)
              : undefined,
        };

        let calculatedMicrocredits: bigint | null = null;
        if (rates) {
          try {
            calculatedMicrocredits =
              this.modelPricingCalculator.calculateCharge({
                usage,
                ratesMicrocreditsPerMillion: rates,
              }).chargeMicrocredits;
          } catch (error: unknown) {
            // Preserve confirmed admin usage if a reported bucket lacks pricing. Monetary settlements still fail closed.
            if (!(error instanceof ModelPricingIncompleteRatesError)) {
              throw error;
            }
            if (!adminMetered) {
              return recordPricingPending(
                BILLING_ERROR_CODES.modelPricingIncompleteRates,
              );
            }
          }
        }

        // The original exposure is an operational estimate, not a spending ceiling.
        // Valid usage keeps the pinned tariff and ordinary atomic debit path even when actual cost exceeds it.
        // Timeout, absent usage, invalid pricing and conflicting callbacks retain their distinct guards above.
        const operationalWarnings = modelUsageOperationalWarnings({
          initialExposureMicrocredits: admission.initialExposureMicrocredits,
          calculatedMicrocredits,
          appliedMaxOutputTokens: admission.appliedMaxOutputTokens,
          outputTokens:
            payload.outputTokens === undefined
              ? null
              : BigInt(payload.outputTokens),
          providerCompletionState: payload.providerCompletionState,
          finishReason: payload.finishReason,
        });

        if (admin) {
          if (calculatedMicrocredits === null)
            throw problemException(
              BILLING_ERROR_CODES.modelPricingIncompleteRates,
              correlationId,
              { status: HttpStatus.CONFLICT },
            );
          const debit =
            admission.fundingPrincipal ===
              ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET &&
            debitMode === MODEL_USAGE_DEBIT_MODES.ON
              ? calculatedMicrocredits
              : 0n;
          const previewToken = crypto
            .createHash("sha256")
            .update(
              JSON.stringify({
                caseId: admin.caseId,
                actorId: admin.rbacContext.userId,
                version: lockedAdmission.version,
                usageFingerprint,
                tariffSnapshotId: admission.tariffSnapshotId,
                calculated: calculatedMicrocredits.toString(),
                debitMode,
                debit: debit.toString(),
                balance: lockedWallet?.balanceMicrocredits.toString() ?? null,
                auditRationale: admin.auditRationale,
              }),
            )
            .digest("hex");
          if (admin.preview)
            return {
              ...pricingPendingResult(admission, lockedAdmission.state),
              preview: {
                caseId: admin.caseId,
                invocationId: admission.invocationId,
                previewToken,
                calculatedMicrocredits: calculatedMicrocredits.toString(),
                debitedMicrocredits: debit.toString(),
                debitMode,
                tariffSnapshotId: admission.tariffSnapshotId,
                walletBalanceMicrocredits:
                  lockedWallet?.balanceMicrocredits.toString() ?? null,
                walletAfterMicrocredits: lockedWallet
                  ? (lockedWallet.balanceMicrocredits - debit).toString()
                  : null,
              },
            };
          // A changed case, wallet, authority or evidence requires another explicit review; exact successful retries replay above.
          if (!admin.previewToken || admin.previewToken !== previewToken)
            throw problemException(
              BILLING_ERROR_CODES.idempotencyConflict,
              correlationId,
              { status: HttpStatus.CONFLICT },
            );
        }

        let debitedMicrocredits = 0n;
        let chargedMicrocredits = 0n;
        let shadowMicrocredits: bigint | null = null;
        let paymentRequired = false;

        // Why: Platform-sponsored usage has no customer wallet and must never enter debit or customer shadow accounting.
        // How: Only customer-funded admissions enter the ON/SHADOW financial branches; all other outcomes retain zero debit.
        // Invariant: A platform-sponsored receipt may record calculated usage but cannot create a customer ledger debit.
        if (
          admission.fundingPrincipal ===
            ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET &&
          debitMode === MODEL_USAGE_DEBIT_MODES.ON
        ) {
          if (!lockedWallet || calculatedMicrocredits === null) {
            // Unreachable due to upfront check, but enforced fail closed
            throw problemException(
              BILLING_ERROR_CODES.notFound,
              correlationId,
              { status: HttpStatus.UNPROCESSABLE_ENTITY },
            );
          }

          debitedMicrocredits = calculatedMicrocredits;
          chargedMicrocredits = calculatedMicrocredits;

          // Rationale ("Why"): Live settlement under DEBIT_ENABLED must deduct microcredits atomically under row lock.
          // Mechanism ("How"): Locked BillingWallet FOR UPDATE upfront, deduct calculatedMicrocredits, project signed balance
          // (allowing signed negative balance per ADR-028 Line 140), increment version, create CreditLedgerEntry, and emit OutboxMessage.
          // Invariants: Single atomic transaction committing 5 records; wallet.version strictly increments.
          const newBalanceMicrocredits =
            lockedWallet.balanceMicrocredits - calculatedMicrocredits;
          const debitCredits = calculatedMicrocredits / 1_000_000n;
          // The wallet is locked. Rebuild the signed legacy balance from its ledger
          // because the cached available projection clamps debt and older settlements
          // may have overwritten it with the shadow microcredit balance.
          const legacyLedger =
            lockedWallet.accountingUnitVersion === 1
              ? await tx.creditLedgerEntry.aggregate({
                  where: { walletId: lockedWallet.id },
                  _sum: { deltaCredits: true },
                })
              : null;
          const authoritativeWholeBalance = legacyLedger
            ? (legacyLedger._sum.deltaCredits ?? 0n) - debitCredits
            : newBalanceMicrocredits / 1_000_000n;
          const newAvailableCredits =
            authoritativeWholeBalance > 0n ? authoritativeWholeBalance : 0n;
          paymentRequired = !walletHasSpendableBalance({
            accountingUnitVersion: lockedWallet.accountingUnitVersion,
            availableCredits: newAvailableCredits,
            balanceMicrocredits: newBalanceMicrocredits,
          });

          await tx.billingWallet.update({
            where: { id: lockedWallet.id },
            data: {
              balanceMicrocredits: newBalanceMicrocredits,
              availableCredits: newAvailableCredits,
              version: { increment: 1 },
            },
          });

          await tx.creditLedgerEntry.create({
            data: {
              userId: admission.userId ?? lockedWallet.id,
              walletId: lockedWallet.id,
              idempotencyKey: `debit-${admission.id}`,
              source: CREDIT_LEDGER_SOURCES.MODEL_USAGE_DEBIT,
              ledgerSource: toPrismaCreditLedgerSource(
                CREDIT_LEDGER_SOURCES.MODEL_USAGE_DEBIT,
              ),
              deltaCredits: -debitCredits,
              deltaMicrocredits: -calculatedMicrocredits,
              accountingUnitVersion: lockedWallet.accountingUnitVersion ?? 2,
              admissionId: admission.id,
              requestFingerprint: settlementFingerprint,
            },
          });

          await tx.outboxMessage.create({
            data: {
              id: crypto.randomUUID(),
              aggregateType: toPrismaOutboxAggregateType(
                OUTBOX_AGGREGATE_TYPES.billingWallet,
              ),
              aggregateId: lockedWallet.id,
              eventType: BILLING_AUDIT_EVENT_TYPES.usageSettled,
              payload: {
                admissionId: admission.id,
                invocationId: admission.invocationId,
                walletId: lockedWallet.id,
                calculatedMicrocredits: calculatedMicrocredits.toString(),
                debitedMicrocredits: calculatedMicrocredits.toString(),
                shadowMicrocredits: null,
                debitMode,
                settledAt: now.toISOString(),
                correlationId: correlationId ?? null,
              },
              // Why: Wallet settlement events enter the canonical pending outbox state in the same transaction as debit.
              status: OUTBOX_STATUSES.pending,
            },
          });
        } else if (
          admission.fundingPrincipal ===
            ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET &&
          debitMode === MODEL_USAGE_DEBIT_MODES.SHADOW
        ) {
          shadowMicrocredits = calculatedMicrocredits;
        }

        // Persist ModelUsageReceipt with field isolation and idempotency key
        await tx.modelUsageReceipt.create({
          data: {
            admissionId: admission.id,
            invocationId: admission.invocationId,
            providerCompletionState: payload.providerCompletionState,
            finishReason: payload.finishReason ?? null,
            responseStatus: payload.responseStatus ?? "200",
            operationType: admission.operationType,
            runtimePolicyVersion: admission.runtimePolicyVersion,
            durationMs: payload.durationMs ?? null,
            // Why: Retry cost analysis must tell a first call from a retried one on the receipt itself.
            // How: Copy the ordinal the server issued at admission; never trust the worker-reported value.
            // Invariant: The receipt ordinal always equals its admission's ordinal.
            attemptOrdinal: admission.attemptOrdinal,
            providerResponseId: payload.providerResponseId ?? null,
            // Why: An explicit zero is verified provider evidence, distinct from an unreported bucket.
            // How: Test definedness instead of truthiness when persisting normalized token counts.
            // Invariant: Receipt replay and audit retain exact integer counts, including zero.
            inputTokens:
              payload.inputTokens !== undefined
                ? BigInt(payload.inputTokens)
                : null,
            cachedInputTokens:
              payload.cachedInputTokens !== undefined
                ? BigInt(payload.cachedInputTokens)
                : null,
            cacheWriteTokens:
              payload.cacheWriteTokens !== undefined
                ? BigInt(payload.cacheWriteTokens)
                : null,
            cacheWrite5mTokens:
              payload.cacheWrite5mTokens !== undefined
                ? BigInt(payload.cacheWrite5mTokens)
                : null,
            cacheWrite1hTokens:
              payload.cacheWrite1hTokens !== undefined
                ? BigInt(payload.cacheWrite1hTokens)
                : null,
            outputTokens:
              payload.outputTokens !== undefined
                ? BigInt(payload.outputTokens)
                : null,
            reasoningTokens:
              payload.reasoningTokens !== undefined
                ? BigInt(payload.reasoningTokens)
                : null,
            totalTokens:
              payload.totalTokens !== undefined
                ? BigInt(payload.totalTokens)
                : null,
            calculatedMicrocredits,
            debitedMicrocredits,
            shadowMicrocredits,
            chargedMicrocredits,
            paymentRequired,
            settlementIdempotencyKey: settlementFingerprint,
            // Why: A downstream domain verdict must refer to a tool call from this physical response.
            // How: Pin only canonical identifiers in the immutable receipt at settlement.
            // Invariant: No model content or tool arguments are stored in billing evidence.
            toolCallIds: payload.toolCallIds ?? [],
            settledAt: now,
          },
        });

        // Settlement records provider usage only. An absent outputEvaluation means no downstream verdict,
        // avoiding an extra mandatory NOT_EVALUATED write while preserving financial atomicity.
        await tx.billableInvocationAdmission.update({
          where: { id: admission.id },
          data: {
            state: ADMISSION_STATES.SETTLED,
            maximumExposureMicrocredits: 0n,
            chargedMicrocredits,
            settlementFingerprint,
            settledAt: now,
            version: { increment: 1 },
          },
        });

        // Update reconciliation case if one exists
        await updateReconciliations(tx, {
          where: { invocationId: admission.invocationId },
          data: {
            state: RECONCILIATION_CASE_STATES.SETTLED_WITH_USAGE,
            resolvedBy: admin?.rbacContext.userId,
            auditRationale: admin?.auditRationale,
            resolvedAt: now,
            version: { increment: 1 },
          },
        });

        // Emit audit event for usage settlement
        await tx.auditEvent.create({
          data: {
            id: crypto.randomUUID(),
            eventType: BILLING_AUDIT_EVENT_TYPES.usageSettled,
            actorId: admission.userId ?? null,
            correlationId,
            resourceType: toPrismaAuditResourceType(
              AUDIT_RESOURCE_TYPES.httpRoute,
            ),
            resourceId: admission.id,
            decision: toPrismaAuthDecision(AUDIT_DECISIONS.allow),
            payload: {
              admissionId: admission.id,
              invocationId: admission.invocationId,
              providerCompletionState: payload.providerCompletionState,
              calculatedMicrocredits:
                calculatedMicrocredits?.toString() ?? null,
              debitedMicrocredits: debitedMicrocredits.toString(),
              shadowMicrocredits:
                shadowMicrocredits !== null
                  ? shadowMicrocredits.toString()
                  : null,
              chargedMicrocredits: chargedMicrocredits.toString(),
              debitMode,
              operationalWarnings,
              ...(admin
                ? {
                    reconciliationCaseId: admin.caseId,
                    reconciledBy: admin.rbacContext.userId,
                    auditRationale: admin.auditRationale,
                    originalCallbackFingerprint:
                      admission.settlementFingerprint,
                  }
                : {}),
              expectedCostMicrocredits:
                admission.initialExposureMicrocredits?.toString() ?? null,
              inputTokens: payload.inputTokens,
              outputTokens: payload.outputTokens,
              cachedInputTokens: payload.cachedInputTokens ?? 0,
              reasoningTokens: payload.reasoningTokens ?? 0,
            },
          },
        });

        return {
          settled: true,
          state: ADMISSION_STATES.SETTLED,
          rolloutMode: admission.rolloutMode,
          debitMode,
          calculatedMicrocredits: calculatedMicrocredits?.toString() ?? null,
          debitedMicrocredits: debitedMicrocredits.toString(),
          shadowMicrocredits:
            shadowMicrocredits !== null ? shadowMicrocredits.toString() : null,
          chargedMicrocredits: chargedMicrocredits.toString(),
          slotReleased: true,
          paymentRequired,
          settledAt: now.toISOString(),
        };
      }

      // Only a fresh IN_FLIGHT refusal may use the approved adapter exception; prior unknown/review states retain exposure.
      if (
        isConfirmedNoUsageRejection(payload) &&
        lockedAdmission.state === ADMISSION_STATES.IN_FLIGHT &&
        !lockedAdmission.reconciliationCaseId &&
        !lockedAdmission.settlementFingerprint
      ) {
        const closed = await tx.billableInvocationAdmission.update({
          where: { id: admission.id },
          data: {
            state: ADMISSION_STATES.CONFIRMED_NO_USAGE,
            maximumExposureMicrocredits: 0n,
            settledAt: now,
            settlementFingerprint,
            version: { increment: 1 },
          },
        });
        await tx.auditEvent.create({
          data: {
            id: crypto.randomUUID(),
            actorId: admin?.rbacContext.userId ?? admission.userId,
            eventType: BILLING_AUDIT_EVENT_TYPES.usageSettled,
            resourceType: toPrismaAuditResourceType(
              AUDIT_RESOURCE_TYPES.httpRoute,
            ),
            resourceId: admission.walletId ?? admission.id,
            decision: toPrismaAuthDecision(AUDIT_DECISIONS.allow),
            correlationId,
            payload: {
              admissionId: admission.id,
              invocationId: admission.invocationId,
              state: ADMISSION_STATES.CONFIRMED_NO_USAGE,
              reason: payload.finishReason,
              responseStatus: payload.responseStatus ?? null,
              debitedMicrocredits: "0",
            },
          },
        });
        return confirmedNoUsageResult(closed);
      }

      // A pre-existing financial-integrity hold is stronger than a later transport failure.
      const interruptedState =
        lockedAdmission.reconciliationState ===
        RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW
          ? ADMISSION_STATES.BILLING_INTEGRITY_REVIEW
          : null;
      // Branch B: Interrupted transport releases physical capacity; old financial exposure and evidence remain unresolved.
      if (
        payload.providerCompletionState === PROVIDER_COMPLETION_STATES.FAILED
      ) {
        await tx.billableInvocationAdmission.update({
          where: { id: admission.id },
          data: {
            state: interruptedState ?? ADMISSION_STATES.DISPATCH_UNKNOWN,
            version: { increment: 1 },
          },
        });

        await upsertReconciliation(tx, {
          where: { invocationId: admission.invocationId },
          create: {
            caseId: `case-${admission.invocationId}`,
            invocationId: admission.invocationId,
            admissionId: admission.id,
            state: RECONCILIATION_CASE_STATES.OPEN,
            provider: admission.resolvedProvider,
            providerCorrelationId: admission.correlationId,
            version: 1,
          },
          update: {
            // Why: A later FAILED callback must not downgrade a pricing anomaly to an ordinary open case.
            // How: Preserve the existing case state while recording that another callback arrived.
            // Invariant: Integrity review and retained exposure remain authoritative until audited resolution.
            version: { increment: 1 },
          },
        });

        return {
          settled: false,
          state: interruptedState ?? ADMISSION_STATES.DISPATCH_UNKNOWN,
          rolloutMode: admission.rolloutMode,
          debitMode,
          calculatedMicrocredits: "0",
          debitedMicrocredits: "0",
          shadowMicrocredits: null,
          chargedMicrocredits: "0",
          slotReleased: interruptedState === null,
          paymentRequired: false,
          settledAt: null,
        };
      }

      // Branch C: Timeout/disconnect releases capacity without inferring zero usage or a financial settlement.
      await tx.billableInvocationAdmission.update({
        where: { id: admission.id },
        data: {
          state: interruptedState ?? ADMISSION_STATES.OUTCOME_UNKNOWN,
          version: { increment: 1 },
        },
      });

      await upsertReconciliation(tx, {
        where: { invocationId: admission.invocationId },
        create: {
          caseId: `case-${admission.invocationId}`,
          invocationId: admission.invocationId,
          admissionId: admission.id,
          state: RECONCILIATION_CASE_STATES.OPEN,
          provider: admission.resolvedProvider,
          providerCorrelationId: admission.correlationId,
          version: 1,
        },
        update: {
          // Why: A timeout callback provides no evidence that can clear an existing integrity review.
          // How: Leave the existing case state unchanged and increment its version for traceability.
          // Invariant: A case previously escalated or flagged for integrity remains in that state.
          version: { increment: 1 },
        },
      });

      return {
        settled: false,
        state: interruptedState ?? ADMISSION_STATES.OUTCOME_UNKNOWN,
        rolloutMode: admission.rolloutMode,
        debitMode,
        calculatedMicrocredits: "0",
        debitedMicrocredits: "0",
        shadowMicrocredits: null,
        chargedMicrocredits: "0",
        slotReleased: interruptedState === null,
        paymentRequired: false,
        settledAt: null,
      };
    });

    // Why: When customer wallet is missing, the transition to BILLING_INTEGRITY_REVIEW and reconciliation case
    // are committed in the database transaction above. Now we reject the HTTP call with 422 Unprocessable Entity.
    if ("failClosedIntegrityReview" in result) {
      throw problemException(BILLING_ERROR_CODES.notFound, correlationId, {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
      });
    }

    if ("raceConflict" in result) {
      await this.prisma.$transaction((tx) =>
        updateReconciliations(tx, {
          where: { invocationId: admission.invocationId },
          data: {
            state: RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
            conflictingPayload: {
              reportedAttemptOrdinal: payload.attemptOrdinal,
              providerCompletionState: payload.providerCompletionState,
              inputTokens: payload.inputTokens ?? 0,
              outputTokens: payload.outputTokens ?? 0,
              totalTokens: payload.totalTokens ?? 0,
              durationMs: payload.durationMs ?? null,
              providerResponseId: payload.providerResponseId ?? null,
              finishReason: payload.finishReason ?? null,
              reportedAt: now.toISOString(),
            },
            conflictDetectedAt: now,
            version: { increment: 1 },
          },
        }),
      );

      throw problemException(
        BILLING_ERROR_CODES.reconciliationAlreadyResolved,
        correlationId,
        { status: HttpStatus.CONFLICT },
      );
    }

    return result;
  }
}
