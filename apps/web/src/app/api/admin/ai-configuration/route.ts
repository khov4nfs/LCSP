import "server-only";
import type { NextRequest } from "next/server";
import {
  aiConfigurationViewSchema,
  aiConfigurationWriteSchema,
} from "@lcsp/contracts/shared";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
// Only the safe Admin API is proxied; the worker credential endpoint has no BFF route.
/**
 * Business purpose: Expose safe Admin AI settings to the browser.
 * Business rules:
 * - Raw provider keys are never part of the public response.
 * Execution flow:
 * 1. Delegate the authenticated read to the shared BFF helper.
 * Failure cases:
 * - Session and upstream errors preserve standard problem responses.
 * Side effects:
 * - One upstream metadata read only.
 */
export function GET(request: NextRequest) {
  return adminAiUpstream(
    request,
    "/admin/ai-configuration",
    aiConfigurationViewSchema,
  );
}
/**
 * Business purpose: Submit the Admin configuration form.
 * Business rules:
 * - Strict shared validation rejects unknown fields and secret values are not logged.
 * Execution flow:
 * 1. Delegate the authenticated write and validate the safe response.
 * Failure cases:
 * - Invalid input, stale version or unavailable server rejects the write.
 * Side effects:
 * - Persists encrypted configuration via NestJS.
 */
export function PUT(request: NextRequest) {
  return adminAiUpstream(
    request,
    "/admin/ai-configuration",
    aiConfigurationViewSchema,
    aiConfigurationWriteSchema,
  );
}
