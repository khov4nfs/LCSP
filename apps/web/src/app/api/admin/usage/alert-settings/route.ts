import "server-only";
import type { NextRequest } from "next/server";
import {
  usageAlertOverviewSchema,
  usageAlertSettingsSchema,
} from "@lcsp/contracts/billing";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
// Reuse the validated Admin configuration transport; API RBAC authorizes all policy reads/writes.
/**
 * Business purpose: Forward the shared warning policy and daily usage to authenticated Admin settings.
 * Business rules:
 * - Backend Admin RBAC remains authoritative; no credentials or runtime settings are exposed.
 * Execution flow: 1. Require session. 2. Forward correlation and GET. 3. Validate response.
 * Failure cases:
 * - Session, upstream and schema failures retain the shared problem envelope.
 * Side effects:
 * - One read-only upstream request.
 */
export async function GET(request: NextRequest) {
  return adminAiUpstream(
    request,
    "/admin/usage/alert-settings",
    usageAlertOverviewSchema,
  );
}
/**
 * Business purpose: Persist an explicitly submitted dashboard warning policy through the authenticated BFF.
 * Business rules:
 * - Strict shared validation and backend Admin authorization apply; mock sessions cannot mutate live settings.
 * Execution flow: 1. Require session. 2. Validate policy. 3. Forward PUT. 4. Validate result.
 * Failure cases:
 * - Malformed policy, version conflict or upstream failure returns a problem response.
 * Side effects:
 * - One warning-settings write; no runtime enforcement.
 */
export async function PUT(request: NextRequest) {
  return adminAiUpstream(
    request,
    "/admin/usage/alert-settings",
    usageAlertSettingsSchema,
    usageAlertSettingsSchema,
  );
}
