import "server-only";
import type { NextRequest } from "next/server";
import {
  aiProviderMonitoringWriteSchema,
  aiProviderMonitoringViewSchema,
} from "@lcsp/contracts/shared";
import { adminAiUpstream } from "@/lib/server/admin-ai-upstream";
/**
 * Business purpose: Proxy the Admin's provider monitoring status read.
 * Business rules:
 * - Shared session, strict validation and correlation forwarding apply; no secrets are returned.
 * Execution flow:
 * 1. Resolve connection identity and delegate through the shared upstream helper.
 * Failure cases:
 * - Invalid sessions, policies and upstream data retain standard problem responses.
 * Side effects:
 * - One authenticated monitoring metadata request; no inference or wallet change.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return adminAiUpstream(
    request,
    `/admin/ai-configuration/connections/${encodeURIComponent(id)}/monitoring`,
    aiProviderMonitoringViewSchema,
  );
}
/**
 * Business purpose: Proxy the Admin's provider monitoring settings save.
 * Business rules:
 * - Shared session, strict validation and correlation forwarding apply; no secrets are returned.
 * Execution flow:
 * 1. Resolve connection identity and delegate through the shared upstream helper.
 * Failure cases:
 * - Invalid sessions, policies and upstream data retain standard problem responses.
 * Side effects:
 * - One authenticated monitoring metadata request; no inference or wallet change.
 */
export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  return adminAiUpstream(
    request,
    `/admin/ai-configuration/connections/${encodeURIComponent(id)}/monitoring`,
    aiProviderMonitoringViewSchema,
    aiProviderMonitoringWriteSchema,
  );
}
