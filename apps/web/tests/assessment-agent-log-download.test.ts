import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { NextRequest } from "next/server";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SESSION_COOKIE_NAME } from "../src/lib/session/session-store.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { GET } from "../src/app/api/assessments/[id]/agent-logs/download/route.ts";
import {
  AgentLogDownloadLink,
  AssessmentReportActions,
} from "../src/features/assessment-runtime/components/molecules/assessment-report-actions.tsx";

test("agent logs BFF download route proxies upstream JSON with checksum and integrity headers", async () => {
  const assessmentId = "11111111-1111-4111-8111-111111111111";
  const mockPayload = {
    schemaVersion: "assessment.agent-log.v1",
    exportedAt: "2026-12-08T10:10:00.000Z",
    assessment: { assessmentId },
    integrity: {
      provenanceSha256: "a".repeat(64),
      contentSha256: "b".repeat(64),
    },
  };

  const fileBytes = Buffer.from(JSON.stringify(mockPayload, null, 2), "utf8");
  const expectedChecksum = createHash("sha256")
    .update(fileBytes)
    .digest("hex");

  const originalFetch = globalThis.fetch;
  let capturedUrl: string | undefined;
  let capturedBearer: string | undefined;

  globalThis.fetch = async (input, init) => {
    capturedUrl = input.toString();
    capturedBearer = new Headers(init?.headers).get("authorization") ?? undefined;
    return new Response(fileBytes, {
      status: 200,
      headers: {
        "content-type": "application/json",
        "content-disposition": `attachment; filename="assessment-${assessmentId}-agent-log.json"`,
        etag: `"${expectedChecksum}"`,
        "x-checksum-sha256": expectedChecksum,
        "x-content-fingerprint-sha256": mockPayload.integrity.provenanceSha256,
      },
    });
  };

  try {
    const request = new NextRequest(
      `http://localhost:3000/api/assessments/${assessmentId}/agent-logs/download`,
      {
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=session-token-agent-log`,
        },
      },
    );

    const response = await GET(request, {
      params: Promise.resolve({ id: assessmentId }),
    });

    assert.equal(response.status, 200);
    assert.equal(
      capturedUrl?.includes(`/assessments/${assessmentId}/agent-logs/download`),
      true,
    );
    assert.equal(capturedBearer, "Bearer session-token-agent-log");
    assert.equal(response.headers.get("etag"), `"${expectedChecksum}"`);
    assert.equal(
      response.headers.get("x-checksum-sha256"),
      expectedChecksum,
    );
    assert.equal(
      response.headers.get("x-content-fingerprint-sha256"),
      mockPayload.integrity.provenanceSha256,
    );
    assert.equal(
      response.headers.get("cache-control"),
      "private, no-store",
    );
    const body = await response.text();
    assert.equal(body, fileBytes.toString("utf8"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("agent logs BFF download route rejects invalid assessment UUID with 422", async () => {
  const request = new NextRequest(
    "http://localhost:3000/api/assessments/not-a-uuid/agent-logs/download",
    {
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=session-token-agent-log`,
      },
    },
  );

  const response = await GET(request, {
    params: Promise.resolve({ id: "not-a-uuid" }),
  });
  assert.equal(response.status, 422);
});

test("AssessmentReportActions renders Export agent log button when enabled and localizes cleanly", () => {
  setAppLocale("en");
  const defaultHtml = renderToStaticMarkup(
    React.createElement(AssessmentReportActions, {
      assessmentId: "a-1",
      artifactId: "art-1",
    }),
  );
  assert.doesNotMatch(defaultHtml, /download-agent-log/);

  const enabledEnHtml = renderToStaticMarkup(
    React.createElement(AssessmentReportActions, {
      assessmentId: "a-1",
      artifactId: "art-1",
      agentLogSupported: true,
    }),
  );
  assert.match(
    enabledEnHtml,
    /<a [^>]*href="\/api\/assessments\/a-1\/agent-logs\/download"[^>]*data-report-action="download-agent-log"[^>]*>[\s\S]*Export agent log<\/a>/,
  );

  setAppLocale("vi");
  try {
    const standaloneViHtml = renderToStaticMarkup(
      React.createElement(AgentLogDownloadLink, {
        assessmentId: "a-1",
      }),
    );
    assert.match(standaloneViHtml, /Tải log/);
  } finally {
    setAppLocale("en");
  }
});
