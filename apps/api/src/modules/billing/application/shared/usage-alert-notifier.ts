import type { UsageAlertSettings } from "@lcsp/contracts/billing";

export const USAGE_ALERT_STEP_PERCENT = 5;

export const USAGE_ALERT_KINDS = {
  token: "token",
  cost: "cost",
  errorRate: "errorRate",
} as const;

export type UsageAlertKind =
  (typeof USAGE_ALERT_KINDS)[keyof typeof USAGE_ALERT_KINDS];

export interface UsageAlertDaySnapshot {
  calls: number;
  failedAttempts: number;
  tokens: { totalTokens: { known: string; unknownInvocations: number } };
  debitedMicrocredits?: string;
}

export type UsageAlertNotifiedSteps = Partial<Record<UsageAlertKind, number>>;

export interface PendingUsageAlertNotification {
  kind: UsageAlertKind;
  step: number;
  currentPercent: number;
  thresholdPercent: number;
}

/**
 * Business purpose: Compute the discrete notification step for a usage metric against its alert threshold.
 * Business rules:
 * - Returns null when thresholdPercent <= 0 or currentPercent < thresholdPercent (below alert level).
 * - Step 0 fires at the initial threshold; subsequent steps fire every +5% above the threshold.
 * Execution flow: 1. Validate threshold and current percentage. 2. Floor the excess divided by stepPercent.
 * Failure cases:
 * - Non-positive thresholds or sub-threshold values return null without triggering notifications.
 * Side effects:
 * - Pure calculation; no database, network or email side effects.
 */
export function computeAlertNotificationStep(
  currentPercent: number,
  thresholdPercent: number,
  stepPercent: number = USAGE_ALERT_STEP_PERCENT,
): number | null {
  if (
    !Number.isFinite(currentPercent) ||
    !Number.isFinite(thresholdPercent) ||
    !Number.isFinite(stepPercent) ||
    stepPercent <= 0 ||
    thresholdPercent <= 0 ||
    currentPercent < thresholdPercent
  ) {
    return null;
  }
  // Why: Floor division ensures each +5% band (100-104.9%, 105-109.9%, ...) maps to one deterministic step.
  return Math.floor((currentPercent - thresholdPercent) / stepPercent);
}

/**
 * Business purpose: Determine which Admin usage alert thresholds have crossed a new +5% notification band today.
 * Business rules:
 * - Evaluates dailyTokenLimit, dailyCostLimit (against 100% of limit) and errorRateLimit (against percentage points).
 * - Only emits an alert when alerts.enabled is true and the computed step exceeds the last notified step for today.
 * Execution flow: 1. Guard enabled flag. 2. Compute current percentage and step per metric. 3. Filter unnotified steps.
 * Failure cases:
 * - Disabled alerts, zero limits, or zero calls for error rate produce no notifications.
 * Side effects:
 * - Pure evaluation; callers persist updated steps and dispatch emails separately.
 */
export function evaluateUsageAlertNotifications(
  settings: UsageAlertSettings,
  today: UsageAlertDaySnapshot,
  lastNotifiedSteps: UsageAlertNotifiedSteps,
  stepPercent: number = USAGE_ALERT_STEP_PERCENT,
): PendingUsageAlertNotification[] {
  if (!settings.enabled) return [];

  const dailyTokenLimit = Number(settings.dailyTokenLimit);
  const dailyCreditLimit = Number(settings.dailyCreditLimit);
  const todayTokens = Number(today.tokens.totalTokens.known);

  const candidates: Array<{
    kind: UsageAlertKind;
    currentPercent: number | null;
    thresholdPercent: number;
  }> = [
    {
      kind: "token",
      currentPercent:
        Number.isFinite(dailyTokenLimit) &&
        dailyTokenLimit > 0 &&
        Number.isFinite(todayTokens)
          ? (todayTokens * 100) / dailyTokenLimit
          : null,
      thresholdPercent: 100,
    },
    {
      kind: "cost",
      currentPercent:
        Number.isFinite(dailyCreditLimit) &&
        dailyCreditLimit > 0 &&
        /^-?\d+$/.test(today.debitedMicrocredits ?? "")
          ? (Number(BigInt(today.debitedMicrocredits ?? "0")) / 1_000_000) *
            (100 / dailyCreditLimit)
          : null,
      thresholdPercent: 100,
    },
    {
      kind: "errorRate",
      currentPercent:
        settings.errorRateLimit > 0 && today.calls > 0
          ? (today.failedAttempts * 100) / today.calls
          : null,
      thresholdPercent: settings.errorRateLimit,
    },
  ];

  const pending: PendingUsageAlertNotification[] = [];
  for (const item of candidates) {
    if (item.currentPercent === null) continue;
    const step = computeAlertNotificationStep(
      item.currentPercent,
      item.thresholdPercent,
      stepPercent,
    );
    if (step === null) continue;
    const prev = lastNotifiedSteps[item.kind];
    if (prev !== undefined && step <= prev) continue;
    pending.push({
      kind: item.kind,
      step,
      currentPercent: item.currentPercent,
      thresholdPercent: item.thresholdPercent,
    });
  }
  return pending;
}
