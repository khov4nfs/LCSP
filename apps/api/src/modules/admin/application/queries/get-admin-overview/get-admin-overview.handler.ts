import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import { AssessmentLifecycleState } from "@prisma/client";
import {
  ADMIN_OVERVIEW_ACTION_KEYS,
  ADMIN_OVERVIEW_PERIODS,
  AUTH_AUDIT_EVENT_TYPES,
  USER_ACCESS_STATUSES,
  type AdminLegalSourceStatusSummary,
  type AdminOverviewAccountDistribution,
  type AdminOverviewActionKey,
  type AdminOverviewPeriod,
  type AdminOverviewStats,
  type AdminRecentActivityItem,
} from "@lcsp/contracts/auth";
import {
  LEGAL_SOURCE_EVENT_TYPES,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
} from "@lcsp/contracts/legal-source";

import { isRecord } from "@lcsp/contracts/shared";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { toPrismaLegalSourceLifecycleStatus } from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { readAdminOverviewActivity } from "../../../infrastructure/persistence/admin-overview-activity.read-model.js";
import { GetAdminOverviewQuery } from "./get-admin-overview.query.js";

/**
 * Audit event types that are relevant for the administrative overview recent activity feed.
 */
const ADMIN_AUDIT_EVENT_TYPES_LIST = [
  AUTH_AUDIT_EVENT_TYPES.authAdminUserSuspended,
  AUTH_AUDIT_EVENT_TYPES.authAdminUserRestored,
  AUTH_AUDIT_EVENT_TYPES.authAdminInvitationCreated,
  LEGAL_SOURCE_EVENT_TYPES.legalSourceVersionActivated,
];

/**
 * Handles administrative query to aggregate system-wide overview statistics:
 * - User population and growth within selected period (7d, 30d, 90d).
 * - Assessment volumes and completion metrics.
 * - Legal legalSource versioning lifecycle status.
 * - Assessment activity timeline distribution.
 * - Recent administrative actions and audit history.
 */
