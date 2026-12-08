import { describe, expect, it, jest } from "@jest/globals";
import { WorkflowMonitoringReader } from "./workflow-monitoring.reader.js";

const id = "12345678-1234-4234-8234-123456789abc";
const sampledAt = "2026-12-07T01:00:00Z";
const snapshot = {
  instanceId: id,
  sampledAt,
  truncated: false,
  nodes: [
    {
      id,
      rootId: id,
      parentId: null,
      role: "ASSESSMENT_RUN",
      status: "RUNNING",
      startedAt: sampledAt,
      endedAt: null,
      toolCalls: 0,
      events: [{ kind: "STARTED", at: sampledAt }],
    },
  ],
};

describe("WorkflowMonitoringReader", () => {
  it("accepts observed metadata only and rejects cycles, private fields and unauthorized responses", async () => {
    const previousUrl = process.env.LCSP_AGENT_SERVER_URL;
    const previousKey = process.env.WORKER_API_KEY;
    process.env.LCSP_AGENT_SERVER_URL = "http://127.0.0.1:2024";
    process.env.WORKER_API_KEY = "test-worker-key";
    const mock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ ok: true, data: snapshot }))
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          data: {
            ...snapshot,
            nodes: [{ ...snapshot.nodes[0], parentId: id }],
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          data: {
            ...snapshot,
            nodes: [{ ...snapshot.nodes[0], prompt: "private" }],
          },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response("x".repeat(1024 * 1024 + 1)));
    try {
      const reader = new WorkflowMonitoringReader();
      expect(await reader.read()).toEqual(snapshot);
      expect(mock).toHaveBeenCalledWith(
        new URL("http://127.0.0.1:2024/internal/execution-workflow"),
        expect.objectContaining({
          method: "GET",
          redirect: "error",
          headers: { "X-Worker-Api-Key": "test-worker-key" },
        }),
      );
      expect(await reader.read()).toBeNull();
      expect(await reader.read()).toBeNull();
      expect(await reader.read()).toBeNull();
      expect(await reader.read()).toBeNull();
    } finally {
      mock.mockRestore();
      if (previousUrl === undefined) delete process.env.LCSP_AGENT_SERVER_URL;
      else process.env.LCSP_AGENT_SERVER_URL = previousUrl;
      if (previousKey === undefined) delete process.env.WORKER_API_KEY;
      else process.env.WORKER_API_KEY = previousKey;
    }
  });
});
