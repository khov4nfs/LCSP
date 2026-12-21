// Shared storage keeps observations separate from financial settlement authority.
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
import { ASSESSMENT_AGENT_STREAM_EVENT_TYPES } from "@lcsp/contracts/evidence";
import { Injectable } from "@nestjs/common";
import { Prisma, type ModelUsageReceipt } from "@prisma/client";
import {
  MODEL_ATTEMPT_STATUSES,
  modelUsageOperationalWarnings,
  USAGE_METADATA_SOURCES,
  USAGE_INFERRED_FEATURES,
  USAGE_OPERATION_TYPES,
  REFERENCE_COST_STATUSES,
  USAGE_ANALYTICS_DIMENSIONS,
  USAGE_TOKEN_FIELDS,
  attodollarsToUsd,
  referenceCostSnapshotSchema,
  type AdminUsageAnalytics,
  type AdminUsageQuery,
  type UsageAnalyticsSummary,
} from "@lcsp/contracts/billing";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";

type Aggregate = {
  dimension: string;
  key: string;
  label?: string | null;
  displayName?: string | null;
  summary: UsageAnalyticsSummary & { costAttodollars: string };
};
// Customer presentation reads confirmed debits only; the original analytics fields retain their existing meaning.
type UsageReportWithCharges = Omit<AdminUsageAnalytics, "items"> & {
  items: (AdminUsageAnalytics["items"][number] & {
    debitedMicrocredits: string | null;
  })[];
};
@Injectable()
export class UsageAnalyticsReader {
  constructor(private readonly prisma: PrismaService) {}
  /**
   * Business purpose: Provide persisted usage analytics and a paginated invocation ledger without
   *   hiding unknown usage or incomplete reference costs.
   *
   * Business rules:
   * - Exact email domains narrow every aggregate and history page in addition to authenticated owner restrictions.
   * - Apply the validated filters to both the overview and detail rows; default the inclusive
   *   time range to the last 30 days.
   * - Compute overview/group totals over all matching receipts, independently of pagination,
   *   and retain unknown-token and incomplete-cost counts.
   * - Historical features may be inferred from explicit assessment/agent context; recovered latency requires matching physical invocation, run and assessment and is labeled with provenance.
   * - Output/cost warnings use recorded settlement and immutable admission evidence, never change charges, and do not imply failed execution.
   * - Official reference estimates are informational and do not establish provider charges or
   *   financial settlement.
   *
   * Execution flow:
   * 1. Build parameter-bound filters and the predefined token/dimension aggregations.
   * 2. Read all aggregates and the requested receipt page in one repeatable-read transaction.
   * 3. Apply email together with owner filters; aggregate user/hour/day totals and settled credits over the complete filtered period; attach settlement debits for the selected page; customer reads preserve owner scope and Admin reads retain their authorized cross-user scope.
   * 4. Project known token sums, unknown counts, reference estimates and pagination metadata.
   *
   * Failure cases:
   * - Database failures, invalid stored reference-cost snapshots and unsupported date/number
   *   representations propagate; an empty result yields a zero-count summary.
   *
   * Side effects:
   * - Read-only database transaction; no invocation, wallet, reservation or charge is changed.
   */
  async read(f: AdminUsageQuery): Promise<UsageReportWithCharges> {
    const to = new Date(f.to ?? Date.now());
    const from = new Date(f.from ?? to.getTime() - 30 * 86400000);
    // Count observations once, excluding financial receipts for the same physical invocation.
    const predicates = [
      Prisma.sql`u."recordKind" = ${MODEL_USAGE_RECORD_KINDS.TELEMETRY}::"ModelUsageRecordKind"`,
      Prisma.sql`u."occurredAt" >= ${from} AND u."occurredAt" <= ${to}`,
    ];
    const where: Prisma.ModelUsageReceiptWhereInput = {
      recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY,
      occurredAt: { gte: from, lte: to },
    };
    for (const field of [
      "provider",
      "model",
      "agentRole",
      "assessmentId",
      "runId",
      "userId",
      "attemptStatus",
    ] as const) {
      const value = f[field];
      if (value) {
        predicates.push(
          Prisma.sql`${Prisma.raw(`u."${field}"`)}::text = ${value}`,
        );
        Object.assign(where, { [field]: value });
      }
    }
    // Why: PostgreSQL can only prove eligibility for the partial expression index
    // `AssessmentRuntimeEvent_modelCallCompleted_lookup_idx` when the `WHERE` predicate matches
    // the index's literal constant rather than a generic bind parameter (`$n`), and rows without
    // `observedInvocationId` can never match a settlement invocation event.
    // How: Inline the canonical contract constant as a SQL literal (verified as `SCREAMING_SNAKE_CASE`)
    // and short-circuit on `u."observedInvocationId" IS NOT NULL` inside the lateral subquery.
    // Invariant: Still recovers only measured terminal events with matching run, assessment, and
    // physical invocation; conflicting duplicate measurements remain unknown.
    const modelCallCompletedLiteral = Prisma.raw(
      `'${ASSESSMENT_AGENT_STREAM_EVENT_TYPES.modelCallCompleted}'`,
    );
    const runtimeJoin = Prisma.sql`LEFT JOIN LATERAL (
      SELECT CASE WHEN count(DISTINCT candidate.duration)=1 THEN min(candidate.duration) END AS duration,
        CASE WHEN count(DISTINCT candidate.operation)=1 THEN min(candidate.operation) END AS operation
      FROM (
        SELECT CASE WHEN e."outputSummaryJson"->'agentStreamEvent'->'data'->>'duration_ms' ~ '^[0-9]{1,10}$'
          THEN CASE WHEN (e."outputSummaryJson"->'agentStreamEvent'->'data'->>'duration_ms')::numeric <= 2147483647
            THEN (e."outputSummaryJson"->'agentStreamEvent'->'data'->>'duration_ms')::int END END AS duration,
          nullif(e."outputSummaryJson"->'agentStreamEvent'->'data'->>'operation_type','') AS operation
        FROM "AssessmentRuntimeEvent" e
        WHERE u."observedInvocationId" IS NOT NULL
          AND e."runId" = u."runId" AND e."assessmentId" IS NOT DISTINCT FROM u."assessmentId"
          AND e."outputSummaryJson"->'agentStreamEvent'->>'eventType' = ${modelCallCompletedLiteral}
          AND e."outputSummaryJson"->'agentStreamEvent'->'data'->>'settlement_invocation_id' = u."observedInvocationId"
      ) candidate
    ) runtime_evidence ON true`;
    const storedOperation = Prisma.sql`coalesce(nullif(settlement."operationType",''),nullif(u."operationType",''))`;
    const operation = Prisma.sql`CASE
      WHEN ${storedOperation} IS NOT NULL AND ${storedOperation} NOT IN (${USAGE_OPERATION_TYPES.agentModel},${USAGE_OPERATION_TYPES.unknown}) THEN ${storedOperation}
      WHEN runtime_evidence.operation IS NOT NULL AND runtime_evidence.operation NOT IN (${USAGE_OPERATION_TYPES.agentModel},${USAGE_OPERATION_TYPES.unknown}) THEN runtime_evidence.operation
      WHEN u."assessmentId" IS NOT NULL THEN ${USAGE_INFERRED_FEATURES.assessment}
      WHEN u."agentRole" IN ('rule-set-preparation','claim-author') THEN ${USAGE_INFERRED_FEATURES.preparation}
      ELSE coalesce(${storedOperation},runtime_evidence.operation,${USAGE_OPERATION_TYPES.unknown}) END`;
    const operationSource = Prisma.sql`CASE
      WHEN ${storedOperation} IS NOT NULL AND ${storedOperation} NOT IN (${USAGE_OPERATION_TYPES.agentModel},${USAGE_OPERATION_TYPES.unknown}) THEN ${USAGE_METADATA_SOURCES.recorded}
      WHEN runtime_evidence.operation IS NOT NULL AND runtime_evidence.operation NOT IN (${USAGE_OPERATION_TYPES.agentModel},${USAGE_OPERATION_TYPES.unknown}) THEN ${USAGE_METADATA_SOURCES.runtime}
      WHEN u."assessmentId" IS NOT NULL OR u."agentRole" IN ('rule-set-preparation','claim-author') THEN ${USAGE_METADATA_SOURCES.inferred}
      WHEN ${storedOperation} IS NOT NULL THEN ${USAGE_METADATA_SOURCES.recorded}
      WHEN runtime_evidence.operation IS NOT NULL THEN ${USAGE_METADATA_SOURCES.runtime}
      ELSE ${USAGE_METADATA_SOURCES.unknown} END`;
    const duration = Prisma.sql`coalesce(settlement."durationMs",u."durationMs",runtime_evidence.duration)`;
    const durationSource = Prisma.sql`CASE WHEN coalesce(settlement."durationMs",u."durationMs") IS NOT NULL THEN ${USAGE_METADATA_SOURCES.recorded} WHEN runtime_evidence.duration IS NOT NULL THEN ${USAGE_METADATA_SOURCES.runtime} ELSE ${USAGE_METADATA_SOURCES.unknown} END`;
    // Email is an additional bound predicate, never a replacement for authenticated owner scoping.
    if (f.userEmail)
      predicates.push(
        Prisma.sql`lower(person.email) = ${f.userEmail.toLowerCase()}`,
      );
    // Domain is an additional bound equality, so unrelated accounts and subdomains remain outside this report.
    if (f.userEmailDomain)
      predicates.push(
        Prisma.sql`split_part(lower(person.email), '@', 2) = ${f.userEmailDomain.toLowerCase()}`,
      );
    // Joined metadata uses the same predicates for totals and page IDs, avoiding filter/count drift.
    if (f.operationType)
      predicates.push(Prisma.sql`${operation} = ${f.operationType}`);
    if (f.minDurationMs !== undefined)
      predicates.push(Prisma.sql`${duration} >= ${f.minDurationMs}`);
    if (f.maxDurationMs !== undefined)
      predicates.push(Prisma.sql`${duration} <= ${f.maxDurationMs}`);
    const tokenMetrics = USAGE_TOKEN_FIELDS.map(
      (field) => Prisma.sql`${field}::text, jsonb_build_object(
      'known', coalesce(sum(${Prisma.raw(`u."${field}"`)}),0)::text,
      'unknownInvocations', count(*) FILTER (WHERE ${Prisma.raw(`u."${field}"`)} IS NULL))`,
    );
    // Aggregate in PostgreSQL: pagination never limits the overview, and rows are not loaded into API memory.
    // Names are a separate presentation field; email labels and owner-scoped filters remain unchanged.
    const aggregate = Prisma.sql`SELECT dimension, key,
      max(CASE WHEN dimension = ${USAGE_ANALYTICS_DIMENSIONS.USER} THEN nullif(trim(person."displayName"), '') END) AS "displayName",
      max(CASE WHEN dimension = ${USAGE_ANALYTICS_DIMENSIONS.USER} THEN coalesce(person.email, person."displayName") WHEN dimension = ${USAGE_ANALYTICS_DIMENSIONS.ASSESSMENT} THEN assessment.name END) AS label,
      jsonb_build_object(
      'inferredFeatureInvocations', count(*) FILTER (WHERE ${operationSource} = ${USAGE_METADATA_SOURCES.inferred}),
      'recoveredLatencyInvocations', count(*) FILTER (WHERE ${durationSource} = ${USAGE_METADATA_SOURCES.runtime}),
      'averageDurationMs', avg(${duration}),
      'p95DurationMs', percentile_cont(0.95) WITHIN GROUP (ORDER BY ${duration}),
      'debitedMicrocredits', coalesce(sum(settlement."debitedMicrocredits"),0)::text,
      'missingSettlementInvocations', count(*) FILTER (WHERE settlement.id IS NULL),
      'calls', count(*),
      'successfulResponses', count(*) FILTER (WHERE u."attemptStatus" = ${MODEL_ATTEMPT_STATUSES.COMPLETED}),
      'failedAttempts', count(*) FILTER (WHERE u."attemptStatus" = ${MODEL_ATTEMPT_STATUSES.FAILED}),
      'unresolvedAttempts', count(*) FILTER (WHERE u."attemptStatus" IS NULL OR u."attemptStatus" IN (${MODEL_ATTEMPT_STATUSES.STARTED}, ${MODEL_ATTEMPT_STATUSES.OUTCOME_UNKNOWN})),
      'usageUnknownInvocations', count(*) FILTER (WHERE u."totalTokens" IS NULL AND u."inputTokensIncludingCache" IS NULL AND u."inputTokens" IS NULL AND u."outputTokens" IS NULL),
      'unpricedInvocations', count(*) FILTER (WHERE u."referenceCostSnapshot" IS NULL OR u."referenceCostSnapshot"->>'status' = ${REFERENCE_COST_STATUSES.UNPRICED}),
      'incompleteCostInvocations', count(*) FILTER (WHERE coalesce(u."referenceCostSnapshot"->>'status','') != ${REFERENCE_COST_STATUSES.COMPLETE}),
      'tokens', jsonb_build_object(${Prisma.join(tokenMetrics)}),
      'costAttodollars', coalesce(sum((u."referenceCostSnapshot"->>'knownCostAttodollars')::numeric),0)::text
    ) AS summary FROM "ModelUsageReceipt" u
    LEFT JOIN "Assessment" assessment ON assessment.id = u."assessmentId"
    LEFT JOIN "User" person ON person.id = u."userId"
    LEFT JOIN "ModelUsageReceipt" settlement ON settlement."invocationId" = u."observedInvocationId"
      AND settlement."recordKind" = ${MODEL_USAGE_RECORD_KINDS.SETTLEMENT}::"ModelUsageRecordKind"
    ${runtimeJoin}
    CROSS JOIN LATERAL (VALUES
      ('SUMMARY', 'ALL'), (${USAGE_ANALYTICS_DIMENSIONS.PROVIDER}, u.provider),
      (${USAGE_ANALYTICS_DIMENSIONS.MODEL}, u.model),
      (${USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE}, u."agentRole"),
      (${USAGE_ANALYTICS_DIMENSIONS.ASSESSMENT}, coalesce(u."assessmentId",'UNKNOWN')),
      (${USAGE_ANALYTICS_DIMENSIONS.FEATURE}, ${operation}),
      (${USAGE_ANALYTICS_DIMENSIONS.MONTH}, to_char(u."occurredAt" AT TIME ZONE 'UTC','YYYY-MM')),
      (${USAGE_ANALYTICS_DIMENSIONS.WORKFLOW}, coalesce(u."assessmentId", u."runId", 'UNKNOWN')),
      (${USAGE_ANALYTICS_DIMENSIONS.USER}, coalesce(u."userId", 'PLATFORM')),
      (${USAGE_ANALYTICS_DIMENSIONS.HOUR}, to_char(u."occurredAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:00:00"Z"')),
      (${USAGE_ANALYTICS_DIMENSIONS.DAY}, to_char(u."occurredAt" AT TIME ZONE 'UTC','YYYY-MM-DD')),
      (${USAGE_ANALYTICS_DIMENSIONS.STATUS}, coalesce(u."attemptStatus"::text,'UNKNOWN'))
    ) AS dimensions(dimension,key) WHERE ${Prisma.join(predicates, " AND ")} GROUP BY dimension,key ORDER BY dimension,key`;
    const result = await this.prisma.$transaction(
      async (tx) => {
        const aggregates = await tx.$queryRaw<Aggregate[]>(aggregate);
        const items =
          f.userEmail ||
          f.userEmailDomain ||
          f.operationType ||
          f.minDurationMs !== undefined ||
          f.maxDurationMs !== undefined
            ? await tx.$queryRaw<
                ModelUsageReceipt[]
              >(Prisma.sql`SELECT u.* FROM "ModelUsageReceipt" u
            LEFT JOIN "User" person ON person.id = u."userId"
            LEFT JOIN "ModelUsageReceipt" settlement ON settlement."invocationId"=u."observedInvocationId"
              AND settlement."recordKind"=${MODEL_USAGE_RECORD_KINDS.SETTLEMENT}::"ModelUsageRecordKind"
            ${runtimeJoin}
            WHERE ${Prisma.join(predicates, " AND ")} ORDER BY u."occurredAt" DESC,u.id DESC
            LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`)
            : await tx.modelUsageReceipt.findMany({
                where,
                orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
                skip: (f.page - 1) * f.pageSize,
                take: f.pageSize,
              });
        // Admin reports need no user filter: bound settlement reads to selected invocation IDs.
        // Customer reports always retain their authenticated owner filter; missing settlement is never zero.
        const settlements = items.length
          ? await tx.modelUsageReceipt.findMany({
              where: {
                recordKind: MODEL_USAGE_RECORD_KINDS.SETTLEMENT,
                ...(f.userId ? { admission: { userId: f.userId } } : {}),
                invocationId: {
                  in: items.flatMap((item) =>
                    item.observedInvocationId
                      ? [item.observedInvocationId]
                      : [],
                  ),
                },
              },
              select: {
                invocationId: true,
                debitedMicrocredits: true,
                durationMs: true,
                operationType: true,
                calculatedMicrocredits: true,
                providerCompletionState: true,
                finishReason: true,
                outputTokens: true,
                admission: {
                  select: {
                    initialExposureMicrocredits: true,
                    appliedMaxOutputTokens: true,
                  },
                },
              },
            })
          : [];
        const users = items.length
          ? await tx.user.findMany({
              where: {
                id: {
                  in: [
                    ...new Set(
                      items.flatMap((item) =>
                        item.userId ? [item.userId] : [],
                      ),
                    ),
                  ],
                },
              },
              select: { id: true, displayName: true, email: true },
            })
          : [];
        // Enrich the selected page from the identical SQL expressions used by totals and filters.
        const evidence = items.length
          ? await tx.$queryRaw<
              {
                id: string;
                durationMs: number | null;
                operationType: string | null;
                durationSource: (typeof USAGE_METADATA_SOURCES)[keyof typeof USAGE_METADATA_SOURCES];
                operationTypeSource: (typeof USAGE_METADATA_SOURCES)[keyof typeof USAGE_METADATA_SOURCES];
              }[]
            >(Prisma.sql`SELECT u.id,${duration} AS "durationMs",${operation} AS "operationType",${durationSource} AS "durationSource",${operationSource} AS "operationTypeSource"
          FROM "ModelUsageReceipt" u LEFT JOIN "ModelUsageReceipt" settlement
          ON settlement."invocationId"=u."observedInvocationId" AND settlement."recordKind"=${MODEL_USAGE_RECORD_KINDS.SETTLEMENT}::"ModelUsageRecordKind"
          ${runtimeJoin} WHERE u.id IN (${Prisma.join(items.map((item) => item.id))})`)
          : [];
        return { aggregates, items, settlements, users, evidence };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        // Why: RepeatableRead analytics aggregates + pagination + enrichment run multiple round-trips
        // that exceed Prisma's default 5s interactive transaction timeout against remote PostgreSQL.
        timeout: 15_000,
      },
    );
    /**
     * Business purpose: Expose a known usage-cost subtotal without representing an incomplete
     *   estimate as the full cost.
     *
     * Business rules:
     * - Convert integer attodollars precisely; publish estimatedCostUsd only when
     *   incompleteCostInvocations is zero.
     *
     * Execution flow:
     * 1. Convert the stored known subtotal to USD and set the complete-estimate field to null
     *   when cost evidence is incomplete.
     *
     * Failure cases:
     * - Malformed attodollar input fails conversion; incomplete evidence retains its known
     *   subtotal and a null full estimate.
     *
     * Side effects:
     * - None: pure aggregate projection with no billing mutation.
     */
    const convert = (row: Aggregate) => {
      const { costAttodollars, ...summary } = row.summary;
      const knownEstimatedCostUsd = attodollarsToUsd(BigInt(costAttodollars));
      return {
        ...summary,
        knownEstimatedCostUsd,
        estimatedCostUsd: summary.incompleteCostInvocations
          ? null
          : knownEstimatedCostUsd,
      };
    };
    const overall = result.aggregates.find((x) => x.dimension === "SUMMARY");
    const summary: UsageAnalyticsSummary = overall
      ? convert(overall)
      : {
          debitedMicrocredits: "0",
          missingSettlementInvocations: 0,
          calls: 0,
          successfulResponses: 0,
          failedAttempts: 0,
          unresolvedAttempts: 0,
          usageUnknownInvocations: 0,
          unpricedInvocations: 0,
          incompleteCostInvocations: 0,
          knownEstimatedCostUsd: "0",
          estimatedCostUsd: "0",
          tokens: Object.fromEntries(
            USAGE_TOKEN_FIELDS.map((k) => [
              k,
              { known: "0", unknownInvocations: 0 },
            ]),
          ) as UsageAnalyticsSummary["tokens"],
        };
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      summary,
      breakdowns: result.aggregates
        .filter((x) => x.dimension !== "SUMMARY")
        .map((x) => ({
          dimension:
            x.dimension as (typeof USAGE_ANALYTICS_DIMENSIONS)[keyof typeof USAGE_ANALYTICS_DIMENSIONS],
          key: x.key,
          label: x.label ?? null,
          displayName: x.displayName ?? null,
          summary: convert(x),
        })),
      items: result.items.map((x) => {
        // Read warnings from the matching financial receipt and original admission, never estimated telemetry charges.
        const settlement = result.settlements.find(
          (receipt) => receipt.invocationId === x.observedInvocationId,
        );
        return {
          operationalWarnings: settlement
            ? modelUsageOperationalWarnings({
                ...settlement,
                initialExposureMicrocredits:
                  settlement.admission?.initialExposureMicrocredits,
                appliedMaxOutputTokens:
                  settlement.admission?.appliedMaxOutputTokens,
              })
            : [],
          expectedCostMicrocredits:
            settlement?.admission?.initialExposureMicrocredits?.toString() ??
            null,
          calculatedMicrocredits:
            settlement?.calculatedMicrocredits?.toString() ?? null,
          outputTokenLimit:
            settlement?.admission?.appliedMaxOutputTokens ?? null,
          userId: x.userId,
          userEmail:
            result.users.find((user) => user.id === x.userId)?.email ?? null,
          assessmentName:
            result.aggregates.find(
              (row) =>
                row.dimension === USAGE_ANALYTICS_DIMENSIONS.ASSESSMENT &&
                row.key === x.assessmentId,
            )?.label ?? null,
          userLabel:
            result.users.find((user) => user.id === x.userId)?.displayName ??
            result.users.find((user) => user.id === x.userId)?.email ??
            null,
          durationSource:
            result.evidence.find((row) => row.id === x.id)?.durationSource ??
            USAGE_METADATA_SOURCES.unknown,
          operationTypeSource:
            result.evidence.find((row) => row.id === x.id)
              ?.operationTypeSource ?? USAGE_METADATA_SOURCES.unknown,
          durationMs:
            result.evidence.find((row) => row.id === x.id)?.durationMs ??
            result.settlements.find(
              (receipt) => receipt.invocationId === x.observedInvocationId,
            )?.durationMs ??
            x.durationMs ??
            null,
          operationType:
            result.evidence.find((row) => row.id === x.id)?.operationType ??
            result.settlements.find(
              (receipt) => receipt.invocationId === x.observedInvocationId,
            )?.operationType ??
            x.operationType ??
            null,
          debitedMicrocredits:
            result.settlements
              .find(
                (settlement) =>
                  settlement.invocationId === x.observedInvocationId,
              )
              ?.debitedMicrocredits.toString() ?? null,
          id: x.telemetryEventId!,
          invocationId: x.observedInvocationId!,
          runId: x.runId,
          assessmentId: x.assessmentId,
          agentRole: x.agentRole,
          provider: x.provider!,
          model: x.model!,
          attemptStatus: x.attemptStatus,
          failureClass: x.failureClass,
          occurredAt: x.occurredAt.toISOString(),
          referenceCost: x.referenceCostSnapshot
            ? referenceCostSnapshotSchema.parse(x.referenceCostSnapshot)
            : null,
          tokens: Object.fromEntries(
            USAGE_TOKEN_FIELDS.map((k) => [k, x[k]?.toString() ?? null]),
          ) as AdminUsageAnalytics["items"][number]["tokens"],
        };
      }),
      page: f.page,
      pageSize: f.pageSize,
      totalCount: summary.calls,
    };
  }
}
