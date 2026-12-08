import "server-only";
import type { NextRequest } from "next/server";
import { aiConnectionCheckRequestSchema, aiConnectionCheckSchema } from "@lcsp/contracts/shared";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
/**
 * Business purpose: Check an Admin's unsaved connection through the authenticated server boundary.
 * Business rules:
 * - Narrow shared validation rejects extra fields; secrets are forwarded only to NestJS and never returned or logged.
 * Execution flow: 1. Authenticate and validate through the shared helper. 2. Forward the draft check. 3. Parse safe status.
 * Failure cases:
 * - Missing session, invalid JSON or upstream failure returns the standard problem response.
 * Side effects:
 * - One upstream diagnostic request; never saves configuration or invokes a model.
 */
export function POST(request: NextRequest) {
  // The existing BFF helper owns bearer/correlation forwarding and avoids duplicate credential plumbing.
  return adminAiUpstream(request, "/admin/ai-configuration/connections/check", aiConnectionCheckSchema, aiConnectionCheckRequestSchema);
}
