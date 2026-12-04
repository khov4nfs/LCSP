import { z } from "zod";
import { LOCALES } from "../shared/locale.ts";
import {
  NOTIFICATION_LIST_LIMITS,
  NOTIFICATION_RESOLUTION_STATES,
  NOTIFICATION_TYPES,
} from "./constants.ts";

/**
 * Why: Enforce strict schema validation across backend HTTP responses, BFF routes, and frontend queries.
 * How: Define Zod strictObject schemas with canonical `as const` value-set enums and safe customer metadata only.
 * Invariant: Notification payloads never expose raw HumanRequest answers, repository paths, credentials, or internal reasoning.
 */

export const notificationTypeSchema = z.enum([
  NOTIFICATION_TYPES.humanInputRequired,
]);

export const notificationResolutionStateSchema = z.enum([
  NOTIFICATION_RESOLUTION_STATES.open,
  NOTIFICATION_RESOLUTION_STATES.resolved,
  NOTIFICATION_RESOLUTION_STATES.superseded,
  NOTIFICATION_RESOLUTION_STATES.cancelled,
]);

export const notificationMetadataSchema = z.strictObject({
  assessmentName: z.string().min(1).max(300),
  requestCountInBatch: z.number().int().min(1).max(1000),
});

export type NotificationMetadata = z.infer<typeof notificationMetadataSchema>;

export const notificationSummarySchema = z.strictObject({
  id: z.uuid(),
  recipientUserId: z.string().min(1),
  type: notificationTypeSchema,
  assessmentId: z.string().min(1),
  assessmentName: z.string().min(1).max(300),
  humanRequestId: z.uuid(),
  batchKey: z.string().min(1),
  resolutionState: notificationResolutionStateSchema,
  questionCountInBatch: z.number().int().min(1).max(1000),
  deepLinkPath: z.string().min(1),
  createdAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
  resolvedAt: z.iso.datetime().nullable(),
});

export type NotificationSummary = z.infer<typeof notificationSummarySchema>;

export const notificationListQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(NOTIFICATION_LIST_LIMITS.maxLimit)
    .default(NOTIFICATION_LIST_LIMITS.defaultLimit),
  offset: z.coerce.number().int().min(0).default(0),
  unreadOnly: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  resolutionState: notificationResolutionStateSchema.optional(),
});

export type NotificationListQuery = z.infer<
  typeof notificationListQuerySchema
>;

export const notificationListResponseSchema = z.strictObject({
  items: z.array(notificationSummarySchema),
  total: z.number().int().min(0),
  unreadCount: z.number().int().min(0),
  openCount: z.number().int().min(0),
  hasMore: z.boolean(),
});

export type NotificationListResponse = z.infer<
  typeof notificationListResponseSchema
>;

export const notificationUnreadCountSchema = z.strictObject({
  unreadCount: z.number().int().min(0),
  openCount: z.number().int().min(0),
});

export type NotificationUnreadCount = z.infer<
  typeof notificationUnreadCountSchema
>;

export const notificationMarkReadResponseSchema = z.strictObject({
  notification: notificationSummarySchema,
  unreadCount: z.number().int().min(0),
  openCount: z.number().int().min(0),
});

export type NotificationMarkReadResponse = z.infer<
  typeof notificationMarkReadResponseSchema
>;

export const notificationMarkAllReadResponseSchema = z.strictObject({
  updatedCount: z.number().int().min(0),
  unreadCount: z.number().int().min(0),
  openCount: z.number().int().min(0),
});

export type NotificationMarkAllReadResponse = z.infer<
  typeof notificationMarkAllReadResponseSchema
>;

export const notificationLocaleSchema = z.enum(LOCALES);

export const notificationPreferencesSchema = z.strictObject({
  inAppEnabled: z.boolean(),
  emailEnabled: z.boolean(),
  desktopEnabled: z.boolean(),
  locale: notificationLocaleSchema,
});

export type NotificationPreferences = z.infer<
  typeof notificationPreferencesSchema
>;

export const updateNotificationPreferencesSchema = z
  .strictObject({
    inAppEnabled: z.boolean().optional(),
    emailEnabled: z.boolean().optional(),
    desktopEnabled: z.boolean().optional(),
    locale: notificationLocaleSchema.optional(),
  })
  .refine(
    (value) =>
      value.inAppEnabled !== undefined ||
      value.emailEnabled !== undefined ||
      value.desktopEnabled !== undefined ||
      value.locale !== undefined,
    { message: "At least one notification preference field must be provided" },
  );

export type UpdateNotificationPreferencesInput = z.infer<
  typeof updateNotificationPreferencesSchema
>;

/**
 * Canonical outbox payload persisted inside the originating HumanRequest transaction
 * for asynchronous, retryable HITL email delivery. Contains only opaque IDs and safe counts.
 */
export const humanInputEmailOutboxPayloadSchema = z.object({
  assessmentId: z.string().min(1),
  recipientUserId: z.string().min(1),
  batchKey: z.string().min(1),
  humanRequestIds: z.array(z.uuid()).min(1),
  primaryHumanRequestId: z.uuid(),
  questionCount: z.number().int().min(1),
  correlationId: z.string().min(1),
});

export type HumanInputEmailOutboxPayload = z.infer<
  typeof humanInputEmailOutboxPayloadSchema
>;
