// Enforce server-only execution: proxy assessment domain requests to API
import "server-only";

import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  claimAssessmentRootRequestSchema,
} from "@lcsp/contracts/assessment-domain";
import { isSupportedResponseLanguage } from "@lcsp/contracts/shared/locale";
import { APP_LOCALE_COOKIE } from "../locale";
import { requireSessionToken } from "./session-token";
import { problemJson, successJson } from "./problem-json";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";
import {
  upstreamBinaryRequest,
  upstreamJson,
  upstreamRequest,
} from "./upstream-request";

/** Resolve authoritative persisted user/system locale from request cookie or header. */
export function getAuthoritativeRequestLocale(
  request: NextRequest,
): string | undefined {
  const cookieLocale = request.cookies.get(APP_LOCALE_COOKIE)?.value;
  const headerLocale = request.headers.get("x-lcsp-locale");
  const rawLocale = cookieLocale ?? headerLocale;
  return isSupportedResponseLanguage(rawLocale) ? rawLocale : undefined;
}

/**
 * Business purpose: Expose the owner's original assessment content through the BFF.
 * Business rules:
 * - Require a session and a valid assessment ID; upstream enforces ownership.
 * Execution flow:
 * 1. Validate route and command inputs.
 * 2. Forward once and validate the response.
 * Failure cases:
 * - Propagate rejected commands and upstream problems; reject invalid responses as 502.
 * Side effects:
 * - Sends one authenticated upstream request.
 */
export async function proxyAssessmentJson(
  request: NextRequest,
  id: string,
  suffix = "",
  options: {
    method?: string;
    bodySchema?: z.ZodType;
    responseSchema?: z.ZodType;
  } = {},
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  if (
    !claimAssessmentRootRequestSchema.shape.assessmentId.safeParse(id).success
  )
    return problemJson(ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID, {
      status: 422,
    });
  const body = options.bodySchema?.safeParse(
    await request.json().catch(() => null),
  );
  if (body && !body.success)
    return problemJson(ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID, {
      status: 422,
    });
  // Assessment content is independent of the shell language, including on older APIs.
  const upstream = await upstreamRequest(
    `/assessments/${encodeURIComponent(id)}${suffix}`,
    {
      bearerToken: session.token,
      method: options.method ?? "GET",
      ...(body?.success
        ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body.data),
          }
        : {}),
    },
  );
  if (!upstream.ok || !options.responseSchema) return upstreamJson(upstream);
  // Old APIs can still emit translation metadata on original-content reads during rollout.
  const data = upstream.data;
  const originalData =
    data && typeof data === "object" && !Array.isArray(data)
      ? Object.fromEntries(
          Object.entries(data).filter(
            ([key]) =>
              key !== "localizationFallback" && key !== "localizationState",
          ),
        )
      : data;
  const parsed = options.responseSchema.safeParse(originalData);
  return parsed.success
    ? successJson(parsed.data, { status: upstream.status })
    : problemJson(SHARED_ERROR_CODES.upstreamResponseInvalid, { status: 502 });
}

/**
 * Business purpose: Deliver an authorized assessment download without changing its bytes or digest.
 * Business rules:
 * - Require a session and a valid assessment ID. Upstream enforces resource ownership.
 * Execution flow:
 * 1. Validate the route and session.
 * 2. Forward the binary request.
 * 3. Preserve safe attachment headers and byte digest.
 * Failure cases:
 * - Authentication, invalid identifiers and API problems propagate as JSON problems.
 * Side effects:
 * - One authenticated upstream request and a private download response.
 */
export async function proxyAssessmentDownload(
  request: NextRequest,
  id: string,
  suffix: string,
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  if (
    !claimAssessmentRootRequestSchema.shape.assessmentId.safeParse(id).success
  ) {
    return problemJson(ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID, {
      status: 422,
    });
  }
  const upstream = await upstreamBinaryRequest(
    "/assessments/" + encodeURIComponent(id) + suffix,
    {
      bearerToken: session.token,
    },
  );
  if (!upstream.ok) return upstreamJson(upstream);
  const headers = new Headers({ "cache-control": "private, no-store" });
  if (upstream.contentType) headers.set("content-type", upstream.contentType);
  if (upstream.contentDisposition)
    headers.set("content-disposition", upstream.contentDisposition);
  const digest = upstream.headers?.get("x-content-sha256");
  if (digest) headers.set("x-content-sha256", digest);
  return new NextResponse(upstream.body, { status: upstream.status, headers });
}
