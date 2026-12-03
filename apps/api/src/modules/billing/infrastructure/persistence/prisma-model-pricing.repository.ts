import type {
  CreateModelTariffSnapshotRepoInput,
  CreateModelTariffSnapshotRepoResult,
} from "../../domain/repositories/model-pricing.port.js";
import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  AUDIT_DECISIONS,
  AUDIT_EVENT_RESULTS,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import {
  MODEL_PRICING_AUDIT_EVENT_TYPES,
  MODEL_PRICING_SCOPES,
} from "@lcsp/contracts/billing";
import {
  Prisma,
  type CustomerModelTariffAssignment,
  type CustomerModelTariffSnapshot,
} from "@prisma/client";
import {
  fromPrismaModelPricingScope,
  fromPrismaTokenBucketPolicy,
  toPrismaModelPricingScope,
  toPrismaTokenBucketPolicy,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { toMicrocreditTariffRates } from "../../application/mappers/model-pricing-view.mapper.js";
import { ModelPricingCalculatorService } from "../../application/shared/model-pricing-calculator.service.js";
import { RuntimeModelAllowlistService } from "../../application/shared/runtime-model-allowlist.service.js";
import {
  BillingIdempotencyConflictError,
  InvalidBillingInputError,
  ModelPricingInvalidIntervalError,
  ModelPricingInvalidStateError,
  ModelPricingNotFoundError,
  ModelPricingStaleDraftError,
} from "../../domain/billing.errors.js";
import {
  MODEL_PRICING_FINGERPRINT_ACTIONS,
  computeModelPricingRequestFingerprint,
} from "../../domain/model-pricing-fingerprint.js";
import type {
  ActiveModelTariffCandidateRecord,
  ModelPricingOverviewData,
  ModelPricingOverviewFilter,
  ModelPricingRepositoryPort,
  ModelTariffAssignmentRecord,
  ModelTariffSnapshotRecord,
  SupersedeModelTariffAssignmentRepoInput,
  SupersedeModelTariffAssignmentRepoResult,
} from "../../domain/repositories/model-pricing.port.js";
import {
  isRetryableTransactionConflict,
  mapPrismaModelPricingPersistenceError,
} from "./prisma-model-pricing-error.js";

const MAX_TX_RETRIES = 3;

function computeDeterministicAuditId(idempotencyKey: string): string {
  return `audit:${createHash("sha256").update(idempotencyKey).digest("hex")}`;
}

function toSnapshotRecord(
  row: CustomerModelTariffSnapshot,
): ModelTariffSnapshotRecord {
  return {
    id: row.id,
    sourceDraftId: row.sourceDraftId,
    scope: fromPrismaModelPricingScope(row.scope),
    provider: row.provider,
    resolvedModel: row.resolvedModel,
    normalizedScopeKey: row.normalizedScopeKey,
    version: row.version,
    accountingUnitVersion: row.accountingUnitVersion,
    inputMicrocreditsPerMillion: row.inputMicrocreditsPerMillion,
    outputMicrocreditsPerMillion: row.outputMicrocreditsPerMillion,
    reasoningPolicy: fromPrismaTokenBucketPolicy(row.reasoningPolicy),
    reasoningMicrocreditsPerMillion: row.reasoningMicrocreditsPerMillion,
    cachedInputPolicy: fromPrismaTokenBucketPolicy(row.cachedInputPolicy),
    cachedInputMicrocreditsPerMillion: row.cachedInputMicrocreditsPerMillion,
    cacheWritePolicy: fromPrismaTokenBucketPolicy(row.cacheWritePolicy),
    cacheWriteMicrocreditsPerMillion: row.cacheWriteMicrocreditsPerMillion,
    cacheWrite5mMicrocreditsPerMillion: row.cacheWrite5mMicrocreditsPerMillion,
    cacheWrite1hMicrocreditsPerMillion: row.cacheWrite1hMicrocreditsPerMillion,
    idempotencyKey: row.idempotencyKey,
    requestFingerprint: row.requestFingerprint,
    publishedBy: row.publishedBy,
    auditReason: row.auditReason,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
  };
}

function toAssignmentRecord(
  row: CustomerModelTariffAssignment,
): ModelTariffAssignmentRecord {
  return {
    id: row.id,
    tariffSnapshotId: row.tariffSnapshotId,
    scope: fromPrismaModelPricingScope(row.scope),
    normalizedScopeKey: row.normalizedScopeKey,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    supersededByAssignmentId: row.supersededByAssignmentId,
    supersededBy: row.supersededBy,
    supersededAt: row.supersededAt,
    cancelledAt: row.cancelledAt,
    supersedeIdempotencyKey: row.supersedeIdempotencyKey,
    supersedeRequestFingerprint: row.supersedeRequestFingerprint,
    version: row.version,
    auditReason: row.auditReason,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

@Injectable()
export class PrismaModelPricingRepository implements ModelPricingRepositoryPort {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditWriterService,
    private readonly allowlistService: RuntimeModelAllowlistService,
    private readonly calculatorService: ModelPricingCalculatorService,
  ) {}

  /**
   * Business purpose: Query the authoritative PostgreSQL database UTC clock for assignment lifecycle comparisons.
   *
   * Business rules:
   * - Effective interval boundaries are always evaluated against database UTC `NOW()`, never local Node wall-clock skew.
   *
   * Execution flow:
   * 1. Execute `SELECT NOW() AS "dbUtcNow"` through Prisma.
   * 2. Return the returned `Date` instance.
   *
   * Failure cases:
   * - Propagates translated persistence errors if the database query fails.
   *
   * Side effects:
   * - None: read-only SQL clock query.
   */
  async getDbUtcNow(): Promise<Date> {
    try {
      return await this.readDbUtcNow(this.prisma);
    } catch (error) {
      mapPrismaModelPricingPersistenceError(error);
    }
  }

  /**
   * Business purpose: Retrieve a single immutable `CustomerModelTariffSnapshot` domain record by identifier.
   *
   * Business rules:
   * - Translates Prisma enums strictly through `prisma-enum-mappers.ts`.
   *
   * Execution flow:
   * 1. Query `customerModelTariffSnapshot.findUnique` by `snapshotId`.
   * 2. Map the row to `ModelTariffSnapshotRecord` or return `null`.
   *
   * Failure cases:
   * - Maps unexpected database errors via `mapPrismaModelPricingPersistenceError`.
   *
   * Side effects:
   * - None: read-only query.
   */
  async findSnapshotById(
    snapshotId: string,
  ): Promise<ModelTariffSnapshotRecord | null> {
    try {
      const row = await this.prisma.customerModelTariffSnapshot.findUnique({
        where: { id: snapshotId },
      });
      return row ? toSnapshotRecord(row) : null;
    } catch (error) {
      mapPrismaModelPricingPersistenceError(error);
    }
  }

  /**
   * Business purpose: Retrieve a single `CustomerModelTariffAssignment` domain record by identifier.
   *
   * Business rules:
   * - Translates Prisma enums strictly through `prisma-enum-mappers.ts`.
   *
   * Execution flow:
   * 1. Query `customerModelTariffAssignment.findUnique` by `assignmentId`.
   * 2. Map the row to `ModelTariffAssignmentRecord` or return `null`.
   *
   * Failure cases:
   * - Maps unexpected database errors via `mapPrismaModelPricingPersistenceError`.
   *
   * Side effects:
   * - None: read-only query.
   */
  async findAssignmentById(
    assignmentId: string,
  ): Promise<ModelTariffAssignmentRecord | null> {
    try {
      const row = await this.prisma.customerModelTariffAssignment.findUnique({
        where: { id: assignmentId },
      });
      return row ? toAssignmentRecord(row) : null;
    } catch (error) {
      mapPrismaModelPricingPersistenceError(error);
    }
  }

  /**
   * Business purpose: Fetch DB UTC timestamp alongside immutable snapshots and assignments for the Admin pricing overview.
   *
   * Business rules:
   * - Runs reads consistently inside a single read-only query sequence with DB UTC `NOW()` so status derivation matches DB state.
   * - Optional `scope` filter narrows rows cleanly without dropping records needed for coverage calculations when unfiltered.
   *
   * Execution flow:
   * 1. Query `SELECT NOW() AS "dbUtcNow"`.
   * 2. Load snapshots and assignments deterministically; keep the compatibility drafts array empty.
   * 3. Translate all rows to pure domain records.
   *
   * Failure cases:
   * - Maps persistence failures via `mapPrismaModelPricingPersistenceError`.
   *
   * Side effects:
   * - None: read-only query.
   */
  async listOverviewData(
    filter: ModelPricingOverviewFilter = {},
  ): Promise<ModelPricingOverviewData> {
    try {
      const scopeWhere = filter.scope
        ? { scope: toPrismaModelPricingScope(filter.scope) }
        : {};
      const [dbUtcNow, snapshotRows, assignmentRows] = await Promise.all([
        this.readDbUtcNow(this.prisma),
        this.prisma.customerModelTariffSnapshot.findMany({
          where: scopeWhere,
          orderBy: [{ publishedAt: "desc" }, { version: "desc" }],
        }),
        this.prisma.customerModelTariffAssignment.findMany({
          where: scopeWhere,
          orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
        }),
      ]);

      return {
        dbUtcNow,
        // Compatibility field is empty; retired draft storage is not read.
        drafts: [],
        snapshots: snapshotRows.map(toSnapshotRecord),
        assignments: assignmentRows.map(toAssignmentRecord),
      };
    } catch (error) {
      mapPrismaModelPricingPersistenceError(error);
    }
  }

  /**
   * Business purpose: List active half-open `[effectiveFrom, effectiveTo)` assignments and their immutable snapshots at a UTC instant.
   *
   * Business rules:
   * - Excludes cancelled assignments (`cancelledAt IS NULL`) and half-open expired/future windows (`effectiveFrom <= effectiveAt` and `effectiveTo IS NULL OR effectiveTo > effectiveAt`).
   *
   * Execution flow:
   * 1. Query active `CustomerModelTariffAssignment` rows joined with `tariffSnapshot` at `effectiveAt`.
   * 2. Project each row into `ActiveModelTariffCandidateRecord`.
   *
   * Failure cases:
   * - Maps database errors via `mapPrismaModelPricingPersistenceError`.
   *
   * Side effects:
   * - None: read-only query.
   */
  async listActiveAssignmentsAt(
    effectiveAt: Date,
  ): Promise<readonly ActiveModelTariffCandidateRecord[]> {
    try {
      const rows = await this.prisma.customerModelTariffAssignment.findMany({
        where: {
          cancelledAt: null,
          effectiveFrom: { lte: effectiveAt },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: effectiveAt } }],
        },
        include: {
          tariffSnapshot: true,
        },
        orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }],
      });

      return rows.map((row) => {
        const snapshot = toSnapshotRecord(row.tariffSnapshot);
        return {
          assignmentId: row.id,
          snapshotId: snapshot.id,
          scope: snapshot.scope,
          normalizedScopeKey: snapshot.normalizedScopeKey,
          version: snapshot.version,
          ratesMicrocreditsPerMillion: toMicrocreditTariffRates(snapshot),
        };
      });
    } catch (error) {
      mapPrismaModelPricingPersistenceError(error);
    }
  }

  /**
   * Business purpose: Publish an immutable price directly, with no mutable draft row.
   * Business rules:
   * - Serialize retries by idempotency key and versions by scope; preserve database interval/immutability constraints.
   * - An explicit replacement closes/cancels only its matching scope assignment and cannot rewrite past pricing.
   * Execution flow: 1. Pin a canonical fingerprint. 2. Replay or reject an existing key. 3. Insert snapshot, assignment and audit atomically.
   * Failure cases:
   * - Changed payloads conflict; an interval conflict or audit failure rolls back every insert.
   * Side effects:
   * - Writes pricing records only; no wallet debit, draft creation or historical price mutation.
   */
  async createSnapshot(
    input: CreateModelTariffSnapshotRepoInput,
  ): Promise<CreateModelTariffSnapshotRepoResult> {
    // Fixed property order and decimal bigint text make retries independent of JSON request key ordering.
    const {
      actorId,
      correlationId,
      idempotencyKey,
      effectiveFrom: requestedEffectiveFrom,
      applyImmediately,
      effectiveTo,
      auditReason,
      replacesAssignmentId,
      ...price
    } = input;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify(
          {
            price,
            ...(applyImmediately ? { applyImmediately: true } : {}),
            effectiveFrom: applyImmediately
              ? null
              : requestedEffectiveFrom.toISOString(),
            effectiveTo: effectiveTo?.toISOString() ?? null,
            auditReason,
            actorId,
            replacesAssignmentId: replacesAssignmentId ?? null,
          },
          (_key, value: unknown) =>
            typeof value === "bigint" ? value.toString() : value,
        ),
      )
      .digest("hex");
    return this.runTxWithRetry(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('direct-model-tariff'), hashtext(${idempotencyKey}))`;
      const dbUtcNow = await this.readDbUtcNow(tx);
      // This timestamp is transaction-authoritative; a UI “apply now” cannot become retroactive during network latency.
      const effectiveFrom = applyImmediately
        ? dbUtcNow
        : requestedEffectiveFrom;
      const existing = await tx.customerModelTariffSnapshot.findUnique({
        where: { idempotencyKey },
      });
      if (existing) {
        if (existing.requestFingerprint !== fingerprint)
          throw new BillingIdempotencyConflictError(
            "Idempotency key already used for another price",
          );
        const assignment =
          await tx.customerModelTariffAssignment.findFirstOrThrow({
            where: { tariffSnapshotId: existing.id },
            orderBy: { createdAt: "asc" },
          });
        return {
          snapshot: toSnapshotRecord(existing),
          assignment: toAssignmentRecord(assignment),
          dbUtcNow,
          auditEventId: computeDeterministicAuditId(
            `model-pricing:direct:${idempotencyKey}`,
          ),
          idempotentReplay: true,
        };
      }
      if (
        !Number.isFinite(effectiveFrom.getTime()) ||
        (effectiveTo &&
          (!Number.isFinite(effectiveTo.getTime()) ||
            effectiveTo <= effectiveFrom))
      )
        throw new ModelPricingInvalidIntervalError("Invalid price interval");
      await this.acquireScopeLock(tx, input.normalizedScopeKey);
      // A replacement must close/cancel the old interval before inserting the new one.
      // Keep all writes in this transaction so failed validation/audit/overlap restores the old authority.
      const assignmentId = randomUUID();
      if (replacesAssignmentId) {
        const previous = await tx.customerModelTariffAssignment.findFirst({
          where: {
            id: replacesAssignmentId,
            normalizedScopeKey: input.normalizedScopeKey,
          },
        });
        if (!previous)
          throw new ModelPricingNotFoundError(
            "Assignment to replace was not found in this price scope",
          );
        if (
          previous.cancelledAt ||
          previous.supersededByAssignmentId ||
          (previous.effectiveTo && previous.effectiveTo <= dbUtcNow)
        )
          throw new ModelPricingInvalidStateError(
            "Assignment is no longer replaceable",
          );
        if (
          effectiveFrom < dbUtcNow ||
          (previous.effectiveFrom <= dbUtcNow &&
            effectiveFrom <= previous.effectiveFrom) ||
          (previous.effectiveTo && effectiveFrom > previous.effectiveTo)
        )
          throw new ModelPricingInvalidIntervalError(
            "Replacement cannot rewrite past pricing or exceed its interval",
          );
        const cancelScheduled = effectiveFrom <= previous.effectiveFrom;
        await tx.customerModelTariffAssignment.update({
          where: { id: previous.id },
          data: {
            ...(cancelScheduled
              ? { cancelledAt: dbUtcNow }
              : { effectiveTo: effectiveFrom }),
            supersededByAssignmentId: assignmentId,
            supersededBy: actorId,
            supersededAt: dbUtcNow,
            version: { increment: 1 },
          },
        });
      }
      const maximum = await tx.customerModelTariffSnapshot.aggregate({
        where: { normalizedScopeKey: input.normalizedScopeKey },
        _max: { version: true },
      });
      const scope = toPrismaModelPricingScope(input.scope);
      const snapshot = await tx.customerModelTariffSnapshot.create({
        data: {
          ...price,
          scope,
          reasoningPolicy: toPrismaTokenBucketPolicy(input.reasoningPolicy),
          cachedInputPolicy: toPrismaTokenBucketPolicy(input.cachedInputPolicy),
          cacheWritePolicy: toPrismaTokenBucketPolicy(input.cacheWritePolicy),
          version: (maximum._max.version ?? 0) + 1,
          accountingUnitVersion: 1,
          idempotencyKey,
          requestFingerprint: fingerprint,
          publishedBy: actorId,
          auditReason,
          publishedAt: dbUtcNow,
        },
      });
      // The existing exclusion constraint rejects overlap and rolls back the preceding snapshot insert.
      const assignment = await tx.customerModelTariffAssignment.create({
        data: {
          id: assignmentId,
          tariffSnapshotId: snapshot.id,
          scope,
          normalizedScopeKey: input.normalizedScopeKey,
          effectiveFrom,
          effectiveTo,
          createdBy: actorId,
          auditReason,
        },
      });
      const auditEventId = await this.auditWriter.writeInTxReturningId(
        {
          eventType: MODEL_PRICING_AUDIT_EVENT_TYPES.published,
          actorId,
          correlationId,
          resourceType: AUDIT_RESOURCE_TYPES.customerModelTariff,
          resourceId: snapshot.id,
          idempotencyKey: `model-pricing:direct:${idempotencyKey}`,
          reasonCode: auditReason,
          decision: AUDIT_DECISIONS.allow,
          result: AUDIT_EVENT_RESULTS.success,
          payload: {
            snapshotId: snapshot.id,
            assignmentId: assignment.id,
            scopeKey: input.normalizedScopeKey,
          },
        },
        tx,
      );
      return {
        snapshot: toSnapshotRecord(snapshot),
        assignment: toAssignmentRecord(assignment),
        auditEventId,
        dbUtcNow,
        idempotentReplay: false,
      };
    });
  }

  /**
   * Business purpose: Atomically supersede an active or scheduled assignment with a new replacement assignment without ever mutating historical snapshots.
   *
   * Business rules:
   * - Checks `supersedeIdempotencyKey` BEFORE assignment status/version checks so exact retries replay cleanly with `idempotentReplay: true`.
   * - Re-verifies `expectedAssignmentVersion` (`existing.version - 1`) on replay when provided to catch conflicting retries.
   * - Rejects any replacement `effectiveFrom` in the past (`effectiveFrom < dbUtcNow`), preventing retroactive pricing changes and preserving historical billing auditability.
   * - For an active assignment (`target.effectiveFrom <= dbUtcNow`), requires `effectiveFrom >= dbUtcNow` and strictly `effectiveFrom > target.effectiveFrom`.
   * - Updates the superseded assignment BEFORE inserting the replacement assignment so non-deferrable `23P01` exclusion allows adjacent `[t1, t2)` + `[t2, null)`.
   * - Cancels future `SCHEDULED` assignments (`cancelledAt = dbUtcNow`) when `newEffectiveFrom <= old.effectiveFrom`, while rejecting `newEffectiveFrom <= old.effectiveFrom` on `ACTIVE` assignments.
   * - Never updates or deletes any `CustomerModelTariffSnapshot` row.
   *
   * Execution flow:
   * 1. Query DB UTC `NOW()` and check `supersedeIdempotencyKey` for replay or conflict.
   * 2. Verify canonical `requestFingerprint`, target assignment existence/state/version, and acquire `pg_advisory_xact_lock`.
   * 3. Resolve replacement authority from an existing immutable replacementSnapshotId.
   * 4. Update the target assignment first (`effectiveTo` or `cancelledAt`), insert replacement assignment, and write `MODEL_PRICING_ASSIGNMENT_SUPERSEDED` audit event.
   *
   * Failure cases:
   * - Throws `BillingIdempotencyConflictError`, `ModelPricingNotFoundError`, `ModelPricingInvalidStateError`, `ModelPricingStaleDraftError`, `ModelPricingInvalidIntervalError`, `InvalidBillingInputError`, or `ModelPricingOverlapConflictError`.
   *
   * Side effects:
   * - Updates the superseded `CustomerModelTariffAssignment`, inserts a replacement assignment using its immutable snapshot, and writes `AuditEvent` atomically.
   */
  async supersedeAssignment(
    input: SupersedeModelTariffAssignmentRepoInput,
  ): Promise<SupersedeModelTariffAssignmentRepoResult> {
    return this.runTxWithRetry(async (tx) => {
      const dbUtcNow = await this.readDbUtcNow(tx);

      const canonicalFingerprint = computeModelPricingRequestFingerprint({
        action: MODEL_PRICING_FINGERPRINT_ACTIONS.supersedeAssignment,
        assignmentId: input.assignmentId,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo,
        replacementDraftId: input.replacementDraftId ?? null,
        replacementSnapshotId: input.replacementSnapshotId ?? null,
        auditReason: input.auditReason,
      });

      const existingSupersededRow =
        await tx.customerModelTariffAssignment.findUnique({
          where: { supersedeIdempotencyKey: input.idempotencyKey },
        });

      if (existingSupersededRow) {
        const existingSuperseded = toAssignmentRecord(existingSupersededRow);
        const versionMatches =
          input.expectedAssignmentVersion === undefined ||
          existingSuperseded.version - 1 === input.expectedAssignmentVersion;

        if (
          existingSuperseded.id !== input.assignmentId ||
          existingSuperseded.supersedeRequestFingerprint !==
            canonicalFingerprint ||
          input.requestFingerprint !== canonicalFingerprint ||
          !versionMatches ||
          !existingSuperseded.supersededByAssignmentId
        ) {
          throw new BillingIdempotencyConflictError(
            "Supersede idempotency key already used for a different payload or assignment",
          );
        }

        const replacementAssignmentRow =
          await tx.customerModelTariffAssignment.findUniqueOrThrow({
            where: { id: existingSuperseded.supersededByAssignmentId },
          });
        const replacementSnapshotRow =
          await tx.customerModelTariffSnapshot.findUniqueOrThrow({
            where: { id: replacementAssignmentRow.tariffSnapshotId },
          });

        return {
          supersededAssignment: existingSuperseded,
          replacementAssignment: toAssignmentRecord(replacementAssignmentRow),
          replacementSnapshot: toSnapshotRecord(replacementSnapshotRow),
          auditEventId: computeDeterministicAuditId(
            `model-pricing:supersede:${input.idempotencyKey}`,
          ),
          dbUtcNow,
          idempotentReplay: true,
        };
      }

      if (input.requestFingerprint !== canonicalFingerprint) {
        throw new BillingIdempotencyConflictError(
          "requestFingerprint does not match canonical supersede payload",
        );
      }

      if (
        input.effectiveTo !== null &&
        input.effectiveTo.getTime() <= input.effectiveFrom.getTime()
      ) {
        throw new ModelPricingInvalidIntervalError(
          "effectiveTo must be strictly greater than effectiveFrom",
        );
      }

      const targetRow = await tx.customerModelTariffAssignment.findUnique({
        where: { id: input.assignmentId },
      });
      if (!targetRow) {
        throw new ModelPricingNotFoundError(
          `Model tariff assignment '${input.assignmentId}' was not found`,
        );
      }

      const target = toAssignmentRecord(targetRow);
      if (
        target.supersededByAssignmentId !== null ||
        target.cancelledAt !== null
      ) {
        throw new ModelPricingInvalidStateError(
          `Assignment '${target.id}' has already been superseded or cancelled`,
        );
      }
      if (
        target.effectiveTo !== null &&
        target.effectiveTo.getTime() <= dbUtcNow.getTime()
      ) {
        throw new ModelPricingInvalidStateError(
          `Assignment '${target.id}' has already expired`,
        );
      }
      if (
        input.expectedAssignmentVersion !== undefined &&
        target.version !== input.expectedAssignmentVersion
      ) {
        throw new ModelPricingStaleDraftError(
          `Assignment '${target.id}' version ${target.version} does not match expectedAssignmentVersion ${input.expectedAssignmentVersion}`,
        );
      }
      if (
        target.effectiveTo !== null &&
        input.effectiveFrom.getTime() > target.effectiveTo.getTime()
      ) {
        throw new ModelPricingInvalidIntervalError(
          "Supersede effectiveFrom cannot exceed the target assignment effectiveTo boundary",
        );
      }

      await this.acquireScopeLock(tx, target.normalizedScopeKey);

      // Replacements now use existing immutable snapshots only.

      const snapshotRow = await tx.customerModelTariffSnapshot.findUnique({
        where: { id: input.replacementSnapshotId },
      });
      if (!snapshotRow) {
        throw new ModelPricingNotFoundError(
          `Replacement tariff snapshot '${input.replacementSnapshotId}' was not found`,
        );
      }
      const replacementSnapshot = toSnapshotRecord(snapshotRow);
      if (
        replacementSnapshot.normalizedScopeKey !== target.normalizedScopeKey
      ) {
        throw new InvalidBillingInputError(
          "Replacement snapshot scope does not match target assignment scope",
        );
      }
      if (replacementSnapshot.scope === MODEL_PRICING_SCOPES.exactModel) {
        this.allowlistService.assertAllowlisted(
          replacementSnapshot.provider ?? "",
          replacementSnapshot.resolvedModel ?? "",
        );
      }
      this.calculatorService.assertCompleteTariffRates(
        toMicrocreditTariffRates(replacementSnapshot),
      );

      const replacementAssignmentId = randomUUID();
      const newStartsAfterTarget =
        input.effectiveFrom.getTime() > target.effectiveFrom.getTime();

      // Rationale ("Why"): Forbid retroactive pricing changes. Any new assignment created via supersede
      // MUST NOT take effect in the past (effectiveFrom < dbUtcNow), protecting historical billing auditability
      // and preventing silent distortion of historical usage settlements or pricing lookup quotes.
      // Execution mechanism ("How"): Checks input.effectiveFrom against the authoritative database clock (dbUtcNow).
      // Rejects any timestamp in the past with ModelPricingInvalidIntervalError.
      // Invariants & Constraints: For active assignments (target.effectiveFrom <= dbUtcNow), replacement effectiveFrom >= dbUtcNow is strictly enforced.
      // Immediate price rotation (effectiveFrom == dbUtcNow) and future scheduled rotations (effectiveFrom > dbUtcNow) are permitted.
      if (input.effectiveFrom.getTime() < dbUtcNow.getTime()) {
        throw new ModelPricingInvalidIntervalError(
          "Cannot supersede an assignment with retroactive effectiveFrom in the past (effectiveFrom < dbUtcNow)",
        );
      }

      if (target.effectiveFrom <= dbUtcNow && !newStartsAfterTarget) {
        throw new ModelPricingInvalidIntervalError(
          "Cannot supersede an active assignment with effectiveFrom <= existing effectiveFrom",
        );
      }

      // Why: `CustomerModelTariffAssignment_no_overlap` is non-deferrable, so the prior interval
      // MUST be truncated or cancelled FIRST before inserting `[newEffectiveFrom, newEffectiveTo)`.
      const targetCas = await tx.customerModelTariffAssignment.updateMany({
        where: {
          id: target.id,
          version: target.version,
          supersededByAssignmentId: null,
          cancelledAt: null,
        },
        data: {
          ...(newStartsAfterTarget
            ? { effectiveTo: input.effectiveFrom }
            : { cancelledAt: dbUtcNow }),
          supersededByAssignmentId: replacementAssignmentId,
          supersededBy: input.actorId,
          supersededAt: dbUtcNow,
          supersedeIdempotencyKey: input.idempotencyKey,
          supersedeRequestFingerprint: canonicalFingerprint,
          auditReason: input.auditReason,
          version: { increment: 1 },
        },
      });
      if (targetCas.count !== 1) {
        throw new ModelPricingStaleDraftError(
          `Assignment '${target.id}' was concurrently modified`,
        );
      }

      const replacementAssignmentRow =
        await tx.customerModelTariffAssignment.create({
          data: {
            id: replacementAssignmentId,
            tariffSnapshotId: replacementSnapshot.id,
            scope: targetRow.scope,
            normalizedScopeKey: target.normalizedScopeKey,
            effectiveFrom: input.effectiveFrom,
            effectiveTo: input.effectiveTo,
            version: 1,
            auditReason: input.auditReason,
            createdBy: input.actorId,
          },
        });

      const supersededRow =
        await tx.customerModelTariffAssignment.findUniqueOrThrow({
          where: { id: target.id },
        });

      const auditEventId = await this.auditWriter.writeInTxReturningId(
        {
          eventType: MODEL_PRICING_AUDIT_EVENT_TYPES.assignmentSuperseded,
          actorId: input.actorId,
          resourceType: AUDIT_RESOURCE_TYPES.customerModelTariff,
          resourceId: target.id,
          idempotencyKey: `model-pricing:supersede:${input.idempotencyKey}`,
          reasonCode: input.auditReason,
          correlationId: input.correlationId,
          decision: AUDIT_DECISIONS.allow,
          result: AUDIT_EVENT_RESULTS.success,
          payload: {
            action: MODEL_PRICING_AUDIT_EVENT_TYPES.assignmentSuperseded,
            supersededAssignmentId: target.id,
            replacementAssignmentId: replacementAssignmentRow.id,
            replacementSnapshotId: replacementSnapshot.id,
            scope: target.scope,
            scopeKey: target.normalizedScopeKey,
            effectiveFrom: input.effectiveFrom.toISOString(),
            effectiveTo: input.effectiveTo
              ? input.effectiveTo.toISOString()
              : null,
            idempotencyKey: input.idempotencyKey,
            auditReason: input.auditReason,
          },
        },
        tx,
      );

      return {
        supersededAssignment: toAssignmentRecord(supersededRow),
        replacementAssignment: toAssignmentRecord(replacementAssignmentRow),
        replacementSnapshot,
        auditEventId,
        dbUtcNow,
        idempotentReplay: false,
      };
    });
  }

  private async readDbUtcNow(
    client: PrismaService | Prisma.TransactionClient,
  ): Promise<Date> {
    const rows = await client.$queryRaw<Array<{ dbUtcNow: Date }>>`
      SELECT NOW() AS "dbUtcNow"
    `;
    return rows[0]?.dbUtcNow ?? new Date();
  }

  private async acquireScopeLock(
    tx: Prisma.TransactionClient,
    normalizedScopeKey: string,
  ): Promise<void> {
    const lockName = `model_pricing_scope:${normalizedScopeKey}`;
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${lockName}))
    `;
  }

  private async runTxWithRetry<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; attempt <= MAX_TX_RETRIES; attempt += 1) {
      try {
        return await this.prisma.$transaction(operation);
      } catch (error) {
        if (attempt < MAX_TX_RETRIES && isRetryableTransactionConflict(error)) {
          continue;
        }
        mapPrismaModelPricingPersistenceError(error);
      }
    }
    throw new Error("Unreachable transaction retry termination");
  }
}