@QueryHandler(GetAdminOverviewQuery)
export class GetAdminOverviewHandler implements IQueryHandler<GetAdminOverviewQuery> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Show Admin account, assessment and legal-source totals for a selected period.
   * Business rules:
   * - Completion counts follow durable COMPLETE transitions; activity projection remains bounded to fourteen buckets.
   * Execution flow:
   * 1. Normalize the period.
   * 2. Read summary counters and activity aggregates.
   * 3. Sanitize audit activity and return the dashboard projection.
   * Failure cases:
   * - A failed database read fails the whole request through the global problem filter.
   * Side effects:
   * - Read-only database access.
   */
  async execute(
    query: GetAdminOverviewQuery,
    currentTime: Date = new Date(),
  ): Promise<AdminOverviewStats> {
    const period = this.normalizePeriod(query.period);
    const periodDays =
      period === ADMIN_OVERVIEW_PERIODS.p7d
        ? 7
        : period === ADMIN_OVERVIEW_PERIODS.p90d
          ? 90
          : 30;

    const windowStart = new Date(
      currentTime.getTime() - periodDays * 24 * 60 * 60 * 1000,
    );

    // Fetch all summary counters and records in parallel
    const [
      activeUsersCount,
      suspendedUsersCount,
      periodNewUsersCount,
      totalAssessmentsCount,
      awaitingInputCount,
      failedAssessmentsCount,
      pendingLegalReviewsCount,
      activityData,
      activatedLegalSource,
      draftLegalSource,
      recentAuditEvents,
    ] = await Promise.all([
      this.prisma.user.count({
        where: { accessStatus: USER_ACCESS_STATUSES.active },
      }),
      this.prisma.user.count({
        where: { accessStatus: USER_ACCESS_STATUSES.suspended },
      }),
      this.prisma.user.count({
        where: { createdAt: { gte: windowStart, lte: currentTime } },
      }),
      this.prisma.assessment.count(),
      // Why: Operational priorities require real database counts instead of hardcoded UI numbers.
      // How: Count assessments waiting on customer/human input and failed assessments directly in PostgreSQL.
      // Invariant: Zero-count states return 0 without synthesizing fallback numbers.
      this.prisma.assessment.count({
        where: {
          lifecycleState: {
            in: [
              AssessmentLifecycleState.WAITING_FOR_HUMAN,
              AssessmentLifecycleState.WAITING_FOR_REQUIRED_INPUT,
            ],
          },
        },
      }),
      this.prisma.assessment.count({
        where: { lifecycleState: AssessmentLifecycleState.FAILED },
      }),
      this.prisma.legalSourceVersion.count({
        where: {
          status: toPrismaLegalSourceLifecycleStatus(
            LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
          ),
        },
      }),
      // Why: Updated Assessment rows are not evidence of a completion transition.
      // How: Read bounded PostgreSQL aggregates from lifecycle events instead.
      // Invariant: The same event-derived total feeds both summary and chart.
      readAdminOverviewActivity(
        this.prisma,
        windowStart,
        currentTime,
        periodDays,
      ),
      this.prisma.legalSourceVersion.findFirst({
        where: {
          status: toPrismaLegalSourceLifecycleStatus(
            LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
          ),
        },
        include: { _count: { select: { documents: true } } },
        orderBy: { activatedAt: "desc" },
      }),
      this.prisma.legalSourceVersion.findFirst({
        where: {
          status: toPrismaLegalSourceLifecycleStatus(
            LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
          ),
        },
        include: { _count: { select: { documents: true } } },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.auditEvent.findMany({
        where: {
          eventType: { in: ADMIN_AUDIT_EVENT_TYPES_LIST },
        },
        orderBy: { createdAt: "desc" },
        take: 10,
      }),
    ]);

    // Total users = active + suspended
    const totalUsersCount = activeUsersCount + suspendedUsersCount;
    const activePercentage =
      totalUsersCount > 0
        ? Math.round((activeUsersCount / totalUsersCount) * 1000) / 10
        : 0;

    // Sanitize recent audit events with admin actor metadata
    const recentActivity = await this.sanitizeRecentActivity(recentAuditEvents);

    // Build legal legalSource summary
    const legalSourceStatus: AdminLegalSourceStatusSummary = {
      current: activatedLegalSource
        ? {
            version: activatedLegalSource.version,
            sourceCount: activatedLegalSource._count.documents,
            ruleCount: null,
            activatedAt:
              activatedLegalSource.activatedAt?.toISOString() ?? null,
          }
        : null,
      draft: draftLegalSource
        ? {
            version: draftLegalSource.version,
            sourceCount: draftLegalSource._count.documents,
            ruleCount: null,
            createdAt: draftLegalSource.createdAt.toISOString(),
          }
        : null,
    };

    const accountDistribution: AdminOverviewAccountDistribution = {
      activeCount: activeUsersCount,
      invitedCount: 0,
      suspendedCount: suspendedUsersCount,
      deactivatedCount: 0,
      totalCount: totalUsersCount,
    };

    const totalExceptionsCount = awaitingInputCount + failedAssessmentsCount;
    const totalOutstandingCount = totalExceptionsCount + pendingLegalReviewsCount;
    const totalLegalSourcesCount =
      (activatedLegalSource?._count.documents ?? 0) +
      (draftLegalSource?._count.documents ?? 0);

    return {
      period,
      periodDays,
      summary: {
        totalUsers: {
          count: totalUsersCount,
          periodChange: periodNewUsersCount,
        },
        activeUsers: {
          count: activeUsersCount,
          percentageOfTotal: activePercentage,
        },
        assessments: {
          totalCount: totalAssessmentsCount,
          periodCompletedCount: activityData.totalCompleted,
        },
        currentLegalSource: {
          version: activatedLegalSource?.version ?? null,
          sourceCount: activatedLegalSource?._count.documents ?? 0,
          ruleCount: null,
        },
      },
      assessmentActivity: activityData,
      accountDistribution,
      recentActivity,
      legalSourceStatus,
      operationalPriorities: {
        awaitingInputCount,
        failedAssessmentsCount,
        pendingLegalReviewsCount,
        totalExceptionsCount,
        totalOutstandingCount,
        totalLegalSourcesCount,
      },
    };
  }

  private normalizePeriod(rawPeriod?: string): AdminOverviewPeriod {
    if (rawPeriod === ADMIN_OVERVIEW_PERIODS.p7d)
      return ADMIN_OVERVIEW_PERIODS.p7d;
    if (rawPeriod === ADMIN_OVERVIEW_PERIODS.p90d)
      return ADMIN_OVERVIEW_PERIODS.p90d;
    return ADMIN_OVERVIEW_PERIODS.p30d;
  }

  /**
   * Business purpose: Enrich raw audit events with admin actor metadata and human-readable target labels.
   * Business rules:
   * - Resolve actor IDs and `legal-source-version:<uuid>` targets into display labels without exposing raw UUID prefixes.
   * - Never throw when an actor or legal source version record is missing.
   * Execution flow:
   * 1. Collect distinct actor IDs and batch-load admin email and display names.
   * 2. Map each audit event to its actionKey and raw target from the event payload.
   * 3. Batch-resolve any `legal-source-version:<uuid>` targets to their `LegalSourceVersion.version` label.
   * Failure cases:
   * - Unmatched actor IDs or legal source version IDs resolve to `null` instead of failing the overview query.
   * Side effects:
   * - Read-only database lookups on `user` and `legalSourceVersion`.
   */
  private async sanitizeRecentActivity(
    events: Array<{
      id: string;
      eventType: string;
      actorId: string | null;
      createdAt: Date;
      payload: unknown;
    }>,
  ): Promise<AdminRecentActivityItem[]> {
    if (events.length === 0) return [];

    const actorIds = [
      ...new Set(
        events
          .map((event) => event.actorId)
          .filter((actorId): actorId is string => Boolean(actorId)),
      ),
    ];

    const users: Array<{
      id: string;
      email: string;
      displayName: string | null;
    }> = actorIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: actorIds } },
          select: { id: true, email: true, displayName: true },
        })
      : [];

    const userMap = new Map(users.map((user) => [user.id, user]));

    const resolvedItems = events.map((event) => {
      const user = event.actorId ? userMap.get(event.actorId) : undefined;
      const adminEmail = user?.email ?? null;
      const adminName = user?.displayName ?? null;
      const payload = isRecord(event.payload) ? event.payload : {};

      const { actionKey, target } = this.resolveActionAndTarget(
        event.eventType,
        payload,
      );

      return {
        id: event.id,
        eventType: event.eventType,
        actionKey,
        occurredAt: event.createdAt.toISOString(),
        adminEmail,
        adminName,
        target,
      };
    });

    // Why: Audit payloads store legalSourceVersionRef as "legal-source-version:<uuid>", which is opaque to admins.
    // How: Batch-resolve referenced LegalSourceVersion IDs into their human-readable version labels.
    // Invariant: Unresolvable or non-matching references never fall back to throwing; missing records stay null/unchanged.
    const legalSourceVersionIds = [
      ...new Set(
        resolvedItems
          .map((item) => {
            if (!item.target) return null;
            const match = /^legal-source-version:([0-9a-f-]+)$/i.exec(
              item.target,
            );
            return match ? match[1] : null;
          })
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    const legalSourceVersions =
      legalSourceVersionIds.length > 0 &&
      typeof this.prisma.legalSourceVersion?.findMany === "function"
        ? await this.prisma.legalSourceVersion.findMany({
            where: { id: { in: legalSourceVersionIds } },
            select: { id: true, version: true },
          })
        : [];
    const versionLabelById = new Map(
      legalSourceVersions.map((item) => [item.id, item.version]),
    );

    return resolvedItems.map((item) => {
      if (!item.target) return item;
      const match = /^legal-source-version:([0-9a-f-]+)$/i.exec(item.target);
      if (!match) return item;
      const resolvedVersion = versionLabelById.get(match[1]);
      return {
        ...item,
        target: resolvedVersion ?? null,
      };
    });
  }

  /**
   * Resolves display action key and target descriptor from audit event type and payload.
   */
  private resolveActionAndTarget(
    eventType: string,
    payload: Record<string, unknown>,
  ): { actionKey: AdminOverviewActionKey; target: string | null } {
    const targetUserId =
      typeof payload.targetUserId === "string" && payload.targetUserId.trim()
        ? payload.targetUserId.trim()
        : null;
    const email =
      typeof payload.email === "string" && payload.email.trim()
        ? payload.email.trim()
        : null;
    const legalSourceVersionRef =
      typeof payload.legalSourceVersionRef === "string" &&
      payload.legalSourceVersionRef.trim()
        ? payload.legalSourceVersionRef.trim()
        : null;

    const actualTarget = email || legalSourceVersionRef || targetUserId;

    if (eventType === AUTH_AUDIT_EVENT_TYPES.authAdminUserSuspended) {
      return {
        actionKey: ADMIN_OVERVIEW_ACTION_KEYS.suspendedAccount,
        target: actualTarget,
      };
    }
    if (eventType === AUTH_AUDIT_EVENT_TYPES.authAdminUserRestored) {
      return {
        actionKey: ADMIN_OVERVIEW_ACTION_KEYS.restoredAccount,
        target: actualTarget,
      };
    }
    if (eventType === AUTH_AUDIT_EVENT_TYPES.authAdminInvitationCreated) {
      return {
        actionKey: ADMIN_OVERVIEW_ACTION_KEYS.invitedUser,
        target: actualTarget,
      };
    }
    if (eventType === LEGAL_SOURCE_EVENT_TYPES.legalSourceVersionActivated) {
      return {
        actionKey: ADMIN_OVERVIEW_ACTION_KEYS.activatedLegalSource,
        target: actualTarget,
      };
    }

    return {
      actionKey: ADMIN_OVERVIEW_ACTION_KEYS.generalAction,
      target: actualTarget,
    };
  }
}
