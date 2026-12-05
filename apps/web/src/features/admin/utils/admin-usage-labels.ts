import { USAGE_ANALYTICS_DIMENSIONS, USAGE_OPERATION_TYPES } from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { AI_ROLE_LABEL_KEYS } from "../config/admin-ai-configuration.config";
import { USAGE_FEATURE_LABEL_KEYS } from "../config/admin-usage.config";
import type { UsageChartRow } from "../types/admin-usage.types";

/**
 * Business purpose: Name the recorded execution agent consistently with Admin model assignments.
 * Business rules:
 * - Translate known role identities without guessing a role for historical calls.
 * Execution flow: 1. Resolve a configured role label. 2. Show unknown explicitly. 3. Preserve other recorded role names.
 * Failure cases:
 * - Missing roles remain unknown and never inherit the current default model role.
 * Side effects:
 * - Read-only display formatting; persisted usage and charges are unchanged.
 */
export function usageAgentLabel(role: string) {
  const label = (AI_ROLE_LABEL_KEYS as Readonly<Record<string, MessageKey>>)[role];
  return typeof label === "string" ? resolveAppMessage(label) : !role || role === USAGE_OPERATION_TYPES.unknown
    ? resolveAppMessage("pages.admin.usage.UNKNOWN") : role;
}

/**
 * Business purpose: Keep ranking tables and chart labels aligned across agent and feature dimensions.
 * Business rules:
 * - Agent labels come from recorded agentRole, feature labels from operationType; these axes never substitute for each other.
 * Execution flow: 1. Select dimension-specific labels. 2. Preserve server-provided account/model names. 3. Show unavailable accounts explicitly.
 * Failure cases:
 * - Unrecognized feature identities keep the recorded value; absent account labels show the localized unavailable state.
 * Side effects:
 * - Pure display projection; aggregate keys remain intact for scoped drilldown.
 */
export function usageGroupLabel(row: Pick<UsageChartRow, "dimension" | "key" | "label">) {
  if (row.dimension === USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE) return usageAgentLabel(row.key);
  if (row.dimension === USAGE_ANALYTICS_DIMENSIONS.FEATURE && typeof USAGE_FEATURE_LABEL_KEYS[row.key] === "string") {
    return resolveAppMessage(`pages.admin.usage.${USAGE_FEATURE_LABEL_KEYS[row.key]}` as MessageKey);
  }
  return row.label ?? (row.key === "PLATFORM" ? resolveAppMessage("pages.admin.usage.platform")
    : row.dimension === USAGE_ANALYTICS_DIMENSIONS.USER ? resolveAppMessage("pages.admin.usage.userUnavailable") : row.key);
}

/**
 * Business purpose: Name the recorded operation consistently in History and invocation inspection.
 * Business rules:
 * - Missing operations remain unknown and custom recorded values are retained.
 * Execution flow: 1. Select the recorded operation or unknown sentinel. 2. Resolve its feature label.
 * Failure cases:
 * - Missing metadata never inherits a current agent/model assignment.
 * Side effects:
 * - Pure display mapping; does not alter telemetry.
 */
export function usageFeatureLabel(operation: string | null | undefined) {
  return usageGroupLabel({ dimension: USAGE_ANALYTICS_DIMENSIONS.FEATURE, key: operation ?? USAGE_OPERATION_TYPES.unknown });
}
