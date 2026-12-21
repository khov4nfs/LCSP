// Shared storage keeps observations separate from financial settlement authority.
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { Injectable, HttpStatus } from "@nestjs/common";
import {
  Prisma,
  type AssessmentRootCapacity,
  type AssessmentRootExecutionSlot,
} from "@prisma/client";
import {
  AGENT_EXECUTION_STATES as Executions,
  ASSESSMENT_LIFECYCLE_STATES as Lifecycles,
  BLOCKER_REASONS,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_RUNTIME_CONTROL_STATES as Controls } from "@lcsp/contracts/evidence";
import {
  OUTBOX_STATUSES,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";
import {
  ROOT_CAPACITY_ID,
  ROOT_CAPACITY_REASONS as Reasons,
  ROOT_CAPACITY_ERROR_CODES as Codes,
  ROOT_CAPACITY_METRIC_SOURCES as Sources,
  ASSESSMENT_ROOT_COMMAND_TYPES,
  ASSESSMENT_ROOT_BOUNDARY,
  ASSESSMENT_AUDIT_MODES,
  RULE_AUDIT_STATUSES,
  ASSESSMENT_DOMAIN_ERROR_CODES,
  HUMAN_FACT_GUARD_FAILURES,
  HUMAN_FACT_PROPOSAL_STATUSES,
  ROOT_CAPACITY_RESERVATION_LIST_LIMIT,
  rootCapacityPolicySchema,
  rootCapacityRuntimeMetricsSchema,
  type RootCapacityDatabaseMetrics,
  type RootCapacityRuntimeMetrics,
  type RootCapacityReason,
  type rootCapacityControlSchema,
  type rootCapacityRegisterSchema,
  type rootCapacityReleaseSchema,
  type rootCapacityReportSchema,
  type rootCapacityReserveSchema,
} from "@lcsp/contracts/assessment-domain";
import type { z } from "zod";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { decideRootCapacity } from "./root-capacity-policy.js";

type Server = z.infer<typeof rootCapacityRegisterSchema>;
interface WaitingRoot {
  assessmentId: string;
  requestedAt: Date;
  commandKey: string;
}

/** API/PostgreSQL owns physical admission; lease expiry never releases a slot. */
@Injectable()
export class AssessmentRootCapacityService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Serialize Root admission and controller decisions across all API replicas.
   * Business rules:
   * - One permanent singleton row is the lock authority; environment policy seeds it only once.
   * - An invalid later seed cannot block or alter a persisted policy; legacy normalization requires readable override settings.
   * Execution flow:
   * 1. Create the control row if absent and lock the committed row for this transaction.
   * 2. Normalize legacy memory defaults only when explicit environment overrides can be checked safely.
   * Failure cases:
   * - Invalid initial policy or database errors abort the transaction without admitting work.
   * Side effects:
   * - May initialize controller state; holds a PostgreSQL row lock until transaction completion.
   */
  private async lock(
    tx: Prisma.TransactionClient,
  ): Promise<AssessmentRootCapacity> {
    const exists = await tx.assessmentRootCapacity.findUnique({
      where: { id: ROOT_CAPACITY_ID },
    });
    if (!exists) {
      const policy = rootCapacityPolicySchema.parse(
        JSON.parse(process.env.LCSP_ROOT_CAPACITY_POLICY ?? "{}"),
      );
      await tx.assessmentRootCapacity.upsert({
        where: { id: ROOT_CAPACITY_ID },
        update: {},
        create: {
          id: ROOT_CAPACITY_ID,
          desired: policy.initial,
          effective: 0,
          policy: policy,
          reason: Reasons.initial,
        },
      });
    }
    const [row] = await tx.$queryRaw<AssessmentRootCapacity[]>`
      SELECT * FROM "AssessmentRootCapacity" WHERE "id" = ${ROOT_CAPACITY_ID} FOR UPDATE`;
    // Rationale: Deployments seeded with the legacy 2 GiB / 2 GiB defaults remain stuck at
    // effective=0 (MEMORY_PRESSURE) on ~16 GiB hosts unless the persisted singleton policy is
    // upgraded in-app without manual DB edits.
    // Mechanism: When the row still holds the exact legacy 2 GiB / 2 GiB pair and env does not
    // override them, normalize those two fields to the current schema defaults inside the lock.
    const parsedPolicy = rootCapacityPolicySchema.safeParse(row.policy);
    const legacyTwoGiB = 2 * 1024 ** 3;
    // A later invalid seed must not disable an already audited durable policy.
    // Skip optional legacy normalization when overrides cannot be read; initial seeding above stays strict.
    let envOverrides: unknown;
    try {
      envOverrides = JSON.parse(process.env.LCSP_ROOT_CAPACITY_POLICY ?? "{}");
    } catch {
      return row;
    }
    if (
      !envOverrides ||
      typeof envOverrides !== "object" ||
      Array.isArray(envOverrides)
    ) {
      return row;
    }
    if (
      parsedPolicy.success &&
      parsedPolicy.data.memoryHeadroomBytes === legacyTwoGiB &&
      parsedPolicy.data.rootMemoryReserveBytes === legacyTwoGiB &&
      !("memoryHeadroomBytes" in envOverrides) &&
      !("rootMemoryReserveBytes" in envOverrides)
    ) {
      const upgraded = rootCapacityPolicySchema.parse({
        ...parsedPolicy.data,
        memoryHeadroomBytes: 1024 ** 3,
        rootMemoryReserveBytes: 512 * 1024 ** 2,
      });
      return tx.assessmentRootCapacity.update({
        where: { id: ROOT_CAPACITY_ID },
        data: { policy: upgraded },
      });
    }
    return row;
  }

  /**
   * Business purpose: Issue the durable comparison version for an exclusive server's registration handshake.
   * Business rules:
   * - Reading a version grants no execution authority; registration must atomically compare it.
   * Execution flow:
   * 1. Read the serialized current control version and pinned host/incarnation.
   * Failure cases:
   * - Database failure prevents registration and new admission.
   * Side effects:
   * - Read-only after first-use singleton initialization; exposes no customer data.
   */
  async registration() {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx);
      return {
        version: row.version,
        hostId: row.hostId,
        incarnationId: row.incarnationId,
      };
    });
  }

  /**
   * Business purpose: Fence a server operation to the registered host and live incarnation.
   * Business rules:
   * - A heartbeat timeout never authorizes another host or a stale incarnation.
   * Execution flow:
   * 1. Compare both server identities against durable controller ownership.
   * Failure cases:
   * - Mismatches return a stale-owner problem before any reservation or release.
   * Side effects:
   * - Pure validation; no database or Assessment changes.
   */
  private assertServer(
    row: AssessmentRootCapacity,
    server: Pick<Server, "hostId" | "incarnationId">,
  ): void {
    if (
      row.hostId !== server.hostId ||
      row.incarnationId !== server.incarnationId
    ) {
      throw problemException(Codes.stale, server.incarnationId, {
        status: HttpStatus.CONFLICT,
        meta: {
          reason: row.hostId !== server.hostId ? Reasons.host : Reasons.fenced,
        },
      });
    }
  }

  /**
   * Business purpose: Recover physical reservations after a proven local server restart.
   * Business rules:
   * - The caller holds the exclusive host process lock; cross-host takeover is forbidden.
   * - Persisted live runs retain their slots; only absent, now quiescent runs are released.
   * - Replacement immediately fences old Root leases before any restored Root can reclaim authority.
   * Execution flow:
   * 1. Lock the global authority and verify the pinned server host.
   * 2. Rebind retained reservations, reconcile absent runs and fence the previous incarnation.
   * Failure cases:
   * - Host mismatch or duplicate/inconsistent live IDs rejects registration atomically.
   * Side effects:
   * - Updates server ownership, physical reservations and a sanitized recovery audit receipt.
   */
  async register(input: Server) {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx);
      if (row.hostId && row.hostId !== input.hostId) {
        throw problemException(Codes.stale, input.incarnationId, {
          status: HttpStatus.CONFLICT,
          meta: { reason: Reasons.host },
        });
      }
      if (row.incarnationId === input.incarnationId)
        return { version: row.version };
      if (row.version !== input.expectedVersion) {
        throw problemException(Codes.conflict, input.incarnationId, {
          status: HttpStatus.CONFLICT,
        });
      }
      await tx.$executeRaw`
        UPDATE "AssessmentRuntime" r SET "leaseToken" = NULL,
          "leaseExpiresAt" = NULL, "updatedAt" = clock_timestamp()
        FROM "AssessmentRuntimeTurn" t, "AssessmentRootExecutionSlot" s
        WHERE r."currentExecutionId"::text = t."id" AND r."assessmentId" = t."assessmentId"
          AND r."assessmentId" = s."assessmentId" AND r."executionState"::text = ${Executions.RUNNING}
          AND s."releasedAt" IS NULL AND s."runId"::text = t."contextJson"->>'runtimeRunId'`;
      const recovered = await this.reconcile(tx, input.liveRunIds);
      await tx.assessmentRootExecutionSlot.updateMany({
        where: { releasedAt: null, runId: { in: input.liveRunIds } },
        data: { incarnationId: input.incarnationId },
      });
      const next = await tx.assessmentRootCapacity.update({
        where: { id: row.id },
        data: {
          hostId: input.hostId,
          incarnationId: input.incarnationId,
          effective: 0,
          reportedAt: null,
          runtimeMetrics: Prisma.DbNull,
          reason: Reasons.initial,
          recoveredSlots: { increment: recovered },
          version: { increment: 1 },
        },
      });
      await this.receipt(tx, row, next);
      return { version: next.version };
    });
  }

  /**
   * Business purpose: Select a bounded fairness window or an exact eligible Root command.
   * Business rules:
   * - A pending customer outside broker prefetch remains visible; old commands do not restart completed turns.
   * - Owners rotate by last admission, then each owner's oldest request, including supported Continue.
   * - Window omission never proves obsolescence; point lookup applies the same eligibility guards.
   * - Assessment aggregate identity scopes command lookup to the existing outbox index.
   * - Each pending admission must match the latest Root command for its own Assessment, even when the latest command is undeliverable.
   * - A matching completed terminal Root settles its older command even when a legacy writer omitted admission bookkeeping.
   * - Held physical slots still defer redelivery; newer or timestamp-ambiguous continuation commands remain eligible.
   * - An interrupted answer review needs its exact durable command, completed checkpoint turn and current audit binding.
   * - Each open request needs an explicit unknown or uncertainty-held proposal at its current revision and authorized checkpoint.
   * - Failed review recovery needs a fresh unconsumed command, the current completed advanced checkpoint and the exact saved review request set; it never revives the failed command.
   * - A blocked failed review must still reference an open dependency of the same current scope; partial, changed or foreign receipts cannot enter the fair queue.
   * - Initial review eligibility comes from persisted answers, never from a grant created only after admission; claim revalidates the complete answer schema.
   * Execution flow:
   * 1. Match each Assessment's latest Root command to its pending, deliverable admission record, optionally scoped to one Assessment.
   * 2. Apply the lifecycle and slot eligibility checks, then rank eligible demand by owner history and request age before applying the result ceiling.
   * Failure cases:
   * - No eligible demand returns an empty list; SQL failures propagate without granting admission.
   * Side effects:
   * - Read-only query; no legal or workflow state is rewritten.
   */
  private async waiting(
    tx: Prisma.TransactionClient,
    assessmentId?: string,
    take = 10_000,
  ): Promise<WaitingRoot[]> {
    return tx.$queryRaw<WaitingRoot[]>(Prisma.sql`
      WITH owner_history AS MATERIALIZED (
        SELECT previous."ownerId", max(s."admittedAt") AS last_admitted
        FROM "AssessmentRootExecutionSlot" s JOIN "Assessment" previous ON previous."id" = s."assessmentId"
        GROUP BY previous."ownerId"
      ), pending_commands AS MATERIALIZED (
        -- Carry the latest outbox row into the demand match so it needs no second lookup.
        -- Materialize the match to keep lifecycle joins from changing its plan when backlog estimates are stale.
        SELECT demand."assessmentId", demand."requestedAt", latest."id" AS "commandId", latest."payload"
        FROM (
          SELECT DISTINCT ON ("aggregateId") "id", "aggregateId", "payload", "status"
          FROM "OutboxMessage"
          WHERE "aggregateType" = ${OUTBOX_AGGREGATE_TYPES.assessment}::"OutboxAggregateType"
            AND "eventType" = ${ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED}
            ${assessmentId ? Prisma.sql`AND "aggregateId" = ${assessmentId}` : Prisma.empty}
          ORDER BY "aggregateId", "createdAt" DESC, "id" DESC
        ) latest
        -- Look up the unique command ID before filtering pending status. The limit
        -- keeps stale row estimates from turning this into a pending-index rescan per command.
        JOIN LATERAL (
          SELECT "assessmentId", "requestedAt", "admittedRunId", "completedAt", "deliveredAt"
          FROM "AssessmentRootAdmissionRequest"
          WHERE "commandId" = latest."id"
          LIMIT 1
        ) demand ON demand."assessmentId" = latest."aggregateId"
        -- Filter transport state after choosing the latest command so an older one cannot re-enter.
        WHERE demand."admittedRunId" IS NULL AND demand."completedAt" IS NULL
          AND (latest."status" = ${OUTBOX_STATUSES.published}::"OutboxStatus" OR demand."deliveredAt" IS NOT NULL)
          AND latest."status" NOT IN (${OUTBOX_STATUSES.dlq}::"OutboxStatus", ${OUTBOX_STATUSES.cancelled}::"OutboxStatus")
      )
      SELECT a."id" AS "assessmentId", command."requestedAt",
        command."payload"->>'idempotencyKey' AS "commandKey"
      FROM pending_commands command
      -- Resolve each candidate through unique keys before applying the lifecycle ORs.
      -- The single-row probes avoid repeated broad joins under the admission lock
      -- when statistics lag after a large batch of commands is queued.
      JOIN LATERAL (
        SELECT * FROM "Assessment" WHERE "id" = command."assessmentId" LIMIT 1
      ) a ON TRUE
      JOIN LATERAL (
        SELECT * FROM "AssessmentRuntime" WHERE "assessmentId" = a."id" LIMIT 1
      ) r ON TRUE
      LEFT JOIN LATERAL (
        SELECT "auditMode" FROM "AssessmentCase" WHERE "assessmentId" = a."id" LIMIT 1
      ) c ON TRUE
      LEFT JOIN LATERAL (
        SELECT * FROM "AssessmentRuntimeTurn" WHERE "id" = r."currentExecutionId"::text LIMIT 1
      ) t ON TRUE
      LEFT JOIN owner_history ON owner_history."ownerId" = a."ownerId"
      WHERE (a."lifecycleState"::text = ${Lifecycles.ACTIVE}
        OR (a."lifecycleState"::text = ${Lifecycles.PAUSED} AND t."state"::text = ${Controls.resumeRequested})
        OR (
          (
            (a."lifecycleState"::text = ${Lifecycles.WAITING_FOR_HUMAN}
              AND r."executionState"::text = ${Executions.INTERRUPTED}
              AND command."payload"->>'idempotencyKey' =
                'human-review:' || a."id" || ':' || r."checkpointId"::text)
            OR (r."executionState"::text = ${Executions.FAILED}
              AND r."leaseToken" IS NULL
              AND command."requestedAt" >= t."updatedAt"
              AND command."payload"->>'assessmentId' = a."id"
              AND (a."lifecycleState"::text = ${Lifecycles.WAITING_FOR_HUMAN}
                OR (a."lifecycleState"::text = ${Lifecycles.BLOCKED}
                  AND a."blockerReason"::text = ${BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE}))
              AND jsonb_typeof(t."contextJson"->'humanAnswerReview') = 'object'
              AND jsonb_typeof(t."contextJson"#>'{humanAnswerReview,checkpointId}') = 'string'
              AND jsonb_typeof(t."contextJson"#>'{humanAnswerReview,requests}') = 'array')
          )
          AND r."checkpointId" IS NOT NULL
          AND t."assessmentId" = a."id" AND t."threadId" = r."threadId"::text
          AND t."boundary" = ${ASSESSMENT_ROOT_BOUNDARY}
          AND t."state"::text = ${Controls.completed}
          AND t."checkpointJson"->>'checkpointId' = r."checkpointId"::text
          AND t."contextJson"->>'auditRequestId' IS NOT DISTINCT FROM r."currentAuditRequestId"::text
          AND (
            (c."auditMode"::text = ${ASSESSMENT_AUDIT_MODES.LEGACY_FULL}
              AND r."currentAuditRequestId" IS NULL
              AND (t."contextJson"->>'checkpointThreadId' IS NULL
                OR t."contextJson"->>'checkpointThreadId' = r."threadId"::text))
            OR (c."auditMode"::text = ${ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED}
              AND r."currentAuditRequestId" IS NOT NULL
              AND t."contextJson"->>'checkpointThreadId' = r."currentAuditRequestId"::text
              AND EXISTS (SELECT 1 FROM "AssessmentRuleAuditRequest" audit
                JOIN "AssessmentRuleAuditItem" member ON member."requestId" = audit."requestId"
                WHERE audit."requestId" = r."currentAuditRequestId"
                  AND audit."assessmentId" = a."id"
                  AND audit."status"::text NOT IN (${RULE_AUDIT_STATUSES.COMPLETED}, ${RULE_AUDIT_STATUSES.CANCELLED}))))
          AND COALESCE((
            SELECT count(*) > 0
              AND (r."executionState"::text <> ${Executions.FAILED}
                OR count(*) = CASE
                  WHEN jsonb_typeof(t."contextJson"#>'{humanAnswerReview,requests}') = 'array'
                  THEN jsonb_array_length(t."contextJson"#>'{humanAnswerReview,requests}')
                  ELSE -1 END)
              AND (a."lifecycleState"::text <> ${Lifecycles.BLOCKED}
                OR bool_or(human."requestId"::text = a."blockerReference"->>'humanResolutionRequestId'))
              AND bool_and(COALESCE(
                human."threadId" = r."threadId"
                AND human."checkpointId"::text = CASE
                  WHEN r."executionState"::text = ${Executions.FAILED}
                  THEN t."contextJson"#>>'{humanAnswerReview,checkpointId}'
                  ELSE r."checkpointId"::text END
                AND human."resolvedFactId" IS NULL
                AND human."requestRevision" > 0
                AND jsonb_typeof(human."answers") = 'array'
                -- Admit qualified text only for the same checkpoint-bound review as explicit unknowns.
                AND (
                  ((human."answers" -> -1)->'doesNotKnow' = 'true'::jsonb
                    AND (human."answers" -> -1)->'answer' = 'null'::jsonb)
                  OR ((human."answers" -> -1)->'doesNotKnow' = 'false'::jsonb
                    AND jsonb_typeof((human."answers" -> -1)->'answer') = 'string'
                    AND length(btrim((human."answers" -> -1)->>'answer')) > 0
                    AND jsonb_typeof((human."answers" -> -1)->'proposalId') = 'string'
                    AND (human."answers" -> -1)->>'proposalStatus' = ${HUMAN_FACT_PROPOSAL_STATUSES.pendingReview}
                    AND (human."answers" -> -1)->>'guardFailure' = ${HUMAN_FACT_GUARD_FAILURES.UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW})
                )
                AND (human."answers" -> -1)->'requestRevision' = to_jsonb(human."requestRevision")
                AND (human."answers" -> -1)->>'checkpointId' = human."checkpointId"::text
                AND (r."executionState"::text <> ${Executions.FAILED} OR EXISTS (
                  SELECT 1 FROM jsonb_array_elements(CASE
                    WHEN jsonb_typeof(t."contextJson"#>'{humanAnswerReview,requests}') = 'array'
                    THEN t."contextJson"#>'{humanAnswerReview,requests}'
                    ELSE '[]'::jsonb END) receipt
                  WHERE receipt->>'requestId' = human."requestId"::text
                    AND receipt->'requestRevision' = to_jsonb(human."requestRevision"))),
                FALSE))
            FROM "AssessmentHumanRequest" human
            WHERE human."assessmentId" = a."id"
              AND human."status"::text = ${HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN}
              AND (r."currentAuditRequestId" IS NULL OR EXISTS (
                SELECT 1 FROM "AssessmentRuleAuditItem" member
                WHERE member."requestId" = r."currentAuditRequestId"
                  AND (member."assessmentRuleId" = human."assessmentRuleId" OR EXISTS (
                    SELECT 1 FROM "AssessmentHumanRequestDependency" dependency
                    WHERE dependency."requestId" = human."requestId"
                      AND dependency."assessmentId" = a."id"
                      AND dependency."assessmentRuleId" = member."assessmentRuleId"))))
          ), FALSE))
        -- Incarnation reconciliation clears both lease fields; SQL NULL must
        -- not strand the existing human-wait recovery path.
        OR (r."executionState"::text = ${Executions.RUNNING}
          AND ((r."leaseToken" IS NULL AND r."leaseExpiresAt" IS NULL)
            OR r."leaseExpiresAt" <= (now() AT TIME ZONE 'UTC'))
          AND (a."lifecycleState"::text = ${Lifecycles.WAITING_FOR_HUMAN}
            OR (a."lifecycleState"::text = ${Lifecycles.BLOCKED}
              AND a."blockerReason"::text = ${BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE}
              AND EXISTS (SELECT 1 FROM "AssessmentHumanRequest" human
                WHERE human."assessmentId" = a."id" AND human."threadId" = r."threadId"
                  AND human."requestId"::text = a."blockerReference"->>'humanResolutionRequestId'
                  AND human."status"::text = ${HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN})))))
        -- A released selected run may still have a lease while /finish is unavailable.
        -- Keep its exact command out of FIFO until reconciliation, never a later owner retry.
        AND NOT EXISTS (
          SELECT 1 FROM "AssessmentRootExecutionSlot" ended
          WHERE a."lifecycleState"::text = ${Lifecycles.ACTIVE}
            AND r."executionState"::text = ${Executions.RUNNING}
            AND t."assessmentId" = a."id" AND t."threadId" = r."threadId"::text
            AND t.boundary = ${ASSESSMENT_ROOT_BOUNDARY} AND t.state::text = ${Controls.running}
            AND c."auditMode"::text = ${ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED}
            AND t."contextJson"->>'auditRequestId' = r."currentAuditRequestId"::text
            AND ended."assessmentId" = a."id" AND ended."commandId" = command."commandId"
            AND ended."runId"::text = t."contextJson"->>'runtimeRunId'
            AND ended."startedAt" IS NOT NULL AND ended."releasedAt" IS NOT NULL
        )
        -- A turn being stopped cannot claim fresh capacity or block other owners.
        -- Existing physical reservations are still counted until released.
        AND t."state"::text IS DISTINCT FROM ${Controls.stopRequested}
        AND NOT COALESCE(
          r."executionState"::text IN (${Executions.FAILED}, ${Executions.SUCCEEDED})
          AND t."assessmentId" = a."id" AND t."threadId" = r."threadId"::text
          AND t."boundary" = ${ASSESSMENT_ROOT_BOUNDARY}
          AND t."state"::text = ${Controls.completed}
          -- Equal millisecond timestamps do not prove that a turn consumed this command.
          AND t."createdAt" > command."requestedAt", FALSE)
        AND NOT EXISTS (SELECT 1 FROM "AssessmentRootExecutionSlot" s WHERE s."assessmentId" = a."id" AND s."releasedAt" IS NULL)
        ${assessmentId ? Prisma.sql`AND a."id" = ${assessmentId}` : Prisma.empty}
      ORDER BY owner_history.last_admitted ASC NULLS FIRST, command."requestedAt", a."id"
      LIMIT ${Math.min(take, 10_000)}`);
  }

  /**
   * Business purpose: Reserve one globally bounded physical Root before the server submits execution.
   * Business rules:
   * - One Assessment has at most one live reservation; retries of the same run ID are idempotent.
   * - Fresh telemetry, global ceiling and owner fairness all precede admission; expired leases retain slots.
   * - A valid command outside the fair window is deferred; only exact ineligibility/supersession is obsolete.
   * Execution flow:
   * 1. Lock authority, fence server identity and check an existing reservation.
   * 2. Check the command's eligibility independently of rank, then compare capacity and the fair head.
   * 3. Persist a reservation or a durable deferral count without changing Assessment lifecycle.
   * Failure cases:
   * - Capacity/fairness refusal returns admitted false; stale owners fail without any mutation.
   * Side effects:
   * - Creates one reservation, or increments the operational admission-deferral counter.
   */
  async reserve(input: z.infer<typeof rootCapacityReserveSchema>) {
    return this.prisma.$transaction(
      async (tx) => {
        const row = await this.lock(tx);
        this.assertServer(row, input);
        const existing = await tx.assessmentRootExecutionSlot.findUnique({
          where: { runId: input.runId },
        });
        if (existing) {
          return {
            admitted:
              existing.releasedAt === null &&
              existing.assessmentId === input.assessmentId &&
              existing.incarnationId === input.incarnationId,
            obsolete: existing.releasedAt !== null,
            reason: Reasons.held,
          };
        }
        const command = await tx.outboxMessage.findFirst({
          where: {
            aggregateType: OUTBOX_AGGREGATE_TYPES.assessment,
            aggregateId: input.assessmentId,
            eventType: ASSESSMENT_ROOT_COMMAND_TYPES.ROOT_REQUESTED,
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        if (
          !command ||
          (command.payload as Prisma.JsonObject)?.idempotencyKey !==
            input.commandKey
        ) {
          return { admitted: false, obsolete: true, reason: Reasons.held };
        }
        // Materialize only a real delivered pre-cutover command; new commands
        // already created this bookkeeping in their canonical outbox transaction.
        const demand = await tx.assessmentRootAdmissionRequest.upsert({
          where: { commandId: command.id },
          update: {},
          create: {
            commandId: command.id,
            assessmentId: input.assessmentId,
            requestedAt: command.createdAt,
          },
        });
        await tx.assessmentRootAdmissionRequest.updateMany({
          where: { commandId: command.id, deliveredAt: null },
          data: { deliveredAt: new Date() },
        });
        const now = new Date();
        const policy = rootCapacityPolicySchema.parse(row.policy);
        const metrics = rootCapacityRuntimeMetricsSchema.safeParse(
          row.runtimeMetrics,
        );
        const active = await tx.assessmentRootExecutionSlot.count({
          where: { releasedAt: null },
        });
        const held = await tx.assessmentRootExecutionSlot.count({
          where: { assessmentId: input.assessmentId, releasedAt: null },
        });
        const target = held
          ? undefined
          : (await this.waiting(tx, input.assessmentId, 1))[0];
        if (!held && (!target || target.commandKey !== input.commandKey))
          return { admitted: false, obsolete: true, reason: Reasons.held };
        let reason: RootCapacityReason | null = held ? Reasons.held : null;
        if (
          !reason &&
          (!metrics.success ||
            !row.reportedAt ||
            !row.evaluatedAt ||
            now.getTime() - row.evaluatedAt.getTime() >
              policy.metricTtlSeconds * 1000 ||
            now.getTime() - Date.parse(metrics.data.sampledAt) < -5000 ||
            now.getTime() - Date.parse(metrics.data.sampledAt) >
              policy.metricTtlSeconds * 1000 ||
            now.getTime() - row.reportedAt.getTime() >
              policy.metricTtlSeconds * 1000)
        )
          reason = Reasons.stale;
        if (
          !reason &&
          (policy.emergencyDisabled ||
            metrics.data?.draining ||
            active >= row.effective)
        )
          reason = Reasons.full;
        if (!reason) {
          const [head] = await this.waiting(tx, undefined, 1);
          if (
            head?.assessmentId !== input.assessmentId ||
            head?.commandKey !== input.commandKey
          )
            reason = Reasons.fairness;
        }
        if (reason) {
          await tx.assessmentRootCapacity.update({
            where: { id: row.id },
            data: { admissionDeferrals: { increment: 1 } },
          });
          return { admitted: false, reason };
        }
        await tx.assessmentRootExecutionSlot.create({
          data: {
            runId: input.runId,
            assessmentId: input.assessmentId,
            incarnationId: input.incarnationId,
            requestedAt: demand.requestedAt,
            commandId: command.id,
          },
        });
        await tx.assessmentRootAdmissionRequest.update({
          where: { commandId: command.id },
          data: { admittedRunId: input.runId },
        });
        await tx.assessmentRootCapacity.update({
          where: { id: row.id },
          data: { version: { increment: 1 } },
        });
        return { admitted: true, reason: row.reason };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  }

  /**
   * Business purpose: Bind an API Root lease to the physical native run that reserved its capacity.
   * Business rules:
   * - No caller may bypass global admission or use another Assessment's reservation.
   * - A reused physical run ID is insufficient after restart: the caller must present its current incarnation.
   * Execution flow:
   * 1. Find the live reservation bound to this exact Assessment and transport run ID.
   * 2. Mark its actual Root start while retaining its physical reservation.
   * Failure cases:
   * - Missing, released or stale-incarnation reservations reject the claim.
   * Side effects:
   * - Records the first actual Root start inside the caller's existing lease transaction.
   */
  async bindInTx(
    tx: Prisma.TransactionClient,
    assessmentId: string,
    runId: string | undefined,
    correlationId: string,
    incarnationId?: string,
  ): Promise<void> {
    const rows =
      runId && incarnationId
        ? await tx.$queryRaw<Array<{ runId: string }>>`
      SELECT s."runId" FROM "AssessmentRootExecutionSlot" s
      JOIN "AssessmentRootCapacity" c ON c."id" = ${ROOT_CAPACITY_ID} AND c."incarnationId" = s."incarnationId"
      WHERE s."runId" = ${runId}::uuid AND s."assessmentId" = ${assessmentId} AND s."releasedAt" IS NULL
        AND s."incarnationId" = ${incarnationId}::uuid
      FOR SHARE OF s`
        : [];
    if (!rows.length) {
      const held = await tx.assessmentRootExecutionSlot.count({
        where: { assessmentId, releasedAt: null },
      });
      throw problemException(
        held
          ? ASSESSMENT_DOMAIN_ERROR_CODES.EXECUTION_LEASE_HELD
          : Codes.unavailable,
        correlationId,
        { status: held ? HttpStatus.CONFLICT : HttpStatus.TOO_MANY_REQUESTS },
      );
    }
    await tx.assessmentRootExecutionSlot.updateMany({
      where: { runId, startedAt: null },
      data: { startedAt: new Date() },
    });
  }

  /**
   * Business purpose: Release capacity only after the owning native execution is quiescent.
   * Business rules:
   * - An old server incarnation cannot release a replacement's reservation; repeated receipts are harmless.
   * Execution flow:
   * 1. Lock/fence the authority and mark this incarnation's exact physical run released.
   * Failure cases:
   * - Stale ownership rejects; lost receipts retain capacity until consistent server reconciliation.
   * Side effects:
   * - Marks one reservation released; never settles usage or changes Assessment state.
   */
  async release(input: z.infer<typeof rootCapacityReleaseSchema>) {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx);
      this.assertServer(row, input);
      const slot = await tx.assessmentRootExecutionSlot.findFirst({
        where: {
          runId: input.runId,
          incarnationId: input.incarnationId,
          releasedAt: null,
        },
      });
      if (slot) await this.quiesceInTx(tx, slot);
      return { count: slot ? 1 : 0 };
    });
  }

  /**
   * Business purpose: Recover capacity from lost quiescence receipts using a serialized server snapshot.
   * Business rules:
   * - The server holds its submission lock while reporting every unfinished physical run.
   * Execution flow:
   * 1. Release only reservations absent from the consistent live snapshot.
   * Failure cases:
   * - Database failure retains reservations and is retried by the next report.
   * Side effects:
   * - Marks absent physical reservations released and returns their count.
   */
  private async reconcile(
    tx: Prisma.TransactionClient,
    liveRunIds: string[],
  ): Promise<number> {
    const absent = await tx.assessmentRootExecutionSlot.findMany({
      where: { releasedAt: null, runId: { notIn: liveRunIds } },
    });
    for (const slot of absent) await this.quiesceInTx(tx, slot);
    return absent.length;
  }

  /**
   * Business purpose: Make an abandoned selected audit eligible for the owner's existing retry action.
   * Business rules:
   * - Require the current turn, exact selected request and a started, released physical slot. The lease must be cleared or expired and no replacement slot may exist.
   * - Keep the ACTIVE assessment, accepted decisions, human answers and checkpoint intact.
   * Execution flow:
   * 1. Under the capacity lock, lock eligible runtime rows and skip concurrent runtime writers.
   * 2. Mark the runtime and selected request failed, close the interrupted turn and retire the old admission.
   * Failure cases:
   * - A missing, live or mismatched slot leaves the assessment unchanged. A transaction failure rolls back the settlement.
   * Side effects:
   * - Updates runtime bookkeeping only. A new Root command requires an explicit owner retry.
   */
  private async settleAbandonedSelectedAudits(tx: Prisma.TransactionClient) {
    // A lost /finish can leave a lease behind. Only the released slot of this exact
    // turn proves quiescence. Expiry alone must never fence a running worker.
    await tx.$executeRaw`
      WITH abandoned AS (
        SELECT r."assessmentId", r."currentAuditRequestId" AS "requestId",
          t.id AS "turnId", s."commandId", s."releasedAt"
        FROM "AssessmentRuntime" r
        JOIN "Assessment" a ON a.id = r."assessmentId"
        JOIN "AssessmentCase" c ON c."assessmentId" = r."assessmentId"
        JOIN "AssessmentRuleAuditRequest" audit
          ON audit."requestId" = r."currentAuditRequestId"
          AND audit."assessmentId" = r."assessmentId"
          AND audit."requestRevision" = c."auditRequestRevision"
        JOIN "AssessmentRuntimeTurn" t ON t.id = r."currentExecutionId"::text
          AND t."assessmentId" = r."assessmentId" AND t."threadId" = r."threadId"::text
          AND t."contextJson"->>'auditRequestId' = audit."requestId"::text
        JOIN "AssessmentRootExecutionSlot" s
          ON s."runId"::text = t."contextJson"->>'runtimeRunId'
          AND s."assessmentId" = r."assessmentId"
        JOIN "AssessmentRootAdmissionRequest" previous ON previous."commandId" = s."commandId"
          AND previous."assessmentId" = r."assessmentId" AND previous."completedAt" IS NULL
        WHERE a."lifecycleState"::text = ${Lifecycles.ACTIVE}
          AND c."auditMode"::text = ${ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED}
          AND audit.status::text = ${RULE_AUDIT_STATUSES.RUNNING}
          AND r."executionState"::text = ${Executions.RUNNING}
          AND ((r."leaseToken" IS NULL AND r."leaseExpiresAt" IS NULL)
            OR r."leaseExpiresAt" <= CURRENT_TIMESTAMP)
          AND t.boundary = ${ASSESSMENT_ROOT_BOUNDARY} AND t.state::text = ${Controls.running}
          AND s."startedAt" IS NOT NULL AND s."releasedAt" IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM "AssessmentRootExecutionSlot" live
            WHERE live."assessmentId" = r."assessmentId" AND live."releasedAt" IS NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM "AssessmentRootAdmissionRequest" newer
            WHERE newer."assessmentId" = r."assessmentId" AND newer."completedAt" IS NULL
              AND newer."requestedAt" > previous."requestedAt"
          )
        FOR UPDATE OF r SKIP LOCKED
      ), failed AS (
        UPDATE "AssessmentRuntime" r SET "executionState" = ${Executions.FAILED}::"AgentExecutionState",
          "leaseToken" = NULL, "leaseExpiresAt" = NULL, "updatedAt" = clock_timestamp()
        FROM abandoned x WHERE r."assessmentId" = x."assessmentId"
        RETURNING x."requestId", x."turnId", x."commandId", x."releasedAt"
      ), closed_turns AS (
        -- Preserve the turn timestamp: native checkpoint recovery uses it as a provenance bound.
        UPDATE "AssessmentRuntimeTurn" t SET state = ${Controls.completed}::"AssessmentRuntimeControlState"
        FROM failed f WHERE t.id = f."turnId"
      ), retired AS (
        UPDATE "AssessmentRootAdmissionRequest" a SET "completedAt" = f."releasedAt"
        FROM failed f WHERE a."commandId" = f."commandId" AND a."completedAt" IS NULL
      )
      UPDATE "AssessmentRuleAuditRequest" audit SET status = ${RULE_AUDIT_STATUSES.FAILED}::"AssessmentRuleAuditStatus"
      FROM failed f WHERE audit."requestId" = f."requestId"
    `;
  }

  /**
   * Business purpose: Settle physical admission intent only after proven native quiescence.
   * Business rules:
   * - Settled commands, including an acknowledged failed Root outcome, are consumed; unsettled crashes retain broker retry.
   * - Database clock timestamps preserve ordering across API replicas; old receipts cannot reopen a newer reservation.
   * Execution flow:
   * 1. Release the exact live physical slot using the database clock.
   * 2. Complete a settled command, or clear its reservation for the existing durable retry after an unsettled crash.
   * Failure cases:
   * - Duplicate receipts are harmless; transaction failure retains both slot and intent for reconciliation.
   * Side effects:
   * - Updates operational slot/command bookkeeping only; legal state, checkpoints and usage remain unchanged.
   */
  private async quiesceInTx(
    tx: Prisma.TransactionClient,
    slot: AssessmentRootExecutionSlot,
  ): Promise<void> {
    const [released] = await tx.$queryRaw<Array<{ releasedAt: Date }>>`
      UPDATE "AssessmentRootExecutionSlot" SET "releasedAt" = clock_timestamp()
      WHERE "runId" = ${slot.runId}::uuid AND "releasedAt" IS NULL RETURNING "releasedAt"`;
    if (!released) return;
    await tx.assessmentRootCapacity.update({
      where: { id: ROOT_CAPACITY_ID },
      data: { version: { increment: 1 } },
    });
    const runtime = await tx.assessmentRuntime.findUnique({
      where: { assessmentId: slot.assessmentId },
      select: { executionState: true },
    });
    const consumed =
      slot.startedAt !== null &&
      runtime !== null &&
      (
        [
          Executions.SUCCEEDED,
          Executions.FAILED,
          Executions.INTERRUPTED,
          Executions.PAUSED,
          Executions.CANCELLED,
        ] as readonly string[]
      ).includes(runtime.executionState);
    await tx.assessmentRootAdmissionRequest.updateMany({
      where: { commandId: slot.commandId, admittedRunId: slot.runId },
      data: consumed
        ? { completedAt: released.releasedAt }
        : { admittedRunId: null },
    });
  }

  /**
   * Business purpose: Measure demand, DB headroom and governed provider exposure from durable authority.
   * Business rules:
   * - Missing token/cost usage stays unknown; operational output contains aggregate values only.
   * Execution flow:
   * 1. Read fair demand and measured DB query latency/connection utilization.
   * 2. Aggregate physical runs, usage attempts, queue latency and reservation balances.
   * Failure cases:
   * - SQL failures prevent an evaluation; prior work retains its reservations and stale admission fails closed.
   * Side effects:
   * - Read-only database measurements; does not admit model calls, change budgets or settle money.
   */
  private async measurements(
    tx: Prisma.TransactionClient,
    runtime: RootCapacityRuntimeMetrics,
  ): Promise<RootCapacityDatabaseMetrics> {
    const started = performance.now();
    const [connection] = await tx.$queryRaw<
      Array<{ maximum: number; used: number; roots: number }>
    >`
      SELECT current_setting('max_connections')::int AS maximum, count(*)::int AS used,
        count(*) FILTER (WHERE application_name IN ('lcsp-assessment-root-checkpoint', 'lcsp-assessment-root-thread'))::int AS roots
      FROM pg_stat_activity`;
    const dbLatencyMs = performance.now() - started;
    const queue = await this.waiting(tx);
    const rootThreads = await tx.$queryRaw<Array<{ threadId: string }>>`
      SELECT r."threadId"::text FROM "AssessmentRootExecutionSlot" s
      JOIN "AssessmentRuntime" r ON r."assessmentId" = s."assessmentId" WHERE s."releasedAt" IS NULL`;
    const threadHashes = new Set(
      rootThreads.map((r) =>
        createHash("sha256").update(r.threadId).digest("hex").slice(0, 24),
      ),
    );
    const activeSandboxMemoryBytes =
      runtime.sandboxSamples
        ?.filter((s) => s.threadHash && threadHashes.has(s.threadHash))
        .reduce((sum, s) => sum + s.memoryBytes, 0) ?? null;
    const [usage] = await tx.$queryRaw<
      Array<{
        active: number;
        unknown: number;
        requests: number;
        tokens: string | null;
        settled: string | null;
      }>
    >`
      SELECT count(*) FILTER (WHERE "attemptStatus" = 'STARTED')::int AS active,
        count(*) FILTER (WHERE "attemptStatus" = 'OUTCOME_UNKNOWN')::int AS unknown,
        count(*) FILTER (WHERE "createdAt" >= now() - interval '1 minute')::int AS requests,
        CASE WHEN count(*) FILTER (WHERE "occurredAt" >= now() - interval '1 minute' AND "totalTokens" IS NULL) > 0
          THEN NULL ELSE COALESCE(sum("totalTokens") FILTER (WHERE "occurredAt" >= now() - interval '1 minute'), 0)::text END AS tokens,
        CASE WHEN count(*) FILTER (WHERE "attemptStatus" != 'STARTED' AND "chargedCredits" IS NULL) > 0
          THEN NULL ELSE sum("chargedCredits")::text END AS settled
      FROM "ModelUsageReceipt" WHERE "recordKind" = ${MODEL_USAGE_RECORD_KINDS.TELEMETRY}::"ModelUsageRecordKind"
        AND ("createdAt" >= now() - interval '1 hour'
        OR "attemptStatus" IN ('STARTED', 'OUTCOME_UNKNOWN'))`;
    const [slots] = await tx.$queryRaw<
      Array<{
        active: number;
        completed: number;
        p50: number | null;
        p95: number | null;
      }>
    >`
      SELECT count(*) FILTER (WHERE "releasedAt" IS NULL)::int AS active,
        count(*) FILTER (WHERE "releasedAt" >= now() - interval '1 minute')::int AS completed,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM ("startedAt" - "requestedAt")) * 1000)
          FILTER (WHERE "startedAt" >= now() - interval '1 hour') AS p50,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM ("startedAt" - "requestedAt")) * 1000)
          FILTER (WHERE "startedAt" >= now() - interval '1 hour') AS p95
      FROM "AssessmentRootExecutionSlot"`;
    // Shared-wallet billing has no financial allocations; physical execution slots remain tracked above.
    return {
      sampledAt: new Date().toISOString(),
      source: Sources.database,
      queued: queue.length,
      oldestWaitingSeconds: queue.length
        ? Math.max(
            0,
            (Date.now() -
              Math.min(...queue.map((q) => q.requestedAt.getTime()))) /
              1000,
          )
        : 0,
      activeReservations: slots.active,
      activeModelRequests: usage.active,
      unknownModelOutcomes: usage.unknown,
      providerRequestsLastMinute: usage.requests,
      providerTokensLastMinute:
        usage.tokens === null ? null : Number(usage.tokens),
      dbConnectionRatio: connection.used / connection.maximum,
      dbMaxConnections: connection.maximum,
      dbUsedConnections: connection.used,
      dbRootConnections: connection.roots,
      activeSandboxMemoryBytes,
      dbLatencyMs,
      completionsLastMinute: slots.completed,
      dispatchWaitP50Ms: slots.p50,
      dispatchWaitP95Ms: slots.p95,
      reservedCredits: "0",
      settledCredits: usage.settled,
    };
  }

  /**
   * Business purpose: Evaluate measured capacity with crash-safe replica coordination.
   * Business rules:
   * - Incarnation fencing and one row lock serialize reports, reconciliations and decisions.
   * - A comparison version rejects delayed snapshots issued before any newer reservation/release/control.
   * - Evaluation interval and cooldown state survive API/controller restart; no leader TTL grants admission.
   * - Evaluate freshness after database measurements finish; retain the runtime sample's original timestamp.
   * Execution flow:
   * 1. Validate report ordering, reconcile quiescent work and persist fresh runtime measurements.
   * 2. Measure authoritative demand/resources, then evaluate freshness and capacity using the current clock.
   * 3. Commit the new ceiling and its immutable sanitized receipt together.
   * Failure cases:
   * - Stale owner/out-of-order report or DB errors reject; no live Root is cancelled or freed by a timer.
   * Side effects:
   * - Updates operational measurements and releases only proven quiescent reservations. Settles fenced selected audits without dispatching a retry.
   */
  async report(input: z.infer<typeof rootCapacityReportSchema>) {
    return this.prisma.$transaction(
      async (tx) => {
        const row = await this.lock(tx);
        this.assertServer(row, input);
        if (row.version !== input.expectedVersion) {
          throw problemException(Codes.conflict, input.incarnationId, {
            status: HttpStatus.CONFLICT,
          });
        }
        const previous = rootCapacityRuntimeMetricsSchema.safeParse(
          row.runtimeMetrics,
        );
        if (
          previous.success &&
          Date.parse(previous.data.sampledAt) >=
            Date.parse(input.metrics.sampledAt)
        ) {
          throw problemException(Codes.conflict, input.incarnationId, {
            status: HttpStatus.CONFLICT,
          });
        }
        const recovered = await this.reconcile(tx, input.liveRunIds);
        await this.settleAbandonedSelectedAudits(tx);
        const policy = rootCapacityPolicySchema.parse(row.policy);
        const database = await this.measurements(tx, input.metrics);
        const now = new Date();
        const due =
          !row.evaluatedAt ||
          now.getTime() - row.evaluatedAt.getTime() >=
            policy.evaluationSeconds * 1000;
        const calculated = decideRootCapacity(
          policy,
          row,
          input.metrics,
          database,
          now,
        );
        // A safety reduction is immediate; only ordinary scale/hysteresis steps wait for the evaluation interval.
        const decision =
          due || calculated.effective < row.effective ? calculated : null;
        const next = await tx.assessmentRootCapacity.update({
          where: { id: row.id },
          data: {
            runtimeMetrics: input.metrics,
            reportedAt: now,
            databaseMetrics: database as unknown as Prisma.InputJsonValue,
            recoveredSlots: { increment: recovered },
            ...(decision
              ? { ...decision, evaluatedAt: now, version: { increment: 1 } }
              : {}),
          },
        });
        if (decision) await this.receipt(tx, row, next);
        return {
          version: next.version,
          desired: next.desired,
          effective: next.effective,
          reason: next.reason,
          evaluationSeconds: policy.evaluationSeconds,
        };
      },
      { timeout: 60_000, maxWait: 20_000 },
    );
  }

  /**
   * Business purpose: Apply an administrator's audited capacity envelope or rollback control.
   * Business rules:
   * - Optimistic versioning prevents lost operator changes; override cannot bypass resource/physical ceilings.
   * Execution flow:
   * 1. Lock and compare the expected version, then persist validated policy and invalidate the old ceiling.
   * 2. Append the actor/reason receipt; the next fresh report computes the allowed effective capacity.
   * Failure cases:
   * - A stale version returns conflict; controls never kill or prematurely release active reservations.
   * Side effects:
   * - Updates operator policy/desired capacity and audit history; temporarily stops new admissions.
   */
  async control(
    input: z.infer<typeof rootCapacityControlSchema>,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx);
      if (row.version !== input.expectedVersion)
        throw problemException(Codes.conflict, actorId, {
          status: HttpStatus.CONFLICT,
        });
      const next = await tx.assessmentRootCapacity.update({
        where: { id: row.id },
        data: {
          policy: input.policy,
          desired: input.policy.manualOverride ?? input.policy.initial,
          effective: 0,
          evaluatedAt: null,
          healthySamples: 0,
          idleSamples: 0,
          version: { increment: 1 },
          reason: input.policy.emergencyDisabled
            ? Reasons.emergency
            : Reasons.override,
        },
      });
      await this.receipt(tx, row, next, actorId, input.reason);
      return {
        version: next.version,
        desired: next.desired,
        effective: next.effective,
      };
    });
  }

  /**
   * Business purpose: Preserve revision-bound operational reasons for every capacity evaluation/change.
   * Business rules:
   * - Receipts are append-only, aggregate-only, and commit atomically with their control version.
   * Execution flow:
   * 1. Store the old/new ceiling, measurement snapshot and any authenticated operator reason.
   * Failure cases:
   * - Audit persistence failure aborts its associated capacity mutation.
   * Side effects:
   * - Appends a controller decision without exposing Assessment content or credentials.
   */
  private async receipt(
    tx: Prisma.TransactionClient,
    before: AssessmentRootCapacity,
    after: AssessmentRootCapacity,
    actorId?: string,
    operatorReason?: string,
  ): Promise<void> {
    await tx.assessmentRootCapacityDecision.create({
      data: {
        version: after.version,
        previous: before.effective,
        desired: after.desired,
        effective: after.effective,
        reason: after.reason,
        actorId,
        operatorReason,
        snapshot: {
          policy: after.policy,
          runtime: after.runtimeMetrics,
          database: after.databaseMetrics,
          server: { hostId: after.hostId, incarnationId: after.incarnationId },
        },
      },
    });
  }

  /**
   * Business purpose: Expose sanitized capacity, freshness, drain, open reservations and history for operators.
   * Business rules:
   * - A stale stored ceiling is presented as zero available admission; live slots remain counted while draining.
   * - Open reservations are read in the same transaction as the active count so the table and counts reconcile; the list is bounded and flags truncation.
   * - Reservation rows carry only operational identifiers and timestamps, never Assessment content; inspecting them never releases or mutates a slot.
   * Execution flow:
   * 1. Read durable control, active reservations (count and oldest-first bounded list) and bounded decision history.
   * 2. Project current admission/freshness and available/draining slots.
   * Failure cases:
   * - Database errors propagate; unknown runtime telemetry is explicitly unhealthy.
   * Side effects:
   * - Read-only except first-use singleton initialization; exposes no customer identities or reasoning.
   */
  async status() {
    return this.prisma.$transaction(async (tx) => {
      const row = await this.lock(tx);
      const policy = rootCapacityPolicySchema.parse(row.policy);
      const active = await tx.assessmentRootExecutionSlot.count({
        where: { releasedAt: null },
      });
      const reservations = await tx.assessmentRootExecutionSlot.findMany({
        where: { releasedAt: null },
        orderBy: [{ admittedAt: "asc" }, { runId: "asc" }],
        take: ROOT_CAPACITY_RESERVATION_LIST_LIMIT,
        select: {
          runId: true,
          assessmentId: true,
          requestedAt: true,
          admittedAt: true,
          startedAt: true,
        },
      });
      const metrics = rootCapacityRuntimeMetricsSchema.safeParse(
        row.runtimeMetrics,
      );
      const age = metrics.success
        ? (Date.now() - Date.parse(metrics.data.sampledAt)) / 1000
        : null;
      const fresh =
        age !== null &&
        age >= -5 &&
        age <= policy.metricTtlSeconds &&
        row.reportedAt !== null &&
        Date.now() - row.reportedAt.getTime() <=
          policy.metricTtlSeconds * 1000 &&
        row.evaluatedAt !== null &&
        Date.now() - row.evaluatedAt.getTime() <=
          policy.metricTtlSeconds * 1000;
      const effective = fresh ? row.effective : 0;
      return {
        ...row,
        effective,
        storedEffective: row.effective,
        policy,
        active,
        available: Math.max(0, effective - active),
        drainingSlots: Math.max(0, active - effective),
        metricAgeSeconds: age,
        controllerHealthy: fresh,
        reservations,
        reservationsTruncated: active > reservations.length,
        history: await tx.assessmentRootCapacityDecision.findMany({
          orderBy: { version: "desc" },
          take: 100,
        }),
      };
    });
  }
}
