import { describe, expect, it, jest } from "@jest/globals";
import { AgentRuntimeMonitoringReader } from "./agent-runtime-monitoring.reader.js";

// Verify the monitoring reader cannot use the runtime's mutating POST drain route.
describe("AgentRuntimeMonitoringReader", () => {
  it("reads native occupancy only and fails closed on unexpected data", async () => {
    const previousUrl = process.env.LCSP_AGENT_SERVER_URL;
    const previousKey = process.env.WORKER_API_KEY;
    process.env.LCSP_AGENT_SERVER_URL = "http://127.0.0.1:2024";
    process.env.WORKER_API_KEY = "test-worker-key";
    const data = {
      draining: false,
      activeNativeRuns: 3,
      reservedRootRuns: 2,
      activeNativeRoots: 1,
      quiescent: false,
    };
    const mock = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ ok: true, data }))
      .mockResolvedValueOnce(
        Response.json({ ok: true, data: { ...data, prompt: "private" } }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response("x".repeat(4097)));
    try {
      const reader = new AgentRuntimeMonitoringReader();
      expect(await reader.read()).toEqual(data);
      expect(mock).toHaveBeenCalledWith(
        new URL("http://127.0.0.1:2024/internal/execution-capacity"),
        expect.objectContaining({
          method: "GET",
          redirect: "error",
          headers: { "X-Worker-Api-Key": "test-worker-key" },
        }),
      );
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
