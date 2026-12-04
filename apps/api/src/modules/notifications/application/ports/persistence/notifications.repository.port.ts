import type {
  NotificationListQuery,
  NotificationListResponse,
  NotificationMarkAllReadResponse,
  NotificationMarkReadResponse,
  NotificationPreferences,
  NotificationResolutionState,
  NotificationUnreadCount,
  UpdateNotificationPreferencesInput,
} from "@lcsp/contracts/notifications";
import type { Prisma } from "@prisma/client";

/**
 * Why: Isolate notification application services and CQRS handlers from Prisma schema details.
 * How: Define an owner-scoped repository port with explicit transaction-bound lifecycle methods.
 * Invariant: Every customer read and write method strictly enforces `ownerId` scoping.
 */
export const NOTIFICATIONS_REPOSITORY = Symbol("NOTIFICATIONS_REPOSITORY");

export type RecordHumanRequestBatchInput = {
  assessmentId: string;
  batchKey: string;
  humanRequestIds: readonly string[];
  correlationId: string;
  actorId: string;
};

export type ResolveHumanRequestNotificationsInput = {
  assessmentId: string;
  humanRequestIds: readonly string[];
  toResolutionState: Exclude<NotificationResolutionState, "OPEN">;
  resolvedAt: Date;
};

export interface NotificationsRepository {
  recordHumanRequestBatchInTx(
    tx: Prisma.TransactionClient,
    input: RecordHumanRequestBatchInput,
  ): Promise<{ createdCount: number; emailQueued: boolean }>;

  resolveByHumanRequestIdsInTx(
    tx: Prisma.TransactionClient,
    input: ResolveHumanRequestNotificationsInput,
  ): Promise<number>;

  listForOwner(
    ownerId: string,
    query: NotificationListQuery,
  ): Promise<NotificationListResponse>;

  getUnreadCountForOwner(ownerId: string): Promise<NotificationUnreadCount>;

  markReadForOwner(input: {
    id: string;
    ownerId: string;
    readAt: Date;
  }): Promise<NotificationMarkReadResponse | null>;

  markAllReadForOwner(input: {
    ownerId: string;
    readAt: Date;
  }): Promise<NotificationMarkAllReadResponse>;

  getPreferencesForOwner(ownerId: string): Promise<NotificationPreferences>;

  upsertPreferencesForOwner(
    ownerId: string,
    updates: UpdateNotificationPreferencesInput,
  ): Promise<NotificationPreferences>;
}
