import { describe, it, expect, jest } from "@jest/globals";
import { AI_PROVIDER_EVIDENCE_STATES } from "@lcsp/contracts/shared";
import { providerEvidenceVerification } from "./ai-provider-history.service.js";
describe("provider request attribution", () => {
  it("verifies only an exact recorded request id and credential scope", () =>
    expect(
      providerEvidenceVerification(
        {
          providerRequestId: "req",
          providerConnectionId: "conn",
          providerCredentialGeneration: "gen",
        },
        "conn",
        "gen",
        "req",
      ),
    ).toBe(AI_PROVIDER_EVIDENCE_STATES.verified));
  it.each([
    null,
    {},
    { providerResponseId: "req" },
    {
      providerRequestId: "req",
      providerConnectionId: "conn",
      providerCredentialGeneration: "old",
    },
    {
      providerRequestId: "other",
      providerConnectionId: "conn",
      providerCredentialGeneration: "gen",
    },
    {
      providerRequestId: "req",
      providerConnectionId: "other",
      providerCredentialGeneration: "gen",
    },
  ])(
    "does not fabricate mapping for missing/message/rotated/other-call evidence %#",
    (known) =>
      expect(providerEvidenceVerification(known, "conn", "gen", "req")).toBe(
        AI_PROVIDER_EVIDENCE_STATES.manualReview,
      ),
  );
  it("equal model/time/token values do not prove identity", () =>
    expect(
      providerEvidenceVerification(
        { model: "same", time: "same", inputTokens: 100, outputTokens: 200 },
        "conn",
        "gen",
        "req",
      ),
    ).toBe(AI_PROVIDER_EVIDENCE_STATES.manualReview));
});

import { AiProviderHistoryService } from "./ai-provider-history.service.js";
import { AiProviderAdapterRegistry } from "./ai-provider-adapter-registry.js";
import type { AiConfigurationService } from "../../ai-configuration.service.js";
import type { AiProviderEvidenceRepository } from "../../infrastructure/persistence/ai-provider-evidence.repository.js";
import {
  AI_PROVIDER_TYPES,
  AI_PROVIDER_REQUEST_STATES,
  type AiProviderRequestPage,
} from "@lcsp/contracts/shared";
function fixture() {
  const connection = {
    id: "conn",
    providerType: AI_PROVIDER_TYPES.teamSoclo,
    baseUrl: "https://gpt.teamsoclo.site",
    apiKey: "never-return-this-key",
    enabled: true,
  };
  const page: AiProviderRequestPage = {
    checkedAt: new Date().toISOString(),
    page: 2,
    total: 11,
    requests: [
      {
        requestId: "request-id",
        model: "model",
        occurredAt: null,
        inputTokens: "0",
        outputTokens: "1",
        cachedInputTokens: null,
        cacheWriteTokens: null,
        durationMs: null,
        state: AI_PROVIDER_REQUEST_STATES.succeeded,
        providerQuotaUnits: "999",
      },
    ],
  };
  const configuration = {
    refresh: jest.fn(() => Promise.resolve()),
    runtime: () => ({ version: 1, connections: [connection] }),
  };
  const repository = {
    readCase: jest.fn(() =>
      Promise.resolve({
        caseId: "case",
        invocationId: "inv",
        conflictingPayload: { providerResponseId: "different-message-id" },
      }),
    ),
    record: jest.fn(() => Promise.resolve(true)),
  };
  const listRequests = jest.fn((_context: unknown, _page: number) => {
    void _context;
    void _page;
    return Promise.resolve(page);
  });
  const service = new AiProviderHistoryService(
    configuration as unknown as AiConfigurationService,
    new AiProviderAdapterRegistry([
      { providerType: AI_PROVIDER_TYPES.teamSoclo, listRequests },
    ]),
    repository as unknown as AiProviderEvidenceRepository,
  );
  return { service, repository, listRequests, page, connection };
}
describe("provider case history and evidence", () => {
  it("fetches one explicit provider page without inferring customer attribution", async () => {
    const t = fixture();
    const result = await t.service.history(
      "conn",
      { caseId: "case", page: 2 },
      "corr",
    );
    expect(result.page).toBe(2);
    expect(t.listRequests.mock.calls[0]?.[1]).toBe(2);
    expect(t.repository.record).not.toHaveBeenCalled();
  });
  it("records explicit zero counts but preserves absent cache counts and manual attribution", async () => {
    const t = fixture();
    const result = await t.service.evidence(
      "conn",
      { caseId: "case", page: 2, requestId: "request-id" },
      "admin",
      "corr",
    );
    expect(result.verification).toBe(AI_PROVIDER_EVIDENCE_STATES.manualReview);
    expect(result.request.inputTokens).toBe("0");
    expect(result.request.cachedInputTokens).toBeNull();
    expect(JSON.stringify(result)).not.toContain(t.connection.apiKey);
    expect(JSON.stringify(result)).not.toContain("credentialGeneration");
    expect(t.repository.record).toHaveBeenCalledTimes(1);
  });
  it.each([
    "missing",
    "duplicate",
    "failed",
    "missing-input",
    "missing-output",
  ])("rejects incomplete/ambiguous evidence: %s", async (mode) => {
    const t = fixture();
    if (mode === "missing") t.page.requests = [];
    if (mode === "duplicate") t.page.requests.push({ ...t.page.requests[0] });
    if (mode === "failed")
      t.page.requests[0].state = AI_PROVIDER_REQUEST_STATES.failed;
    if (mode === "missing-input") t.page.requests[0].inputTokens = null;
    if (mode === "missing-output") t.page.requests[0].outputTokens = null;
    await expect(
      t.service.evidence(
        "conn",
        { caseId: "case", page: 2, requestId: "request-id" },
        "admin",
        "corr",
      ),
    ).rejects.toThrow();
    expect(t.repository.record).not.toHaveBeenCalled();
  });
  it("rejects evidence if the saved credential changed while fetching history", async () => {
    const t = fixture();
    t.repository.record.mockResolvedValue(false);
    await expect(
      t.service.evidence(
        "conn",
        { caseId: "case", page: 2, requestId: "request-id" },
        "admin",
        "corr",
      ),
    ).rejects.toMatchObject({
      response: { ok: false, problem: { status: 409 } },
    });
  });
  it("never queries an unconfigured connection", async () => {
    const t = fixture();
    await expect(
      t.service.history("other", { caseId: "case", page: 2 }, "corr"),
    ).rejects.toThrow();
    expect(t.listRequests).not.toHaveBeenCalled();
  });
});
