import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";

/**
 * Business purpose: Present a safe observed workflow code in the Admin's language.
 * Business rules:
 * - Use the shared workflow namespace across graph, activity and logs.
 * Execution flow:
 * 1. Qualify the validated code and resolve the localized message.
 * Failure cases:
 * - Missing catalog entries fall back through the common message resolver.
 * Side effects:
 * - Pure display lookup.
 */
export const workflowLabel = (key: string) =>
  resolveAppMessage(`pages.admin.workflowMonitoring.${key}` as MessageKey);
