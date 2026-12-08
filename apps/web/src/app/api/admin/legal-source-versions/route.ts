import type { NextRequest } from "next/server";
import {
  createLegalSourceVersionRequestSchema,
  legalLibraryVersionListSchema,
  legalSourceVersionDetailSchema,
} from "@lcsp/contracts/legal-source";

import { proxyLegalSourceJson } from "@/lib/server/legal-source-proxy";

/**
 * Business purpose: List every Legal Source Version of the single legal library so the Admin
 *   can see its history and whether a new draft may be started.
 *
 * Business rules:
 * - The session is required; the API remains authoritative for Admin authorization and for the
 *   newest-first order, canCreateVersion and openDraftVersionId values.
 * - Accept success only when it satisfies legalLibraryVersionListSchema.
 *
 * Execution flow:
 * 1. Forward the version-list read through the session proxy.
 * 2. Validate and return the version list.
 *
 * Failure cases:
 * - Session/API problems and malformed list responses follow the shared proxy's existing
 *   problem policy.
 *
 * Side effects:
 * - One read-only upstream version-list request.
 */
export function GET(request: NextRequest) {
  return proxyLegalSourceJson(request, "/admin/legal-source-versions", {
    responseSchema: legalLibraryVersionListSchema,
  });
}

/**
 * Business purpose: Start a draft Legal Source Version of the single legal library, optionally
 *   based on an earlier version.
 *
 * Business rules:
 * - The session is required; the API remains authoritative for Admin authorization, the
 *   one-open-draft rule (it returns the already-open draft instead of a second one) and the
 *   assigned version label.
 * - Validate createLegalSourceVersionRequestSchema and the returned
 *   legalSourceVersionDetailSchema.
 *
 * Execution flow:
 * 1. Validate the draft-creation body in the shared helper.
 * 2. Forward POST creation and validate the version detail.
 *
 * Failure cases:
 * - Invalid JSON/schema data yields the shared 422 request problem; session failures, an
 *   unknown base version and other API problems are forwarded.
 *
 * Side effects:
 * - One upstream draft-creation request; no activation is performed by this BFF.
 */
export function POST(request: NextRequest) {
  return proxyLegalSourceJson(request, "/admin/legal-source-versions", {
    method: "POST",
    bodySchema: createLegalSourceVersionRequestSchema,
    responseSchema: legalSourceVersionDetailSchema,
  });
}
