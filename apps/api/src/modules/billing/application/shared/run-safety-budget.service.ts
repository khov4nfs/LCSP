import { createHash } from "node:crypto";
import { HttpStatus, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  ADMISSION_STATES,
  BILLING_ERROR_CODES,
  RUN_SAFETY_ATTEMPT_STATES,
  RUN_SAFETY_ERROR_CODES,
  RUN_SAFETY_FINANCIAL_ENFORCEMENT,
  RUN_SAFETY_OPERATIONS,
  RUN_SAFETY_RUN_STATES,
  type RunSafetyOperation,
} from "@lcsp/contracts/billing";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";

type TokenBudget = NonNullable<RunSafetyOperation["budget"]>;
type AttemptIdentity = NonNullable<RunSafetyOperation["identity"]>;

/**
 * Business purpose: Reproduce the worker's canonical, secret-free budget identity on the server.
 * Business rules:
 * - Object keys are sorted recursively; arrays retain order; only validated JSON enters this function.
 * Execution flow:
 * 1. Canonicalize the envelope recursively.
 * 2. Hash UTF-8 JSON with SHA-256.
 * Failure cases:
 * - Invalid JSON is rejected by the strict operation schema before hashing.
 * Side effects:
 * - Pure calculation; no database write.
 */
function canonicalFingerprint(value: unknown): string {
  // Why: A changed run envelope must never inherit a previous worker's remaining allowance.
  // How: Match Python json.dumps(sort_keys=True, separators) before hashing.
  // Invariant: This hash binds configuration only; it does not grant financial admission.
  /**
   * Business purpose: Give the server and Python worker the same stable budget serialization.
   * Business rules:
   * - Sort object keys and retain array order without changing validated primitive values.
   * Execution flow:
   * 1. Recurse into arrays or objects. 2. Return primitives unchanged.
   * Failure cases:
   * - Non-JSON values are excluded by request validation.
   * Side effects:
   * - Pure in-memory transformation.
   */
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize);
    if (item && typeof item === "object") {
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, entry]) => [key, normalize(entry)]),
      );
    }
    return item;
  };
  const json = JSON.stringify(normalize(value)).replace(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return createHash("sha256").update(json).digest("hex");
}

