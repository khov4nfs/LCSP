import { z } from "zod";
import {
  AI_PROVIDER_MONITORING_DEFAULTS,
  aiProviderMonitoringViewSchema,
} from "@lcsp/contracts/shared";
// Internal lease/generation values never cross the browser boundary; the public version tracks Admin settings only.
export const providerMonitoringStoredSchema =
  aiProviderMonitoringViewSchema.extend({
    generation: z.string().nullable(),
    lease: z.string().nullable(),
    leaseUntil: z.iso.datetime().nullable(),
    alerted: z.boolean(),
    alertId: z.string().nullable(),
  });
export type ProviderMonitoringStored = z.infer<
  typeof providerMonitoringStoredSchema
>;
export const newProviderMonitoring = (): ProviderMonitoringStored => ({
  version: 0,
  settings: { ...AI_PROVIDER_MONITORING_DEFAULTS },
  lastCheckedAt: null,
  lastSuccessfulAt: null,
  lastError: null,
  account: null,
  nextCheckAt: null,
  alertQueuedAt: null,
  generation: null,
  lease: null,
  leaseUntil: null,
  alerted: false,
  alertId: null,
});

/**
 * Business purpose: Apply the approved defaults to untouched monitoring rows created by the previous release.
 * Business rules:
 * - Only version-zero rows with the old empty-recipient disabled defaults are upgraded; explicit Admin policies remain unchanged.
 * Execution flow:
 * 1. Recognize an untouched legacy policy. 2. Replace only its settings with the approved defaults.
 * Failure cases:
 * - Any explicit saved policy or nondefault value is preserved without guessing Admin intent.
 * Side effects:
 * - Pure metadata projection; persistence remains owned by the repository transaction.
 */
export function applyProviderMonitoringDefaults(
  state: ProviderMonitoringStored,
): ProviderMonitoringStored {
  return state.version === 0 &&
    !state.settings.enabled &&
    !state.settings.emailEnabled &&
    state.settings.recipient === "" &&
    state.settings.thresholdPercent === 80
    ? { ...state, settings: { ...AI_PROVIDER_MONITORING_DEFAULTS } }
    : state;
}
