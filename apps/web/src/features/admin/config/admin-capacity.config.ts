import type { MessageKey } from "@lcsp/i18n";

/** Local UI steps of the capacity change flow (Figma: configuration, confirmation, changed state). */
export const CAPACITY_FLOW_STEPS = {
  edit: "EDIT",
  confirm: "CONFIRM",
  recorded: "RECORDED",
} as const;

/** Local UI outcome of a rejected capacity change, mapped from the API problem code. */
export const CAPACITY_CHANGE_OUTCOMES = {
  conflict: "conflict",
  unauthorized: "unauthorized",
  invalid: "invalid",
  failed: "failed",
} as const;

/** Local display status of an open reservation, derived from whether its execution has started. */
export const RESERVATION_DISPLAY_STATUSES = {
  reserved: "reserved",
  running: "running",
} as const;

export const RESERVATION_STATUS_MESSAGE_KEYS = {
  [RESERVATION_DISPLAY_STATUSES.reserved]:
    "pages.admin.capacity.reservations.status.reserved",
  [RESERVATION_DISPLAY_STATUSES.running]:
    "pages.admin.capacity.reservations.status.running",
} as const satisfies Record<string, MessageKey>;

export const CAPACITY_REASON_LIMITS = { min: 8, max: 500 } as const;

export const CAPACITY_PAGE_TITLE_KEYS = {
  [CAPACITY_FLOW_STEPS.edit]: "pages.admin.capacity.title",
  [CAPACITY_FLOW_STEPS.confirm]: "pages.admin.capacity.titleConfirm",
  [CAPACITY_FLOW_STEPS.recorded]: "pages.admin.capacity.titleRecorded",
} as const satisfies Record<string, MessageKey>;

export const CAPACITY_ERROR_MESSAGE_KEYS = {
  [CAPACITY_CHANGE_OUTCOMES.unauthorized]: "pages.admin.capacity.errors.unauthorized",
  [CAPACITY_CHANGE_OUTCOMES.invalid]: "pages.admin.capacity.errors.invalid",
  [CAPACITY_CHANGE_OUTCOMES.failed]: "pages.admin.capacity.errors.generic",
} as const satisfies Record<string, MessageKey>;

export const CAPACITY_ROUTES = {
  capacity: "/admin/tracking/capacity",
  operations: "/admin/tracking",
} as const;