@Injectable()
export class RunSafetyBudgetService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Serialize run-wide model call and token ceilings across worker replacements.
   * Business rules:
   * - A run has one immutable budget fingerprint and only a real preparation run may initialize it.
   * - Financial admission remains separate; each reserved attempt must match an existing server invocation.
   * - Unknown outcomes retain exposure, and a last available call may be granted only once.
   * Execution flow:
   * 1. Lock the run key.
   * 2. Validate the pinned budget and physical admission.
   * 3. Apply one reservation, transition, settlement, cancellation or snapshot.
   * 4. Commit and return a projection.
   * Failure cases:
   * - Missing authority, changed budget, exhausted ceilings or invalid evidence returns a problem without provider dispatch.
   * Side effects:
   * - Reads and writes PostgreSQL run safety rows in one transaction; never touches wallet balance.
   */
  async operate(
    input: RunSafetyOperation,
    correlationId: string,
  ): Promise<Record<string, unknown>> {
    /**
     * Business purpose: Stop an invalid run operation with a canonical HTTP problem.
     * Business rules:
     * - Rejections carry the caller's correlation ID and never imply provider dispatch.
     * Execution flow:
     * 1. Build the standard problem. 2. Abort the current operation.
     * Failure cases:
     * - Every invocation throws and rolls back an uncommitted database transaction.
     * Side effects:
     * - Creates an exception only; no database write.
     */
    const reject = (
      code: string,
      status = HttpStatus.UNPROCESSABLE_ENTITY,
    ): never => {
      throw problemException(code, correlationId, { status });
    };
    // Why: The worker's JSON fingerprint is not an authority if its envelope differs.
    // How: Recompute on INIT and compare after every serialized operation.
    // Invariant: A resumed run cannot substitute a cheaper or larger budget.
    if (
      input.budget &&
      canonicalFingerprint(input.budget) !== input.budgetFingerprint
    ) {
      reject(RUN_SAFETY_ERROR_CODES.budgetChanged);
    }
    return this.prisma.$transaction(async (tx) => {
      // Why: Two workers can race for the last call even before a budget row exists.
      // How: PostgreSQL advisory transaction lock serializes all operations by run ID.
      // Invariant: No provider dispatch is authorized by this lock alone.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.runId}, 0))`;
      let budgetRow = await tx.runSafetyBudget.findUnique({
        where: { runId: input.runId },
      });
      if (input.operation === RUN_SAFETY_OPERATIONS.init && !budgetRow) {
        const preparation = await tx.ruleSetPreparationRun.findUnique({
          where: { id: input.runId },
          select: { id: true },
        });
        if (!preparation || !input.budget || !input.budgetFingerprint)
          return reject(
            BILLING_ERROR_CODES.admissionContextMismatch,
            HttpStatus.FORBIDDEN,
          );
        // Why: A preparation run started under the old SQLite budget may already have consumed model calls.
        // How: Refuse a zero-count server budget whenever any prior billable invocation exists for this run.
        // Invariant: Deployment must drain old workers; existing legacy attempts require M3 reconciliation.
        const legacyAttempt = await tx.billableInvocationAdmission.findFirst({
          where: { runId: input.runId, preparationRunId: input.runId },
          select: { id: true },
        });
        if (legacyAttempt)
          return reject(
            RUN_SAFETY_ERROR_CODES.legacyStateRequiresReconciliation,
            HttpStatus.CONFLICT,
          );
        // Why: A duplicate route and credential pair makes the policy selected for an attempt ambiguous.
        // How: Reject the first budget write before any worker can reserve against it.
        // Invariant: One physical route identity resolves to one pinned token bound.
        const routes = input.budget.policies.map(
          (policy) => `${policy.route_id}:${policy.credential_fingerprint}`,
        );
        if (new Set(routes).size !== routes.length)
          return reject(RUN_SAFETY_ERROR_CODES.policyUnverified);
        // Why: First-writer budget identity must be stable across process restarts.
        // How: Create once under the same per-run lock used by subsequent operations.
        // Invariant: The server never accepts a second envelope for this run.
        budgetRow = await tx.runSafetyBudget.create({
          data: {
            runId: input.runId,
            fingerprint: input.budgetFingerprint,
            envelope: input.budget,
          },
        });
      }
      if (!budgetRow)
        return reject(
          RUN_SAFETY_ERROR_CODES.budgetChanged,
          HttpStatus.CONFLICT,
        );
      if (
        input.budgetFingerprint &&
        budgetRow.fingerprint !== input.budgetFingerprint
      ) {
        reject(RUN_SAFETY_ERROR_CODES.budgetChanged, HttpStatus.CONFLICT);
      }
      const envelope = budgetRow.envelope as TokenBudget;
      if (canonicalFingerprint(envelope) !== budgetRow.fingerprint) {
        reject(RUN_SAFETY_ERROR_CODES.budgetChanged, HttpStatus.CONFLICT);
      }
      let pinnedBudget = budgetRow;
      const attempts = await tx.runSafetyAttempt.findMany({
        where: { runId: input.runId },
      });
      const selected = attempts.find(
        (attempt) => attempt.attemptId === input.attemptId,
      );
      // Why: Host clocks can differ across replacement workers and API replicas.
      // How: Read wall-clock time from PostgreSQL after acquiring the run lock.
      // Invariant: Validity windows are evaluated at the serialized reservation boundary.
      const [{ now: dbNow }] = await tx.$queryRaw<
        { now: Date }[]
      >`SELECT clock_timestamp() AS now`;
      const now = dbNow.getTime() / 1000;
      /**
       * Business purpose: Report the exact server-held run exposure to the current or replacement worker.
       * Business rules:
       * - Denied attempts do not count; unknown attempts retain their reserved tokens.
       * Execution flow:
       * 1. Read attempts under the run lock. 2. Aggregate bounded exposure and unresolved count.
       * Failure cases:
       * - Database read errors abort the operation without inventing a zero balance.
       * Side effects:
       * - Read-only PostgreSQL query inside the caller's transaction.
       */
      const snapshot = async (): Promise<Record<string, unknown>> => {
        const current = await tx.runSafetyAttempt.findMany({
          where: { runId: input.runId },
          orderBy: { attemptId: "asc" },
        });
        return {
          runId: input.runId,
          budgetFingerprint: pinnedBudget.fingerprint,
          schemaVersion: envelope.schema_version,
          state: pinnedBudget.stopped
            ? RUN_SAFETY_RUN_STATES.stopped
            : RUN_SAFETY_RUN_STATES.bounded,
          terminalReason: pinnedBudget.stopped,
          admittedAttempts: current.filter(
            (attempt) => attempt.state !== RUN_SAFETY_ATTEMPT_STATES.denied,
          ).length,
          unresolvedAttempts: current.filter((attempt) =>
            [
              RUN_SAFETY_ATTEMPT_STATES.admitted,
              RUN_SAFETY_ATTEMPT_STATES.inFlight,
              RUN_SAFETY_ATTEMPT_STATES.outcomeUnknown,
            ].includes(attempt.state as never),
          ).length,
          inputExposure: current
            .reduce((sum, attempt) => sum + attempt.inputExposure, 0n)
            .toString(),
          outputExposure: current
            .reduce((sum, attempt) => sum + attempt.outputExposure, 0n)
            .toString(),
          attempts: current.map((attempt) => ({
            attemptId: attempt.attemptId,
            state: attempt.state,
            inputExposure: attempt.inputExposure.toString(),
            outputExposure: attempt.outputExposure.toString(),
          })),
          financialEnforcement: RUN_SAFETY_FINANCIAL_ENFORCEMENT.disabled,
        };
      };
      if (
        input.operation === RUN_SAFETY_OPERATIONS.init ||
        input.operation === RUN_SAFETY_OPERATIONS.snapshot
      ) {
        return snapshot();
      }
      if (input.operation === RUN_SAFETY_OPERATIONS.admit) {
        const identity = input.identity as AttemptIdentity;
        if (selected) {
          // Why: An HTTP response may be lost after a committed reservation.
          // How: Return the existing row only for the exact same physical identity.
          // Invariant: A retry never consumes a second run-budget slot.
          if (
            canonicalFingerprint(selected.identity) !==
              canonicalFingerprint(identity) ||
            selected.state === RUN_SAFETY_ATTEMPT_STATES.denied
          ) {
            reject(RUN_SAFETY_ERROR_CODES.attemptIdentity, HttpStatus.CONFLICT);
          }
          return snapshot();
        }
        const financial = await tx.billableInvocationAdmission.findUnique({
          where: { invocationId: input.attemptId },
          select: {
            runId: true,
            preparationRunId: true,
            state: true,
            resolvedProvider: true,
            resolvedModel: true,
          },
        });
        if (
          !financial ||
          financial.runId !== input.runId ||
          financial.preparationRunId !== input.runId ||
          financial.state !== ADMISSION_STATES.ADMITTED ||
          financial.resolvedProvider !== identity.provider ||
          financial.resolvedModel !== identity.model
        ) {
          reject(RUN_SAFETY_ERROR_CODES.attemptIdentity, HttpStatus.FORBIDDEN);
        }
        const policy = envelope.policies.find(
          (item) =>
            item.route_id === identity.route_id &&
            item.credential_fingerprint === identity.credential_fingerprint,
        );
        const matched =
          policy &&
          [
            "route_id",
            "route_fingerprint",
            "credential_fingerprint",
            "endpoint_fingerprint",
            "sdk_fingerprint",
            "provider",
            "protocol",
            "model",
          ].every(
            (key) => identity[key] === policy[key as keyof typeof policy],
          );
        // Why: Worker-local preflight reasons are diagnostic text, not server error-code authority.
        // How: Collapse any nonempty preflight rejection to the canonical policy error.
        // Invariant: Arbitrary worker text never enters the public problem-code value set.
        let reason: string | null = input.reason
          ? RUN_SAFETY_ERROR_CODES.policyUnverified
          : null;
        if (
          !matched ||
          !policy ||
          now < policy.valid_from ||
          now >= policy.expires_at
        ) {
          reason ??= RUN_SAFETY_ERROR_CODES.policyUnverified;
        }
        if (
          now < envelope.valid_from ||
          (envelope.expires_at !== null && now >= envelope.expires_at)
        ) {
          reason ??= RUN_SAFETY_ERROR_CODES.budgetExpired;
        }
        if (budgetRow.stopped) reason ??= budgetRow.stopped;
        const admitted = attempts.filter(
          (attempt) => attempt.state !== RUN_SAFETY_ATTEMPT_STATES.denied,
        );
        const inputUsed = admitted.reduce(
          (sum, attempt) => sum + attempt.inputExposure,
          0n,
        );
        const outputUsed = admitted.reduce(
          (sum, attempt) => sum + attempt.outputExposure,
          0n,
        );
        const inputBound = BigInt(policy?.input_upper_bound ?? 0);
        const outputBound = BigInt(policy?.output_upper_bound ?? 0);
        if (
          envelope.maximum_calls !== null &&
          admitted.length + 1 > envelope.maximum_calls
        )
          reason ??= RUN_SAFETY_ERROR_CODES.callLimit;
        if (
          envelope.maximum_input_tokens !== null &&
          inputUsed + inputBound > BigInt(envelope.maximum_input_tokens)
        )
          reason ??= RUN_SAFETY_ERROR_CODES.inputLimit;
        if (
          envelope.maximum_output_tokens !== null &&
          outputUsed + outputBound > BigInt(envelope.maximum_output_tokens)
        )
          reason ??= RUN_SAFETY_ERROR_CODES.outputLimit;
        if (
          envelope.maximum_total_tokens !== null &&
          inputUsed + outputUsed + inputBound + outputBound >
            BigInt(envelope.maximum_total_tokens)
        )
          reason ??= RUN_SAFETY_ERROR_CODES.tokenLimit;
        if (reason) reject(reason, HttpStatus.CONFLICT);
        await tx.runSafetyAttempt.create({
          data: {
            runId: input.runId,
            attemptId: input.attemptId!,
            state: RUN_SAFETY_ATTEMPT_STATES.admitted,
            identity,
            inputExposure: inputBound,
            outputExposure: outputBound,
            history: [{ state: RUN_SAFETY_ATTEMPT_STATES.admitted, at: now }],
          },
        });
        return snapshot();
      }
      if (!selected || selected.state === RUN_SAFETY_ATTEMPT_STATES.denied) {
        return reject(
          RUN_SAFETY_ERROR_CODES.attemptIdentity,
          HttpStatus.CONFLICT,
        );
      }
      const currentAttempt = selected;
      if (input.operation === RUN_SAFETY_OPERATIONS.transition) {
        const target = input.state!;
        const allowed =
          target === RUN_SAFETY_ATTEMPT_STATES.inFlight
            ? currentAttempt.state === RUN_SAFETY_ATTEMPT_STATES.admitted
            : [
                RUN_SAFETY_ATTEMPT_STATES.admitted,
                RUN_SAFETY_ATTEMPT_STATES.inFlight,
              ].includes(currentAttempt.state as never);
        if (allowed) {
          if (
            target === RUN_SAFETY_ATTEMPT_STATES.inFlight &&
            (now < envelope.valid_from ||
              (envelope.expires_at !== null && now >= envelope.expires_at))
          ) {
            reject(RUN_SAFETY_ERROR_CODES.budgetExpired, HttpStatus.CONFLICT);
          }
          await tx.runSafetyAttempt.update({
            where: {
              runId_attemptId: {
                runId: input.runId,
                attemptId: input.attemptId!,
              },
            },
            data: { state: target },
          });
        }
        return snapshot();
      }
      if (input.operation === RUN_SAFETY_OPERATIONS.cancel) {
        const financial = await tx.billableInvocationAdmission.findUnique({
          where: { invocationId: input.attemptId },
          select: { state: true },
        });
        if (
          !financial ||
          financial.state !== ADMISSION_STATES.CONFIRMED_NO_USAGE ||
          ![
            RUN_SAFETY_ATTEMPT_STATES.admitted,
            RUN_SAFETY_ATTEMPT_STATES.inFlight,
          ].includes(currentAttempt.state as never)
        ) {
          reject(RUN_SAFETY_ERROR_CODES.attemptIdentity, HttpStatus.CONFLICT);
        }
        await tx.runSafetyAttempt.update({
          where: {
            runId_attemptId: {
              runId: input.runId,
              attemptId: input.attemptId!,
            },
          },
          data: {
            state: RUN_SAFETY_ATTEMPT_STATES.denied,
            inputExposure: 0n,
            outputExposure: 0n,
          },
        });
        return snapshot();
      }
      if (input.operation === RUN_SAFETY_OPERATIONS.settle) {
        if (currentAttempt.state === RUN_SAFETY_ATTEMPT_STATES.admitted) {
          return reject(
            RUN_SAFETY_ERROR_CODES.attemptIdentity,
            HttpStatus.CONFLICT,
          );
        }
        const raw = input.usage ?? null;
        if (currentAttempt.state === RUN_SAFETY_ATTEMPT_STATES.settled) {
          // Why: PostgreSQL JSONB may reorder keys after the first settlement commit.
          // How: Compare canonical content instead of insertion-order JSON text on replay.
          // Invariant: Same evidence is idempotent; changed token values still conflict.
          if (
            canonicalFingerprint(currentAttempt.usage) !==
            canonicalFingerprint(raw)
          )
            reject(
              RUN_SAFETY_ERROR_CODES.conflictingSettlement,
              HttpStatus.CONFLICT,
            );
          return snapshot();
        }
        const inclusive = raw?.inputTokensIncludingCache;
        const uncached = raw?.inputTokens;
        const cacheRead = raw?.cachedInputTokens ?? 0;
        const cacheWrite = raw?.cacheWriteTokens ?? 0;
        const outputTokens = raw?.outputTokens;
        const reasoning = raw?.reasoningTokens ?? 0;
        const valid =
          (inclusive !== undefined || uncached !== undefined) &&
          outputTokens !== undefined &&
          [
            inclusive ?? uncached,
            cacheRead,
            cacheWrite,
            outputTokens,
            reasoning,
          ].every((value) => /^\d+$/.test(String(value)));
        // Why: Inclusive provider input or disjoint prompt/cache buckets must both count toward the same token ceiling.
        // How: Prefer an explicit inclusive total; otherwise sum uncached, cache read and cache write.
        // Invariant: A cached prompt cannot reduce run exposure or hide a provider-bound breach.
        const inputs = valid
          ? inclusive !== undefined
            ? BigInt(inclusive)
            : BigInt(uncached!) + BigInt(cacheRead) + BigInt(cacheWrite)
          : 0n;
        const outputs = valid ? BigInt(outputTokens) : 0n;
        const contradictory =
          valid &&
          (BigInt(reasoning) > outputs ||
            (inclusive !== undefined &&
              BigInt(cacheRead) + BigInt(cacheWrite) > inputs));
        const breach =
          valid &&
          (contradictory ||
            inputs > currentAttempt.inputExposure ||
            outputs > currentAttempt.outputExposure);
        const state =
          valid && !breach
            ? RUN_SAFETY_ATTEMPT_STATES.settled
            : RUN_SAFETY_ATTEMPT_STATES.outcomeUnknown;
        await tx.runSafetyAttempt.update({
          where: {
            runId_attemptId: {
              runId: input.runId,
              attemptId: input.attemptId!,
            },
          },
          data: {
            state,
            usage: (raw as Prisma.InputJsonValue) ?? Prisma.JsonNull,
            inputExposure:
              state === RUN_SAFETY_ATTEMPT_STATES.settled
                ? inputs
                : currentAttempt.inputExposure,
            outputExposure:
              state === RUN_SAFETY_ATTEMPT_STATES.settled
                ? outputs
                : currentAttempt.outputExposure,
          },
        });
        // Why: A provider-bound breach must retain its unknown exposure in PostgreSQL.
        // How: Return a nonterminal projection after the update commits; throwing here would roll it back.
        // Invariant: The response never claims this attempt was settled or released.
        if (breach) {
          pinnedBudget = await tx.runSafetyBudget.update({
            where: { runId: input.runId },
            data: { stopped: RUN_SAFETY_ERROR_CODES.providerBoundBreach },
          });
          return { ...(await snapshot()), providerBoundBreach: true };
        }
        return snapshot();
      }
      return reject(BILLING_ERROR_CODES.validationFailed);
    });
  }
}
