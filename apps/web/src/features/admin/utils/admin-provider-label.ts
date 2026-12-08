import { AI_PROTOCOLS, AI_RUNTIME_PROVIDER } from "@lcsp/contracts/shared";
import type { MessageKey } from "@lcsp/i18n";

import { resolveAppMessage } from "@/lib/i18n";
import { AI_ROLE_LABEL_KEYS } from "../config/admin-ai-configuration.config";

const PROVIDER_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  [AI_PROTOCOLS.anthropic]: "pages.admin.providers.ANTHROPIC",
  [AI_RUNTIME_PROVIDER.ANTHROPIC]: "pages.admin.providers.ANTHROPIC",
  [AI_PROTOCOLS.openai]: "pages.admin.providers.OPENAI",
  [AI_RUNTIME_PROVIDER.OPENAI]: "pages.admin.providers.OPENAI",
  [AI_PROTOCOLS.google]: "pages.admin.providers.GOOGLE_GENAI",
  [AI_RUNTIME_PROVIDER.GOOGLE_GENAI]: "pages.admin.providers.GOOGLE_GENAI",
  SEPAY: "pages.admin.providers.SEPAY",
};

/**
 * Business purpose: Present technical AI and payment provider identifiers as human-readable brand names.
 *
 * Business rules:
 * - Both uppercase protocol codes and lowercase runtime provider slugs map to the same localized provider label.
 *
 * Execution flow:
 * 1. Normalize whitespace and look up the matching provider message key (exact or case-insensitive).
 * 2. Resolve the localized label or return the input string when an unrecognized custom provider is supplied.
 *
 * Failure cases:
 * - Null/empty values return an em-dash placeholder.
 *
 * Side effects:
 * - None: pure formatting helper.
 */
export function formatAdminProviderLabel(
  provider: string | null | undefined,
): string {
  const trimmed = provider?.trim();
  if (!trimmed) return "—";
  const key =
    PROVIDER_LABEL_KEYS[trimmed] ??
    PROVIDER_LABEL_KEYS[trimmed.toUpperCase()] ??
    PROVIDER_LABEL_KEYS[trimmed.toLowerCase()];
  return key ? resolveAppMessage(key) : trimmed;
}

/**
 * Business purpose: Translate technical AI agent role slugs (such as `assessment-root`) into localized names.
 *
 * Business rules:
 * - Every configured agent role in `AI_ROLE_LABEL_KEYS` resolves via `@lcsp/i18n`.
 *
 * Execution flow:
 * 1. Look up the role slug in `AI_ROLE_LABEL_KEYS`.
 * 2. Resolve the localized label or return the raw role if unknown.
 *
 * Failure cases:
 * - Empty roles return an em-dash placeholder.
 *
 * Side effects:
 * - None: pure formatting helper.
 */
export function formatAdminAgentRoleLabel(
  role: string | null | undefined,
): string {
  const trimmed = role?.trim();
  if (!trimmed) return "—";
  const key = AI_ROLE_LABEL_KEYS[trimmed as keyof typeof AI_ROLE_LABEL_KEYS];
  return key ? resolveAppMessage(key as MessageKey) : trimmed;
}
