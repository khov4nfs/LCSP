import {
  PHYSICAL_SLOT_STATES,
  resumedAttemptOrdinal,
} from "../../shared/interrupted-invocation-policy.js";
import { AUTH_ACCOUNT_STATUSES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  ADMISSION_FUNDING_PRINCIPALS,
  ADMISSION_STATES,
  RECONCILIATION_CASE_STATES,
  BILLING_ERROR_CODES,
  DEFAULT_ADMISSION_TTL_SECONDS,
  MODEL_USAGE_DEBIT_MODES,
  PILOT_MAX_IN_FLIGHT_INVOCATIONS_PER_WALLET,
  type AdmissionFundingPrincipal,
  type BillableInvocationAdmissionResponse,
  type ModelPricingScope,
} from "@lcsp/contracts/billing";
// Capability hashing and signing run only in the Node billing path.
import {
  computeAdmissionRequestFingerprint,
  deriveAdmissionCapabilityDigest,
  deriveAdmissionCapabilitySecret,
} from "@lcsp/contracts/billing/server";
import { RULE_SET_PREPARATION_SYSTEM_ACTOR } from "@lcsp/contracts/compliance-rule-set";
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import { randomUUID } from "node:crypto";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { ModelPricingNoCoverageError } from "../../../domain/billing.errors.js";
import {
  MODEL_PRICING_REPOSITORY,
  type ModelPricingRepositoryPort,
} from "../../../domain/repositories/model-pricing.port.js";
import { ModelPricingCalculatorService } from "../../shared/model-pricing-calculator.service.js";
import { BillingRolloutAuthorityService } from "../../shared/billing-rollout-authority.service.js";
import { RequestBillableInvocationAdmissionCommand } from "./request-billable-invocation-admission.command.js";
import {
  devAllowsResampleAfterSettle,
  devReleaseUnresolvedAttempts,
} from "../../shared/dev-admission-policy.js";

export type RequestAdmissionExecutionResult = {
  isReplay: boolean;
  data: BillableInvocationAdmissionResponse;
};

@Injectable()
@CommandHandler(RequestBillableInvocationAdmissionCommand)
export class RequestBillableInvocationAdmissionHandler implements ICommandHandler<
  RequestBillableInvocationAdmissionCommand,
  RequestAdmissionExecutionResult
> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
    @Inject(MODEL_PRICING_REPOSITORY)
    private readonly modelPricingRepo: ModelPricingRepositoryPort,
    private readonly modelPricingCalculator: ModelPricingCalculatorService,
    private readonly rolloutAuthority: BillingRolloutAuthorityService,
  ) {}

  /**
   * Business purpose: Issue a cryptographically bound, concurrency-controlled invocation admission for deepagents worker calls.
   *
   * Business rules:
   * - Capability HMAC tokens must be derived using a dedicated server-only master secret (BILLING_ADMISSION_MASTER_KEY), never worker keys.
   * - Assessment requests must possess a valid, unexpired execution lease token belonging to the target assessment.
   * - Platform-sponsored requests are strictly restricted to approved system policies (e.g. system preparation runs); arbitrary unlinked calls are rejected.
   * - Active administrators attributed by the persisted work owner may run metered invocations without a wallet, a wallet slot, or a published tariff.
   * - Customer-funded and platform-sponsored admissions pin published prices and calculate bounded reference exposure; funding principal independently controls customer debit.
   * - Token bounds (inputTokensUpperBound > 0, outputTokensUpperBound > 0) are strictly mandatory; no synthetic numeric defaults are permitted.
   * - Enforces 3 physical slots per wallet (ADMITTED, IN_FLIGHT, BILLING_INTEGRITY_REVIEW); uncertain transport outcomes retain financial review without occupying a slot.
   * - Row-level locking on BillingWallet ensures concurrent requests serialize deterministically.
   * - Customer wallet solvency uses signed microcredits after cutover (version 2) and legacy credits before cutover (version 1); a fractional positive version-2 balance remains spendable.
   * - Idempotent replays matching context return the existing admission (HTTP 200) with reconstructed capability token.
   * - Replaying unconsumed expired admission commits state EXPIRED to PostgreSQL before returning HTTP 422.
   * - Pins server-authoritative rolloutMode and debitMode at issuance time (ADR-028 Line 206-217):
   *   MODEL_USAGE_DEBIT=ON pins DEBIT_ENABLED and ON;
   *   MODEL_USAGE_DEBIT=SHADOW pins SHADOW_SETTLEMENT and SHADOW;
   *   default/OFF pins ADMISSION_REQUIRED and OFF.
   * - Enforces physical invocation retry and zero-redispatch rules under transaction lock (ADR-028 Line 70, 92, 220):
   *   blocks redispatch of live/completed work; uncertain attempts may be retried only under a validated replacement assessment execution lease;
   *   blocks further attempts for SETTLED operations (unless an explicitly enabled non-production development run re-samples a discarded paid sample, LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE=1; the same flag also releases earlier failed/unverified attempts of that operation as CONFIRMED_NO_USAGE so the retry is not blocked);
   *   permits incremented attemptOrdinal after terminal non-usage (CONFIRMED_NO_USAGE, EXPIRED);
   *   serializes concurrent retries under logical operation advisory lock and wallet lock, enforcing unique constraint on (logicalOperationId, attemptOrdinal).
   *
   * Execution flow:
   * 1. Validate that dedicated server master secret is configured, throwing immediately if missing or empty.
   * 2. Compute deterministic request fingerprint from input fields.
   * 3. Inspect if an admission with matching admissionRequestId already exists: on unconsumed expired admission, commit state EXPIRED to PostgreSQL before throwing 422.
   * 4. In a transaction, acquire a PostgreSQL transaction-scoped advisory lock on logicalOperationId to serialize all concurrent retries across both customer-wallet and platform-sponsored flows.
   * 5. Verify assessment ownership, execution lease token, and run context against AssessmentRuntime or AssessmentDiscoveryRun.
   * 6. Resolve the funding authority from persisted ownership: system sponsorship, active administrator metering, or customer wallet.
   * 7. Lock the customer wallet row with FOR UPDATE and sweep unconsumed expired admissions.
   * 8. Verify logical operation attempt history inside transaction lock: reject unresolved attempts (including BILLING_INTEGRITY_REVIEW) and non-monotonic attemptOrdinal.
   * 9. Verify wallet concurrency slot limit against unresolved admission states (including BILLING_INTEGRITY_REVIEW).
   * 10. Enforce mandatory token upper bounds (> 0).
   * 11. Pin the published tariff for customer/system calls; legacy sponsorship history stays on existing admissions. An administrator may proceed with unpriced usage when no tariff covers the model.
   * 12. Derive HMAC capability secret and digest.
   * 13. Insert BillableInvocationAdmission record with state ADMITTED, handling unique constraint collisions as concurrency conflict.
   * 14. Return admission response with 201 Created semantics.
   *
   * Failure cases:
   * - Throws Error when BILLING_ADMISSION_MASTER_KEY is missing or empty.
   * - Throws 401 when unauthenticated.
   * - Throws 402 PAYMENT_REQUIRED when customer wallet is empty or insufficient.
   * - Throws 403 FORBIDDEN when execution lease or run context mismatches or unauthorized sponsorship is requested.
   * - Throws 404 NOT_FOUND when assessment or preparation run does not exist.
   * - Throws 409 CONFLICT when replay fingerprint mismatches, wallet concurrency slot limit is reached, active attempts are unresolved (including BILLING_INTEGRITY_REVIEW), attemptOrdinal is non-monotonic, or concurrent race triggers unique constraint violation.
   * - Throws 422 UNPROCESSABLE_ENTITY when unconsumed admission is expired or token bounds are missing/non-positive.
   *
   * Side effects:
   * - Inserts a new BillableInvocationAdmission row.
   * - May transition expired unconsumed admissions to EXPIRED.
   */
  // Rationale ("Why"): Enforces pre-call admission control so unmetered, unauthorized, or insolvent provider dispatch is impossible.
  // Mechanism ("How"): Combines Postgres row lock on BillingWallet, execution lease verification against AssessmentRuntime, and dedicated HMAC capability token generation.
  // Invariants & Constraints: BILLING_ADMISSION_MASTER_KEY is server-private; pins server-authoritative rolloutMode and debitMode; at most 3 physical slots per wallet under its row lock.
  async execute(
    command: RequestBillableInvocationAdmissionCommand,
  ): Promise<RequestAdmissionExecutionResult> {
    const { payload, correlationId = "admission-request" } = command;
    let issuedAttemptOrdinal = payload.attemptOrdinal;
    const fingerprint = computeAdmissionRequestFingerprint(payload);

    // Why: Server capability tokens must be signed with a dedicated server-only master secret,
    // never WORKER_API_KEY which workers know and hold, and never an insecure fallback.
    // How: Validate BILLING_ADMISSION_MASTER_KEY from ConfigService / process.env and fail immediately if absent.
    // Invariants: Server-issued capability secret cannot be forged by worker nodes.
    const serverSecret =
      this.configService.get<string>("billing.admissionMasterKey")?.trim() ||
      process.env.BILLING_ADMISSION_MASTER_KEY?.trim();

    if (!serverSecret || serverSecret.length < 16) {
      throw new Error(
        "BILLING_ADMISSION_MASTER_KEY is not configured or empty. Server capability secret derivation requires a dedicated server master secret.",
      );
    }

    const dbUtcNow = await this.modelPricingRepo.getDbUtcNow();

    // 1. Check existing record for idempotent replay outside of creation transaction
    // Why: When an unconsumed admission is expired, transitioning to EXPIRED must be durably committed
    // even though the HTTP response is an unprocessable entity (422) error.
    // How: Execute the state update directly on this.prisma before throwing problemException so rollback cannot revert it.
    // Invariants: Replaying an expired unconsumed admission permanently commits state: EXPIRED to PostgreSQL.
    const existing = await this.prisma.billableInvocationAdmission.findUnique({
      where: { admissionRequestId: payload.admissionRequestId },
    });

    if (existing) {
      // Multi-factor validation for idempotency
      if (existing.requestFingerprint !== fingerprint) {
        throw problemException(
          BILLING_ERROR_CODES.idempotencyConflict,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      }
      if (
        existing.executionLeaseToken !==
          (payload.executionLeaseToken ?? null) ||
        existing.runId !== payload.runId
      ) {
        throw problemException(
          BILLING_ERROR_CODES.admissionContextMismatch,
          correlationId,
          { status: HttpStatus.FORBIDDEN },
        );
      }
      let replay = existing;
      if (
        existing.state === ADMISSION_STATES.ADMITTED &&
        existing.expiresAt.getTime() <= dbUtcNow.getTime()
      ) {
        // Why: Consume can win after this replay reads ADMITTED but before expiry is persisted.
        // How: Expire only the same state and version; reread if CAS loses to the consume transaction.
        // Invariant: A live IN_FLIGHT provider call must never be overwritten to EXPIRED or free its slot.
        const expired =
          await this.prisma.billableInvocationAdmission.updateMany({
            where: {
              id: existing.id,
              state: ADMISSION_STATES.ADMITTED,
              version: existing.version,
              expiresAt: { lte: dbUtcNow },
            },
            data: {
              state: ADMISSION_STATES.EXPIRED,
              version: { increment: 1 },
            },
          });
        if (expired.count === 1) {
          throw problemException(
            BILLING_ERROR_CODES.admissionExpired,
            correlationId,
            { status: HttpStatus.UNPROCESSABLE_ENTITY },
          );
        }
        const refreshed =
          await this.prisma.billableInvocationAdmission.findUnique({
            where: { id: existing.id },
          });
        if (!refreshed || refreshed.state === ADMISSION_STATES.ADMITTED) {
          throw problemException(
            BILLING_ERROR_CODES.concurrencyConflict,
            correlationId,
            { status: HttpStatus.CONFLICT },
          );
        }
        if (refreshed.state === ADMISSION_STATES.EXPIRED) {
          throw problemException(
            BILLING_ERROR_CODES.admissionExpired,
            correlationId,
            { status: HttpStatus.UNPROCESSABLE_ENTITY },
          );
        }
        replay = refreshed;
      }

      // Reconstruct capability token using HMAC
      const capabilityToken = deriveAdmissionCapabilitySecret(
        serverSecret,
        replay.admissionRequestId,
        replay.requestFingerprint,
        replay.invocationId,
      );

      return {
        isReplay: true,
        data: {
          admissionId: replay.id,
          invocationId: replay.invocationId,
          admissionRequestId: replay.admissionRequestId,
          attemptOrdinal: replay.attemptOrdinal,
          fundingPrincipal: replay.fundingPrincipal,
          state: replay.state,
          rolloutMode: replay.rolloutMode,
          debitMode: replay.debitMode,
          tariffSnapshotId: replay.tariffSnapshotId ?? null,
          tariffAssignmentId: replay.tariffAssignmentId ?? null,
          sponsorshipPolicySnapshotId:
            replay.sponsorshipPolicySnapshotId ?? null,
          appliedMaxOutputTokens: replay.appliedMaxOutputTokens,
          resolvedProvider: replay.resolvedProvider,
          resolvedModel: replay.resolvedModel,
          maximumExposureMicrocredits:
            replay.maximumExposureMicrocredits.toString(),
          // Invariant (WP8-G04): Preserve true historical state.
          // For legacy historical records closed prior to migration 20261127090000, initialExposureMicrocredits is NULL.
          // We MUST return null to indicate the absence of a historical snapshot, NEVER falling back to maximumExposureMicrocredits (which is 0n on closed records).
          initialExposureMicrocredits:
            replay.initialExposureMicrocredits !== null
              ? replay.initialExposureMicrocredits.toString()
              : null,
          capabilityToken,
          admittedAt: replay.admittedAt.toISOString(),
          expiresAt: replay.expiresAt.toISOString(),
        },
      };
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Invariant (ADR-028 Line 70, 92, 220): PostgreSQL transaction-scoped advisory lock on logicalOperationId.
        // Serializes all concurrent admission attempts for the same logical operation across BOTH
        // customer-wallet and platform-sponsored flows, regardless of identical or differing attemptOrdinals.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('lcsp:billable-logical-operation'), hashtext(${payload.logicalOperationId}));`;

        // 2. Resolve owner and funding principal with strict context and authority verification
        let userId: string | null;
        let fundingPrincipal: AdmissionFundingPrincipal =
          ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET;

        if (payload.assessmentId) {
          const assessment = await tx.assessment.findUnique({
            where: { id: payload.assessmentId },
            select: { ownerId: true },
          });
          if (!assessment) {
            throw problemException(
              BILLING_ERROR_CODES.notFound,
              correlationId,
              {
                status: HttpStatus.NOT_FOUND,
              },
            );
          }

          // Why: An assessment admission must prove possession of an active, unexpired lease token for that assessment.
          // How: Verify leaseToken and runId against AssessmentRuntime or AssessmentDiscoveryRun.
          // Invariants: Untrusted or expired worker requests cannot spend customer wallet credits.
          if (!payload.executionLeaseToken || !payload.runId) {
            throw problemException(
              BILLING_ERROR_CODES.admissionContextMismatch,
              correlationId,
              { status: HttpStatus.FORBIDDEN },
            );
          }

          const runtime = await tx.assessmentRuntime.findUnique({
            where: { assessmentId: payload.assessmentId },
          });

          const isRuntimeValid =
            runtime &&
            runtime.leaseToken === payload.executionLeaseToken &&
            runtime.leaseExpiresAt &&
            runtime.leaseExpiresAt.getTime() > dbUtcNow.getTime() &&
            (runtime.currentExecutionId === payload.runId ||
              runtime.threadId === payload.runId);

          if (!isRuntimeValid) {
            const discoveryRun = await tx.assessmentDiscoveryRun.findUnique({
              where: { runId: payload.runId },
            });

            const isDiscoveryValid =
              discoveryRun &&
              discoveryRun.assessmentId === payload.assessmentId &&
              discoveryRun.leaseToken === payload.executionLeaseToken &&
              discoveryRun.leaseExpiresAt &&
              discoveryRun.leaseExpiresAt.getTime() > dbUtcNow.getTime();

            if (!isDiscoveryValid) {
              throw problemException(
                BILLING_ERROR_CODES.admissionContextMismatch,
                correlationId,
                { status: HttpStatus.FORBIDDEN },
              );
            }
          }

          userId = assessment.ownerId;
        } else if (payload.preparationRunId) {
          const run = await tx.ruleSetPreparationRun.findUnique({
            where: { id: payload.preparationRunId },
            select: { requestedBy: true },
          });
          if (!run) {
            throw problemException(
              BILLING_ERROR_CODES.notFound,
              correlationId,
              {
                status: HttpStatus.NOT_FOUND,
              },
            );
          }
          // Why: Only approved system runs qualify for platform sponsorship.
          // User-requested preparation uses the persistently attributed requester's funding policy.
          // Why: Preparation and usage telemetry must agree on the single system actor identity.
          // How: Compare the persisted requester with the canonical contract constant.
          // Invariant: Only an actual system-owned run receives platform sponsorship.
          if (run.requestedBy === RULE_SET_PREPARATION_SYSTEM_ACTOR) {
            fundingPrincipal = ADMISSION_FUNDING_PRINCIPALS.PLATFORM_SPONSORED;
            userId = null;
          } else {
            userId = run.requestedBy;
          }
        } else {
          // Arbitrary unlinked requests without assessmentId or approved sponsorship policy are rejected!
          throw problemException(
            BILLING_ERROR_CODES.admissionContextMismatch,
            correlationId,
            { status: HttpStatus.FORBIDDEN },
          );
        }

        // Resolve exemption from the account bound to the verified work. Worker callers cannot supply a role.
        if (userId) {
          const owner = await tx.user.findUnique({
            where: { id: userId },
            select: { role: true, accessStatus: true },
          });
          if (
            owner?.role === AUTH_USER_ROLES.admin &&
            owner.accessStatus === AUTH_ACCOUNT_STATUSES.active
          ) {
            fundingPrincipal = ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED;
          }
        }
        const adminMetered =
          fundingPrincipal === ADMISSION_FUNDING_PRINCIPALS.ADMIN_METERED;
        let walletId: string | null = null;

        // 3. For customer wallet, row-lock the wallet and check concurrency slot & solvency
        if (
          fundingPrincipal === ADMISSION_FUNDING_PRINCIPALS.CUSTOMER_WALLET &&
          userId
        ) {
          const [lockedWallet] = await tx.$queryRaw<
            Array<{
              id: string;
              availableCredits: bigint;
              balanceMicrocredits: bigint;
              accountingUnitVersion: number;
            }>
          >`SELECT id, "availableCredits", "balanceMicrocredits", "accountingUnitVersion" FROM "BillingWallet" WHERE "userId" = ${userId} FOR UPDATE;`;

          // Why: The public whole-credit projection may be zero while a cutover wallet still owns positive fractional microcredits.
          // How: Use the signed microcredit ledger projection only for version 2; version 1 still derives authority from legacy credits.
          // Invariant: Unknown accounting versions fail closed, and shadow microcredits cannot fund a pre-cutover wallet.
          const hasSpendableBalance =
            lockedWallet?.accountingUnitVersion === 2
              ? lockedWallet.balanceMicrocredits > 0n
              : lockedWallet?.accountingUnitVersion === 1
                ? lockedWallet.availableCredits > 0n
                : false;
          if (!hasSpendableBalance) {
            throw problemException(
              BILLING_ERROR_CODES.paymentRequired,
              correlationId,
              { status: HttpStatus.PAYMENT_REQUIRED },
            );
          }

          walletId = lockedWallet.id;

          // Transition unconsumed expired admissions to EXPIRED to free slots cleanly
          await tx.billableInvocationAdmission.updateMany({
            where: {
              walletId: lockedWallet.id,
              state: ADMISSION_STATES.ADMITTED,
              expiresAt: { lte: dbUtcNow },
            },
            data: {
              state: ADMISSION_STATES.EXPIRED,
              version: { increment: 1 },
            },
          });

          // Invariant (ADR-028 Line 70, 92, 220): Physical invocation retry & zero-redispatch rules under transaction lock.
          // Evaluated before wallet-level concurrency count so logical operation conflicts (redispatch / retry races)
          // produce canonical operation-level problem codes (concurrencyConflict / idempotencyConflict).
          // 1. Monotonic attempt ordinal check: Each subsequent physical attempt for a logical operation must have a strictly increasing attemptOrdinal.
          //    Attempting to reuse an existing or decremented ordinal is an idempotency conflict.
          // 2. Zero-redispatch concurrency check: While a prior attempt is active or unresolved
          //    (ADMITTED, IN_FLIGHT, DISPATCH_UNKNOWN, OUTCOME_UNKNOWN, or BILLING_INTEGRITY_REVIEW),
          //    requesting a subsequent physical dispatch is forbidden to prevent duplicate in-flight provider calls or competing with unverified integrity review.
          // 3. Concluded operation check: If any prior attempt already concluded in SETTLED, the business operation is finished; further attempts are rejected.
          const existingForOperation = await devReleaseUnresolvedAttempts(
            tx,
            await tx.billableInvocationAdmission.findMany({
              where: {
                logicalOperationId: payload.logicalOperationId,
                ...(payload.assessmentId
                  ? { assessmentId: payload.assessmentId }
                  : {}),
              },
              orderBy: { attemptOrdinal: "desc" },
            }),
          );

          if (existingForOperation.length > 0) {
            const maxOrdinal = Math.max(
              ...existingForOperation.map((a) => a.attemptOrdinal),
            );
            // The operation lock serializes replacement admissions; the validated new lease is the Resume fence.
            const resumedOrdinal = resumedAttemptOrdinal(
              existingForOperation,
              payload,
            );
            if (resumedOrdinal !== null) issuedAttemptOrdinal = resumedOrdinal;
            if (
              resumedOrdinal === null &&
              payload.attemptOrdinal <= maxOrdinal
            ) {
              throw problemException(
                BILLING_ERROR_CODES.idempotencyConflict,
                correlationId,
                { status: HttpStatus.CONFLICT },
              );
            }

            const activeUnresolved = existingForOperation.find(
              (a) =>
                a.state === ADMISSION_STATES.ADMITTED ||
                a.state === ADMISSION_STATES.IN_FLIGHT ||
                (resumedOrdinal === null &&
                  (a.state === ADMISSION_STATES.DISPATCH_UNKNOWN ||
                    a.state === ADMISSION_STATES.OUTCOME_UNKNOWN)) ||
                a.state === ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
            );

            if (activeUnresolved) {
              throw problemException(
                BILLING_ERROR_CODES.concurrencyConflict,
                correlationId,
                { status: HttpStatus.CONFLICT },
              );
            }

            const settledAttempt = existingForOperation.find(
              // Completed work awaiting a price is also non-dispatchable; only a different logical operation may proceed.
              (a) =>
                a.state === ADMISSION_STATES.SETTLED ||
                a.state === ADMISSION_STATES.PRICING_PENDING ||
                a.state === ADMISSION_STATES.USAGE_PENDING,
            );
            if (
              settledAttempt &&
              (settledAttempt.state === ADMISSION_STATES.PRICING_PENDING ||
                settledAttempt.state === ADMISSION_STATES.USAGE_PENDING ||
                !devAllowsResampleAfterSettle())
            ) {
              throw problemException(
                BILLING_ERROR_CODES.admissionAlreadySettled,
                correlationId,
                { status: HttpStatus.CONFLICT },
              );
            }
          }

          // Count physical occupancy only; financial uncertainty remains in the reconciliation record.
          const activeCount = await tx.billableInvocationAdmission.count({
            where: {
              walletId: lockedWallet.id,
              OR: [
                { state: { in: PHYSICAL_SLOT_STATES } },
                // Preserve legacy integrity holds even when their admission still uses an uncertain transport state.
                {
                  state: {
                    in: [
                      ADMISSION_STATES.OUTCOME_UNKNOWN,
                      ADMISSION_STATES.DISPATCH_UNKNOWN,
                    ],
                  },
                  reconciliationState:
                    RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
                },
              ],
            },
          });

          if (activeCount >= PILOT_MAX_IN_FLIGHT_INVOCATIONS_PER_WALLET) {
            throw problemException(
              BILLING_ERROR_CODES.walletConcurrencyLimitExceeded,
              correlationId,
              { status: HttpStatus.CONFLICT }, // 409 or 429
            );
          }
        } else {
          // Wallet-free invocations still serialize attempts of the same operation under the operation lock.
          const attempts = await tx.billableInvocationAdmission.findMany({
            where: {
              logicalOperationId: payload.logicalOperationId,
              ...(payload.assessmentId
                ? { assessmentId: payload.assessmentId }
                : {}),
              ...(payload.preparationRunId
                ? { preparationRunId: payload.preparationRunId }
                : {}),
            },
            orderBy: { attemptOrdinal: "desc" },
          });
          const existingForOperation = adminMetered
            ? await devReleaseUnresolvedAttempts(tx, attempts)
            : attempts;

          if (existingForOperation.length > 0) {
            const maxOrdinal = Math.max(
              ...existingForOperation.map((a) => a.attemptOrdinal),
            );
            // The operation lock serializes replacement admissions; the validated new lease is the Resume fence.
            const resumedOrdinal = resumedAttemptOrdinal(
              existingForOperation,
              payload,
            );
            if (resumedOrdinal !== null) issuedAttemptOrdinal = resumedOrdinal;
            if (
              resumedOrdinal === null &&
              payload.attemptOrdinal <= maxOrdinal
            ) {
              throw problemException(
                BILLING_ERROR_CODES.idempotencyConflict,
                correlationId,
                { status: HttpStatus.CONFLICT },
              );
            }

            const activeUnresolved = existingForOperation.find(
              (a) =>
                a.state === ADMISSION_STATES.ADMITTED ||
                a.state === ADMISSION_STATES.IN_FLIGHT ||
                (resumedOrdinal === null &&
                  (a.state === ADMISSION_STATES.DISPATCH_UNKNOWN ||
                    a.state === ADMISSION_STATES.OUTCOME_UNKNOWN)) ||
                a.state === ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
            );

            if (activeUnresolved) {
              throw problemException(
                BILLING_ERROR_CODES.concurrencyConflict,
                correlationId,
                { status: HttpStatus.CONFLICT },
              );
            }

            const settledAttempt = existingForOperation.find(
              // Completed work awaiting a price is also non-dispatchable; only a different logical operation may proceed.
              (a) =>
                a.state === ADMISSION_STATES.SETTLED ||
                a.state === ADMISSION_STATES.PRICING_PENDING ||
                a.state === ADMISSION_STATES.USAGE_PENDING,
            );
            if (
              settledAttempt &&
              (settledAttempt.state === ADMISSION_STATES.PRICING_PENDING ||
                settledAttempt.state === ADMISSION_STATES.USAGE_PENDING ||
                !devAllowsResampleAfterSettle())
            ) {
              throw problemException(
                BILLING_ERROR_CODES.admissionAlreadySettled,
                correlationId,
                { status: HttpStatus.CONFLICT },
              );
            }
          }
        }

        // 4. Validate mandatory token bounds and resolve effective tariff & exposure
        // Why: Token bounds define the absolute financial exposure ceiling. Omitting bounds must reject.
        // How: Enforce positive integers for both input and output bounds.
        // Invariants: Never fall back to implicit or synthetic exposure defaults.
        if (
          payload.inputTokensUpperBound == null ||
          payload.outputTokensUpperBound == null ||
          typeof payload.inputTokensUpperBound !== "number" ||
          typeof payload.outputTokensUpperBound !== "number" ||
          payload.inputTokensUpperBound <= 0 ||
          payload.outputTokensUpperBound <= 0
        ) {
          throw problemException(
            BILLING_ERROR_CODES.validationFailed,
            correlationId,
            { status: HttpStatus.UNPROCESSABLE_ENTITY },
          );
        }

        // One published price catalog serves cost calculation for every principal; the persisted
        // SYSTEM run above authorizes sponsorship, while fundingPrincipal independently prevents customer debit.
        let tariffSnapshotId: string | null = null;
        let tariffAssignmentId: string | null = null;
        let pricingResolution: ModelPricingScope | null = null;
        // Legacy alias remains readable for replay only; new calls have no separate sponsorship record.
        const sponsorshipPolicySnapshotId: string | null = null;
        const runtimePolicyVersion = "WP8_PILOT_V1";
        let maximumExposureMicrocredits = 0n;
        const candidates =
          await this.modelPricingRepo.listActiveAssignmentsAt(dbUtcNow);
        try {
          const tariff = this.modelPricingCalculator.resolveEffectiveTariff({
            provider: payload.requestedProvider,
            resolvedModel: payload.requestedModel,
            candidates,
          });
          maximumExposureMicrocredits =
            this.modelPricingCalculator.calculateMaximumExposure({
              inputTokensUpperBound: BigInt(payload.inputTokensUpperBound),
              outputTokensUpperBound: BigInt(payload.outputTokensUpperBound),
              ratesMicrocreditsPerMillion: tariff.ratesMicrocreditsPerMillion,
            });
          tariffSnapshotId = tariff.snapshotId;
          tariffAssignmentId = tariff.assignmentId;
          pricingResolution = tariff.scope;
        } catch (error: unknown) {
          // Only Admin metering permits missing prices. Sponsored/customer work must have real published coverage.
          if (!adminMetered || !(error instanceof ModelPricingNoCoverageError))
            throw error;
        }

        // 5. Derive capability secret & digest
        const invocationId = `inv-${randomUUID()}`;
        const capabilityToken = deriveAdmissionCapabilitySecret(
          serverSecret,
          payload.admissionRequestId,
          fingerprint,
          invocationId,
        );
        const capabilityDigest =
          deriveAdmissionCapabilityDigest(capabilityToken);
        const expiresAt = new Date(
          dbUtcNow.getTime() + DEFAULT_ADMISSION_TTL_SECONDS * 1000,
        );

        // Rationale ("Why"): ADR-028 Line 206-217 defines server-authoritative monotonic rollout progression:
        // TELEMETRY_ONLY -> SHADOW_PRICING -> ADMISSION_REQUIRED -> SHADOW_SETTLEMENT -> DEBIT_ENABLED.
        // Mechanism ("How"): At admission issuance, the admission pins both its rolloutMode and debitMode
        // based on the server's configured rollout authority from BillingRolloutAuthorityService,
        // ensuring immutable authority for downstream settlement without unvalidated environment bypass.
        // Invariants: Production configuration fails closed; raw process.env is never read directly.
        const authority = this.rolloutAuthority.getActiveRolloutAuthority();
        const rolloutMode = authority.rolloutMode;
        // Pin zero debit in the admission itself, even when customer debits are enabled.
        const debitMode = adminMetered
          ? MODEL_USAGE_DEBIT_MODES.OFF
          : authority.debitMode;

        // 6. Insert BillableInvocationAdmission record
        const admission = await tx.billableInvocationAdmission.create({
          data: {
            invocationId,
            admissionRequestId: payload.admissionRequestId,
            requestFingerprint: fingerprint,
            logicalOperationId: payload.logicalOperationId,
            attemptOrdinal: issuedAttemptOrdinal,
            fundingPrincipal,
            userId,
            walletId,
            assessmentId: payload.assessmentId ?? null,
            preparationRunId: payload.preparationRunId ?? null,
            runId: payload.runId,
            executionLeaseToken: payload.executionLeaseToken ?? null,
            agentRole: payload.agentRole,
            operationType: payload.operationType,
            requestedModel: payload.requestedModel,
            resolvedProvider: payload.requestedProvider.trim().toLowerCase(),
            resolvedModel: payload.requestedModel.trim(),
            tariffSnapshotId,
            tariffAssignmentId,
            pricingResolution,
            sponsorshipPolicySnapshotId,
            runtimePolicyVersion,
            rolloutMode,
            debitMode,
            appliedMaxOutputTokens: payload.outputTokensUpperBound,
            maximumExposureMicrocredits,
            initialExposureMicrocredits: maximumExposureMicrocredits,
            capabilityDigest,
            state: ADMISSION_STATES.ADMITTED,
            admittedAt: dbUtcNow,
            expiresAt,
            correlationId,
          },
        });

        return {
          isReplay: false,
          data: {
            admissionId: admission.id,
            invocationId: admission.invocationId,
            admissionRequestId: admission.admissionRequestId,
            attemptOrdinal: admission.attemptOrdinal,
            fundingPrincipal: admission.fundingPrincipal,
            state: admission.state,
            rolloutMode: admission.rolloutMode,
            debitMode: admission.debitMode,
            tariffSnapshotId: admission.tariffSnapshotId ?? null,
            tariffAssignmentId: admission.tariffAssignmentId ?? null,
            sponsorshipPolicySnapshotId:
              admission.sponsorshipPolicySnapshotId ?? null,
            appliedMaxOutputTokens: admission.appliedMaxOutputTokens,
            resolvedProvider: admission.resolvedProvider,
            resolvedModel: admission.resolvedModel,
            maximumExposureMicrocredits:
              admission.maximumExposureMicrocredits.toString(),
            // Invariant (WP8-G04): New admissions always have initialExposureMicrocredits populated on creation
            initialExposureMicrocredits:
              admission.initialExposureMicrocredits !== null
                ? admission.initialExposureMicrocredits.toString()
                : null,
            capabilityToken,
            admittedAt: admission.admittedAt.toISOString(),
            expiresAt: admission.expiresAt.toISOString(),
          },
        };
      });
    } catch (err: unknown) {
      // Why: A missing effective tariff is a governed business denial, not an unexpected server failure.
      // How: Translate the calculator's typed error into the canonical 422 problem response.
      // Invariant: No admission or capability is issued when a customer model has no active price.
      if (err instanceof ModelPricingNoCoverageError) {
        throw problemException(
          BILLING_ERROR_CODES.modelPricingNoCoverage,
          correlationId,
          { status: HttpStatus.UNPROCESSABLE_ENTITY },
        );
      }
      // Why: Catch PostgreSQL unique constraint violations (code P2002) on (logicalOperationId, attemptOrdinal)
      // or admissionRequestId when two concurrent requests race to create an attempt.
      // How: Map P2002 cleanly to 409 BILLING_CONCURRENCY_CONFLICT so clients receive canonical HTTP problem envelope.
      // Invariants: Uniqueness violation never leaks raw Prisma P2002 internal error (500) to API clients.
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code: string }).code === "P2002"
      ) {
        throw problemException(
          BILLING_ERROR_CODES.concurrencyConflict,
          correlationId,
          { status: HttpStatus.CONFLICT },
        );
      }
      throw err;
    }
  }
}
